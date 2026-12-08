// R3-C: Telegram public channels (t.me/s parsing), the refresher's pace, backoff and consent gate, Telegram messages derivation from a fake client, and credential handling. Invented data only.

import Testing
import CounterphaseCore
import Foundation
import GRDB
import CounterphaseStore
@testable import CounterphaseUI

// MARK: - Fixtures

enum R3CFixtures {
    static let channelPage = """
    <!DOCTYPE html><html><head><meta property="og:title" content="Garden Bulletin"></head><body>
    <div class="tgme_channel_info_header"><div class="tgme_channel_info_header_title"><span dir="auto">Garden Bulletin</span></div></div>
    <section class="tgme_channel_history js-message_history">
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="gardenbulletin/101" data-view="x">
        <div class="tgme_widget_message_bubble">
          <div class="tgme_widget_message_text js-message_text" dir="auto">Seed swap moves to the library on <b>Saturday</b>.<br/>Bring envelopes &amp; labels.</div>
          <div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/gardenbulletin/101"><time datetime="2026-11-30T09:15:00+00:00" class="time">09:15</time></a></div>
        </div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="gardenbulletin/102">
        <div class="tgme_widget_message_bubble">
          <div class="tgme_widget_message_forwarded_from accent_color">Forwarded from <a class="tgme_widget_message_forwarded_from_name" href="https://t.me/compostclub"><span dir="auto">Compost Club</span></a></div>
          <div class="tgme_widget_message_text js-message_text" dir="auto">Leaf mould takes two years. Start a bag now.</div>
          <div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/gardenbulletin/102"><time datetime="2026-11-30T11:00:00+00:00" class="time">11:00</time></a></div>
        </div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="gardenbulletin/103">
        <div class="tgme_widget_message_bubble">
          <a class="tgme_widget_message_photo_wrap blured" href="https://t.me/gardenbulletin/103" style="background-image:url('https://cdn.example.org/a.jpg')"><div class="tgme_widget_message_photo"></div></a>
          <div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/gardenbulletin/103"><time datetime="2026-11-30T12:00:00+00:00" class="time">12:00</time></a></div>
        </div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="gardenbulletin/104">
        <div class="tgme_widget_message_bubble">
          <div class="tgme_widget_message_poll"><div class="tgme_widget_message_poll_question">Which day suits the work party?</div></div>
          <div class="tgme_widget_message_footer"><time datetime="2026-11-30T13:00:00+00:00" class="time">13:00</time></div>
        </div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="gardenbulletin/105">
        <div class="tgme_widget_message_bubble">
          <a class="tgme_widget_message_reply" href="https://t.me/gardenbulletin/101"><div class="tgme_widget_message_author">Garden Bulletin</div><div class="tgme_widget_message_text js-message_text">Seed swap moves to the library</div></a>
          <div class="tgme_widget_message_text js-message_text" dir="auto">Update: doors open at ten.</div>
          <div class="tgme_widget_message_footer"><time datetime="2026-11-30T14:00:00+00:00" class="time">14:00</time></div>
        </div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message service_message js-widget_message" data-post="gardenbulletin/106">
        <div class="tgme_widget_message_bubble"><div class="tgme_widget_message_footer"><time datetime="2026-11-30T15:00:00+00:00">15:00</time></div></div></div></div>
    </section></body></html>
    """

    /// A profile page (private channel or a person): no channel header, no posts.
    static let profilePage = """
    <html><head><meta property="og:title" content="Someone"></head><body><div class="tgme_page"><div class="tgme_page_title">Someone</div></div></body></html>
    """

}

/// Scripted answers per host; records every request.
final class FakeConnectionHTTP: ConnectionHTTP, @unchecked Sendable {
    var answers: [String: ConnectionHTTPResponse]
    private(set) var requests: [(URL, [String: String])] = []
    private let lock = NSLock()
    init(_ answers: [String: ConnectionHTTPResponse]) { self.answers = answers }

    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        lock.withLock {
            requests.append((url, headers))
            return answers[url.host() ?? ""] ?? ConnectionHTTPResponse(status: 404, data: Data())
        }
    }
    var count: Int { lock.withLock { requests.count } }
}

// MARK: - Addresses

