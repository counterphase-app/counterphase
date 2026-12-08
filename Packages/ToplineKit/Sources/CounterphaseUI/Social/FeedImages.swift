// Source icons and article pictures for Feeds (3 December 2026).
//
// Icons: each source's own icon, fetched once from its site and kept on disk in Application Support
// (Counterphase/FeedIcons, one 96-pixel PNG per site). The site's home page is read once for its declared
// apple-touch-icon or icon; then /apple-touch-icon.png and /favicon.ico are tried. No third-party logo is bundled.
// A site with no usable icon is remembered for a week (a small ".none" file), and the row shows a coloured monogram
// in the source's stable hue instead.
//
// Pictures: the image a feed names for an item, over https only (http is upgraded), from an ephemeral session with no
// cookies and no referrer, at most 10 MB, raster images only. Decoded off the main thread and downsampled to the size
// drawn (a row's thumbnail or the reader's width), kept in a cost-limited memory cache and the Caches folder.
//
// Both load lazily: only rows on screen ask, and nothing is fetched while rendering to an image.

#if os(macOS)
import AppKit
import CryptoKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers
import CounterphaseCore
import CounterphaseMail

/// One GET with a size cap. Swappable so tests never touch the network.
public protocol FeedNetFetching: Sendable {
    /// The body and its Content-Type; throws on anything but a 2xx over https.
    func get(_ url: URL, maxBytes: Int) async throws -> (data: Data, type: String?)
    /// The same with a shorter wait for this request (seconds without a byte before it gives up); nil: the session's.
    func get(_ url: URL, maxBytes: Int, timeout: TimeInterval?) async throws -> (data: Data, type: String?)
}

extension FeedNetFetching {
    public func get(_ url: URL, maxBytes: Int, timeout: TimeInterval?) async throws -> (data: Data, type: String?) {
        try await get(url, maxBytes: maxBytes)
    }
}

public struct URLSessionFeedNet: FeedNetFetching {
    public init() {}

    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieAcceptPolicy = .never
        c.httpShouldSetCookies = false
        c.httpCookieStorage = nil
        c.urlCache = nil
        c.urlCredentialStorage = nil
        c.timeoutIntervalForRequest = 15
        c.timeoutIntervalForResource = 40
        c.httpMaximumConnectionsPerHost = 3
        c.httpAdditionalHeaders = ["User-Agent": "Counterphase feed reader"]
        return URLSession(configuration: c)
    }()

    public func get(_ url: URL, maxBytes: Int) async throws -> (data: Data, type: String?) {
        try await get(url, maxBytes: maxBytes, timeout: nil)
    }

    public func get(_ url: URL, maxBytes: Int, timeout: TimeInterval?) async throws -> (data: Data, type: String?) {
        guard url.scheme?.lowercased() == "https" else { throw FocusImageError.refused }
        var request = URLRequest(url: url)
        request.httpShouldHandleCookies = false
        if let timeout { request.timeoutInterval = timeout }
        let (bytes, response) = try await Self.session.bytes(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              http.url?.scheme?.lowercased() == "https" else { throw FocusImageError.refused }
        if response.expectedContentLength > maxBytes { throw FocusImageError.tooLarge }
        var data = Data()
        for try await byte in bytes {
            data.append(byte)
            if data.count > maxBytes { throw FocusImageError.tooLarge }
        }
        return (data, http.value(forHTTPHeaderField: "Content-Type")?.lowercased())
    }
}

/// The pure parts: where to look for a site's icon, and how a picture is decoded small.
public enum FeedIcons {
    /// Pixels kept per icon (drawn at 16–28 pt).
    public static let iconPixels = 96
    /// A site without an icon is asked again after a week.
    public static let retryAfter: TimeInterval = 7 * 86_400

