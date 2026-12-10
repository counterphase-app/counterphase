// R2-D: Agents (T3 state on an invented database, the JSONL drop folder, git shipped today), Out there (RSS/Atom
// parsing, feed addresses, the store, the fetch gate), Compare's diff maths and session, the sidebar model chip.
// Every name, address and repository here is invented.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "r2d-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private let utc: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}()

/// 1 December 2026, 15:00 UTC.
private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func iso(_ minutesAgo: Double) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: now.addingTimeInterval(-minutesAgo * 60))
}

// MARK: - T3 Code state

@Suite struct T3StateTests {
    /// The four tables the reader touches, with the columns it reads, as T3 Code lays them out.
    static func fixture() throws -> URL {
        let dir = try tempDir("t3")
        let path = dir.appending(path: "statev2.sqlite")
        let q = try DatabaseQueue(path: path.path)
        try q.write { db in
            try db.execute(sql: """
                CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL);
                CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
                  status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT, payload_json TEXT NOT NULL);
                CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
                  kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
                CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL);
                INSERT INTO projection_projects VALUES ('p1', 'garden-planner', '/tmp/garden'), ('p2', 'recipe-site', '/tmp/recipes');
                """)
            func thread(_ id: String, _ project: String, _ title: String, updated: Double, archived: Bool = false, payload: String = "{}") throws {
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
                               arguments: [id, project, title, iso(updated + 5), iso(updated), archived ? iso(1) : nil, payload])
            }
            func run(_ thread: String, _ ordinal: Int, _ status: String, done: Double?) throws {
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?, ?, ?, '{}')",
                               arguments: ["\(thread)-\(ordinal)", thread, ordinal, status, iso(100), done.map(iso)])
            }
            try thread("asks", "p1", "Which date format for the export?", updated: 4)
            try run("asks", 1, "running", done: nil)
            try db.execute(sql: "INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('q1', 'asks', 'approval', 'pending', ?, '{}')",
                           arguments: [iso(4)])
            try thread("failed", "p2", "Fix the flaky test", updated: 60)
            try run("failed", 1, "completed", done: 300)
            try run("failed", 2, "failed", done: 60)          // the latest run decides
            try thread("working", "p1", "Add frost dates", updated: 2)
            try run("working", 1, "running", done: nil)
            try thread("done", "p2", "Print stylesheet", updated: 50)
            try run("done", 1, "completed", done: 50)
            try thread("old-done", "p2", "Old finished", updated: 500)
            try run("old-done", 1, "completed", done: 500)     // over six hours: not shown
            try thread("cancelled", "p2", "Cancelled", updated: 10)
            try run("cancelled", 1, "cancelled", done: 10)
            try thread("sub", "p1", "A subagent", updated: 3, payload: #"{"lineage":{"relationshipToParent":"subagent","parentThreadId":"working"}}"#)
            try run("sub", 1, "running", done: nil)
            try thread("archived", "p1", "Archived", updated: 3, archived: true)
            try run("archived", 1, "running", done: nil)
            try thread("stale", "p1", "Two days ago", updated: 3000)
            try run("stale", 1, "running", done: nil)
        }
        try q.close()
        return path
    }

    @Test func readsTopLevelThreadsIntoStates() throws {
        let path = try Self.fixture()
        let before = try FileManager.default.attributesOfItem(atPath: path.path)[.modificationDate] as? Date
        let items = try T3StateReader.read(path: path.path, now: now)
        let byID = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
        // R3-A: a completed run is Replied (never done); archived is Done; a run silent for 12 hours is unavailable.
        #expect(Set(byID.keys) == ["t3:asks", "t3:failed", "t3:working", "t3:done", "t3:old-done", "t3:cancelled", "t3:archived", "t3:stale", "t3:sub"])
        #expect(byID["t3:sub"]?.parentID == "t3:working" && byID["t3:working"]?.parentID == nil, "a helper names its parent")
        #expect(byID["t3:asks"]?.state == .needsYou && byID["t3:asks"]?.project == "garden-planner")
        #expect(byID["t3:asks"]?.detail == "Waiting for approval")
        #expect(byID["t3:failed"]?.state == .stopped && byID["t3:failed"]?.line == "Fix the flaky test")
        #expect(byID["t3:working"]?.state == .running)
        #expect(byID["t3:done"]?.state == .replied && byID["t3:done"]?.agent == "T3 Code")
        #expect(byID["t3:done"]?.detail == "Finished")
        #expect(byID["t3:old-done"]?.state == .replied)
        #expect(byID["t3:cancelled"]?.state == .replied && byID["t3:cancelled"]?.detail == "Stopped early")
        #expect(byID["t3:archived"]?.state == .done)
        #expect(byID["t3:stale"]?.state == .unavailable)
        #expect(byID["t3:done"]?.link == URL(string: "t3code://app"))
        // Read-only: the file is unchanged and no journal was left behind.
        let after = try FileManager.default.attributesOfItem(atPath: path.path)[.modificationDate] as? Date
        #expect(before == after)
        #expect(!FileManager.default.fileExists(atPath: path.path + "-journal"))
    }

    @Test func missingOrForeignFilesThrow() throws {
        let dir = try tempDir("t3-missing")
        #expect(throws: T3StateReader.ReadError.self) { try T3StateReader.read(path: dir.appending(path: "nope.sqlite").path, now: now) }
        let other = dir.appending(path: "other.sqlite")
        let q = try DatabaseQueue(path: other.path)
        try q.write { try $0.execute(sql: "CREATE TABLE x(a)") }
        try q.close()
        #expect(throws: T3StateReader.ReadError.self) { try T3StateReader.read(path: other.path, now: now) }
    }

    @Test func snapshotReadsAFolderGrantAndReportsProblemsPlainly() throws {
        let path = try Self.fixture()
        let snap = AgentSnapshot.read(AgentSourceSettings(t3: GrantedPath(path: path.deletingLastPathComponent().path)), now: now, calendar: utc)
        #expect(snap.configured && snap.items.count == 9 && snap.problems.isEmpty)
        let broken = AgentSnapshot.read(AgentSourceSettings(t3: GrantedPath(path: "/nonexistent/statev2.sqlite")), now: now, calendar: utc)
        #expect(broken.items.isEmpty && broken.problems == ["T3 Code: Status unavailable. Showing the last good read; if this lasts, choose it again in Settings → Agents."])
    }
}

