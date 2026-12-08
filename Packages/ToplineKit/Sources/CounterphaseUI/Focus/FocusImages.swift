// Remote images for focus reading and the mail reader, one mechanism for both. Inline and attached images (data: URIs)
// decode here; remote ones are fetched only when Settings → Mail → Remote images allows it for the mail (loaded
// automatically, or after Load / Always for this sender): over HTTPS, from an ephemeral session with no cookies, no
// referrer and no shared URL cache, at most 10 MB each, and only bytes that decode as a raster image (no SVG, no PDF).
// Focus decodes them off the main thread to about twice the column width; the mail reader's web view gets the checked
// bytes (40 megapixels at most) through its `counterphase-image:` scheme handler (MessageBodyView). Decoded images
// stay in memory for the session; fetched bytes stay in the app's Caches folder so a reread does not reach the sender
// again.

#if os(macOS)
import AppKit
import CryptoKit
import ImageIO
import UniformTypeIdentifiers
import CounterphaseMail

/// Fetches image bytes. Swappable so tests never touch the network.
protocol FocusImageFetching: Sendable {
    func data(for url: URL) async throws -> Data
}

enum FocusImageError: Error { case refused, tooLarge, notAnImage }

/// Where a remote picture may be fetched from, checked on the first request and again before every redirect (final
/// review, 3 December 2026, Astra #9): https on the default port, a public host name, no credentials, never this Mac,
/// a `.local` name or a private, loopback or link-local address. Anything it cannot read is refused.
enum RemoteImageDestination {
    static let maxRedirects = 5

    static func allows(_ url: URL?) -> Bool {
        guard let url, url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443,
              let raw = url.host(percentEncoded: false)?.lowercased(), !raw.isEmpty else { return false }
        let host = raw.hasPrefix("[") ? String(raw.dropFirst().dropLast()) : raw
        if host == "localhost" || !host.contains(".") && !host.contains(":") { return false }
        for suffix in [".local", ".localhost", ".internal", ".home.arpa", ".lan"] where host.hasSuffix(suffix) { return false }
        if let v4 = ipv4(host) { return publicV4(v4) }
        if host.contains(":") { return publicV6(host) }
        return true
    }

    static func ipv4(_ host: String) -> [UInt8]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        let bytes = parts.compactMap { UInt8($0) }
        return bytes.count == 4 ? bytes : nil
    }

    static func publicV4(_ b: [UInt8]) -> Bool {
        switch (b[0], b[1]) {
        case (0, _), (10, _), (127, _), (169, 254), (192, 168), (255, _): false
        case (172, 16...31), (100, 64...127): false
        case (224...239, _): false
        default: true
        }
    }

    static func publicV6(_ host: String) -> Bool {
        var addr = in6_addr()
        guard inet_pton(AF_INET6, host, &addr) == 1 else { return false }
        let b = withUnsafeBytes(of: addr) { Array($0) }
        if b.allSatisfy({ $0 == 0 }) || (b[0..<15].allSatisfy { $0 == 0 } && b[15] == 1) { return false }   // :: and ::1
        if b[0] & 0xFE == 0xFC { return false }                                   // fc00::/7
        if b[0] == 0xFE && b[1] & 0xC0 == 0x80 { return false }                   // fe80::/10
        if b[0] == 0xFF { return false }                                          // multicast
        if b[0..<10].allSatisfy({ $0 == 0 }) && b[10] == 0xFF && b[11] == 0xFF { return publicV4(Array(b[12..<16])) }  // ::ffff:a.b.c.d
        return true
    }
}

