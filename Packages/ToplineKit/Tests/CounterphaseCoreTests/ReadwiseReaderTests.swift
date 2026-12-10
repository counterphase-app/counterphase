// Readwise Reader's pure parts: the requests (token only in the header), the list page and documents (odd fields,
// highlights skipped), the kind each category becomes, dates, and the URL key that finds a page already saved.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct ReadwiseRequestTests {
    @Test func verifyCarriesTheTokenInTheHeaderOnly() {
        let r = ReadwiseAPI.verify(token: "secret-token")
        #expect(r.url?.absoluteString == "https://readwise.io/api/v2/auth/")
        #expect(r.httpMethod == "GET")
        #expect(r.value(forHTTPHeaderField: "Authorization") == "Token secret-token")
        #expect(!(r.url?.absoluteString.contains("secret") ?? true))
    }

    @Test func listAsksForLaterWithCursorAndUpdatedAfter() throws {
        let r = ReadwiseAPI.list(token: "t", updatedAfter: "2026-12-01T10:00:00+01:00", cursor: "abc")
        let c = try #require(URLComponents(url: r.url!, resolvingAgainstBaseURL: false))
        #expect(c.path == "/api/v3/list/")
        let q = Dictionary(uniqueKeysWithValues: (c.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(q["location"] == "later")
        #expect(q["pageCursor"] == "abc")
        #expect(q["updatedAfter"] == "2026-12-01T10:00:00+01:00")
        #expect(c.percentEncodedQuery?.contains("%2B01:00") == true)
    }

    @Test func firstListLeavesOutCursorAndUpdatedAfter() {
        let r = ReadwiseAPI.list(token: "t", updatedAfter: nil, cursor: nil)
        #expect(r.url?.query == "location=later")
    }

    @Test func saveSendsURLTitleAndSavedUsing() throws {
        let r = ReadwiseAPI.save(token: "t", url: URL(string: "https://example.com/a")!, title: " A title ")
        #expect(r.httpMethod == "POST")
        #expect(r.url == ReadwiseAPI.saveURL)
        let body = try #require(r.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body == ["url": "https://example.com/a", "title": "A title", "saved_using": "Counterphase"])
        #expect(r.value(forHTTPHeaderField: "Content-Type") == "application/json")
    }

    @Test func moveIsAPatchToTheDocument() throws {
        let r = ReadwiseAPI.move(token: "t", id: "01abc", to: "archive")
        #expect(r.httpMethod == "PATCH")
        #expect(r.url?.absoluteString == "https://readwise.io/api/v3/update/01abc/")
        let body = try #require(r.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body == ["location": "archive"])
    }
}

@Suite struct ReadwiseDocumentTests {
    static let page = #"""
    {"count": 3, "nextPageCursor": "next-1", "results": [
      {"id": "d1", "url": "https://read.readwise.io/read/d1", "source_url": "https://example.com/post?utm_source=x",
       "title": "A post", "author": "Ada Fernwood", "site_name": "Example", "category": "article", "location": "later",
       "summary": "What it says.", "published_date": 1733011200000, "saved_at": "2026-12-01T09:30:00.123Z",
       "updated_at": "2026-12-02T09:30:00Z", "reading_progress": 0.4, "notes": "Read this", "word_count": 920,
       "image_url": "https://example.com/i.jpg", "parent_id": null},
      {"id": "h1", "category": "highlight", "parent_id": "d1", "title": "quoted"},
      {"id": 42, "url": "https://youtube.com/watch?v=x", "category": "video", "published_date": "2026-11-30"},
      {"title": "no id"}
    ]}
    """#

    @Test func pageDecodesAndSkipsWhatItCannotRead() throws {
        let page = try #require(ReadwisePage.parse(Data(Self.page.utf8)))
        #expect(page.nextPageCursor == "next-1")
        #expect(page.results.map(\.id) == ["d1", "h1", "42"])
        let d = page.results[0]
        #expect(d.pageURL?.absoluteString == "https://example.com/post?utm_source=x")
        #expect(d.kind == .article)
        #expect(d.minutes == 4)
        #expect(d.isTopLevel)
        #expect(!page.results[1].isTopLevel)
        #expect(page.results[2].kind == .video)
        #expect(d.published == Date(timeIntervalSince1970: 1_733_011_200))
        #expect(d.saved != nil)
        #expect(page.results[2].published != nil)
    }

    @Test func emptyCursorMeansTheLastPage() throws {
        let page = try #require(ReadwisePage.parse(Data(#"{"results": [], "nextPageCursor": ""}"#.utf8)))
        #expect(page.nextPageCursor == nil)
        #expect(ReadwisePage.parse(Data("not json".utf8)) == nil)
    }

    @Test func categoriesMapToKinds() {
        func kind(_ c: String) -> SavedKind { ReadwiseDocument(id: "x", category: c).kind }
        #expect(kind("email") == .newsletter)
        #expect(kind("tweet") == .post)
        #expect(kind("pdf") == .article)
        #expect(kind("rss") == .article)
        #expect(!ReadwiseDocument(id: "n", category: "note").isTopLevel)
    }

    @Test func savedAnswerReadsStringOrNumberIDs() {
        #expect(ReadwiseSaved.parse(Data(#"{"id": "abc", "url": "https://read.readwise.io/read/abc"}"#.utf8))?.id == "abc")
        #expect(ReadwiseSaved.parse(Data(#"{"id": 7}"#.utf8))?.id == "7")
        #expect(ReadwiseSaved.parse(Data("{}".utf8)) == nil)
    }
}

@Suite struct ReadwiseURLKeyTests {
    @Test func samePageReadsTheSame() {
        let a = ReadwiseURLKey.key("https://www.Example.com/post/?utm_source=rss&utm_medium=x#top")
        let b = ReadwiseURLKey.key("http://example.com/post")
        #expect(a != nil)
        #expect(a == b)
    }

    @Test func meaningfulQueryStays() {
        #expect(ReadwiseURLKey.key("https://example.com/watch?v=1") != ReadwiseURLKey.key("https://example.com/watch?v=2"))
        #expect(ReadwiseURLKey.key("https://example.com/p?b=2&a=1") == ReadwiseURLKey.key("https://example.com/p?a=1&b=2"))
    }

    @Test func onlyWebAddresses() {
        #expect(ReadwiseURLKey.key("mailto:someone@example.test") == nil)
        #expect(ReadwiseURLKey.key(nil as String?) == nil)
    }
}

@Suite struct ReadwiseStateTests {
    let now = Date(timeIntervalSince1970: 1_765_000_000)

    @Test func dueAfterHalfAnHourOrWithACursor() {
        #expect(ReadwiseSyncState().isDue(now: now))
        #expect(!ReadwiseSyncState(lastSync: now.addingTimeInterval(-60)).isDue(now: now))
        #expect(ReadwiseSyncState(lastSync: now.addingTimeInterval(-31 * 60)).isDue(now: now))
        #expect(ReadwiseSyncState(lastSync: now.addingTimeInterval(-60), resumeCursor: "c").isDue(now: now))
        #expect(!ReadwiseSyncState(waitUntil: now.addingTimeInterval(30)).isDue(now: now))
    }

    @Test func statusLine() {
        #expect(ReadwiseCopy.status(ReadwiseSyncState(), now: now) == "Not synced yet")
        #expect(ReadwiseCopy.status(ReadwiseSyncState(lastSync: now.addingTimeInterval(-300), lastAdded: 3), now: now) == "Synced 5 min ago · 3 new")
        #expect(ReadwiseCopy.status(ReadwiseSyncState(lastError: "Readwise answered 500"), now: now) == "Readwise answered 500")
    }

    @Test func backoffDoublesAndRetryAfterIsClamped() {
        #expect(ReadwiseSyncState.backoff(failures: 0) == 0)
        #expect(ReadwiseSyncState.backoff(failures: 1) == 300)
        #expect(ReadwiseSyncState.backoff(failures: 3) == 1200)
        #expect(ReadwiseSyncState.backoff(failures: 1000) == 6 * 3600)
        #expect(ReadwiseSyncState.wait(retryAfter: 90, failures: 1) == 90)
        #expect(ReadwiseSyncState.wait(retryAfter: 10 * 86400, failures: 1) == 6 * 3600)
        #expect(ReadwiseSyncState.wait(retryAfter: nil, failures: 1) == 300)

        var s = ReadwiseSyncState()
        s.failed("Readwise answered 500", now: now)
        s.failed("Readwise answered 500", now: now)
        #expect(s.failures == 2 && s.waitUntil == now.addingTimeInterval(600) && !s.isDue(now: now.addingTimeInterval(599)))
        s.succeeded()
        #expect(s.failures == 0 && s.waitUntil == nil && s.lastError == nil)
    }

    @Test func refusedTokenPausesUntilAGoodSync() {
        var s = ReadwiseSyncState()
        s.failed("Readwise did not accept the token", unauthorised: true, now: now)
        #expect(s.tokenRefused && !s.isDue(now: now.addingTimeInterval(365 * 86400)))
        #expect(ReadwiseCopy.status(s, now: now) == "Token refused — reconnect in Settings")
        s.succeeded()
        #expect(s.isDue(now: now))
    }

    @Test func stateSavedBeforeTheBackoffStillReads() throws {
        let old = #"{"lastAdded":2,"updatedAfter":"2026-12-01T09:00:00Z"}"#
        let s = try JSONDecoder().decode(ReadwiseSyncState.self, from: Data(old.utf8))
        #expect(s.lastAdded == 2 && s.failures == 0 && !s.tokenRefused && s.updatedAfter == "2026-12-01T09:00:00Z")
        let back = try JSONDecoder().decode(ReadwiseSyncState.self, from: JSONEncoder().encode(ReadwiseSyncState(failures: 3, tokenRefused: true)))
        #expect(back.failures == 3 && back.tokenRefused)
    }

    @Test func datesRoundTrip() {
        let s = ReadwiseDates.string(now)
        #expect(ReadwiseDates.parse(s) == now)
        #expect(ReadwiseDates.parse("2026-12-01") != nil)
        #expect(ReadwiseDates.parse("") == nil)
    }
}