@Suite struct R3CAddressTests {
    @Test func telegramNames() {
        #expect(ConnectionAddress.telegramChannel("@gardenbulletin") == "gardenbulletin")
        #expect(ConnectionAddress.telegramChannel("https://t.me/gardenbulletin") == "gardenbulletin")
        #expect(ConnectionAddress.telegramChannel("t.me/s/gardenbulletin") == "gardenbulletin")
        #expect(ConnectionAddress.telegramChannel("https://t.me/gardenbulletin/101") == "gardenbulletin")
        #expect(ConnectionAddress.telegramChannel("telegram.me/garden_bulletin?x=1") == "garden_bulletin")
        #expect(ConnectionAddress.telegramChannel("abc") == nil)               // too short
        #expect(ConnectionAddress.telegramChannel("1garden") == nil)           // must start with a letter
        #expect(ConnectionAddress.telegramChannel("https://example.org/x") == nil)
    }

    @Test func storedAddressesRoundTrip() {
        let t = ConnectionAddress.url(.telegramChannel, name: "gardenbulletin")
        #expect(t.absoluteString == "https://t.me/s/gardenbulletin")
        #expect(ConnectionAddress.connection(of: t)?.kind == .telegramChannel)
        #expect(!ConnectionAddress.handles(URL(string: "https://fernwood.example.org/feed")!))
    }
}

// MARK: - t.me/s parsing

@Suite struct TelegramChannelParserTests {
    @Test func postsForwardsAndMedia() throws {
        let feed = try TelegramChannelParser.parse(R3CFixtures.channelPage, channel: "gardenbulletin")
        #expect(feed.title == "Garden Bulletin")
        #expect(feed.entries.map(\.guid) == ["gardenbulletin/101", "gardenbulletin/102", "gardenbulletin/103", "gardenbulletin/104", "gardenbulletin/105"])

        let text = feed.entries[0]
        #expect(text.text == "Seed swap moves to the library on Saturday. Bring envelopes & labels.")
        #expect(text.title == "Seed swap moves to the library on Saturday.")
        #expect(text.link == "https://t.me/gardenbulletin/101")
        #expect(text.author == "Garden Bulletin")
        #expect(text.published == ISO8601DateFormatter().date(from: "2026-11-30T09:15:00Z"))

        let forward = feed.entries[1]
        #expect(forward.text == "Forwarded from Compost Club. Leaf mould takes two years. Start a bag now.")
        #expect(forward.title == "Leaf mould takes two years.")

        let photo = feed.entries[2]
        #expect(photo.text == "Photo")
        #expect(photo.title == "Photo from Garden Bulletin")

        #expect(feed.entries[3].text == "Poll: Which day suits the work party?")
        // The quoted reply is not mistaken for the post's own text.
        #expect(feed.entries[4].text == "Update: doors open at ten.")
    }

    @Test func profilePageIsNotAChannel() {
        #expect(throws: FeedParseError.notAFeed) { try TelegramChannelParser.parse(R3CFixtures.profilePage, channel: "someone") }
    }

    @Test func emptyChannelHasNoEntries() throws {
        let html = #"<div class="tgme_channel_info_header_title"><span>Quiet Channel</span></div>"#
        let feed = try TelegramChannelParser.parse(html, channel: "quietchannel")
        #expect(feed.title == "Quiet Channel")
        #expect(feed.entries.isEmpty)
    }

    @Test func headlineCutsAtAWord() {
        let long = String(repeating: "word ", count: 40)
        let h = TelegramChannelParser.headline(long)
        #expect(h.hasSuffix("…"))
        #expect(h.count <= 111)
    }
}

// MARK: - Refresher: pace, consent, backoff

@Suite struct ConnectionRefresherTests {
    let t0 = Date(timeIntervalSince1970: 1_780_000_000)

    func setup() throws -> (CounterphaseStore, Int64) {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let tg = try feeds.add(ConnectionAddress.url(.telegramChannel, name: "gardenbulletin"), kind: .post, title: "@gardenbulletin", now: t0)
        return (store, tg)
    }

    func items(_ store: CounterphaseStore, _ feed: Int64) throws -> Int {
        try store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM feed_item WHERE feed_id = ?", arguments: [feed]) ?? 0 }
    }