// MARK: - Drop folder

@Suite struct DropFolderTests {
    @Test func parsesLinesWithAliasesReplacementAndSafeLinks() {
        let text = """
            {"agent":"Hermes","id":"review","project":"Inbox","state":"running","line":"Reading newsletters","ts":"2026-12-01T07:02:00Z"}
            {"agent":"Hermes","id":"review","project":"Inbox","state":"waiting","line":"Three drafts to check","ts":"2026-12-01T07:20:00.250Z","url":"https://mail.example.org/d"}
            {"id":"backup","state":"done","line":"Backup check: all green","ts":1796108400}
            {"agent":"Hermes","id":"bad-link","state":"error","line":"Stopped","ts":"2026-12-01T08:00:00Z","url":"file:///etc/passwd"}
            not json at all
            {"agent":"Hermes","state":"running","ts":"2026-12-01T08:00:00Z"}
            {"agent":"Hermes","state":"sleeping","line":"Unknown state","ts":"2026-12-01T08:00:00Z"}

            """
        let r = AgentDropFolder.parse(text, file: "cron")
        #expect(r.skipped == 3)
        let byID = Dictionary(uniqueKeysWithValues: r.items.map { ($0.id, $0) })
        #expect(byID.count == 3)
        let review = byID["drop:hermes:review"]
        #expect(review?.state == .needsYou && review?.line == "Three drafts to check" && review?.link?.host() == "mail.example.org")
        #expect(byID["drop:cron:backup"]?.agent == "cron" && byID["drop:cron:backup"]?.state == .done)
        #expect(byID["drop:hermes:bad-link"]?.state == .stopped && byID["drop:hermes:bad-link"]?.link == nil)
        #expect(review?.copyText == "Hermes · Inbox\nThree drafts to check\nhttps://mail.example.org/d")
    }