    /// The icons a home page declares, best first: apple-touch-icon (large, square), then icons by declared size, then
    /// any other icon link. SVG is skipped (not decoded). Relative addresses resolve against the page.
    public static func declared(in html: String, base: URL) -> [URL] {
        guard let re = try? NSRegularExpression(pattern: "<link\\b[^>]*>", options: .caseInsensitive) else { return [] }
        let ns = html as NSString
        var found: [(rank: Int, size: Int, url: URL)] = []
        for m in re.matches(in: html, range: NSRange(location: 0, length: min(ns.length, 400_000))) {
            let tag = ns.substring(with: m.range)
            guard let rel = FeedParser.attribute("rel", in: tag)?.lowercased(), let href = FeedParser.attribute("href", in: tag),
                  !href.lowercased().hasSuffix(".svg"), FeedParser.attribute("type", in: tag)?.contains("svg") != true,
                  let url = URL(string: FeedParser.decodeEntities(href), relativeTo: base)?.absoluteURL,
                  ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { continue }
            let rank: Int
            if rel.contains("apple-touch-icon") { rank = 0 } else if rel.split(separator: " ").contains("icon") { rank = 1 } else { continue }
            let size = FeedParser.attribute("sizes", in: tag).flatMap { s in Int(s.lowercased().split(separator: "x").first ?? "") } ?? 0
            found.append((rank, size, url))
        }
        var seen = Set<String>()
        return found.sorted { $0.rank != $1.rank ? $0.rank < $1.rank : $0.size > $1.size }
            .map { https($0.url) }.filter { seen.insert($0.absoluteString).inserted }
    }

    /// The usual places when a page declares nothing.
    public static func fallbacks(host: String) -> [URL] {
        ["https://\(host)/apple-touch-icon.png", "https://\(host)/favicon.ico"].compactMap(URL.init(string:))
    }

    /// http → https (pictures are only ever fetched over https).
    public static func https(_ url: URL) -> URL {
        guard url.scheme?.lowercased() == "http", var c = URLComponents(url: url, resolvingAgainstBaseURL: true) else { return url }
        c.scheme = "https"
        return c.url ?? url
    }

    /// A raster picture decoded at most `maxPixels` on its longest side (EXIF orientation honoured); nil for anything
    /// ImageIO cannot read as a raster image (HTML, SVG, PDF) or beyond 40 megapixels.
    public static func decode(_ data: Data, maxPixels: Int) -> CGImage? {
        guard FocusImageStore.rasterType(data) != nil,
              let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        // An .ico holds several sizes: take the largest frame.
        var index = 0, best = 0
        for i in 0..<CGImageSourceGetCount(source) {
            let props = CGImageSourceCopyPropertiesAtIndex(source, i, nil) as? [CFString: Any]
            let w = props?[kCGImagePropertyPixelWidth] as? Int ?? 0
            if w > best { best = w; index = i }
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary)
    }

