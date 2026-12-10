// Import podcasts (0.1.2): synthetic Apple Podcasts libraries (built here with GRDB), synthetic Overcast and standard
// OPML, a synthetic Spotify YourLibrary.json and stubbed directory answers. Shows live on example.org/.net; a fake
// HTTP client answers every request, so nothing reaches the network.

import Testing
import Foundation
import GRDB
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

/// Answers by URL prefix (first match), in order for repeated prefixes; records what was asked.
final class ImportHTTP: ConnectionHTTP, @unchecked Sendable {
    let lock = NSLock()
    private var answers: [(prefix: String, status: Int, body: String, retryAfter: TimeInterval?)]
    private(set) var asked: [URL] = []

    init(_ answers: [(String, Int, String)] = []) { self.answers = answers.map { ($0.0, $0.1, $0.2, nil) } }

    func add(_ prefix: String, _ status: Int, _ body: String, retryAfter: TimeInterval? = nil) {
        lock.withLock { answers.append((prefix, status, body, retryAfter)) }
    }

    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        let s = url.absoluteString
        return lock.withLock {
            asked.append(url)
            guard let n = answers.firstIndex(where: { s.hasPrefix($0.prefix) }) else { return ConnectionHTTPResponse(status: 404, data: Data()) }
            let a = answers[n]
            // A one-off answer (a 429) is used once; the next matching answer follows.
            if a.status == 429 { answers.remove(at: n) }
            return ConnectionHTTPResponse(status: a.status, data: Data(a.body.utf8), retryAfter: a.retryAfter)
        }
    }

    var urls: [URL] { lock.withLock { asked } }
}

/// Counts the pauses instead of sleeping.
final class ImportPauses: @unchecked Sendable {
    let lock = NSLock()
    private(set) var all: [Duration] = []
    func sleep(_ d: Duration) { lock.withLock { all.append(d) } }
    var count: Int { lock.withLock { all.count } }
}