/// Checks every redirect before it is followed; one that fails the policy (or cannot be read) stops the fetch.
final class RemoteImageRedirects: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var counts: [Int: Int] = [:]

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        let n = lock.withLock { () -> Int in
            counts[task.taskIdentifier, default: 0] += 1
            return counts[task.taskIdentifier]!
        }
        guard n <= RemoteImageDestination.maxRedirects, RemoteImageDestination.allows(request.url) else {
            completionHandler(nil)              // not followed: the 3xx itself is the response, which the fetcher refuses
            return
        }
        var next = request
        next.httpShouldHandleCookies = false
        next.setValue(nil, forHTTPHeaderField: "Referer")
        next.setValue(nil, forHTTPHeaderField: "Cookie")
        completionHandler(next)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        lock.withLock { counts[task.taskIdentifier] = nil }
    }
}

/// URLSession, configured to leak as little as a fetch can.
struct URLSessionImageFetcher: FocusImageFetching {
    static let maxBytes = 10 * 1024 * 1024

    static let redirects = RemoteImageRedirects()

    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieAcceptPolicy = .never
        c.httpShouldSetCookies = false
        c.httpCookieStorage = nil
        c.urlCache = nil
        c.urlCredentialStorage = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 20
        c.timeoutIntervalForResource = 60
        c.httpMaximumConnectionsPerHost = 4
        c.httpAdditionalHeaders = ["Accept": "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1"]
        return URLSession(configuration: c, delegate: redirects, delegateQueue: nil)
    }()

    func data(for url: URL) async throws -> Data {
        guard RemoteImageDestination.allows(url) else { throw FocusImageError.refused }
        var request = URLRequest(url: url)
        request.httpShouldHandleCookies = false
        request.setValue(nil, forHTTPHeaderField: "Referer")
        let (bytes, response) = try await Self.session.bytes(for: request)
        // A response the policy cannot read (not HTTP, no final address) is refused, like one it reads and rejects.
        guard let http = response as? HTTPURLResponse else { throw FocusImageError.refused }
        guard (200..<300).contains(http.statusCode), RemoteImageDestination.allows(http.url) else { throw FocusImageError.refused }
        if let type = http.value(forHTTPHeaderField: "Content-Type")?.lowercased(), !type.hasPrefix("image/"),
           !type.hasPrefix("application/octet-stream") { throw FocusImageError.notAnImage }
        if response.expectedContentLength > Self.maxBytes { throw FocusImageError.tooLarge }
        var data = Data()
        data.reserveCapacity(max(0, min(Int(response.expectedContentLength), Self.maxBytes)))
        for try await byte in bytes {
            data.append(byte)
            if data.count > Self.maxBytes { throw FocusImageError.tooLarge }
        }
        return data
    }
}

/// A decoded bitmap handed from the decoding task to the main actor.
struct DecodedImage: @unchecked Sendable {
    let cgImage: CGImage
    /// One pixel to a point, as a browser shows an image with no declared size; the reader scales it to the column.
    var size: NSSize { NSSize(width: cgImage.width, height: cgImage.height) }
}

@MainActor
final class FocusImageStore {
    static let shared = FocusImageStore()

    /// Longest side decoded, in pixels: about twice the widest reading column.
    nonisolated static let maxPixels = 2 * 1100

    private let memory = NSCache<NSString, NSImage>()
    private var inflight: [String: Task<NSImage?, Never>] = [:]
    var fetcher: any FocusImageFetching
    let folder: URL?

    init(fetcher: any FocusImageFetching = URLSessionImageFetcher(), folder: URL? = FocusImageStore.defaultFolder) {
        self.fetcher = fetcher
        self.folder = folder
        memory.totalCostLimit = 160 * 1024 * 1024
    }

