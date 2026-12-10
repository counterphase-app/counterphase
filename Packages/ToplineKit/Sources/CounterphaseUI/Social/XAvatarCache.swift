// X profile pictures (0.1.2, opt-in): Settings → Feeds & Podcasts → X (via Grok) → "Show profile pictures for X
// favourites", off by default. When on, an X post's avatar is fetched from unavatar.io (a public avatar service; X
// offers none without an API key) and kept on this Mac for 30 days. Nothing is requested while it is off, and turning
// it off deletes the pictures kept. The request carries only the @handle: no cookies, no cache outside this folder,
// only unavatar.io, an image of 512 KB at most, shrunk to 96 px before it is kept (memory holds 8 MB of pictures at
// most). Anything else (off, loading, not found, rate-limited) shows the
// coloured monogram as before.

import Foundation
import ImageIO
import UniformTypeIdentifiers

public enum XAvatarSettings {
    public static let key = "x.avatars.enabled"
    public static let title = "Show profile pictures for X favourites"
    public static let privacy = "Fetches public avatars from unavatar.io and caches them on this Mac for 30 days. Off by default."

    public static func isOn(_ defaults: UserDefaults = .standard) -> Bool { defaults.bool(forKey: key) }
}

public actor XAvatarCache {
    public static let host = "unavatar.io"
    public static let ttl: TimeInterval = 30 * 86_400
    public static let maxBytes = 512 * 1024
    /// Pictures kept in memory (the disk keeps up to `diskLimit`), and the bytes they may hold together.
    static let memoryLimit = 200
    public static let memoryByteLimit = 8 * 1024 * 1024
    /// The longest side a kept picture has (avatars show at 40 pt or less, so 96 px covers Retina).
    public static let maxPixels = 96
    static let diskLimit = 1_000
    /// A handle with no picture (404) is not asked again for a day; a refusal (429, 403, 5xx) pauses every request.
    static let missingRetry: TimeInterval = 86_400
    static let busyPause: TimeInterval = 6 * 3_600

    public static let shared = XAvatarCache(
        directory: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appending(path: "Counterphase/XAvatars", directoryHint: .isDirectory),
        http: XAvatarHTTP(), enabled: { XAvatarSettings.isOn() })

    let directory: URL
    let http: any ConnectionHTTP
    let enabled: @Sendable () -> Bool
    let now: @Sendable () -> Date

    let byteLimit: Int
    private var memory: [String: Data] = [:]
    private var memoryOrder: [String] = []
    private var memoryBytes = 0
    private var inFlight: [String: Task<Data?, Never>] = [:]
    private var missing: [String: Date] = [:]
    private var pausedUntil: Date?

    public init(directory: URL, http: any ConnectionHTTP, enabled: @escaping @Sendable () -> Bool,
                now: @escaping @Sendable () -> Date = { Date() }, memoryByteLimit: Int = XAvatarCache.memoryByteLimit) {
        self.directory = directory; self.http = http; self.enabled = enabled; self.now = now; self.byteLimit = memoryByteLimit
    }

    /// What memory holds now (tests).
    var memoryUsage: (count: Int, bytes: Int) { (memory.count, memoryBytes) }

    /// An X handle as unavatar.io takes it: 1–15 letters, digits or underscores, lowercased; nil for anything else.
    public static func normalise(_ handle: String) -> String? {
        var h = handle.trimmingCharacters(in: .whitespacesAndNewlines)
        if h.hasPrefix("@") { h.removeFirst() }
        guard (1...15).contains(h.count), h.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }) else { return nil }
        return h.lowercased()
    }

    /// `https://unavatar.io/x/<handle>?fallback=false` (no stand-in picture: a 404 when there is none).
    public static func url(for handle: String) -> URL? {
        guard let h = normalise(handle) else { return nil }
        return URL(string: "https://\(host)/x/\(h)?fallback=false")
    }

    /// The picture's bytes, from memory, the disk (younger than 30 days) or unavatar.io; nil while off, and for a
    /// handle with no usable picture.
    public func imageData(for handle: String) async -> Data? {
        guard enabled(), let h = Self.normalise(handle), let url = Self.url(for: h) else { return nil }
        if let d = memory[h] { return d }
        if let d = readDisk(h) { remember(h, d); return d }
        if let until = missing[h], until > now() { return nil }
        if let until = pausedUntil, until > now() { return nil }
        if let running = inFlight[h] { return await running.value }
        let task = Task { await self.fetch(h, url) }
        inFlight[h] = task
        let data = await task.value
        inFlight[h] = nil
        return data
    }

    /// Forgets every picture (turning the setting off).
    public func clear() {
        memory = [:]; memoryOrder = []; memoryBytes = 0; missing = [:]; pausedUntil = nil
        for t in inFlight.values { t.cancel() }
        inFlight = [:]
        try? FileManager.default.removeItem(at: directory)
    }

    // MARK: Network

    private func fetch(_ h: String, _ url: URL) async -> Data? {
        guard let r = try? await http.get(url, headers: ["Accept": "image/*"]) else { return nil }
        guard enabled() else { return nil }
        switch Self.check(r) {
        case .image(let original):
            guard let data = Self.downsample(original) else { missing[h] = now().addingTimeInterval(Self.missingRetry); return nil }
            remember(h, data)
            writeDisk(h, data)
            return data
        case .missing:
            missing[h] = now().addingTimeInterval(Self.missingRetry)
        case .refused(let retry):
            pausedUntil = now().addingTimeInterval(retry.map { min(max($0, 60), Self.busyPause) } ?? Self.busyPause)
        case .rejected:
            missing[h] = now().addingTimeInterval(Self.missingRetry)
        }
        return nil
    }

    enum Verdict: Equatable { case image(Data), missing, refused(TimeInterval?), rejected }

    /// A 200 with an image type and at most 512 KB is kept; anything else is not.
    static func check(_ r: ConnectionHTTPResponse) -> Verdict {
        switch r.status {
        case 200:
            let type = (r.header("content-type") ?? "").lowercased()
            guard type.hasPrefix("image/"), !type.hasPrefix("image/svg"), !r.data.isEmpty, r.data.count <= maxBytes else { return .rejected }
            return .image(r.data)
        case 404, 410: return .missing
        case 403, 429, 500...599: return .refused(r.retryAfter)
        default: return .rejected
        }
    }

    /// The picture at `maxPixels` on its longest side: kept as it came when it is already that small, otherwise
    /// redrawn by ImageIO as a PNG. Nil when it is not an image ImageIO can read.
    static func downsample(_ data: Data, maxPixels: Int = maxPixels) -> Data? {
        let noCache = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, noCache), CGImageSourceGetCount(source) > 0 else { return nil }
        if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
           let w = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue, let h = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
           w > 0, h > 0, max(w, h) <= maxPixels {
            return data
        }
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: maxPixels] as CFDictionary
        guard let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, thumb, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }

    // MARK: Memory and disk

    private func remember(_ h: String, _ data: Data) {
        if let old = memory.updateValue(data, forKey: h) {
            memoryBytes -= old.count
            memoryOrder.removeAll { $0 == h }
        }
        memoryOrder.append(h)
        memoryBytes += data.count
        // Oldest out first, until both the count and the bytes fit (the newest always stays).
        while memoryOrder.count > 1, memoryOrder.count > Self.memoryLimit || memoryBytes > byteLimit {
            if let gone = memory.removeValue(forKey: memoryOrder.removeFirst()) { memoryBytes -= gone.count }
        }
    }

    private func file(_ h: String) -> URL { directory.appending(path: h + ".img") }

    private func readDisk(_ h: String) -> Data? {
        let f = file(h)
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: f.path),
              let saved = attrs[.modificationDate] as? Date else { return nil }
        guard now().timeIntervalSince(saved) < Self.ttl else { try? FileManager.default.removeItem(at: f); return nil }
        guard let data = try? Data(contentsOf: f), !data.isEmpty, data.count <= Self.maxBytes else { return nil }
        return Self.downsample(data)   // pictures kept before 0.1.2's shrinking are shrunk as they are read
    }

    private func writeDisk(_ h: String, _ data: Data) {
        let fm = FileManager.default
        try? fm.createDirectory(at: directory, withIntermediateDirectories: true)
        let f = file(h)
        guard (try? data.write(to: f, options: .atomic)) != nil else { return }
        try? fm.setAttributes([.modificationDate: now()], ofItemAtPath: f.path)
        prune()
    }

    /// Keeps the folder to `diskLimit` pictures, oldest out first.
    private func prune() {
        let fm = FileManager.default
        guard let files = try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.contentModificationDateKey]),
              files.count > Self.diskLimit else { return }
        let dated = files.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
        for (f, _) in dated.sorted(by: { $0.1 < $1.1 }).prefix(files.count - Self.diskLimit) { try? fm.removeItem(at: f) }
    }
}

