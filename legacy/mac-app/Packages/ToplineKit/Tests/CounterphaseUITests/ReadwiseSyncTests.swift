// Readwise Reader ⇄ Reading list on fakes: Test & Connect (204, refused token), the paginated incremental pull with
// its page cap and cursor, deduplication by Reader id and by address, a save pushed to Reader and linked, Done
// archiving there, Disconnect clearing the Keychain, and Retry-After. Nothing reaches readwise.io or the Keychain.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

/// Answers each request from a handler and records what was asked.
final class FakeReadwise: HTTPTransport, @unchecked Sendable {
    struct Answer { var status: Int; var body: String = ""; var headers: [String: String] = [:] }
    private let lock = NSLock()
    private var log: [URLRequest] = []
    private let handler: @Sendable (URLRequest) -> Answer

    init(_ handler: @escaping @Sendable (URLRequest) -> Answer) { self.handler = handler }

    var requests: [URLRequest] { lock.withLock { log } }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        lock.withLock { log.append(request) }
        let a = handler(request)
        let r = HTTPURLResponse(url: request.url!, statusCode: a.status, httpVersion: nil, headerFields: a.headers)!
        return (Data(a.body.utf8), r)
    }
}

private func doc(_ id: String, url: String, title: String = "Title", category: String = "article", summary: String = "") -> String {
    #"{"id":"\#(id)","source_url":"\#(url)","title":"\#(title)","category":"\#(category)","site_name":"Example","summary":"\#(summary)","saved_at":"2026-12-01T09:00:00Z"}"#
}

private func page(_ docs: [String], next: String? = nil) -> String {
    #"{"count":\#(docs.count),"nextPageCursor":\#(next.map { "\"\($0)\"" } ?? "null"),"results":[\#(docs.joined(separator: ","))]}"#
}