    @Test func readsOnlyJSONLFilesInTheFolder() throws {
        let dir = try tempDir("drop")
        try #"{"agent":"Hermes","id":"a","state":"running","line":"One","ts":"2026-12-01T10:00:00Z"}"#.write(to: dir.appending(path: "hermes.jsonl"), atomically: true, encoding: .utf8)
        try #"{"agent":"Hermes","id":"a","state":"finished","line":"One done","ts":"2026-12-01T11:00:00Z"}"#.write(to: dir.appending(path: "later.jsonl"), atomically: true, encoding: .utf8)
        try #"{"agent":"X","id":"b","state":"running","line":"Ignored","ts":"2026-12-01T10:00:00Z"}"#.write(to: dir.appending(path: "notes.txt"), atomically: true, encoding: .utf8)
        let r = try AgentDropFolder.read(folder: dir)
        #expect(r.items.count == 1 && r.items[0].line == "One done" && r.items[0].state == .done)
    }

    @Test @MainActor func tiersAndDismissal() {
        let t = { (m: Double) in now.addingTimeInterval(-m * 60) }
        let items = [
            AgentStatus(id: "a", agent: "Hermes", project: "", line: "Needs you", state: .needsYou, ts: t(5)),
            AgentStatus(id: "b", agent: "Hermes", project: "", line: "Stopped yesterday", state: .stopped, ts: t(60 * 30)),
            AgentStatus(id: "c", agent: "Hermes", project: "", line: "Working", state: .running, ts: t(1)),
            AgentStatus(id: "d", agent: "Hermes", project: "", line: "Done this morning", state: .done, ts: t(120)),
            AgentStatus(id: "e", agent: "Hermes", project: "", line: "Replied yesterday", state: .replied, ts: t(60 * 20)),
            AgentStatus(id: "f", agent: "Hermes", project: "", line: "Replied three days ago", state: .replied, ts: t(60 * 72)),
        ]
        var saved: [String: Double] = [:]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, configured: true), now: { now }, calendar: utc)
        m.saveDismissed = { saved = $0 }
        #expect(m.tiers.map(\.tier) == [.needsYou, .running, .recent])
        #expect(m.tiers.flatMap(\.items).map(\.id) == ["a", "c", "d", "e", "b"])
        // Recent is collapsed: keys move through Needs you and Running only.
        #expect(m.rows.map(\.id) == ["a", "c"])
        m.selectedID = "a"
        m.dismiss(items[0])
        #expect(m.rows.map(\.id) == ["c"] && saved["a"] != nil && m.selectedID == "c")
        // A newer line for the same id shows again.
        m.show(AgentSnapshot(items: [AgentStatus(id: "a", agent: "Hermes", project: "", line: "Again", state: .needsYou, ts: t(1))], configured: true))
        #expect(m.rows.map(\.id) == ["a"])
    }
}

// MARK: - Git

@Suite struct GitShippedTests {
    @Test func countsTodaysCommitsFromReflogs() throws {
        let repo = try tempDir("repo").appending(path: "garden-planner")
        let logs = repo.appending(path: ".git/logs")
        try FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        let midnight = utc.startOfDay(for: now)
        let t = { (h: Double) in Int(midnight.timeIntervalSince1970 + h * 3600) }
        let z = String(repeating: "0", count: 40)
        func sha(_ n: Int) -> String { String(format: "%040d", n) }
        let head = [
            "\(z) \(sha(1)) A Writer <a@example.org> \(t(-3)) +0000\tcommit (initial): Yesterday's start",
            "\(sha(1)) \(sha(2)) A Writer <a@example.org> \(t(9)) +0000\tcommit: Add frost dates",
            "\(sha(2)) \(sha(3)) A Writer <a@example.org> \(t(10)) +0000\tcommit (amend): Add frost dates, with tests",
            "\(sha(3)) \(sha(4)) A Writer <a@example.org> \(t(11)) +0000\tcheckout: moving from main to feature",
            "\(sha(4)) \(sha(5)) A Writer <a@example.org> \(t(11.5)) +0000\tcommit (merge): Merge branch 'x'",
            "\(sha(5)) \(sha(6)) A Writer <a@example.org> \(t(12)) +0000\tcommit: t3 checkpoint 4",
        ].joined(separator: "\n") + "\n"
        try head.write(to: logs.appending(path: "HEAD"), atomically: true, encoding: .utf8)
        let wt = repo.appending(path: ".git/worktrees/feature/logs")
        try FileManager.default.createDirectory(at: wt, withIntermediateDirectories: true)
        try "\(sha(6)) \(sha(7)) A Writer <a@example.org> \(t(13)) +0000\tcommit: Show frost dates on the calendar\n"
            .write(to: wt.appending(path: "HEAD"), atomically: true, encoding: .utf8)

        let r = try #require(GitShipped.read(repo: repo, since: midnight))
        #expect(r.repo == "garden-planner" && r.count == 3 && r.last == "Show frost dates on the calendar")
        #expect(GitShipped.read(repo: repo, since: midnight.addingTimeInterval(86_400)) == nil)
        #expect(GitShipped.read(repo: try tempDir("not-a-repo"), since: midnight) == nil)
    }
}