    @Test func nothingWithoutConsent() async throws {
        let (store, _) = try setup()
        let http = FakeConnectionHTTP([:])
        #expect(await ConnectionRefresher(store: store, http: http).refresh(now: t0) == 0)
        #expect(http.count == 0)
    }

    @Test func fetchesStoresAndRespectsPace() async throws {
        let (store, tg) = try setup()
        try FeedStore.allow("t.me", in: store)
        let http = FakeConnectionHTTP(["t.me": ConnectionHTTPResponse(status: 200, data: Data(R3CFixtures.channelPage.utf8))])
        let refresher = ConnectionRefresher(store: store, http: http)
        let pageNow = ISO8601DateFormatter().date(from: "2026-11-30T16:00:00Z")!
        #expect(await refresher.refresh(now: pageNow) == 1)
        #expect(try items(store, tg) == 5)
        // The generic feed refresher leaves these alone even with the hosts allowed.
        let generic = FeedRefresher(store: store, fetcher: R3CNeverFetcher())
        #expect(await generic.refresh(now: pageNow, force: true) == 0)
        // Telegram is due again after an hour.
        #expect(refresher.due(now: pageNow.addingTimeInterval(30 * 60)).isEmpty)
        #expect(refresher.due(now: pageNow.addingTimeInterval(61 * 60)).map(\.kind) == [.telegramChannel])
        // Items are floored like any feed's.
        let unfloored = try await store.db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM feed_item WHERE gist_model IS NULL") }
        #expect(unfloored == 0)
    }

    @Test func backsOffOnRefusalAcrossTheHost() async throws {
        let (store, first) = try setup()
        let second = try FeedStore(store.db).add(ConnectionAddress.url(.telegramChannel, name: "compostclub"), kind: .post, now: t0)
        try FeedStore.allow("t.me", in: store)
        let http = FakeConnectionHTTP(["t.me": ConnectionHTTPResponse(status: 429, data: Data(), retryAfter: 6 * 3600)])
        let refresher = ConnectionRefresher(store: store, http: http)
        #expect(await refresher.refresh(now: t0) == 0)
        #expect(http.count == 1)                                     // the second channel was not asked
        let states = ConnectionStore(store.db)
        let s1 = try states.state(first), s2 = try states.state(second)
        #expect(s1.nextAt == t0.addingTimeInterval(6 * 3600))        // Retry-After honoured over the one-hour interval
        #expect(s2.nextAt == s1.nextAt)
        #expect(s1.status == "Telegram isn't responding; Counterphase will try again later")
        let feed = try FeedStore(store.db).feeds().first { $0.id == first }
        #expect(feed?.error == "Telegram isn't responding; Counterphase will try again later")
        // Not asked again before then; doubled after a second refusal.
        #expect(refresher.due(now: t0.addingTimeInterval(3600)).isEmpty)
        http.answers["t.me"] = ConnectionHTTPResponse(status: 403, data: Data())
        let t1 = t0.addingTimeInterval(6 * 3600)
        await refresher.refresh(now: t1)
        #expect(try states.state(first).nextAt == t1.addingTimeInterval(2 * 3600))
        // A success clears the backoff.
        http.answers["t.me"] = ConnectionHTTPResponse(status: 200, data: Data(R3CFixtures.channelPage.utf8))
        let t2 = t1.addingTimeInterval(2 * 3600)
        #expect(await refresher.refresh(now: t2) == 2)
        #expect(try states.state(first).failures == 0)
        #expect(try FeedStore(store.db).feeds().first { $0.id == first }?.error == nil)
    }

    @Test func backoffStopsAtADay() {
        let (next, _) = ConnectionRefresher.backoff(ConnectionError.notResponding(status: 429, retryAfter: nil), kind: .telegramChannel, failures: 9, now: t0)
        #expect(next == t0.addingTimeInterval(ConnectionRefresher.maxBackoff))
        let (gone, text) = ConnectionRefresher.backoff(ConnectionError.notFound, kind: .telegramChannel, failures: 1, now: t0)
        #expect(gone == t0.addingTimeInterval(86_400))
        #expect(text.contains("no public preview"))
    }
}

