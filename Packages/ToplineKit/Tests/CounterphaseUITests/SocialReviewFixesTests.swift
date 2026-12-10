// Counterphase 0.1.2 review fixes (9 December 2026): Mastodon threads read with the token only when it may read
// statuses (and publicly once more when it is refused), one retry identity per reply draft (Mastodon idempotency key,
// Bluesky record key), public hosts only with a capped, redirect-pinned client, X avatars shrunk to 96 px under a byte
// cap, and Bluesky sessions kept through a passing refresh failure. Fakes only, invented names on example domains.

import Testing
import Foundation
import ImageIO
import UniformTypeIdentifiers
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct SocialReviewFixesTests {
    final class Keys: @unchecked Sendable {
        let lock = NSLock()
        var n = 0
        func next() -> String { lock.withLock { n += 1; return "key-\(n)" } }
    }

    func client(_ http: SignInHTTP, _ secrets: MemorySecrets, _ store: CounterphaseStore, keys: Keys = Keys()) -> SocialThreadClient {
        SocialThreadClient(http: http, secrets: secrets, store: store, now: { Date(timeIntervalSince1970: 1_796_724_000) },
                           newKey: { keys.next() })
    }

    func signInMastodon(_ store: CounterphaseStore, _ secrets: MemorySecrets, scopes: [String]?) throws {
        let me = MastodonConnection(user: "ada", instance: "social.example", accountID: "42", signedInAt: Date(), scopes: scopes)
        try MastodonConnection.save(me, to: store)
        try MastodonKeychain(secrets: secrets).save(token: "tok", for: me)
    }

    func mastodonThread(_ http: SignInHTTP) {
        http.answer("GET", "https://social.example/api/v1/statuses/100", .json(ThreadFixtures.mastodonStatus))
        http.answer("GET", "https://social.example/api/v1/statuses/100/context", .json(ThreadFixtures.mastodonContext))
    }

    // MARK: #1 Mastodon threads on the reader's own server

    @Test func legacySignInsReadTheirOwnServerPublicly() async throws {
        let http = SignInHTTP()
        mastodonThread(http)
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        try signInMastodon(store, secrets, scopes: nil)   // a 0.1.1 sign-in: read:accounts read:follows only
        let t = try await client(http, secrets, store).thread(.mastodon(instance: "social.example", id: "100"))
        #expect(t.replies.count == 3)
        #expect(http.requests.allSatisfy { $0.headers["Authorization"] == nil }, "no token without read:statuses")
    }

    @Test func aRefusedTokenFallsBackToAPublicReadOnce() async throws {
        final class Gate: ConnectionHTTP, @unchecked Sendable {
            let inner = SignInHTTP()
            func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
                let r = try await inner.get(url, headers: headers)
                return headers["Authorization"] != nil ? ConnectionHTTPResponse(status: 403, data: Data()) : r
            }
        }
        let gate = Gate()
        mastodonThread(gate.inner)
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        try signInMastodon(store, secrets, scopes: MastodonOAuth.scopes)
        let c = SocialThreadClient(http: gate, secrets: secrets, store: store)
        let t = try await c.thread(.mastodon(instance: "social.example", id: "100"))
        #expect(t.focus.id == "100")
        let auths = gate.inner.requests.map { $0.headers["Authorization"] }
        #expect(auths == ["Bearer tok", nil, nil], "one refused token read, then the public status and context")

        // A server that refuses the public read too still says so plainly.
        gate.inner.answer("GET", "https://social.example/api/v1/statuses/100", ConnectionHTTPResponse(status: 401, data: Data()))
        await #expect(throws: SocialThreadError.needsSignIn("social.example")) { try await c.thread(.mastodon(instance: "social.example", id: "100")) }
    }

    // MARK: #2 A retried reply posts once

    @Test func mastodonRetriesReuseTheDraftsIdempotencyKey() async throws {
        let http = SignInHTTP()
        mastodonThread(http)
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        try signInMastodon(store, secrets, scopes: MastodonOAuth.scopes(replying: true))
        let c = client(http, secrets, store)
        let t = try await c.thread(.mastodon(instance: "social.example", id: "100"))
        let key = c.newReplyKey()

        http.answer("POST", "https://social.example/api/v1/statuses", ConnectionHTTPResponse(status: 503, data: Data()))
        await #expect(throws: SocialThreadError.refused(host: "social.example", status: 503)) { try await c.reply("Thanks", to: t.focus, in: t, key: key) }
        http.answer("POST", "https://social.example/api/v1/statuses",
                    .json(ThreadFixtures.status("500", acct: "ada", name: "Ada", html: "<p>Thanks</p>", replyTo: "100")))
        _ = try await c.reply("Thanks", to: t.focus, in: t, key: key)
        let keys = http.requests("POST", path: "/api/v1/statuses").map { $0.headers["Idempotency-Key"] }
        #expect(keys == [key.idempotency, key.idempotency], "the same key on both Sends")

        // A new draft gets a new key.
        _ = try await c.reply("Another", to: t.focus, in: t, key: c.newReplyKey())
        #expect(http.requests("POST", path: "/api/v1/statuses").last?.headers["Idempotency-Key"] != key.idempotency)
    }

    @Test func blueskyRetriesReuseTheDraftsRecordKey() async throws {
        let http = SignInHTTP()
        http.answer("GET", BlueskyThreads.resolveHandleURL("bo.bsky.social").absoluteString, .json(#"{"did":"did:plc:bo"}"#))
        http.answer("GET", BlueskyThreads.threadURL(uri: "at://did:plc:bo/app.bsky.feed.post/p2").absoluteString, .json(ThreadFixtures.bskyThread))
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        let me = BlueskyConnection(handle: "ada.bsky.social", did: "did:plc:ada", pds: "pds.example.net", signedInAt: Date())
        try BlueskyConnection.save(me, to: store)
        try BlueskyKeychain(secrets: secrets).save(BlueskyTokens(access: "acc", refresh: "ref"), for: me)
        let c = client(http, secrets, store)
        let t = try await c.thread(.bluesky(actor: "bo.bsky.social", rkey: "p2"))
        let key = c.newReplyKey()
        #expect(BlueskyTID.isValid(key.rkey))

        let create = "https://pds.example.net/xrpc/com.atproto.repo.createRecord"
        http.answer("POST", create, ConnectionHTTPResponse(status: 502, data: Data()))
        await #expect(throws: SocialThreadError.refused(host: "pds.example.net", status: 502)) { try await c.reply("Agreed", to: t.focus, in: t, key: key) }
        // The first Send did land: the PDS refuses the same record key again, which counts as sent.
        http.answer("POST", create, ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"InvalidRequest","message":"Record already exists"}"#.utf8)))
        let mine = try await c.reply("Agreed", to: t.focus, in: t, key: key)
        let rkeys = http.requests("POST", path: "/xrpc/com.atproto.repo.createRecord").map { $0.jsonBody?["rkey"] as? String }
        #expect(rkeys == [key.rkey, key.rkey], "the same record key on both Sends")
        #expect(mine.id == "at://did:plc:ada/app.bsky.feed.post/\(key.rkey)")
    }

    @Test func tidsAreSortableAndWellFormed() {
        let a = BlueskyTID.make(Date(timeIntervalSince1970: 1_796_724_000), clockID: 7)
        let b = BlueskyTID.make(Date(timeIntervalSince1970: 1_796_724_001), clockID: 7)
        #expect(a.count == 13 && BlueskyTID.isValid(a) && BlueskyTID.isValid(b) && a < b)
        #expect(BlueskyTID.make(Date(timeIntervalSince1970: 1_796_724_000), clockID: 7) == a, "deterministic for a clock id")
        #expect(!BlueskyTID.isValid("zzzzzzzzzzzzz") && !BlueskyTID.isValid("abc"))
    }

    @Test func anUnclearFailureSaysTheReplyMayHaveGone() {
        #expect(SocialThreadSection.unsureCopy == "Your reply may not have been sent; try again.")
    }

    // MARK: #5 Bluesky refresh failures

    func blueskySession(_ http: SignInHTTP) throws -> (BlueskySignIn, BlueskyConnection, CounterphaseStore) {
        let store = try CounterphaseStore.inMemory()
        let c = BlueskyConnection(handle: "ada.bsky.social", did: "did:plc:ada", pds: "pds.example.net", signedInAt: Date())
        try BlueskyConnection.save(c, to: store)
        let auth = BlueskySignIn(http: http, keychain: BlueskyKeychain(secrets: MemorySecrets()), store: store)
        try auth.keychain.save(BlueskyTokens(access: "old", refresh: "r-old"), for: c)
        http.answer("POST", "https://pds.example.net/xrpc/x.old", ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"ExpiredToken"}"#.utf8)))
        return (auth, c, store)
    }

    func call(_ auth: BlueskySignIn, _ c: BlueskyConnection) async throws -> ConnectionHTTPResponse {
        try await auth.send(c) { ConnectionHTTPRequest(method: "POST", url: URL(string: "https://pds.example.net/xrpc/x.\($0)")!, headers: BlueskyAuth.bearer($0)) }
    }

    @Test func aBusyRefreshKeepsTheSession() async throws {
        let http = SignInHTTP()
        let (auth, c, store) = try blueskySession(http)
        for status in [503, 429, 500] {
            http.answer("POST", "https://pds.example.net/xrpc/com.atproto.server.refreshSession", ConnectionHTTPResponse(status: status, data: Data()))
            await #expect(throws: BlueskySignInError.refused(status: status)) { try await call(auth, c) }
            #expect(auth.keychain.tokens(c) == BlueskyTokens(access: "old", refresh: "r-old"), "tokens kept after \(status)")
            #expect(BlueskyConnection.load(from: store) == c, "still signed in after \(status)")
        }
    }

    @Test func anExpiredRefreshSignsOutEverywhere() async throws {
        let http = SignInHTTP()
        let (auth, c, store) = try blueskySession(http)
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.server.refreshSession",
                    ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"ExpiredToken","message":"Token has expired"}"#.utf8)))
        await #expect(throws: BlueskySignInError.signedOut("@ada.bsky.social")) { try await call(auth, c) }
        #expect(auth.keychain.tokens(c) == nil)
        #expect(BlueskyConnection.load(from: store) == nil, "no stale “Signed in as …”")
    }

    @Test func aBusyRefreshWhileReplyingIsNotASignOut() async throws {
        let http = SignInHTTP()
        http.answer("GET", BlueskyThreads.resolveHandleURL("bo.bsky.social").absoluteString, .json(#"{"did":"did:plc:bo"}"#))
        http.answer("GET", BlueskyThreads.threadURL(uri: "at://did:plc:bo/app.bsky.feed.post/p2").absoluteString, .json(ThreadFixtures.bskyThread))
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.repo.createRecord", ConnectionHTTPResponse(status: 400, data: Data(#"{"error":"ExpiredToken"}"#.utf8)))
        http.answer("POST", "https://pds.example.net/xrpc/com.atproto.server.refreshSession", ConnectionHTTPResponse(status: 503, data: Data()))
        let store = try CounterphaseStore.inMemory(), secrets = MemorySecrets()
        let me = BlueskyConnection(handle: "ada.bsky.social", did: "did:plc:ada", pds: "pds.example.net", signedInAt: Date())
        try BlueskyConnection.save(me, to: store)
        try BlueskyKeychain(secrets: secrets).save(BlueskyTokens(access: "acc", refresh: "ref"), for: me)
        let c = client(http, secrets, store)
        let t = try await c.thread(.bluesky(actor: "bo.bsky.social", rkey: "p2"))
        await #expect(throws: SocialThreadError.refused(host: "pds.example.net", status: 503)) { try await c.reply("Hi", to: t.focus, in: t) }
        #expect(c.access(.bluesky) == .ready("@ada.bsky.social"))
    }
}

// MARK: - #3 Untrusted hosts

@Suite struct UntrustedHostTests {
    @Test func onlyPublicHostsAreAccepted() {
        for good in ["social.example", "mastodon.social", "a-b.example.org", "xn--80ak6aa92e.xn--p1ai"] {
            #expect(MastodonAddress.validHost(good), "\(good)")
        }
        for bad in ["127.0.0.1", "10.0.0.5", "192.168.1.20", "169.254.169.254", "0x7f.1", "2130706433.1", "localhost", "my.localhost",
                    "mastodon.local", "nas.lan", "svc.internal", "router.home.arpa", "1.0.0.127.in-addr.arpa", "a..example", "example"] {
            #expect(!MastodonAddress.validHost(bad), "\(bad)")
        }
        #expect(MastodonAddress.parse("@ada@192.168.1.20") == nil && MastodonAddress.parse("https://mastodon.local/@ada") == nil)
        #expect(SocialPostRef.parse(URL(string: "https://127.0.0.1/@ada/1")) == nil)
        #expect(SocialPostRef.parse(URL(string: "https://[::1]/@ada/1")) == nil)
        #expect(SocialPostRef.parse(URL(string: "https://pi.local/@ada/1")) == nil)
        #expect(SocialPostRef.parse(URL(string: "https://social.example/@ada/1")) == .mastodon(instance: "social.example", id: "1"))
    }

    @Test func redirectsArePinned() {
        let from = URL(string: "https://social.example/api/v1/statuses/1")
        let same = URLSessionConnectionHTTP.Redirects.sameHost
        #expect(same.allows(from: from, to: URL(string: "https://social.example/api/v1/statuses/2")))
        #expect(same.allows(from: from, to: URL(string: "https://SOCIAL.example/x")))
        #expect(!same.allows(from: from, to: URL(string: "https://other.example/x")))
        #expect(!same.allows(from: from, to: URL(string: "https://192.168.1.1/admin")))
        #expect(!same.allows(from: from, to: URL(string: "http://social.example/x")), "no downgrade")
        #expect(!same.allows(from: from, to: URL(string: "file:///etc/hosts")))
        let open = URLSessionConnectionHTTP.Redirects.publicHosts
        #expect(open.allows(from: URL(string: "https://pca.example/abc"), to: URL(string: "https://podcasts.example/show")))
        #expect(!open.allows(from: from, to: URL(string: "https://localhost/x")) && !open.allows(from: from, to: URL(string: "https://10.1.1.1/x")))
        #expect(URLSessionConnectionHTTP.Redirects.any.allows(from: from, to: URL(string: "https://anything.example")))
        let untrusted = URLSessionConnectionHTTP.untrusted
        #expect(untrusted.maxBytes == 2 * 1024 * 1024 && untrusted.redirects == .sameHost)
        #expect(URLSessionConnectionHTTP().maxBytes == nil && URLSessionConnectionHTTP().redirects == .any)
    }

    @Test func bodiesAreCappedWhileRead() async throws {
        func stream(_ n: Int) -> AsyncStream<UInt8> {
            AsyncStream { c in for _ in 0..<n { c.yield(0x61) }; c.finish() }
        }
        #expect(try await URLSessionConnectionHTTP.collect(stream(1_000), max: 1_000).count == 1_000)
        await #expect(throws: ConnectionError.tooLarge) { try await URLSessionConnectionHTTP.collect(stream(1_001), max: 1_000) }
    }
}

// MARK: - #4 X avatars: shrunk, and memory capped by bytes

@Suite struct XAvatarDownsampleTests {
    static func png(_ side: Int) -> Data {
        let ctx = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        // Noise, so the PNG does not compress away and the sizes mean something.
        var seed: UInt32 = 1
        for y in 0..<side { for x in 0..<side {
            seed = seed &* 1_664_525 &+ 1_013_904_223
            ctx.setFillColor(red: CGFloat(seed & 0xFF) / 255, green: CGFloat((seed >> 8) & 0xFF) / 255, blue: CGFloat((seed >> 16) & 0xFF) / 255, alpha: 1)
            ctx.fill(CGRect(x: x, y: y, width: 1, height: 1))
        } }
        let out = NSMutableData()
        let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
        CGImageDestinationFinalize(dest)
        return out as Data
    }

    static func pixels(_ data: Data) -> (Int, Int)? {
        guard let s = CGImageSourceCreateWithData(data as CFData, nil),
              let p = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as? [CFString: Any],
              let w = (p[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue, let h = (p[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue else { return nil }
        return (w, h)
    }

    func dir() -> URL { FileManager.default.temporaryDirectory.appending(path: "x-avatars-\(UUID().uuidString)", directoryHint: .isDirectory) }

    @Test func largePicturesAreShrunkTo96Pixels() async throws {
        let big = Self.png(300)
        #expect(big.count <= XAvatarCache.maxBytes)
        let small = try #require(XAvatarCache.downsample(big))
        let (w, h) = try #require(Self.pixels(small))
        #expect(max(w, h) <= 96 && small.count < big.count)
        let tiny = Self.png(32)
        #expect(XAvatarCache.downsample(tiny) == tiny, "already small: kept as it came")
        #expect(XAvatarCache.downsample(Data("<html>".utf8)) == nil, "not an image")

        let folder = dir()
        let http = AvatarHTTP(ConnectionHTTPResponse(status: 200, data: big, headers: ["Content-Type": "image/png"]))
        let cache = XAvatarCache(directory: folder, http: http, enabled: { true })
        let kept = try #require(await cache.imageData(for: "sample_writer"))
        #expect(Self.pixels(kept).map { max($0.0, $0.1) } == 96)
        let disk = try Data(contentsOf: folder.appending(path: "sample_writer.img"))
        #expect(disk == kept, "the disk keeps the shrunk picture too")
    }

    @Test func memoryIsCappedByBytesOldestFirst() async throws {
        let picture = Self.png(64)
        let limit = picture.count * 3
        let http = AvatarHTTP(ConnectionHTTPResponse(status: 200, data: picture, headers: ["Content-Type": "image/png"]))
        let cache = XAvatarCache(directory: dir(), http: http, enabled: { true }, memoryByteLimit: limit)
        for name in ["one", "two", "three", "four", "five"] { _ = await cache.imageData(for: name) }
        let usage = await cache.memoryUsage
        #expect(usage.count == 3 && usage.bytes == picture.count * 3 && usage.bytes <= limit)
        // The oldest went from memory, not from disk: asked again, it comes back without a request.
        let before = http.count
        #expect(await cache.imageData(for: "one") == picture)
        #expect(http.count == before)
        #expect(await cache.memoryUsage.bytes <= limit)
        await cache.clear()
        let cleared = await cache.memoryUsage
        #expect(cleared.count == 0 && cleared.bytes == 0)
    }
}