// MARK: - Feeds

@Suite struct FeedParserTests {
    static let rss = Data("""
        <?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
          <channel>
            <title>Fernwood Notes</title>
            <link>https://fernwood.example.org</link>
            <item>
              <title>Why my tomatoes split &amp; what I changed</title>
              <link>https://fernwood.example.org/tomatoes</link>
              <guid isPermaLink="false">post-41</guid>
              <dc:creator>Ada Fernwood</dc:creator>
              <pubDate>Tue, 01 Dec 2026 09:30:00 GMT</pubDate>
              <description><![CDATA[<p>Irregular <b>watering</b>, not heat.</p><script>alert(1)</script>]]></description>
            </item>
            <item>
              <title>Notes from a wet allotment</title>
              <link>https://fernwood.example.org/wet</link>
              <pubDate>Sat, 28 Nov 2026 18:00:00 +0000</pubDate>
              <description>Drainage &#8212; trenches.</description>
            </item>
          </channel>
        </rss>
        """.utf8)

    static let atom = Data("""
        <?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
          <title>Local History Channel</title>
          <link rel="alternate" href="https://video.example.org/channel/UC123"/>
          <entry>
            <id>yt:video:abc</id>
            <title>The canal that never opened</title>
            <link rel="alternate" href="https://video.example.org/watch?v=abc"/>
            <author><name>Local History Channel</name></author>
            <published>2026-11-30T12:00:00+00:00</published>
            <media:group><media:description>A walk along a dry Victorian cut.</media:description></media:group>
          </entry>
          <entry>
            <id>tag:example.org,2026:2</id>
            <title type="html">Second &lt;em&gt;entry&lt;/em&gt;</title>
            <link rel="self" href="https://example.org/self"/>
            <link href="https://example.org/two"/>
            <updated>2026-11-29T08:00:00Z</updated>
            <summary>Short summary.</summary>
          </entry>
        </feed>
        """.utf8)

    static let mastodon = Data("""
        <?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>Jo</title>
          <item><guid>https://social.example.net/@jo/1</guid><link>https://social.example.net/@jo/1</link>
            <pubDate>Tue, 01 Dec 2026 08:00:00 +0000</pubDate>
            <description>&lt;p&gt;Seed swap at the library on Saturday, bring envelopes&lt;/p&gt;</description></item>
        </channel></rss>
        """.utf8)

    @Test func rss() throws {
        let f = try FeedParser.parse(Self.rss)
        #expect(f.title == "Fernwood Notes" && f.link == "https://fernwood.example.org" && f.entries.count == 2)
        let e = f.entries[0]
        #expect(e.guid == "post-41" && e.title == "Why my tomatoes split & what I changed" && e.author == "Ada Fernwood")
        #expect(e.text == "Irregular watering, not heat.")
        #expect(e.published == ISO8601DateFormatter().date(from: "2026-12-01T09:30:00Z"))
        #expect(f.entries[1].guid == "https://fernwood.example.org/wet" && f.entries[1].text == "Drainage \u{2014} trenches.")
    }