private func query(_ r: URLRequest) -> [String: String] {
    let items = URLComponents(url: r.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
    return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
}

private let now = Date(timeIntervalSince1970: 1_765_270_000)   // 9 December 2026

@MainActor
private func makeSync(_ http: FakeReadwise, token: String? = "tok", enabled: Bool = true) throws -> (ReadwiseSync, CounterphaseStore, MemorySecrets) {
    let store = try CounterphaseStore.inMemory()
    let secrets = MemorySecrets(token.map { [ReadwiseAPI.keychainAccount: $0] } ?? [:])
    if enabled { try store.setSetting(ReadwiseSettings.key, json: ReadwiseSettings(enabled: true)) }
    return (ReadwiseSync(store: store, secrets: secrets, http: http, now: { now }), store, secrets)
}

@Suite @MainActor struct ReadwiseConnectTests {
    @Test func connectChecksTheTokenKeepsItAndPulls() async throws {
        let http = FakeReadwise { r in
            if r.url?.path == "/api/v2/auth/" { return .init(status: 204) }
            return .init(status: 200, body: page([doc("d1", url: "https://example.com/a")]))
        }
        let (sync, store, secrets) = try makeSync(http, token: nil, enabled: false)
        #expect(!sync.connected)
        sync.tokenDraft = "  fresh-token \n"
        await sync.connect()
        #expect(secrets.all[ReadwiseAPI.keychainAccount] == "fresh-token")
        #expect(sync.tokenDraft.isEmpty)
        #expect(sync.connected && sync.settings.enabled && sync.isActive)
        #expect(http.requests.first?.value(forHTTPHeaderField: "Authorization") == "Token fresh-token")
        #expect(try store.savedItems().map(\.title) == ["Title"])
        #expect(sync.state.lastSync == now)
    }

    @Test func refusedTokenIsNeverKept() async throws {
        let http = FakeReadwise { _ in .init(status: 401) }
        let (sync, _, secrets) = try makeSync(http, token: nil, enabled: false)
        sync.tokenDraft = "wrong"
        await sync.connect()
        #expect(secrets.all.isEmpty)
        #expect(!sync.connected)
        #expect(sync.notice?.contains("did not work") == true)
        #expect(http.requests.count == 1)
    }

    @Test func disconnectRemovesTheTokenAndKeepsItems() async throws {
        let http = FakeReadwise { _ in .init(status: 200, body: page([doc("d1", url: "https://example.com/a")])) }
        let (sync, store, secrets) = try makeSync(http)
        await sync.syncNow()
        #expect(try store.savedItems().count == 1)
        sync.disconnect()
        #expect(secrets.all[ReadwiseAPI.keychainAccount] == nil)
        #expect(!sync.connected && !sync.settings.enabled)
        #expect(sync.state == ReadwiseSyncState())
        #expect(try store.savedItems().count == 1)
        let before = http.requests.count
        await sync.syncNow()
        #expect(http.requests.count == before)
    }
}

@Suite @MainActor struct ReadwisePullTests {
    @Test func pagesThroughAndRemembersWhereItStarted() async throws {
        let http = FakeReadwise { r in
            switch query(r)["pageCursor"] {
            case nil: .init(status: 200, body: page([doc("d1", url: "https://example.com/1")], next: "c2"))
            case "c2": .init(status: 200, body: page([doc("d2", url: "https://example.com/2"), #"{"id":"h","category":"highlight","parent_id":"d2"}"#]))
            default: .init(status: 500)
            }
        }
        let (sync, store, _) = try makeSync(http)
        await sync.syncNow()
        #expect(http.requests.count == 2)
        #expect(Set(try store.savedItems().compactMap(\.readwiseID)) == ["d1", "d2"])
        #expect(sync.state.updatedAfter == ReadwiseDates.string(now))
        #expect(sync.state.resumeCursor == nil)
        #expect(sync.state.lastAdded == 2)
        #expect(sync.notice == "2 new from Readwise")

        // The next pass asks only for what changed since.
        await sync.syncNow()
        #expect(query(http.requests[2])["updatedAfter"] == ReadwiseDates.string(now))
        #expect(try store.savedItems().count == 2)
    }

    @Test func stopsAtThePageCapAndCarriesOn() async throws {
        let http = FakeReadwise { r in
            let n = Int(query(r)["pageCursor"] ?? "0") ?? 0
            return .init(status: 200, body: page([doc("d\(n)", url: "https://example.com/\(n)")], next: n < 7 ? "\(n + 1)" : nil))
        }
        let store = try CounterphaseStore.inMemory()
        let client = ReadwiseClient(http: http, token: "t")
        var state = ReadwiseSyncState(updatedAfter: "2026-12-01T00:00:00Z")
        let first = try await ReadwisePull(store: store, client: client, maxPages: 5).run(state: &state, now: now)
        #expect(first.pages == 5 && !first.complete)
        #expect(state.resumeCursor == "5")
        #expect(state.updatedAfter == "2026-12-01T00:00:00Z")
        let started = state.passStarted
        let later = now.addingTimeInterval(600)
        let second = try await ReadwisePull(store: store, client: client, maxPages: 5).run(state: &state, now: later)
        #expect(second.pages == 3 && second.complete)
        #expect(state.updatedAfter == started)
        #expect(state.resumeCursor == nil && state.passStarted == nil)
        #expect(try store.savedItems().count == 8)
    }

    @Test func reSyncNeverDuplicatesAndKeepsDoneItemsDone() async throws {
        let http = FakeReadwise { _ in .init(status: 200, body: page([doc("d1", url: "https://example.com/a", title: "New title", summary: "Gist")])) }
        let (sync, store, _) = try makeSync(http)
        await sync.syncNow()
        let row = try #require(try store.savedItems().first)
        #expect(row.ref == "readwise:d1")
        #expect(row.gist == "Gist")
        #expect(row.source == "Example")
        try store.setSavedStatus([row.id], to: .done, now: now)
        await sync.syncNow()
        let rows = try store.savedItems()
        #expect(rows.count == 1)
        #expect(rows.first?.status == .done)
    }

    @Test func linksAPageAlreadySavedHereByAddress() async throws {
        let http = FakeReadwise { _ in .init(status: 200, body: page([doc("d9", url: "https://www.example.com/story/?utm_source=rss")])) }
        let (sync, store, _) = try makeSync(http)
        let saved = try store.saveForLater(SavedItem(ref: "feed:1:2", kind: .article, title: "Story",
                                                     url: URL(string: "https://example.com/story"), saved: now), now: now).item
        await sync.syncNow()
        let rows = try store.savedItems()
        #expect(rows.count == 1)
        #expect(rows.first?.id == saved.id)
        #expect(rows.first?.readwiseID == "d9")
        #expect(rows.first?.title == "Story")
    }

    @Test func retryAfterHoldsAutomaticSyncs() async throws {
        let http = FakeReadwise { _ in .init(status: 429, headers: ["Retry-After": "120"]) }
        let (sync, _, _) = try makeSync(http)
        await sync.syncNow()
        #expect(sync.state.waitUntil == now.addingTimeInterval(120))
        #expect(sync.state.lastError == ReadwiseError.rateLimited(retryAfter: 120).message)
        await sync.syncIfDue()
        #expect(http.requests.count == 1)
    }

    @Test func retryAfterIsClampedToSixHours() async throws {
        let http = FakeReadwise { _ in .init(status: 429, headers: ["Retry-After": "604800"]) }
        let (sync, _, _) = try makeSync(http)
        await sync.syncNow()
        #expect(sync.state.waitUntil == now.addingTimeInterval(ReadwiseSyncState.maxWait))
        #expect(ReadwiseSyncState.maxWait == 6 * 3600)
    }

    @Test func refusedTokenPausesAutomaticPullsUntilReconnect() async throws {
        let refuse = Flag()
        refuse.set(true)
        let http = FakeReadwise { r in
            if refuse.value { return .init(status: 401) }
            if r.url?.path == "/api/v2/auth/" { return .init(status: 204) }
            return .init(status: 200, body: page([doc("d1", url: "https://example.com/a")]))
        }
        let (sync, store, _) = try makeSync(http)
        await sync.syncNow()
        #expect(sync.state.tokenRefused)
        #expect(sync.statusLine == "Token refused — reconnect in Settings")
        #expect(sync.notice == ReadwiseCopy.tokenRefused)
        // However long it has been, no automatic pull runs.
        await sync.syncIfDue()
        #expect(http.requests.count == 1)
        #expect(!sync.state.isDue(now: now.addingTimeInterval(30 * 86400)))
        // Reconnecting with a working token clears it and pulls.
        refuse.set(false)
        sync.tokenDraft = "new-token"
        await sync.connect()
        #expect(!sync.state.tokenRefused && sync.state.lastError == nil)
        #expect(try store.savedItems().count == 1)
    }

    @Test func otherFailuresBackOffExponentially() async throws {
        let http = FakeReadwise { _ in .init(status: 503) }
        let (sync, _, _) = try makeSync(http)
        await sync.syncNow()
        #expect(sync.state.failures == 1 && sync.state.waitUntil == now.addingTimeInterval(5 * 60))
        await sync.syncIfDue()
        #expect(http.requests.count == 1, "held by the backoff")
        await sync.syncNow()
        #expect(sync.state.failures == 2 && sync.state.waitUntil == now.addingTimeInterval(10 * 60))
        await sync.syncNow()
        #expect(sync.state.waitUntil == now.addingTimeInterval(20 * 60))
        #expect(ReadwiseSyncState.backoff(failures: 30) == ReadwiseSyncState.maxWait)
        #expect(!sync.state.tokenRefused)
    }

    @Test func offOrWithoutATokenNothingIsAsked() async throws {
        let http = FakeReadwise { _ in .init(status: 200, body: page([])) }
        let (off, _, _) = try makeSync(http, enabled: false)
        await off.syncNow()
        let (noToken, _, _) = try makeSync(http, token: nil)
        await noToken.syncNow()
        #expect(http.requests.isEmpty)
    }
}

final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var v = false
    func set(_ on: Bool) { lock.withLock { v = on } }
    var value: Bool { lock.withLock { v } }
}

@Suite struct ReadwiseBatchMergeTests {
    func item(_ rid: String, url: String, title: String = "T", gist: String = "") -> SavedItem {
        SavedItem(ref: ReadwiseCopy.ref(rid), kind: .article, title: title, url: URL(string: url), saved: now, gist: gist, readwiseID: rid)
    }

    @Test func aPageMergesInOneGoWithTheSameOutcomesAsOneByOne() throws {
        let store = try CounterphaseStore.inMemory()
        let mine = try store.saveForLater(SavedItem(ref: "feed:1:2", kind: .article, title: "Mine",
                                                    url: URL(string: "https://example.com/story"), saved: now), now: now).item
        try store.mergeReadwise(item("old", url: "https://example.com/old", title: "Old"), now: now)
        let merges = try store.mergeReadwise([
            item("d1", url: "https://www.example.com/story/?utm_source=rss"),     // links by address
            item("d2", url: "https://example.com/story"),                          // that row is taken now: a new row
            item("old", url: "https://example.com/old", title: "Old", gist: "G"),  // already linked: updated
            item("d3", url: "https://example.com/new"),                            // new
            item("d3", url: "https://example.com/new"),                            // same document twice: unchanged
            SavedItem(ref: "x", kind: .article, title: "No id", saved: now),       // skipped
        ], now: now)
        #expect(merges.count == 5)
        #expect(merges[0] == .linked(mine.id))
        if case .added = merges[1] {} else { Issue.record("expected added, got \(merges[1])") }
        if case .updated = merges[2] {} else { Issue.record("expected updated, got \(merges[2])") }
        if case .added = merges[3] {} else { Issue.record("expected added, got \(merges[3])") }
        #expect(merges[4] == .unchanged(merges[3].id))
        let rows = try store.savedItems()
        #expect(rows.count == 4)
        #expect(rows.first { $0.id == mine.id }?.readwiseID == "d1")
        #expect(rows.first { $0.readwiseID == "old" }?.gist == "G")
        // Again: nothing new.
        let again = try store.mergeReadwise([item("d1", url: "https://example.com/story", title: "Mine"), item("d3", url: "https://example.com/new")], now: now)
        #expect(again == [.unchanged(mine.id), .unchanged(merges[3].id)])
    }

    @Test func aLargePageStaysLinear() throws {
        let store = try CounterphaseStore.inMemory()
        for i in 0..<400 {
            _ = try store.saveForLater(SavedItem(ref: "feed:9:\(i)", kind: .article, title: "S\(i)",
                                                 url: URL(string: "https://example.com/s\(i)"), saved: now), now: now)
        }
        let page = (0..<400).map { item("r\($0)", url: "https://example.com/s\($0 * 2)") }
        let merges = try store.mergeReadwise(page, now: now)
        #expect(merges.filter { if case .linked = $0 { true } else { false } }.count == 200)
        #expect(merges.filter { if case .added = $0 { true } else { false } }.count == 200)
        #expect(try store.savedItems().count == 600)
    }
}

@Suite @MainActor struct ReadwisePushTests {
    @Test func readLaterSavePushesAndLinks() async throws {
        let http = FakeReadwise { _ in .init(status: 201, body: #"{"id":"new-1","url":"https://read.readwise.io/read/new-1"}"#) }
        let (sync, store, _) = try makeSync(http)
        let list = ReadingListModel(store: store, now: { now })
        list.onSaved = { sync.saved($0) }
        list.save(SavedItem(ref: "feed:1:9", kind: .article, title: "Worth reading", url: URL(string: "https://example.com/w"), saved: now))
        await sync.settle()
        let r = try #require(http.requests.first)
        #expect(r.httpMethod == "POST" && r.url == ReadwiseAPI.saveURL)
        let body = try #require(r.httpBody.flatMap { try JSONSerialization.jsonObject(with: $0) as? [String: String] })
        #expect(body["url"] == "https://example.com/w" && body["title"] == "Worth reading" && body["saved_using"] == "Counterphase")
        #expect(try store.savedItem(ref: "feed:1:9")?.readwiseID == "new-1")

        // Saving it again is "Already saved": nothing more goes to Reader.
        list.save(SavedItem(ref: "feed:1:9", kind: .article, title: "Worth reading", url: URL(string: "https://example.com/w"), saved: now))
        await sync.settle()
        #expect(http.requests.count == 1)
    }

    @Test func mailAndSyncOffAreNeverSent() async throws {
        let http = FakeReadwise { _ in .init(status: 201, body: #"{"id":"x"}"#) }
        let (sync, _, _) = try makeSync(http)
        sync.saved(SavedItem(id: 1, ref: "mail:1", kind: .mail, title: "A mail", url: URL(string: "https://example.com/m"), mailID: 1, saved: now))
        sync.saved(SavedItem(id: 2, ref: "readwise:d1", kind: .article, title: "From Reader", url: URL(string: "https://example.com/r"), saved: now, readwiseID: "d1"))
        sync.setEnabled(false)
        sync.saved(SavedItem(id: 3, ref: "feed:1:1", kind: .article, title: "Off", url: URL(string: "https://example.com/o"), saved: now))
        await sync.settle()
        #expect(http.requests.isEmpty)
    }

    @Test func doneArchivesInReaderAndUndoMovesItBack() async throws {
        let http = FakeReadwise { r in
            r.httpMethod == "PATCH" ? .init(status: 200, body: "{}") : .init(status: 200, body: page([doc("d1", url: "https://example.com/a")]))
        }
        let (sync, store, _) = try makeSync(http)
        await sync.syncNow()
        let list = ReadingListModel(store: store, now: { now })
        list.onStatusChanged = { sync.statusChanged($0, to: $1) }
        let id = try #require(list.items.first?.id)
        list.toggleDone(id)
        await sync.settle()
        let archive = try #require(http.requests.last)
        #expect(archive.httpMethod == "PATCH")
        #expect(archive.url?.absoluteString == "https://readwise.io/api/v3/update/d1/")
        #expect(archive.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] } == ["location": "archive"])

        list.undo()
        await sync.settle()
        #expect(http.requests.last?.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: String] } == ["location": "later"])

        // Remove does nothing in Reader.
        let count = http.requests.count
        list.remove(id)
        await sync.settle()
        #expect(http.requests.count == count)
    }

    @Test func aFailedPushSaysSoQuietly() async throws {
        let http = FakeReadwise { _ in .init(status: 500) }
        let (sync, store, _) = try makeSync(http)
        let item = try store.saveForLater(SavedItem(ref: "feed:2:2", kind: .article, title: "T", url: URL(string: "https://example.com/t"), saved: now), now: now).item
        sync.saved(item)
        await sync.settle()
        #expect(sync.state.lastError == "Readwise answered 500")
        #expect(try store.savedItem(ref: "feed:2:2")?.readwiseID == nil)
    }

    @Test func pushOnlyAndPullOnlyRespectSyncDirection() async throws {
        let http = FakeReadwise { req in
            if req.httpMethod == "POST" { return .init(status: 200, body: #"{"id":"rw-pushed"}"#) }
            return .init(status: 200, body: #"{"results":[{"id":"rw-pulled","url":"https://example.com/pulled","title":"Pulled","category":"article"}]}"#)
        }
        let (sync, store, _) = try makeSync(http)

        // Push only: syncNow does not pull, but saving pushes.
        sync.setDirection(.pushOnly)
        #expect(sync.canPush && !sync.canPull)
        await sync.syncNow()
        #expect(http.requests.isEmpty)
        let item = try store.saveForLater(SavedItem(ref: "feed:3:3", kind: .article, title: "Push me", url: URL(string: "https://example.com/push"), saved: now), now: now).item
        sync.saved(item)
        await sync.settle()
        #expect(http.requests.count == 1)
        #expect(http.requests.first?.httpMethod == "POST")

        // Pull only: saving does not push, but syncNow pulls.
        sync.setDirection(.pullOnly)
        #expect(sync.canPull && !sync.canPush)
        let item2 = try store.saveForLater(SavedItem(ref: "feed:3:4", kind: .article, title: "Local only", url: URL(string: "https://example.com/local"), saved: now), now: now).item
        sync.saved(item2)
        await sync.settle()
        #expect(http.requests.count == 1)
        await sync.syncNow()
        #expect(http.requests.count == 2)
        #expect(http.requests.last?.httpMethod == "GET")
        #expect(try store.savedItem(ref: "readwise:rw-pulled")?.title == "Pulled")
    }
}

@Suite struct ReadwiseBadgeTests {
    @Test func readwiseRowsShowTheBadge() {
        let linked = SavedItem(ref: "readwise:d1", kind: .article, title: "T", source: "Example", saved: now, readwiseID: "d1")
        let plain = SavedItem(ref: "feed:1:1", kind: .article, title: "T", source: "Example", saved: now)
        #expect(ReadingRowPresentation(item: linked, now: now).meta.sourceBadge == "Readwise")
        #expect(ReadingRowPresentation(item: plain, now: now).meta.sourceBadge == nil)
    }

    @Test func readwiseIsListedWhereCounterphaseConnects() {
        #expect(NetworkDestinations.all.contains { $0.hosts == "readwise.io" && $0.status == .official })
    }
}