    static func png(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, image, nil)
        return CGImageDestinationFinalize(dest) ? data as Data : nil
    }

    static func fileName(_ key: String) -> String {
        SHA256.hash(data: Data(key.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
    }
}

/// Source icons, one per site, on disk in Application Support and in memory for the session.
@MainActor
public final class FeedIconStore {
    public static let shared = FeedIconStore()

    private var memory: [String: NSImage] = [:]
    private var missing = Set<String>()
    private var inflight: [String: Task<NSImage?, Never>] = [:]
    let net: any FeedNetFetching
    let folder: URL?
    let now: @Sendable () -> Date

    public init(net: any FeedNetFetching = URLSessionFeedNet(), folder: URL? = FeedIconStore.defaultFolder,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.net = net; self.folder = folder; self.now = now
    }

    /// Application Support/Counterphase/FeedIcons (inside the container when sandboxed).
    public nonisolated static var defaultFolder: URL? {
        guard let base = try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        else { return nil }
        return Brand.supportFolder(in: base).appendingPathComponent("FeedIcons", isDirectory: true)
    }

    /// Already in memory (no disk, no network): what a row can draw at once.
    public func cached(_ host: String) -> NSImage? { memory[host] }

    /// Known to have no icon this session: the row keeps its monogram without asking again.
    public func isMissing(_ host: String) -> Bool { missing.contains(host) }

    /// The site's icon: memory, then disk, then one fetch. Nil when it has none (remembered for a week).
    public func load(_ host: String) async -> NSImage? {
        let host = host.lowercased()
        guard !host.isEmpty, !missing.contains(host) else { return nil }
        if let hit = memory[host] { return hit }
        if let running = inflight[host] { return await running.value }
        let net = net, folder = folder, now = now()
        let task = Task<NSImage?, Never> { [weak self] in
            let png = await Task.detached(priority: .utility) { () -> Data? in
                await Self.resolve(host: host, net: net, folder: folder, now: now)
            }.value
            guard let self else { return nil }
            self.inflight[host] = nil
            guard let png, let image = NSImage(data: png) else { self.missing.insert(host); return nil }
            self.memory[host] = image
            return image
        }
        inflight[host] = task
        return await task.value
    }

    /// Disk first; else the fetch, written to disk (or the week's ".none" marker).
    nonisolated static func resolve(host: String, net: any FeedNetFetching, folder: URL?, now: Date) async -> Data? {
        let name = FeedIcons.fileName(host)
        let file = folder?.appendingPathComponent(name + ".png"), none = folder?.appendingPathComponent(name + ".none")
        if let file, let data = try? Data(contentsOf: file), !data.isEmpty { return data }
        if let none, let attrs = try? FileManager.default.attributesOfItem(atPath: none.path),
           let at = attrs[.modificationDate] as? Date, now.timeIntervalSince(at) < FeedIcons.retryAfter { return nil }
        let png = await fetch(host: host, net: net)
        if let folder {
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            if let png, let file {
                try? png.write(to: file, options: .atomic)
                if let none { try? FileManager.default.removeItem(at: none) }
            } else if let none {
                try? Data().write(to: none, options: .atomic)
                try? FileManager.default.setAttributes([.modificationDate: now], ofItemAtPath: none.path)
            }
        }
        return png
    }

    /// The home page's declared icons, then the usual places; the first that decodes, as a 96-pixel PNG.
    nonisolated static func fetch(host: String, net: any FeedNetFetching) async -> Data? {
        guard let home = URL(string: "https://\(host)/") else { return nil }
        var candidates: [URL] = []
        if let page = try? await net.get(home, maxBytes: 768 * 1024), page.type?.contains("html") ?? true {
            candidates = FeedIcons.declared(in: String(decoding: page.data, as: UTF8.self), base: home)
        }
        for url in candidates + FeedIcons.fallbacks(host: host) where !Task.isCancelled {
            guard let got = try? await net.get(url, maxBytes: 1024 * 1024),
                  let image = FeedIcons.decode(got.data, maxPixels: FeedIcons.iconPixels), image.width >= 16 else { continue }
            return FeedIcons.png(image)
        }
        return nil
    }
}

/// Article pictures, downsampled to the size drawn. Memory cache by cost (about 48 MB), bytes in Caches.
///
/// A picture can have other addresses (the original behind a WordPress image CDN, the plain `src`, other `srcset`
/// sizes): when one fails, or says nothing for `firstWait` seconds while another is left to try, the next is asked
/// (7 December 2026: Six Colors' pictures sat as empty grey boxes while i0.wp.com took over a minute to resize a new
/// upload). A picture that could not be had is asked again after `retryAfter`, or at once on Try again.
@MainActor
public final class FeedImageStore {
    public static let shared = FeedImageStore()

    private let memory = NSCache<NSString, NSImage>()
    private var failed: [String: Date] = [:]
    private var inflight: [String: Task<NSImage?, Never>] = [:]
    let net: any FeedNetFetching
    let folder: URL?
    /// Seconds without a byte before the next address is tried (only when there is one).
    var firstWait: TimeInterval = 8
    var retryAfter: TimeInterval = 120
    var now: () -> Date = Date.init

    public init(net: any FeedNetFetching = URLSessionFeedNet(), folder: URL? = FeedImageStore.defaultFolder) {
        self.net = net; self.folder = folder
        memory.totalCostLimit = 48 * 1024 * 1024
    }

    public nonisolated static var defaultFolder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("FeedImages", isDirectory: true)
    }

    static func key(_ url: URL, _ pixels: Int) -> String { "\(pixels)|" + url.absoluteString }

    public func cached(_ url: URL, pixels: Int) -> NSImage? { memory.object(forKey: Self.key(FeedIcons.https(url), pixels) as NSString) }

    /// Could not be had lately: the view shows "Didn't load · Try again" at once instead of waiting.
    public func hasFailed(_ url: URL) -> Bool {
        guard let at = failed[FeedIcons.https(url).absoluteString] else { return false }
        return now().timeIntervalSince(at) < retryAfter
    }

    /// Try again: the next load asks the network afresh.
    public func forget(_ url: URL) { failed[FeedIcons.https(url).absoluteString] = nil }

    /// Every address a picture can come from, in order: the given ones, then the original behind an image CDN.
    nonisolated static func addresses(_ url: URL, fallbacks: [URL]) -> [URL] {
        var out: [URL] = []
        for u in [url] + fallbacks + [ReaderExtract.imageCDNOrigin(FeedIcons.https(url))].compactMap({ $0 }) {
            let h = FeedIcons.https(u)
            if h.scheme == "https", !out.contains(h) { out.append(h) }
        }
        return Array(out.prefix(4))
    }

    public func load(_ url: URL, fallbacks: [URL] = [], pixels: Int) async -> NSImage? {
        let url = FeedIcons.https(url)
        let key = Self.key(url, pixels)
        if let hit = memory.object(forKey: key as NSString) { return hit }
        if hasFailed(url) { return nil }
        if let running = inflight[key] { return await running.value }
        let net = net, folder = folder, wait = firstWait
        let addresses = Self.addresses(url, fallbacks: fallbacks)
        let task = Task<NSImage?, Never> { [weak self] in
            let decoded = await Task.detached(priority: .utility) { () -> DecodedImage? in
                await Self.fetch(addresses, pixels: pixels, net: net, folder: folder, firstWait: wait)
            }.value
            guard let self else { return nil }
            self.inflight[key] = nil
            guard let decoded else { self.failed[url.absoluteString] = self.now(); return nil }
            self.failed[url.absoluteString] = nil
            let image = NSImage(cgImage: decoded.cgImage, size: NSSize(width: decoded.cgImage.width, height: decoded.cgImage.height))
            self.memory.setObject(image, forKey: key as NSString, cost: decoded.cgImage.bytesPerRow * decoded.cgImage.height)
            return image
        }
        inflight[key] = task
        return await task.value
    }

    /// The first address that gives a picture: from the disk cache (kept under the first address's name), else the
    /// network in turn. The first waits `firstWait` seconds for a byte when others are left to try.
    nonisolated static func fetch(_ addresses: [URL], pixels: Int, net: any FeedNetFetching, folder: URL?,
                                  firstWait: TimeInterval) async -> DecodedImage? {
        guard let first = addresses.first else { return nil }
        let file = folder?.appendingPathComponent(FeedIcons.fileName(first.absoluteString))
        if let file, let data = try? Data(contentsOf: file), let cg = FeedIcons.decode(data, maxPixels: pixels) { return DecodedImage(cgImage: cg) }
        for (n, address) in addresses.enumerated() where !Task.isCancelled {
            let timeout: TimeInterval? = n == 0 && addresses.count > 1 ? firstWait : nil
            guard let got = try? await net.get(address, maxBytes: URLSessionImageFetcher.maxBytes, timeout: timeout),
                  let cg = FeedIcons.decode(got.data, maxPixels: pixels) else { continue }
            if let file {
                try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? got.data.write(to: file, options: .atomic)
            }
            return DecodedImage(cgImage: cg)
        }
        return nil
    }
}