    @Test func atomAndYouTube() throws {
        let f = try FeedParser.parse(Self.atom)
        #expect(f.title == "Local History Channel" && f.link == "https://video.example.org/channel/UC123")
        #expect(f.entries[0].link == "https://video.example.org/watch?v=abc" && f.entries[0].author == "Local History Channel")
        #expect(f.entries[0].text == "A walk along a dry Victorian cut.")
        #expect(f.entries[1].title == "Second entry" && f.entries[1].link == "https://example.org/two")
        #expect(f.entries[1].published == ISO8601DateFormatter().date(from: "2026-11-29T08:00:00Z"))
    }

    @Test func untitledPostsAreNamedByTheirWords() throws {
        let f = try FeedParser.parse(Self.mastodon)
        #expect(f.entries.first?.title == "Seed swap at the library on Saturday, bring envelopes")
    }

    @Test func notAFeed() {
        #expect(throws: FeedParseError.notAFeed) { try FeedParser.parse(Data("<html><body>hi</body></html>".utf8)) }
        #expect(throws: (any Error).self) { try FeedParser.parse(Data("not xml".utf8)) }
    }

    @Test func feedAddresses() {
        #expect(FeedURL.normalise("https://www.youtube.com/channel/UCabc")?.url.absoluteString
                == "https://www.youtube.com/feeds/videos.xml?channel_id=UCabc")
        #expect(FeedURL.normalise("https://www.youtube.com/@someone") == nil)
        #expect(FeedURL.normalise("https://bsky.app/profile/jo.example.net")?.url.absoluteString == "https://bsky.app/profile/jo.example.net/rss")
        #expect(FeedURL.normalise("social.example.net/@jo")?.url.absoluteString == "https://social.example.net/@jo.rss")
        #expect(FeedURL.normalise("social.example.net/@jo")?.kind == .post)
        #expect(FeedURL.normalise("https://fernwood.example.org/feed.xml")?.kind == .blog)
        #expect(FeedURL.normalise("ftp://example.org/feed") == nil)
    }
}

private struct FakeFetcher: FeedFetching {
    let body: Data
    let log: Log
    final class Log: @unchecked Sendable {
        let lock = NSLock()
        var urls: [URL] = []
        func add(_ u: URL) { lock.withLock { urls.append(u) } }
        var all: [URL] { lock.withLock { urls } }
    }
    func fetch(_ url: URL, etag: String?, lastModified: String?) async throws -> FeedResponse {
        log.add(url)
        return FeedResponse(data: body, etag: "\"v1\"")
    }
}

@Suite struct FeedStoreTests {
    @Test func fetchOnlyAllowedHostsThenStoreFloorAndMute() async throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://fernwood.example.org/feed")!, kind: .blog, now: now)
        let log = FakeFetcher.Log()
        let refresher = FeedRefresher(store: store, fetcher: FakeFetcher(body: FeedParserTests.rss, log: log))
        #expect(await refresher.refresh(now: now) == 0 && log.all.isEmpty, "no fetch before the host is allowed")
        try FeedStore.allow("fernwood.example.org", in: store)
        #expect(await refresher.refresh(now: now) == 1)
        #expect(await refresher.refresh(now: now.addingTimeInterval(60)) == 0, "not due again for half an hour")
        #expect(try feeds.validators(id).etag == "\"v1\"")

        let items = try feeds.items(context: ReaderContext(interests: ["Allotment"]))
        #expect(items.count == 2 && items[0].creator == "Ada Fernwood" && items[0].title.hasPrefix("Why my tomatoes"))
        #expect(items[0].why == "New from Fernwood Notes, a feed you follow")
        #expect(items[1].why == "Touches on Allotment, one of your interests")
        #expect(!items[0].gistTried, "the floor alone does not count as a gist")

