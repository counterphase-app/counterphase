// The feed picture store's other addresses (7 December 2026): a picture whose first address fails or says nothing is
// asked for at the next (the original behind a WordPress image CDN, then the given fallbacks), the first waits less
// when others are left, and a picture that could not be had is asked again on Try again. A fake network; no windows.

#if os(macOS)
import Testing
import Foundation
import AppKit
@testable import CounterphaseUI
import CounterphaseMail

private final class FakeNet: FeedNetFetching, @unchecked Sendable {
    private let lock = NSLock()
    private var _asked: [(URL, TimeInterval?)] = []
    let works: Set<String>
    let png: Data

    init(works: Set<String>) {
        self.works = works
        let ctx = CGContext(data: nil, width: 40, height: 30, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.7, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        png = FeedIcons.png(ctx.makeImage()!)!
    }

    var asked: [(URL, TimeInterval?)] { lock.withLock { _asked } }

    func get(_ url: URL, maxBytes: Int) async throws -> (data: Data, type: String?) {
        try await get(url, maxBytes: maxBytes, timeout: nil)
    }

    func get(_ url: URL, maxBytes: Int, timeout: TimeInterval?) async throws -> (data: Data, type: String?) {
        lock.withLock { _asked.append((url, timeout)) }
        guard works.contains(url.absoluteString) else { throw URLError(.timedOut) }
        return (png, "image/png")
    }
}

@MainActor @Suite struct FeedImageFallbackTests {
    let cdn = URL(string: "https://i0.wp.com/colours.example.com/wp-content/uploads/2026/12/rear.png?ssl=1&w=1380")!
    let origin = "https://colours.example.com/wp-content/uploads/2026/12/rear.png"

    @Test func aSlowImageCDNFallsBackToTheOriginalWithAShortFirstWait() async throws {
        let net = FakeNet(works: [origin])
        let store = FeedImageStore(net: net, folder: nil)
        let image = await store.load(cdn, pixels: 200)
        #expect(image != nil)
        #expect(net.asked.map(\.0.absoluteString) == [cdn.absoluteString, origin])
        #expect(net.asked.first?.1 == store.firstWait, "the CDN gets a short wait because another address is left")
        #expect(net.asked.last?.1 == nil, "the last address gets the session's full wait")
        #expect(store.cached(cdn, pixels: 200) != nil, "kept under the address the article named")
    }

    @Test func givenFallbacksAreTriedInOrderAndALoneAddressWaitsInFull() async throws {
        let a = URL(string: "https://cdn.example.org/a-1200.jpg")!, b = URL(string: "https://cdn.example.org/a.jpg")!
        let net = FakeNet(works: [b.absoluteString])
        let store = FeedImageStore(net: net, folder: nil)
        #expect(await store.load(a, fallbacks: [b], pixels: 200) != nil)
        #expect(net.asked.map(\.0) == [a, b])

        let lone = FakeNet(works: ["https://cdn.example.org/only.jpg"])
        _ = await FeedImageStore(net: lone, folder: nil).load(URL(string: "https://cdn.example.org/only.jpg")!, pixels: 200)
        #expect(lone.asked.count == 1 && lone.asked[0].1 == nil)
    }

    @Test func aPictureThatFailedIsShownAsFailedThenAskedAgainOnTryAgain() async throws {
        let url = URL(string: "https://cdn.example.org/gone.jpg")!
        let net = FakeNet(works: [])
        let store = FeedImageStore(net: net, folder: nil)
        #expect(await store.load(url, pixels: 200) == nil)
        #expect(store.hasFailed(url))
        #expect(await store.load(url, pixels: 200) == nil && net.asked.count == 1, "not asked again at once")
        store.forget(url)
        #expect(!store.hasFailed(url))
        _ = await store.load(url, pixels: 200)
        #expect(net.asked.count == 2, "Try again asks the network afresh")
        // And on its own after a while.
        var clock = Date()
        store.now = { clock }
        _ = await store.load(url, pixels: 200)
        clock = clock.addingTimeInterval(store.retryAfter + 1)
        #expect(!store.hasFailed(url))
    }

    @Test func thePlaceholderAlwaysSaysSomething() {
        #expect(ArticleImagePhase.loadingLine == "Loading picture…")
        #expect(ArticleImagePhase.failedLine(alt: "") == "Picture didn't load")
        #expect(ArticleImagePhase.failedLine(alt: " A pier ") == "Picture didn't load · A pier")
        #expect(FocusImageCell.blockedLine == "Images off" && FocusImageCell.showLine == "Show")
    }
}
#endif