// MARK: - Views

/// A source's icon in a rounded square, or its monogram in the source's hue until (or unless) the icon arrives.
struct SourceIconView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var host: String?
    var name: String
    var hue: ChipHue
    var size: CGFloat = 24
    @State private var image: NSImage?

    var body: some View {
        ZStack {
            if let image {
                Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                    .padding(size * 0.08)
                    .background(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).fill(Color.white))
            } else {
                Text(MailPresentation.initials(name))
                    .font(.system(size: size * 0.38, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).fill(hue.color(p)))
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous).strokeBorder(p.line.opacity(image == nil ? 0 : 1)))
        .accessibilityHidden(true)
        .task(id: host) {
            guard !staticRendering, let host, !host.isEmpty else { image = nil; return }
            if let hit = FeedIconStore.shared.cached(host) { image = hit; return }
            image = nil
            image = await FeedIconStore.shared.load(host)
        }
    }
}

/// An article picture filling the frame it is given (cropped to it, never drawn beyond it), loaded lazily at `pixels`
/// on its longest side; a quiet placeholder until it arrives. When it cannot be had, `gone` is set so the owner drops
/// the frame. `crop` first cuts the picture to that width-over-height around its centre: YouTube's hqdefault is a
/// 4:3 picture with a 16:9 video letterboxed in it (or a Short pillarboxed), so 16:9 (or 9:16) drops the black bands.
///
/// The frame is the owner's: a clear view takes the size proposed, the picture is an overlay on it and the clip is
/// that view's shape. (Clipping a ZStack that holds an aspect-filled image clips to the image's own, larger size, so
/// the picture spilled over whatever sat above and below it.)
struct FeedPicture: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var url: URL
    var pixels: Int
    var corner: CGFloat = 8
    var crop: CGFloat? = nil
    /// Set when the picture cannot be had, so the owner can drop its frame.
    var gone: Binding<Bool>? = nil
    @State private var image: NSImage?

    init(url: URL, pixels: Int, corner: CGFloat = 8, crop: CGFloat? = nil, gone: Binding<Bool>? = nil) {
        self.url = url; self.pixels = pixels; self.corner = corner; self.crop = crop; self.gone = gone
        // Already decoded this session: drawn at once (no placeholder flash, and image renders show it).
        _image = State(initialValue: FeedImageStore.shared.cached(url, pixels: pixels).map { FeedIcons.cropped($0, to: crop) })
    }

    var body: some View {
        RoundedRectangle(cornerRadius: corner, style: .continuous).fill(p.card2)
            .overlay {
                if let image {
                    Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fill)
                        .transition(.opacity)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
            .accessibilityHidden(true)
            .task(id: url) {
                guard !staticRendering else { return }
                if let hit = FeedImageStore.shared.cached(url, pixels: pixels) { image = FeedIcons.cropped(hit, to: crop); return }
                image = nil
                let loaded = await FeedImageStore.shared.load(url, pixels: pixels)
                if loaded == nil, !Task.isCancelled { gone?.wrappedValue = true }
                withAnimation(.easeOut(duration: 0.15)) { image = loaded.map { FeedIcons.cropped($0, to: crop) } }
            }
    }
}