        try feeds.setGist(items[0].id, gist: "Irregular watering made them split.", model: "fake")
        #expect(try feeds.items()[0].gist == "Irregular watering made them split." && feeds.items()[0].gistTried)
        try feeds.setMuted(id, true)
        #expect(try feeds.items().isEmpty)
        try feeds.remove(id)
        let left = try await store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM feed_item") }
        #expect(left == 0, "items go with their feed")
    }

    @Test func interestMatchingUsesWholeWordsAndSkipsSubstringsAndElisions() {
        let ctx = ReaderContext(interests: ["AI", "Tech"])
        let geopolitics = SocialItem(
            id: 1, feedID: 1, creator: "Columnist", title: "Writer defends his Ukraine views in replies",
            link: nil, published: now, text: "Rejects claims in the Daily Mail about geopolitics. J'ai aussi répondu.", kind: .post)
        #expect(FeedStore.interest(geopolitics, context: ctx) == nil,
                "'AI' must not match 'Ukraine', 'claims', 'Daily Mail', or French 'J'ai'")
        #expect(!FeedStore.why(geopolitics, feedTitle: "Favourite people", context: ctx).hasPrefix("Touches on AI"))

        let realAI = SocialItem(
            id: 2, feedID: 1, creator: "Researcher", title: "New AI safety benchmark",
            link: nil, published: now, text: "Comparing open models.", kind: .post)
        #expect(FeedStore.interest(realAI, context: ctx) == "AI")

        let quotedAI = SocialItem(
            id: 3, feedID: 1, creator: "Editor", title: "Why 'AI' hype cools",
            link: nil, published: now, text: "Notes on AI's next phase.", kind: .post)
        #expect(FeedStore.interest(quotedAI, context: ctx) == "AI")
    }

    @Test func markdownAndTiers() {
        let item = SocialItem(id: 1, feedID: 1, creator: "Ada Fernwood", title: "Why: tomatoes / split?", link: URL(string: "https://fernwood.example.org/t"),
                              published: now, text: "Body text.", kind: .blog, gist: "Watering, not heat.")
        #expect(item.markdown(calendar: utc) == "# Why: tomatoes / split?\n\nAda Fernwood · 1 December 2026\n\n<https://fernwood.example.org/t>\n\n> Watering, not heat.\n\nBody text.\n")
        #expect(item.markdownFileName == "Why tomatoes split.md")
        var seen = item; seen.seen = true
        var old = item; old.published = now.addingTimeInterval(-3 * 86_400)
        var ancient = item; ancient.published = now.addingTimeInterval(-9 * 86_400)
        var ad = item; ad.commercial = true
        #expect([item, seen, old, ancient, ad].map { SocialFeed.tier($0, now: now) } == [.new, .recent, .recent, .earlier, .held])
        let rows = SocialFeed.build([item, seen, ancient, ad], now: now, expanded: [])
        #expect(rows.map(\.id) == ["h:new", "i:1", "h:recent", "i:1", "g:earlier", "h:held", "g:held"])
    }

    @Test @MainActor func readFallsBackToTheBrowserAndMuteHidesTheFeed() {
        let m = SocialModel.fixtures(now: now)
        var opened: [URL] = []
        var muted: [Int64] = []
        m.openURL = { opened.append($0) }
        m.mute = { muted.append($0) }
        let first = m.items[0]
        m.read(first)
        #expect(opened == [first.link!] && m.items[0].seen)
        m.focusReader = { _ in true }
        m.read(m.items[1])
        #expect(opened.count == 1, "the focus reader takes it when wired")
        m.muteFeed(of: first)
        #expect(muted == [first.feedID] && !m.items.contains { $0.feedID == first.feedID })
    }
}

// MARK: - Compare

@Suite struct CompareDiffTests {
    static func mail(_ id: Int64, _ tier: Tier, gist: String = "A gist", why: String = "Waiting for your reply", ms: Int? = 600) -> CompareMail {
        CompareMail(id: id, from: "Sender \(id)", subject: "Subject \(id)", a: CompareSide(gist: gist, why: why, tier: tier, ms: ms))
    }