private func tempDir(_ name: String) throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appending(path: "podcast-import-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}

enum ImportFixtures {
    /// An older-style Apple Podcasts library: episodes link to their show by Z_PK, ZSUBSCRIBED marks follows.
    static func appleLibrary(at url: URL) throws {
        let q = try DatabaseQueue(path: url.path)
        try q.write { db in
            try db.execute(sql: """
                CREATE TABLE ZMTPODCAST (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZFEEDURL VARCHAR, ZSUBSCRIBED INTEGER, ZAUTHOR VARCHAR, ZUUID VARCHAR, ZHIDDEN INTEGER);
                CREATE TABLE ZMTEPISODE (Z_PK INTEGER PRIMARY KEY, ZPODCAST INTEGER, ZGUID VARCHAR, ZTITLE VARCHAR, ZHASBEENPLAYED INTEGER, ZPLAYCOUNT INTEGER);
                INSERT INTO ZMTPODCAST VALUES (1, 'The Lantern Hour', 'https://lantern.example.org/feed.xml', 1, 'Lantern Media', 'U1', 0);
                INSERT INTO ZMTPODCAST VALUES (2, 'Field Notes', 'http://fieldnotes.example.net/rss', 1, 'Field Co', 'U2', 0);
                INSERT INTO ZMTPODCAST VALUES (3, 'Left Behind', 'https://left.example.org/feed', 0, '', 'U3', 0);
                INSERT INTO ZMTPODCAST VALUES (4, 'No Feed', '', 1, '', 'U4', 0);
                INSERT INTO ZMTPODCAST VALUES (5, 'Hidden Show', 'https://hidden.example.org/feed', 1, '', 'U5', 1);
                INSERT INTO ZMTEPISODE VALUES (1, 1, 'lantern-1', 'One', 1, 1);
                INSERT INTO ZMTEPISODE VALUES (2, 1, 'lantern-2', 'Two', 0, 0);
                INSERT INTO ZMTEPISODE VALUES (3, 1, 'lantern-3', 'Three', 0, 2);
                INSERT INTO ZMTEPISODE VALUES (4, 2, 'field-1', 'One', 0, 0);
                INSERT INTO ZMTEPISODE VALUES (5, 3, 'left-1', 'One', 1, 1);
                """)
        }
    }

    /// A newer-style library: no ZSUBSCRIBED column, episodes link by the show's UUID, played count only.
    static func newerAppleLibrary(at url: URL) throws {
        let q = try DatabaseQueue(path: url.path)
        try q.write { db in
            try db.execute(sql: """
                CREATE TABLE ZMTPODCAST (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZFEEDURL VARCHAR, ZUUID VARCHAR);
                CREATE TABLE ZMTEPISODE (Z_PK INTEGER PRIMARY KEY, ZPODCASTUUID VARCHAR, ZGUID VARCHAR, ZPLAYCOUNT INTEGER);
                INSERT INTO ZMTPODCAST VALUES (10, 'Quiet Signals', 'https://quiet.example.org/podcast.rss', 'Q-UUID');
                INSERT INTO ZMTEPISODE VALUES (1, 'Q-UUID', 'quiet-1', 3);
                INSERT INTO ZMTEPISODE VALUES (2, 'Q-UUID', 'quiet-2', 0);
                """)
        }
    }

    static let overcast = """
        <?xml version="1.0" encoding="utf-8"?>
        <opml version="1.0">
          <head><title>Overcast Podcast Subscriptions</title></head>
          <body>
            <outline text="feeds">
              <outline type="rss" text="The Lantern Hour" title="The Lantern Hour" xmlUrl="https://lantern.example.org/feed.xml" htmlUrl="https://lantern.example.org/" overcastId="101">
                <outline type="podcast-episode" overcastId="1" pubDate="2026-11-01T08:00:00-0500" title="One" url="https://lantern.example.org/1" overcastUrl="https://overcast.fm/+AAA1" enclosureUrl="https://cdn.example.org/lantern-1.mp3" userUpdatedDate="2026-11-02T08:00:00-0500" played="1"/>
                <outline type="podcast-episode" overcastId="2" title="Two" url="https://lantern.example.org/2" enclosureUrl="https://cdn.example.org/lantern-2.mp3" progress="754"/>
              </outline>
              <outline type="rss" text="Field Notes &amp; Friends" xmlUrl="https://fieldnotes.example.net/rss?a=1&b=2" overcastId="102"/>
            </outline>
          </body>
        </opml>
        """

    static let pocketCasts = """
        <?xml version="1.0" encoding="UTF-8"?>
        <opml version="1.0"><head><title>Pocket Casts Feeds</title></head><body>
          <outline text="feeds">
            <outline type="rss" text="Quiet Signals" xmlUrl="https://quiet.example.org/podcast.rss"/>
            <outline type="rss" text="Quiet Signals again" xmlUrl="https://quiet.example.org/podcast.rss"/>
            <outline type="rss" text="Plain HTTP" xmlUrl="http://plain.example.net/feed"/>
          </outline>
        </body></opml>
        """

    static let spotify = """
        {"tracks": [], "albums": [],
         "shows": [
            {"name": "The Lantern Hour", "publisher": "Lantern Media", "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk"},
            {"name": "Only On Spotify", "publisher": "Exclusive Studio", "uri": "spotify:show:0000000000000000000001"},
            {"name": "The Lantern Hour", "publisher": "Lantern Media", "uri": "spotify:show:4rOoJ6Egrf8K2IrywzwOMk"}
         ],
         "episodes": [], "bannedTracks": [], "artists": [], "bannedArtists": [], "other": []}
        """

    static func search(_ results: [(name: String, publisher: String, feed: String)]) -> String {
        let items = results.enumerated().map { n, r in
            #"{"wrapperType": "track", "kind": "podcast", "collectionId": \#(2_000 + n), "collectionName": "\#(r.name)", "artistName": "\#(r.publisher)", "feedUrl": "\#(r.feed)"}"#
        }
        return #"{"resultCount": \#(items.count), "results": [\#(items.joined(separator: ","))]}"#
    }
}

// MARK: - Apple Podcasts

@Suite struct ApplePodcastsLibraryTests {
    @Test func readsSubscribedShowsAndEpisodeMarksFromTheDocumentsFolder() throws {
        let root = try tempDir("apple")
        let docs = root.appending(path: "Documents", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: docs, withIntermediateDirectories: true)
        let file = docs.appending(path: ApplePodcastsLibrary.fileName)
        try ImportFixtures.appleLibrary(at: file)
        let before = try Data(contentsOf: file)

        // The group container (the folder above Documents) is found too.
        let shows = try ApplePodcastsLibrary.read(root)
        #expect(shows.map(\.title) == ["Field Notes", "The Lantern Hour"], "unsubscribed, hidden and feedless shows are left out")
        let lantern = try #require(shows.first { $0.title == "The Lantern Hour" })
        #expect(lantern.feedURL?.absoluteString == "https://lantern.example.org/feed.xml")
        #expect(lantern.publisher == "Lantern Media")
        #expect(lantern.played == ["lantern-1", "lantern-3"])
        #expect(lantern.unplayed == ["lantern-2"])
        #expect(shows.first { $0.title == "Field Notes" }?.unplayed == ["field-1"])
        // Apple's file is read from a copy and never changed.
        #expect(try Data(contentsOf: file) == before)
    }

    @Test func readsANewerLibraryLinkedByUUID() throws {
        let file = try tempDir("apple-new").appending(path: ApplePodcastsLibrary.fileName)
        try ImportFixtures.newerAppleLibrary(at: file)
        let shows = try ApplePodcastsLibrary.read(file)
        #expect(shows.count == 1)
        #expect(shows[0].title == "Quiet Signals" && shows[0].played == ["quiet-1"] && shows[0].unplayed == ["quiet-2"])
    }

    @Test func theDatabaseIsOpenedReadOnly() throws {
        let file = try tempDir("apple-ro").appending(path: ApplePodcastsLibrary.fileName)
        try ImportFixtures.appleLibrary(at: file)
        var config = Configuration()
        config.readonly = true
        let q = try DatabaseQueue(path: file.path, configuration: config)
        #expect(throws: (any Error).self) { try q.write { try $0.execute(sql: "DELETE FROM ZMTPODCAST") } }
        #expect(try ApplePodcastsLibrary.readDatabase(at: file).count == 2)
    }

    @Test func anythingElseIsNotALibrary() throws {
        let dir = try tempDir("apple-not")
        #expect(throws: PodcastImportError.notALibrary) { try ApplePodcastsLibrary.read(dir) }
        let other = dir.appending(path: ApplePodcastsLibrary.fileName)
        let q = try DatabaseQueue(path: other.path)
        try q.write { try $0.execute(sql: "CREATE TABLE notes (id INTEGER)") }
        #expect(throws: PodcastImportError.notALibrary) { try ApplePodcastsLibrary.read(other) }
        let text = dir.appending(path: "x.sqlite")
        try Data("not a database".utf8).write(to: text)
        #expect(throws: PodcastImportError.notALibrary) { try ApplePodcastsLibrary.read(text) }
    }
}

// MARK: - OPML, Spotify and pasted lists

@Suite struct PodcastImportFilesTests {
    @Test func overcastOPMLKeepsPlayedAndProgressMarks() throws {
        let shows = try PodcastOPML.parse(Data(ImportFixtures.overcast.utf8))
        #expect(shows.count == 2)
        #expect(shows[0].title == "The Lantern Hour")
        #expect(shows[0].played == ["https://cdn.example.org/lantern-1.mp3"])
        #expect(shows[0].unplayed == ["https://cdn.example.org/lantern-2.mp3"])
        #expect(shows[0].progress == ["https://cdn.example.org/lantern-2.mp3": 754])
        // A bare & in an address is repaired; entities in titles are decoded.
        #expect(shows[1].title == "Field Notes & Friends")
        #expect(shows[1].feedURL?.absoluteString == "https://fieldnotes.example.net/rss?a=1&b=2")
        #expect(shows[1].played.isEmpty)
    }

    @Test func standardOPMLAndNonsense() throws {
        let shows = try PodcastOPML.parse(Data(ImportFixtures.pocketCasts.utf8))
        #expect(shows.map(\.title) == ["Quiet Signals", "Quiet Signals again", "Plain HTTP"])
        #expect(throws: PodcastImportError.notOPML) { try PodcastOPML.parse(Data("<html><body>hi</body></html>".utf8)) }
        #expect(throws: PodcastImportError.empty) { try PodcastOPML.parse(Data("<opml><body></body></opml>".utf8)) }
    }

    @Test func spotifyLibraryShowsOnceEach() throws {
        let shows = try SpotifyLibrary.parse(Data(ImportFixtures.spotify.utf8))
        #expect(shows.map(\.title) == ["The Lantern Hour", "Only On Spotify"])
        #expect(shows[0].publisher == "Lantern Media")
        #expect(shows[0].link?.absoluteString == "https://open.spotify.com/show/4rOoJ6Egrf8K2IrywzwOMk")
        #expect(shows.allSatisfy { $0.feedURL == nil })
        #expect(throws: PodcastImportError.notSpotify) { try SpotifyLibrary.parse(Data(#"{"tracks": []}"#.utf8)) }
        #expect(throws: PodcastImportError.empty) { try SpotifyLibrary.parse(Data(#"{"shows": []}"#.utf8)) }
    }

    @Test func spotifyShowLinks() {
        #expect(SpotifyLibrary.showLink("https://open.spotify.com/show/abc123?si=xyz")?.absoluteString == "https://open.spotify.com/show/abc123")
        #expect(SpotifyLibrary.showLink("open.spotify.com/intl-de/show/abc123")?.absoluteString == "https://open.spotify.com/show/abc123")
        #expect(SpotifyLibrary.showLink("spotify:show:abc123")?.absoluteString == "https://open.spotify.com/show/abc123")
        #expect(SpotifyLibrary.showLink("https://open.spotify.com/episode/abc123") == nil)
        #expect(SpotifyLibrary.showLink("https://example.org/show/abc123") == nil)
    }

    @Test func pastedLinesBecomeFeedsLinksAndNames() {
        let shows = PodcastPasted.parse("""
            https://quiet.example.org/podcast.rss
            • https://open.spotify.com/show/abc123
            https://podcasts.apple.com/gb/podcast/the-lantern-hour/id1111111
            The Lantern Hour
            https://quiet.example.org/podcast.rss

            """)
        #expect(shows.count == 4, "blank and repeated lines are skipped")
        #expect(shows[0].feedURL?.host() == "quiet.example.org")
        #expect(shows[1].link?.absoluteString == "https://open.spotify.com/show/abc123")
        #expect(shows[2].link?.host() == "podcasts.apple.com")
        #expect(shows[3].title == "The Lantern Hour" && shows[3].feedURL == nil)
    }

    @Test func everyAppHasStepsAndAWayIn() {
        #expect(PodcastImportApp.allCases.count == 7)
        for app in PodcastImportApp.allCases {
            #expect(!app.steps.isEmpty && !app.title.isEmpty && !app.fileButton.isEmpty)
        }
        #expect(PodcastImportApp.apple.pastePrompt == nil && PodcastImportApp.spotify.pastePrompt != nil)
        #expect(PodcastImportApp.appleLibraryFolder.path.hasSuffix("groups.com.apple.podcasts/Documents"))
    }
}

// MARK: - The checklist

@Suite struct PodcastImportPreviewTests {
    @Test func rowsMarkFollowedDuplicatesAndMissingFeeds() throws {
        var shows = try PodcastOPML.parse(Data(ImportFixtures.pocketCasts.utf8))
        shows.append(PodcastImportShow(title: "Only On Spotify", problem: PodcastImportResolver.spotifyOnly))
        let followed: Set<String> = [FeedAddress.identity("https://quiet.example.org/podcast.rss")]
        let rows = PodcastImportPreview.rows(shows, followed: followed)
        #expect(rows.count == 3, "the second Quiet Signals is the same feed")
        #expect(rows[0].status == .following)
        #expect(rows[1].status == .new && rows[1].feedURL?.scheme == "https", "http is read as https")
        #expect(rows[2].status == .unavailable(PodcastImportResolver.spotifyOnly) && rows[2].feedURL == nil)
        #expect(rows[0].detail.contains("Already following"))
        #expect(PodcastImportPreview.summary(rows) == "1 new show · 1 already followed · 1 without a public feed")
    }

    @Test func followingAddsPodcastsAndAllowsTheirSites() throws {
        let store = try CounterphaseStore.inMemory()
        let shows = try PodcastOPML.parse(Data(ImportFixtures.overcast.utf8))
        let rows = PodcastImportPreview.rows(shows, followed: PodcastImportRow.followed(in: store))
        #expect(rows.allSatisfy { $0.isNew })
        #expect(PodcastImportRow.follow(rows, in: store, now: Date(timeIntervalSince1970: 1_796_137_200)) == 2)
        let feeds = try FeedStore(store.db).feeds()
        #expect(feeds.count == 2 && feeds.allSatisfy { $0.kind == .podcast })
        #expect(Set(FeedStore.allowedHosts(store)).isSuperset(of: ["lantern.example.org", "fieldnotes.example.net"]))
        // A second import sees them as followed.
        let again = PodcastImportPreview.rows(shows, followed: PodcastImportRow.followed(in: store))
        #expect(again.allSatisfy { $0.status == .following })
    }

    @Test func followingHundredsIsOneBatchOffTheMainThread() async throws {
        let store = try CounterphaseStore.inMemory()
        try FeedStore.allow(hosts: ["kept.example.org"], in: store)
        let rows = (0..<300).map { i in
            PodcastImportRow(id: "show\(i)", title: "Show \(i)", feedURL: URL(string: "https://host\(i % 30).example.org/show\(i).rss"),
                             publisher: "", status: .new, played: 0, unplayed: 0)
        } + [PodcastImportRow(id: "old", title: "Followed", feedURL: URL(string: "https://kept.example.org/a.rss"), publisher: "",
                              status: .following, played: 0, unplayed: 0)]
        let n = await PodcastImportRow.followInBackground(rows, in: store, now: Date(timeIntervalSince1970: 1_796_137_200))
        #expect(n == 300)
        let feeds = try FeedStore(store.db).feeds()
        #expect(feeds.count == 300 && feeds.allSatisfy { $0.kind == .podcast } && feeds.contains { $0.title == "Show 7" })
        let hosts = Set(FeedStore.allowedHosts(store))
        #expect(hosts.count == 31 && hosts.contains("host29.example.org") && hosts.contains("kept.example.org"), "earlier sites kept")
        // Again: nothing new.
        #expect(await PodcastImportRow.followInBackground(rows, in: store, now: Date(timeIntervalSince1970: 1_796_137_200)) == 0)
    }
}

// MARK: - Matching shows to public feeds

@Suite struct PodcastImportResolverTests {
    static let lanternSearch = ImportFixtures.search([
        ("Lantern Hour Clips", "Someone Else", "https://clips.example.org/feed"),
        ("The Lantern Hour", "Lantern Media", "https://lantern.example.org/feed.xml"),
    ])

    @Test func spotifyShowsAreMatchedOrCalledExclusive() async throws {
        let http = ImportHTTP([
            ("https://itunes.apple.com/search?media=podcast&term=The%20Lantern%20Hour", 200, Self.lanternSearch),
            ("https://itunes.apple.com/search?media=podcast&term=Only%20On%20Spotify", 200,
             ImportFixtures.search([("Only On Spotify Reactions", "Fan Club", "https://fans.example.net/rss")])),
        ])
        let pauses = ImportPauses()
        let resolver = PodcastImportResolver(http: http, sleep: { pauses.sleep($0) })
        let shows = try SpotifyLibrary.parse(Data(ImportFixtures.spotify.utf8))
        let done = ImportProgress()
        let out = await resolver.resolve(shows, fromSpotify: true) { n, total in done.set(n, total) }
        #expect(out[0].feedURL?.absoluteString == "https://lantern.example.org/feed.xml")
        #expect(out[1].feedURL == nil && out[1].problem == PodcastImportResolver.spotifyOnly)
        #expect(http.urls.count == 2 && http.urls.allSatisfy { $0.host() == "itunes.apple.com" })
        // Polite: a pause between requests, none before the first.
        #expect(pauses.all == [PodcastImportResolver.defaultSpacing])
        #expect(done.value == (2, 2))
        let rows = PodcastImportPreview.rows(out, followed: [])
        #expect(rows.map(\.isNew) == [true, false])
    }

    @Test func aBusyDirectoryIsAskedOnceMoreThenReported() async {
        let http = ImportHTTP()
        http.add("https://itunes.apple.com/search", 429, "", retryAfter: 5)
        http.add("https://itunes.apple.com/search", 200, Self.lanternSearch)
        let pauses = ImportPauses()
        let resolver = PodcastImportResolver(http: http, spacing: .seconds(1), sleep: { pauses.sleep($0) })
        let out = await resolver.resolve([PodcastImportShow(title: "The Lantern Hour")])
        #expect(out[0].feedURL?.host() == "lantern.example.org")
        #expect(pauses.all == [.seconds(5), .seconds(1)], "waits Retry-After, then the usual pause")

        let busy = ImportHTTP([("https://itunes.apple.com/", 503, "")])
        let still = await PodcastImportResolver(http: busy, sleep: { _ in }).resolve([PodcastImportShow(title: "The Lantern Hour")])
        #expect(still[0].problem == PodcastImportResolver.busy && busy.urls.count == 2)
        let offline = await PodcastImportResolver(http: ImportHTTP([("https://itunes.apple.com/", 500 + 4, "")]), sleep: { _ in })
            .resolve([PodcastImportShow(title: "The Lantern Hour")])
        #expect(offline[0].problem == PodcastImportResolver.unreachable)
    }

    @Test func pastedSpotifyAndAppleLinksAreLookedUp() async {
        let http = ImportHTTP([
            ("https://open.spotify.com/oembed", 200, #"{"title": "The Lantern Hour", "type": "rich"}"#),
            ("https://itunes.apple.com/search", 200, Self.lanternSearch),
            ("https://itunes.apple.com/lookup?id=3333333", 200,
             ImportFixtures.search([("Quiet Signals", "Quiet Co", "https://quiet.example.org/podcast.rss")])),
        ])
        let shows = PodcastPasted.parse("https://open.spotify.com/show/abc123\nhttps://podcasts.apple.com/gb/podcast/quiet/id3333333")
        let out = await PodcastImportResolver(http: http, sleep: { _ in }).resolve(shows)
        #expect(out[0].title == "The Lantern Hour" && out[0].feedURL?.host() == "lantern.example.org")
        #expect(out[1].title == "Quiet Signals" && out[1].feedURL?.host() == "quiet.example.org")
        #expect(http.urls.first?.absoluteString == "https://open.spotify.com/oembed?url=https://open.spotify.com/show/abc123")
    }

    @Test func showsWithAFeedNeedNoRequest() async {
        let http = ImportHTTP()
        let out = await PodcastImportResolver(http: http, sleep: { _ in }).resolve(try! PodcastOPML.parse(Data(ImportFixtures.overcast.utf8)))
        #expect(out.count == 2 && http.urls.isEmpty)
    }

    @Test func matchingIgnoresCaseAccentsAndALeadingThe() {
        let found = [PodcastShow(name: "Lantern Hour!", publisher: "Other", feedURL: URL(string: "https://a.example.org/f")!),
                     PodcastShow(name: "The Lantern Hour", publisher: "Lantern Media", feedURL: URL(string: "https://b.example.org/f")!)]
        #expect(PodcastImportResolver.best(found, title: "lantern hour", publisher: "Lantern Media")?.feedURL.host() == "b.example.org")
        #expect(PodcastImportResolver.best(found, title: "Lantern Hour", publisher: "")?.feedURL.host() == "a.example.org")
        #expect(PodcastImportResolver.best(found, title: "Café Talk", publisher: "") == nil)
        let cafe = [PodcastShow(name: "Cafe Talk Weekly", publisher: "Café Co", feedURL: URL(string: "https://c.example.org/f")!)]
        #expect(PodcastImportResolver.best(cafe, title: "Café Talk", publisher: "Cafe Co") != nil, "same publisher, one name inside the other")
        #expect(PodcastImportResolver.best(cafe, title: "Café Talk", publisher: "") == nil)
    }
}

final class ImportProgress: @unchecked Sendable {
    let lock = NSLock()
    private var v = (0, 0)
    func set(_ a: Int, _ b: Int) { lock.withLock { v = (a, b) } }
    var value: (Int, Int) { lock.withLock { v } }
}

// MARK: - The sheet's model

@MainActor @Suite struct PodcastImportModelTests {
    func model(_ http: ImportHTTP = ImportHTTP(), followed: Set<String> = [], added: Box<[PodcastImportRow]> = Box([])) -> PodcastImportModel {
        PodcastImportModel(resolver: PodcastImportResolver(http: http, sleep: { _ in }), followed: { followed },
                           add: { rows in added.value = rows; return rows.count })
    }

    @Test func previewTicksNewShowsAndImportsTheChosen() async throws {
        let added = Box<[PodcastImportRow]>([])
        let m = model(followed: [FeedAddress.identity("https://quiet.example.org/podcast.rss")], added: added)
        m.choose(.pocketCasts)
        #expect(m.stage == .source(.pocketCasts))
        await m.review(try PodcastOPML.parse(Data(ImportFixtures.pocketCasts.utf8)))
        #expect(m.stage == .preview)
        #expect(m.rows.count == 2 && m.selectable.count == 1 && m.allSelected)
        m.setAll(false)
        #expect(m.selected.isEmpty)
        m.toggle(m.rows[0])            // already followed: can't be ticked
        #expect(m.selected.isEmpty)
        m.toggle(m.rows[1])
        #expect(m.allSelected)
        await m.importSelected()
        #expect(!m.importing)
        #expect(added.value.map(\.title) == ["Plain HTTP"])
        if case .finished(let text) = m.stage { #expect(text.contains("Following 1 show")) } else { Issue.record("not finished") }
    }

    @Test func spotifyReviewResolvesThenPreviews() async throws {
        let http = ImportHTTP([("https://itunes.apple.com/search?media=podcast&term=The%20Lantern%20Hour", 200, PodcastImportResolverTests.lanternSearch),
                               ("https://itunes.apple.com/search", 200, ImportFixtures.search([]))])
        let m = model(http)
        m.choose(.spotify)
        await m.review(try SpotifyLibrary.parse(Data(ImportFixtures.spotify.utf8)))
        #expect(m.stage == .preview)
        #expect(m.rows.map(\.isNew) == [true, false])
        #expect(m.rows[1].detail.contains("Spotify exclusive"))
        #expect(m.summary == "1 new show · 1 without a public feed")
    }

    @Test func emptyPasteSaysSoAndBackReturns() {
        let m = model()
        m.choose(.other)
        m.pasted = "   \n  "
        m.loadPasted()
        #expect(m.problem != nil && m.stage == .source(.other))
        m.back()
        #expect(m.stage == .choose && m.app == nil)
    }

    @Test func fileReadingFollowsTheApp() throws {
        let dir = try tempDir("model-files")
        let list = dir.appending(path: "list.txt")
        try Data("https://quiet.example.org/podcast.rss\n".utf8).write(to: list)
        #expect(try PodcastImportModel.read(list, for: .other).count == 1, "a plain list saved as text works for Other")
        let json = dir.appending(path: "YourLibrary.json")
        try Data(ImportFixtures.spotify.utf8).write(to: json)
        #expect(try PodcastImportModel.read(json, for: .spotify).count == 2)
        #expect(throws: PodcastImportError.notOPML) { try PodcastImportModel.read(json, for: .overcast) }
    }
}
