// Opt-in X profile pictures (0.1.2): the cache in a temporary folder, a fake unavatar.io and a settable clock. Nothing
// reaches the network; no real handle is used.

import Testing
import Foundation
@testable import CounterphaseUI

/// Answers every request with one scripted response; counts them.
final class AvatarHTTP: ConnectionHTTP, @unchecked Sendable {
    let lock = NSLock()
    var response: ConnectionHTTPResponse
    private(set) var asked: [URL] = []
    init(_ r: ConnectionHTTPResponse) { response = r }
    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        lock.withLock { asked.append(url); return response }
    }
    var count: Int { lock.withLock { asked.count } }
}

final class AvatarClock: @unchecked Sendable {
    let lock = NSLock()
    private var t = Date(timeIntervalSince1970: 1_796_400_000)
    var now: Date { lock.withLock { t } }
    func advance(days: Double) { lock.withLock { t = t.addingTimeInterval(days * 86_400) } }
}

final class AvatarSwitch: @unchecked Sendable {
    let lock = NSLock()
    private var v: Bool
    init(_ v: Bool) { self.v = v }
    var on: Bool { get { lock.withLock { v } } set { lock.withLock { v = newValue } } }
}

@Suite struct XAvatarCacheTests {
    /// A real 32 px PNG: kept pictures must decode (they are shrunk to 96 px first; this one is already small).
    static let png = XAvatarDownsampleTests.png(32)
    static func image(_ data: Data = png, type: String = "image/png") -> ConnectionHTTPResponse {
        ConnectionHTTPResponse(status: 200, data: data, headers: ["Content-Type": type])
    }

    func dir() -> URL {
        FileManager.default.temporaryDirectory.appending(path: "x-avatars-\(UUID().uuidString)", directoryHint: .isDirectory)
    }

    func cache(_ http: AvatarHTTP, dir: URL, on: AvatarSwitch = AvatarSwitch(true), clock: AvatarClock = AvatarClock()) -> XAvatarCache {
        XAvatarCache(directory: dir, http: http, enabled: { on.on }, now: { clock.now })
    }

    @Test func offMeansNoRequestAtAll() async {
        let http = AvatarHTTP(Self.image())
        let c = cache(http, dir: dir(), on: AvatarSwitch(false))
        #expect(await c.imageData(for: "@sample_writer") == nil)
        #expect(await c.imageData(for: "another") == nil)
        #expect(http.count == 0)
    }

    @Test func aMissIsFetchedOnceThenServedFromMemoryAndDisk() async {
        let folder = dir()
        let http = AvatarHTTP(Self.image())
        let c = cache(http, dir: folder)
        #expect(await c.imageData(for: "@Sample_Writer") == Self.png)
        #expect(http.asked == [URL(string: "https://unavatar.io/x/sample_writer?fallback=false")!])
        #expect(await c.imageData(for: "sample_writer") == Self.png)
        #expect(http.count == 1, "memory hit")
        // A fresh cache on the same folder (the next launch) reads the disk.
        let next = cache(http, dir: folder)
        #expect(await next.imageData(for: "sample_writer") == Self.png)
        #expect(http.count == 1, "disk hit")
    }

    @Test func picturesExpireAfterThirtyDays() async {
        let folder = dir(), clock = AvatarClock()
        let http = AvatarHTTP(Self.image())
        _ = await cache(http, dir: folder, clock: clock).imageData(for: "sample_writer")
        clock.advance(days: 29)
        _ = await cache(http, dir: folder, clock: clock).imageData(for: "sample_writer")
        #expect(http.count == 1, "29 days: still fresh")
        clock.advance(days: 2)
        _ = await cache(http, dir: folder, clock: clock).imageData(for: "sample_writer")
        #expect(http.count == 2, "31 days: fetched again")
    }

    @Test func invalidAndOversizedAnswersAreRejected() async {
        let folder = dir()
        for bad in [Self.image(type: "text/html"), Self.image(type: "image/svg+xml"), Self.image(Data(), type: "image/png"),
                    Self.image(Data(count: XAvatarCache.maxBytes + 1)), ConnectionHTTPResponse(status: 200, data: Self.png)] {
            let http = AvatarHTTP(bad)
            #expect(await cache(http, dir: folder).imageData(for: "sample_writer") == nil)
            #expect(http.count == 1)
        }
        #expect(!FileManager.default.fileExists(atPath: folder.appending(path: "sample_writer.img").path), "nothing kept")
        #expect(XAvatarCache.check(Self.image(Data(count: XAvatarCache.maxBytes)) ) != .rejected, "512 KB exactly is fine")
    }

    @Test func notFoundAndRateLimitsBackOff() async {
        let http = AvatarHTTP(ConnectionHTTPResponse(status: 404, data: Data()))
        let clock = AvatarClock()
        let c = cache(http, dir: dir(), clock: clock)
        #expect(await c.imageData(for: "nobody_here") == nil)
        #expect(await c.imageData(for: "nobody_here") == nil)
        #expect(http.count == 1, "a missing picture is not asked again for a day")

        http.response = ConnectionHTTPResponse(status: 429, data: Data(), retryAfter: 600)
        #expect(await c.imageData(for: "someone_else") == nil)
        http.response = Self.image()
        #expect(await c.imageData(for: "third_person") == nil)
        #expect(http.count == 2, "paused after a 429")
        clock.advance(days: 1.0 / 24)
        #expect(await c.imageData(for: "third_person") == Self.png)
    }

    @Test func turningOffClearsWhatWasKept() async {
        let folder = dir(), on = AvatarSwitch(true)
        let http = AvatarHTTP(Self.image())
        let c = cache(http, dir: folder, on: on)
        _ = await c.imageData(for: "sample_writer")
        #expect(FileManager.default.fileExists(atPath: folder.path))
        on.on = false
        await c.clear()
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(await c.imageData(for: "sample_writer") == nil)
        #expect(http.count == 1)
    }

    @Test func onlyRealHandlesAreAsked() {
        #expect(XAvatarCache.normalise("@Sample_1") == "sample_1")
        #expect(XAvatarCache.normalise("a/b") == nil && XAvatarCache.normalise("") == nil)
        #expect(XAvatarCache.normalise("sixteen_chars_xx") == nil)
        #expect(XAvatarCache.normalise("héllo") == nil)
        #expect(XAvatarCache.url(for: "../etc") == nil)
        #expect(XAvatarHTTP.PinnedRedirects.allowed(URL(string: "https://unavatar.io/x/a")))
        #expect(!XAvatarHTTP.PinnedRedirects.allowed(URL(string: "https://pbs.example.org/a.jpg")))
        #expect(!XAvatarHTTP.PinnedRedirects.allowed(URL(string: "http://unavatar.io/x/a")))
        #expect(!XAvatarHTTP.PinnedRedirects.allowed(URL(string: "https://evilunavatar.io/x/a")))
    }

    @Test func settingIsOffByDefaultAndDisclosed() {
        let defaults = UserDefaults(suiteName: "x-avatar-\(UUID().uuidString)")!
        #expect(!XAvatarSettings.isOn(defaults))
        #expect(XAvatarSettings.title == "Show profile pictures for X favourites")
        let line = NetworkDestinations.all.first { $0.hosts == "unavatar.io" }
        #expect(line?.optIn == true && line?.status == .unofficial)
    }
}