    @Test func classificationMovesAndTimes() {
        let mails = [Self.mail(1, .held), Self.mail(2, .new), Self.mail(3, .recent), Self.mail(4, .earlier), Self.mail(5, .new)]
        let b: [Int64: CompareSide] = [
            1: CompareSide(gist: "A gist", why: "Asks you to act", tier: .new, ms: 1900),
            2: CompareSide(gist: "A gist", why: "Waiting for your reply", tier: .held, ms: 1800),
            3: CompareSide(gist: "A gist", why: "Waiting for your reply", tier: .recent, ms: 2000),
            4: CompareSide(gist: "a  GIST", why: "Waiting for your reply", tier: .heldOld, ms: 1900),
        ]
        let o = CompareDiff.compute(kind: .classification, mails: mails, b: b)
        #expect(o.up == 1 && o.down == 2 && o.failed == 1 && o.rows.count == 4)
        #expect(o.differences.map(\.id) == [1, 2, 4])
        #expect(o.rows.first { $0.id == 1 }?.movement == 3 && o.rows.first { $0.id == 1 }?.whyChanged == true)
        #expect(o.header == "1 moved up, 2 moved down, 1.9 s vs 0.6 s, 1 not answered")
    }

    @Test func summariesCompareGistsOnly() {
        let mails = [Self.mail(1, .new, gist: "Asks whether you can help on Friday."), Self.mail(2, .recent, gist: "Lunch next week.", ms: nil)]
        let b: [Int64: CompareSide] = [
            1: CompareSide(gist: "asks whether you can  help on Friday.", why: "x", tier: .held, ms: 300),
            2: CompareSide(gist: "Proposes lunch on Tuesday.", why: "y", tier: .new, ms: 500),
        ]
        let o = CompareDiff.compute(kind: .summaries, mails: mails, b: b)
        #expect(o.differences.map(\.id) == [2] && o.up == 0 && o.down == 0)
        #expect(o.header == "1 of 2 gists differ, 0.4 s vs 0.6 s")
    }

    @Test func optionsNameTheirConsent() {
        let hosted = CompareOption(target: .summary(.anthropic(model: "claude-haiku-5-5")), title: "Anthropic claude-haiku-5-5")
        #expect(hosted.consentLine(count: 12) == "Sends 12 mails to Anthropic.")
        #expect(hosted.consent(at: now)?.host == "api.anthropic.com")
        let local = CompareOption(target: .classifier(.rules), title: "Rules only")
        #expect(local.consentLine(count: 3) == nil && local.consent(at: now) == nil && local.kind == .classification)
        #expect(CompareOption(target: .classifier(.openAIDecisions), title: "x").consentLine(count: 1) == "Sends 1 mail to OpenAI.")
    }
}

@MainActor @Suite struct CompareSessionTests {
    final class Calls: @unchecked Sendable {
        var verdicts: [(Int64, CompareVerdict)] = []
        var adopted: [(CompareOption, CloudConsent?)] = []
        var ran = 0
    }

    func session(_ calls: Calls) -> CompareSession {
        let mails = [CompareDiffTests.mail(1, .held), CompareDiffTests.mail(2, .new)]
        let hosted = CompareOption(target: .classifier(.openAIDecisions), title: "OpenAI Decisions")
        return CompareSession(services: CompareServices(
            mails: { scope, _ in if case .mail(let id) = scope { return mails.filter { $0.id == id } }; return mails },
            options: { _ in [hosted, CompareOption(target: .classifier(.rules), title: "Rules only")] },
            run: { _, mails, consent, progress in
                calls.ran += 1
                #expect(consent?.host == "api.openai.com")
                progress(mails.count)
                return [1: CompareSide(gist: "A gist", why: "Asks you to act", tier: .new, ms: 900)]
            },
            judge: { calls.verdicts.append(($0, $1)) },
            adopt: { calls.adopted.append(($0, $1)) },
            currentName: { _ in "GLiNER on this Mac" },
            now: { now }))
    }