    nonisolated static var defaultFolder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("FocusImages", isDirectory: true)
    }

    /// Already decoded (or decodable without a fetch: a data: URI).
    func cached(_ image: ReaderImage) -> NSImage? {
        if let hit = memory.object(forKey: image.src as NSString) { return hit }
        guard !image.isRemote, let data = Self.inlineData(image.src), let decoded = Self.decode(data) else { return nil }
        return keep(decoded, for: image.src)
    }

    /// The image, fetching a remote one when allowed (the caller checks consent). Nil when it cannot be had.
    func load(_ image: ReaderImage) async -> NSImage? {
        if let hit = cached(image) { return hit }
        guard let url = image.url else { return nil }
        if let running = inflight[image.src] { return await running.value }
        let fetcher = fetcher, file = diskFile(for: image.src)
        let addresses = FeedImageStore.addresses(url, fallbacks: Array(image.urls.dropFirst()))
        let task = Task<NSImage?, Never> { [weak self] in
            let decoded = await Task.detached(priority: .userInitiated) { () -> DecodedImage? in
                if let file, let data = try? Data(contentsOf: file), let d = FocusImageStore.decode(data) { return d }
                // The picture's other addresses in turn (a CDN that fails, a srcset size that is gone; 7 December 2026).
                for address in addresses where !Task.isCancelled {
                    guard let data = try? await fetcher.data(for: address), let d = FocusImageStore.decode(data) else { continue }
                    if let file {
                        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                        try? data.write(to: file, options: .atomic)
                    }
                    return d
                }
                return nil
            }.value
            guard let self else { return nil }
            self.inflight[image.src] = nil
            return decoded.map { self.keep($0, for: image.src) }
        }
        inflight[image.src] = task
        return await task.value
    }

    /// A remote image's checked bytes and MIME type, for the mail reader's web view: from the disk cache or one fetch.
    /// Nil when it cannot be had or is not a raster image within the caps.
    func remoteData(_ url: URL) async -> (data: Data, mime: String)? {
        guard RemoteImageDestination.allows(url) else { return nil }
        let fetcher = fetcher, file = diskFile(for: url.absoluteString)
        return await Task.detached(priority: .userInitiated) { () -> (data: Data, mime: String)? in
            if let file, let data = try? Data(contentsOf: file), let mime = FocusImageStore.rasterType(data) { return (data, mime) }
            guard let data = try? await fetcher.data(for: url), let mime = FocusImageStore.rasterType(data) else { return nil }
            if let file {
                try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: file, options: .atomic)
            }
            return (data, mime)
        }.value
    }

    /// Largest picture handed to the web view, in pixels (a decompression-bomb guard; WebKit decodes it in full).
    nonisolated static let maxRemotePixels = 40_000_000

    /// The MIME type of a raster image ImageIO knows, within `maxRemotePixels`; nil for anything else (SVG, PDF, HTML).
    nonisolated static func rasterType(_ data: Data) -> String? {
        guard !data.isEmpty, let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source) as String?, !type.contains("pdf"), !type.contains("svg"),
              let utType = UTType(type), utType.conforms(to: .image), let mime = utType.preferredMIMEType,
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, let h = props[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0, w * h <= maxRemotePixels else { return nil }
        return mime
    }

    private func keep(_ d: DecodedImage, for key: String) -> NSImage {
        let image = NSImage(cgImage: d.cgImage, size: d.size)
        memory.setObject(image, forKey: key as NSString, cost: d.cgImage.bytesPerRow * d.cgImage.height)
        return image
    }

    private func diskFile(for src: String) -> URL? {
        guard let folder else { return nil }
        let digest = SHA256.hash(data: Data(src.utf8)).map { String(format: "%02x", $0) }.joined()
        return folder.appendingPathComponent(digest)
    }

    nonisolated static func inlineData(_ src: String) -> Data? {
        guard src.lowercased().hasPrefix("data:"), let comma = src.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(src[src.index(after: comma)...]), options: .ignoreUnknownCharacters)
    }

    /// Decodes at most `maxPixels` on the longest side, honouring EXIF orientation. Nil for anything that is not a
    /// raster image ImageIO knows (SVG and PDF are not decoded).
    nonisolated static func decode(_ data: Data) -> DecodedImage? {
        guard !data.isEmpty, let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let type = CGImageSourceGetType(source) as String?, !type.contains("pdf"), !type.contains("svg") else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return DecodedImage(cgImage: cg)
    }
}
#endif
