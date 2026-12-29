// S7 tests (5 December 2026): URLSessionFeedFetcher streams responses with a 3 MB byte cap instead of buffering the
// whole body first. Offline only (no network).

import Foundation
import Testing
@testable import CounterphaseUI

@Suite struct FeedFetchLimitTests {
    final class CountingBytes: AsyncSequence, AsyncIteratorProtocol, @unchecked Sendable {
        typealias Element = UInt8
        let total: Int
        private(set) var pulled = 0
        init(total: Int) { self.total = total }
        func makeAsyncIterator() -> CountingBytes { self }
        func next() async throws -> UInt8? {
            guard pulled < total else { return nil }
            pulled += 1
            return 0x41
        }
    }

    @Test func readBoundedStopsImmediatelyAtLimitWithoutConsumingRemainder() async throws {
        // Within limit succeeds and returns exact bytes.
        let small = CountingBytes(total: 5)
        let data = try await URLSessionFeedFetcher.readBounded(small, limit: 5)
        #expect(data == Data(repeating: 0x41, count: 5) && small.pulled == 5)

        // Exceeding limit throws on byte limit+1 without reading the rest of the stream.
        let huge = CountingBytes(total: 10_000)
        await #expect(throws: FeedParseError.self) {
            _ = try await URLSessionFeedFetcher.readBounded(huge, limit: 64)
        }
        #expect(huge.pulled == 65, "stream must stop right after the cap instead of buffering the whole body")
    }

    final class MockOversizedProtocol: URLProtocol, @unchecked Sendable {
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

        override func startLoading() {
            guard let url = request.url else { return }
            let headers: [String: String] = url.path == "/declared-huge"
                ? ["Content-Length": "\(URLSessionFeedFetcher.maxBytes + 1024)"]
                : [:]
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            if url.path == "/stream-huge" {
                let chunk = Data(repeating: 0x20, count: 256 * 1024)
                for _ in 0..<14 { // 3.5 MB total
                    client?.urlProtocol(self, didLoad: chunk)
                }
            }
            client?.urlProtocolDidFinishLoading(self)
        }

        override func stopLoading() {}
    }

    @Test func fetcherRejectsDeclaredAndStreamedOversizedFeeds() async throws {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [MockOversizedProtocol.self]
        let fetcher = URLSessionFeedFetcher(configuration: cfg)

        await #expect(throws: FeedParseError.self) {
            _ = try await fetcher.fetch(URL(string: "https://example.test/declared-huge")!, etag: nil, lastModified: nil)
        }
        await #expect(throws: FeedParseError.self) {
            _ = try await fetcher.fetch(URL(string: "https://example.test/stream-huge")!, etag: nil, lastModified: nil)
        }
    }
}