    @Test func hostedNeedsTheBoxThenRunsInShadow() async {
        let calls = Calls()
        let s = session(calls)
        s.kind = .classification
        await s.loadOptions()
        s.refreshCount()
        #expect(s.missing == "Choose a model to compare with.")
        s.option = s.options[0]
        #expect(s.consentLine == "Sends 2 mails to OpenAI.")
        #expect(s.missing == "Tick the box to send these mails to OpenAI.")
        s.run()
        #expect(calls.ran == 0 && s.phase == .idle)
        s.consentTicked = true
        s.run()
        await s.wait()
        #expect(calls.ran == 1 && s.phase == .finished)
        #expect(s.outcome?.header == "1 moved up, 0 moved down, 0.9 s vs 0.6 s, 1 not answered")
        #expect(s.visibleRows.map(\.id) == [1] && s.names == ("GLiNER on this Mac", "OpenAI Decisions"))

        s.judge(s.visibleRows[0], pick: "b")
        #expect(calls.verdicts.count == 1 && calls.verdicts[0].1.pick == "b" && calls.verdicts[0].1.fields == ["why", "tier"])
        #expect(s.verdicts[1] == "b" && calls.adopted.isEmpty, "a verdict never changes the setting")
        s.adopt()
        #expect(calls.adopted.count == 1 && calls.adopted[0].1?.host == "api.openai.com")
    }

    @Test func focusOnOneMail() {
        let s = session(Calls())
        s.focus(mail: 2)
        #expect(s.scope == .mail(2) && s.scopeCount == 1)
    }

    @Test func adoptSavesTheChoiceWithItsConsent() throws {
        let store = try CounterphaseStore.inMemory()
        try ClassifierSetting(primary: .gliner, shadow: .openAIDecisions).save(to: store)
        let o = CompareOption(target: .classifier(.openAIDecisions), title: "OpenAI Decisions")
        #expect(throws: ModelChoiceError.self) { try CompareLive.adopt(o, consent: nil, store: store) }
        try CompareLive.adopt(o, consent: o.consent(at: now), store: store)
        let s = ClassifierSetting.load(from: store)
        #expect(s.primary == .openAIDecisions && s.shadow == nil && s.isConsented)
        try CompareLive.adopt(CompareOption(target: .summary(.appleOnDevice), title: "Apple"), consent: nil, store: store)
        #expect(try ModelRouteSetting.load(from: store)?.route.kind == .appleOnDevice)
    }
}

// MARK: - Sidebar

@MainActor @Suite struct ModelChipTests {
    @Test func states() {
        let apple = ModelRouteSetting(route: .appleOnDevice)
        let ready = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: true, summaries: apple)
        #expect(ready.label == "GLiNER · Apple Intelligence" && ready.state == .ready && ready.warning == nil && !ready.offersDownload)

        let missing = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: false, summaries: nil)
        #expect(missing.label == "Rules · no assistant model" && missing.state == .needsDownload && missing.offersDownload)
        #expect(missing.warning == "The sorting model is not downloaded yet. Rules sort your mail for now.")

        let downloading = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: false, summaries: nil, progress: 0.42)
        #expect(downloading.state == .downloading(0.42) && !downloading.offersDownload && downloading.warning == "Downloading GLiNER… 42%")

        let failed = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: false, summaries: nil, error: "Stopped.")
        #expect(failed.state == .failed("Stopped.") && failed.offersDownload)

        let rules = ModelChip.make(classifier: ClassifierSetting(primary: .rules), glinerInstalled: false,
                                   summaries: ModelRouteSetting(route: .local(URL(string: "http://127.0.0.1:8080/v1")!, model: "qwen3.5-9b")))
        #expect(rules.label == "Rules · qwen3.5-9b" && rules.state == .ready, "rules chosen on purpose is not a warning")
    }

    @Test func shellKeysReachTheNewTabs() {
        let shell = ShellModel.fixtures()
        #expect(ShellTab.allCases.map(\.title) == ["Brief", "Mail", "Agenda", "Agents", "Feeds", "Reading list"])
        shell.handle(.char("4"))
        #expect(shell.tab == .agents, "Tracking may show on every tab since 3 December 2026")
        shell.handle(.char("5"))
        #expect(shell.tab == .social)
        shell.handle(.char("6"))
        #expect(shell.tab == .saved)
        var opened: [SettingsPane] = []
        shell.openSettings = { opened.append($0) }
        shell.openSettings?(.models)
        #expect(opened == [.models])
    }
}