extension FeedIcons {
    /// The centre of `image` at `aspect` (width over height); the image itself when it already has that shape or
    /// `aspect` is nil.
    static func cropped(_ image: NSImage, to aspect: CGFloat?) -> NSImage {
        guard let aspect, aspect > 0, let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let rect = cropRect(width: cg.width, height: cg.height, aspect: aspect), let cut = cg.cropping(to: rect) else { return image }
        return NSImage(cgImage: cut, size: NSSize(width: cut.width, height: cut.height))
    }

    /// The centred rectangle of a `width`×`height` picture that has the given aspect; nil when it already has it.
    public static func cropRect(width: Int, height: Int, aspect: CGFloat) -> CGRect? {
        guard width > 0, height > 0, aspect > 0 else { return nil }
        let w = CGFloat(width), h = CGFloat(height)
        if abs(w / h - aspect) < 0.01 { return nil }
        if w / h > aspect {
            let cw = (h * aspect).rounded()
            return CGRect(x: ((w - cw) / 2).rounded(.down), y: 0, width: cw, height: h)
        }
        let ch = (w / aspect).rounded()
        return CGRect(x: 0, y: ((h - ch) / 2).rounded(.down), width: w, height: ch)
    }
}

extension FeedImageStore {
    /// Puts a decoded picture in the memory cache (snapshot tests draw a known picture without the network).
    func seed(_ image: NSImage, for url: URL, pixels: Int) {
        memory.setObject(image, forKey: Self.key(FeedIcons.https(url), pixels) as NSString, cost: 1)
    }
}
#endif