/// The live client for unavatar.io: an ephemeral session with no cookies or cache, redirects only within
/// unavatar.io, reading stops past 512 KB.
public struct XAvatarHTTP: ConnectionHTTP {
    let session: URLSession

    public init() {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 15
        c.httpMaximumConnectionsPerHost = 2
        c.httpAdditionalHeaders = ["User-Agent": ConnectionAgent.userAgent]
        session = URLSession(configuration: c, delegate: PinnedRedirects(), delegateQueue: nil)
    }

    public func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        guard PinnedRedirects.allowed(url) else { throw ConnectionError.unreadable("only unavatar.io") }
        var request = URLRequest(url: url)
        for (k, v) in headers { request.setValue(v, forHTTPHeaderField: k) }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw ConnectionError.unreadable("no answer") }
        if http.expectedContentLength > Int64(XAvatarCache.maxBytes) { throw ConnectionError.tooLarge }
        var data = Data()
        for try await byte in bytes {
            data.append(byte)
            if data.count > XAvatarCache.maxBytes { throw ConnectionError.tooLarge }
        }
        var fields: [String: String] = [:]
        for (k, v) in http.allHeaderFields { if let k = k as? String, let v = v as? String { fields[k] = v } }
        return ConnectionHTTPResponse(status: http.statusCode, data: data,
                                      retryAfter: http.value(forHTTPHeaderField: "Retry-After").flatMap(TimeInterval.init), headers: fields)
    }

    final class PinnedRedirects: NSObject, URLSessionTaskDelegate, Sendable {
        static func allowed(_ url: URL?) -> Bool {
            guard let url, url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else { return false }
            return host == XAvatarCache.host || host.hasSuffix("." + XAvatarCache.host)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest) async -> URLRequest? {
            Self.allowed(request.url) ? request : nil
        }
    }
}