struct R3CNeverFetcher: FeedFetching {
    func fetch(_ url: URL, etag: String?, lastModified: String?) async throws -> FeedResponse {
        Issue.record("the generic refresher fetched \(url)")
        return FeedResponse(data: nil)
    }
}

// MARK: - Telegram messages: derivation from a fake client

@Suite struct TelegramDerivationTests {
    static let now = Date(timeIntervalSince1970: 1_780_000_000)
    static func ago(_ h: Double) -> Date { now.addingTimeInterval(-h * 3600) }
    static func msg(_ id: Int64, _ chat: Int64, from: Int64, _ name: String, out: Bool = false, _ h: Double, _ text: String, mention: Bool = false) -> TelegramMessage {
        TelegramMessage(id: id, chatID: chat, senderID: out ? 1 : from, senderName: out ? "Reader" : name, outgoing: out, date: ago(h), text: text, mentionsMe: mention)
    }

    static func client() -> InMemoryTelegramClient {
        let chats = [
            TelegramChat(id: 11, title: "Noor Halloway", kind: .direct(userID: 101)),
            TelegramChat(id: 12, title: "Unknown Seller", kind: .direct(userID: 102)),
            TelegramChat(id: 13, title: "Tomas Reyna", kind: .direct(userID: 103)),
            TelegramChat(id: 14, title: "Ines Vale", kind: .direct(userID: 104), muted: true),
            TelegramChat(id: 15, title: "Kit Moreau", kind: .direct(userID: 105)),
            TelegramChat(id: 16, title: "Oskar Lind", kind: .direct(userID: 106)),
            TelegramChat(id: 17, title: "Lee Ashdown", kind: .direct(userID: 107)),
            TelegramChat(id: 21, title: "Allotment committee", kind: .group),
            TelegramChat(id: 22, title: "Choir altos", kind: .group),
            TelegramChat(id: 23, title: "Old project", kind: .group, archived: true),
            TelegramChat(id: 31, title: "Weather Bot", kind: .bot),
            TelegramChat(id: 41, title: "Town News", kind: .channel),
        ]
        var m: [Int64: [TelegramMessage]] = [
            // Replied before, then two unanswered over a day: waiting.
            11: [msg(1, 11, from: 101, "Noor", 72, "Hi!"), msg(2, 11, from: 0, "", out: true, 70, "Hello"),
                 msg(3, 11, from: 101, "Noor", 30, "Did you get the plot map?"), msg(4, 11, from: 101, "Noor", 26, "Can you send it before Saturday?")],
            // Never answered: a stranger, not waiting.
            12: [msg(5, 12, from: 102, "Seller", 10, "Great offer for you")],
            // Last word is the reader's: not waiting.
            13: [msg(6, 13, from: 103, "Tomas", 10, "Thursday?"), msg(7, 13, from: 0, "", out: true, 9, "Yes")],
            // Muted: not waiting.
            14: [msg(8, 14, from: 0, "", out: true, 50, "Hi"), msg(9, 14, from: 104, "Ines", 10, "Hello?")],
            // Too fresh (30 minutes).
            15: [msg(10, 15, from: 0, "", out: true, 50, "Hi"), msg(11, 15, from: 105, "Kit", 0.5, "Call later?")],
            // Gone cold (20 days).
            16: [msg(12, 16, from: 0, "", out: true, 600, "Hi"), msg(13, 16, from: 106, "Oskar", 480, "Ok")],
            // Never answered, but a favourite: waiting.
            17: [msg(14, 17, from: 107, "Lee", 5, "Are the keys with you?")],
            31: [msg(15, 31, from: 999, "Bot", 3, "Rain later")],
        ]
        var group: [TelegramMessage] = (0..<11).map { i in msg(100 + Int64(i), 21, from: 200 + Int64(i % 3), "Member \(i % 3)", Double(i) + 1, "Trough update \(i)") }
        group.append(msg(150, 21, from: 201, "Member 1", 2.5, "Is anyone free on Friday morning to move the troughs?"))
        group.append(msg(151, 21, from: 0, "", out: true, 2, "I'll check"))
        group.append(msg(152, 21, from: 202, "Member 2", 40, "Old news"))              // outside the 24 h window
        m[21] = group
        m[22] = [msg(160, 22, from: 300, "Alto", 6, "Practice notes are up"), msg(161, 22, from: 301, "Alto 2", 5, "@reader can you bring the folder?", mention: true)]
        m[23] = [msg(170, 23, from: 400, "Former", 1, "Anyone?")]
        let c = InMemoryTelegramClient(chats: chats, messages: m)
        return c
    }

    @Test func waitingOnYou() async throws {
        let c = Self.client()
        await c.setReady()
        let s = try await TelegramDerive.read(c, favourites: [107], now: Self.now)
        #expect(s.waiting.map(\.person) == ["Noor Halloway", "Lee Ashdown"])   // oldest first
        let noor = try #require(s.waiting.first)
        #expect(noor.unanswered == 2)
        #expect(noor.text == "Can you send it before Saturday?")
        #expect(noor.since == Self.ago(30))
        #expect(noor.why(now: Self.now) == "2 messages from yesterday are still unanswered")
        #expect(noor.openURL?.absoluteString == "tg://openmessage?user_id=101")
        // Channels and archived chats are never read for history; bots are, to be judged as agents (2 December 2026).
        let calls = await c.calls
        #expect(calls.filter { $0 == "history" }.count == 10)
        #expect(Set(calls).isSubset(of: ["chats", "history"]))   // reads only: nothing sent, nothing marked read
    }

    @Test func notNowUntilTheyWriteAgain() async throws {
        let c = Self.client()
        await c.setReady()
        var s = try await TelegramDerive.read(c, favourites: [107], dismissed: [11: Self.ago(1)], now: Self.now)
        #expect(!s.waiting.contains { $0.chatID == 11 })
        s = try await TelegramDerive.read(c, favourites: [107], dismissed: [11: Self.ago(28)], now: Self.now)
        #expect(s.waiting.contains { $0.chatID == 11 })   // a newer message came after "Not now"
    }

    @Test func groupDigests() async throws {
        let c = Self.client()
        await c.setReady()
        // Noise cancellation: a group shows only with a mention or reply, a priority contact, or the model's say. With AI
        // off the allotment's chatter (a question to everyone) is held.
        let quiet = try await TelegramDerive.read(c, now: Self.now)
        #expect(quiet.digests.map(\.title) == ["Choir altos"])
        let s = try await TelegramDerive.read(c, judge: FridayJudge(), now: Self.now)
        #expect(s.digests.map(\.title) == ["Choir altos", "Allotment committee"])   // a mention first
        let allot = try #require(s.digests.first { $0.chatID == 21 })
        #expect(allot.count == 12)
        #expect(allot.line == "12 messages in Allotment committee; one asks about Friday")
        let choir = try #require(s.digests.first { $0.chatID == 22 })
        #expect(choir.line == "2 messages in Choir altos; you're mentioned; one asks “@reader can you bring the folder?”")
        #expect(!s.digests.contains { $0.chatID == 23 })   // archived
    }

    struct FridayJudge: NoiseJudge {
        func judge(_ text: NoiseText) async -> NoiseVerdict? {
            text.title.contains("Friday") ? NoiseVerdict(.needsYou, "Needs you: model", basis: .model) : nil
        }
    }

    @Test func askPhrases() {
        #expect(TelegramDerive.askPhrase("Can someone tell me about the new boiler rules?") == "asks about the new boiler rules")
        #expect(TelegramDerive.askPhrase("Who's coming tomorrow?") == "asks about tomorrow")
        #expect(TelegramDerive.askPhrase("Lunch?") == "asks “Lunch?”")
    }
}

// MARK: - Credentials and sign-in

@MainActor @Suite struct TelegramCredentialTests {
    static let hash = "0123456789abcdef0123456789abcdef"

    @Test func validation() {
        guard case .success(let c) = TelegramCredentialStore.validate(apiID: " 1234567 ", apiHash: Self.hash.uppercased()) else {
            Issue.record("valid credentials rejected"); return
        }
        #expect(c.apiID == 1_234_567 && c.apiHash == Self.hash)
        #expect(TelegramCredentialStore.validate(apiID: "12a", apiHash: Self.hash) == .failure(.apiID))
        #expect(TelegramCredentialStore.validate(apiID: "12", apiHash: "short") == .failure(.apiHash))
        #expect(!TelegramCredentialStore.Problem.apiHash.description.contains("short"))
    }

    @Test func neverPrinted() {
        let c = TelegramAPICredentials(apiID: 1_234_567, apiHash: Self.hash)
        for text in [String(describing: c), String(reflecting: c), "\(c)", "\([c])"] {
            #expect(!text.contains(Self.hash) && !text.contains("1234567"), "leaked in \(text)")
        }
        let line = TelegramLog.redact("start api_hash=\(Self.hash) phone +1 202-555-0103 code 12345 pw hunter22", secrets: ["hunter22"])
        #expect(!line.contains(Self.hash) && !line.contains("555-0103") && !line.contains("12345") && !line.contains("hunter22"))
    }

    @Test func signInFlowKeepsSecretsOutOfStateAndNotices() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("r3c-tg-\(UUID().uuidString)")
        let secrets = InMemoryTelegramSecrets()
        let client = TelegramDerivationTests.client()
        await client.setPassword("garden-gate-7")
        let store = try CounterphaseStore.inMemory()
        let tg = TelegramConnection(client: client, secrets: secrets, store: store, databaseDirectory: dir, now: { TelegramDerivationTests.now })
        var waiting: [TelegramWaiting] = []
        tg.waitingChanged = { waiting = $0 }
        #expect(tg.auth == .needsCredentials)

        tg.apiIDDraft = "1234567"; tg.apiHashDraft = Self.hash
        await tg.saveCredentials()
        #expect(tg.apiHashDraft.isEmpty && tg.apiIDDraft.isEmpty)
        #expect(try secrets.get(TelegramCredentialStore.apiHashAccount) == Self.hash)
        await tg.connect()
        #expect(tg.auth == .waitingForPhone)
        // The database key exists only in the Keychain; the folder is in the container (here a temporary one).
        let key = try #require(try secrets.get(TelegramCredentialStore.databaseKeyAccount))
        #expect(Data(base64Encoded: key)?.count == 32)
        #expect(FileManager.default.fileExists(atPath: dir.path))

        tg.phoneDraft = "+1 202-555-0103"
        await tg.submitPhone()
        tg.codeDraft = "99999"
        await tg.submitCode()
        #expect(tg.notice == "That code did not work. Ask for a new one and try again.")
        #expect(tg.codeDraft.isEmpty)
        tg.codeDraft = "12345"
        await tg.submitCode()
        #expect(tg.auth == .waitingForPassword(hint: ""))
        tg.passwordDraft = "garden-gate-7"
        await tg.submitPassword()
        #expect(tg.auth.isReady)
        #expect(tg.passwordDraft.isEmpty)
        #expect(tg.isConnected)
        #expect(waiting.map(\.chatID) == [11, 17])   // replied before; a direct question from a stranger
        for text in [tg.notice ?? "", tg.statusLine] {
            #expect(!text.contains(Self.hash) && !text.contains("7700") && !text.contains("garden-gate"))
        }

        // "Not now" persists in the store, never in the Keychain.
        for w in tg.snapshot.waiting { tg.dismiss(w) }
        #expect(tg.snapshot.waiting.isEmpty && waiting.isEmpty)

        // Log out and Forget: database folder, credentials and key gone.
        await tg.forget()
        #expect(!FileManager.default.fileExists(atPath: dir.path))
        #expect(secrets.accounts.isEmpty)
        #expect(tg.auth == .needsCredentials)
        #expect(await client.calls.contains("logout"))
    }

    @Test func thisBuildSaysWhyItCannotConnect() async {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("r3c-tg-\(UUID().uuidString)")
        let tg = TelegramConnection(client: UnavailableTelegramClient(), secrets: InMemoryTelegramSecrets(), store: nil, databaseDirectory: dir)
        tg.apiIDDraft = "1234567"; tg.apiHashDraft = Self.hash
        await tg.saveCredentials()
        try? FileManager.default.removeItem(at: dir)
        #expect(tg.auth == .unavailable(UnavailableTelegramClient.reason))
        #expect(tg.hasCredentials)
    }
}

extension InMemoryTelegramClient {
    func setPassword(_ p: String) { password = p }
}
