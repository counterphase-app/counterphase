// How For you learns, 4 December 2026: something new now and then in For you, newsletters in Mail teaching Feeds at
// half the weight (domain matching, and what is stored), and reading time in place of "read or not" in both readers
// (pausing when the window loses key). Synthetic names and example.org addresses only; no model, window or network.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

private func item(_ id: Int64, source: String, score: Int? = 3, hours: Double = 2) -> SocialItem {
    var i = SocialItem(id: id, feedID: id, creator: source, title: "Story \(id)", link: URL(string: "https://example.org/\(id)"),
                       published: now.addingTimeInterval(-hours * 3600), text: "Some text \(id).", kind: .blog)
    i.sourceTitle = source
    i.relevance = score
    return i
}

private func forYou(_ rows: [FeedRow]) -> [FeedRow] { rows.filter { $0.context?.section == .forYou } }

private func feed(_ id: Int64, _ title: String, site: String?, url: String) -> FeedSource {
    var f = FeedSource(id: id, url: URL(string: url)!, title: title, kind: .blog)
    f.site = site.flatMap(URL.init(string:))
    return f
}

private func newsletter(_ id: Int64, from: String = "Harbour Weekly", addr: String = "letters@news.example.org",
                        subject: String = "Issue 12: the quay works", unread: Bool = true) -> MailItem {
    MailItem(id: id, from: from, addr: addr, subject: subject, ts: Int(now.timeIntervalSince1970), unread: unread,
             category: .newsletter, kind: .content)
}

/// A clock the tests move by hand, readable from @Sendable closures.
final class FeedLearningHands: @unchecked Sendable {
    var t = now
    func move(_ s: TimeInterval) { t = t.addingTimeInterval(s) }
}

@MainActor @Suite struct FeedLearningSourcesTests {
    // MARK: Something new now and then

    /// Eight items from a source already read (rank about 3.7), four from sources never read (rank 2).
    func exploreFixture() -> (items: [SocialItem], learning: FeedLearning, signals: [FeedSignal]) {
        let at = Int(now.timeIntervalSince1970)
        let signals = [FeedSignal(ts: at, itemID: 90, source: "Lantern Security", topics: [], kind: .saved),
                       FeedSignal(ts: at, itemID: 91, source: "Lantern Security", topics: [], kind: .read)]
        let known = (1...8).map { item(Int64($0), source: "Lantern Security") }
        let fresh = [item(9, source: "Quiet Press", score: 2), item(10, source: "Harbour Weekly", score: 2),
                     item(11, source: "Fern Review", score: 2), item(12, source: "Daily Gadget", score: 1)]
        return (known + fresh, FeedLearning.aggregate(signals, now: now), signals)
    }

    @Test func forYouGivesTheFourthSlotToSomethingNew() {
        let (items, learning, _) = exploreFixture()
        let explore = FeedExploreOptions(day: "2026-12-04")
        let options = FeedListOptions(expanded: ["tier:forYou"], learning: learning, explore: explore)
        let rows = forYou(FeedRanking.build(items, favourites: FeedFavourites(), now: now, options: options))
        let tagged = rows.filter { $0.context?.newToYou == true }
        #expect(tagged.count == 1, "one slot in ten (eleven picks here)")
        let pick = try? #require(tagged.first?.item)
        #expect([9, 10, 11].contains(pick?.id ?? 0), "rated 2 or more, from a source with no learned weight")
        #expect(rows[FeedExploration.slot].item?.id == pick?.id)
        #expect(rows.prefix(3).allSatisfy { $0.item?.sourceName == "Lantern Security" }, "the best-ranked stay on top")
        // The same day gives the same list.
        let again = forYou(FeedRanking.build(items, favourites: FeedFavourites(), now: now, options: options))
        #expect(again.map(\.id) == rows.map(\.id))
        // Off, or before anything was learned: For you as ranked, no tag.
        let off = FeedListOptions(expanded: ["tier:forYou"], learning: learning)
        #expect(!FeedRanking.build(items, favourites: FeedFavourites(), now: now, options: off).contains { $0.context?.newToYou == true })
        let unlearned = FeedListOptions(expanded: ["tier:forYou"], explore: explore)
        #expect(!FeedRanking.build(items, favourites: FeedFavourites(), now: now, options: unlearned).contains { $0.context?.newToYou == true })
    }

    @Test func aTurnedAwaySourceIsNeverExplored() {
        let (items, learning, _) = exploreFixture()
        let avoid: Set<String> = ["quiet press", "harbour weekly", "fern review"]
        let options = FeedListOptions(expanded: ["tier:forYou"], learning: learning, explore: FeedExploreOptions(day: "2026-12-04", avoid: avoid))
        #expect(!FeedRanking.build(items, favourites: FeedFavourites(), now: now, options: options).contains { $0.context?.newToYou == true })
    }

    @Test func theSettingSwitchesItOffAndTheModelKeepsItsPick() async throws {
        let (items, _, signals) = exploreFixture()
        let defaults = try #require(UserDefaults(suiteName: "feed-explore-\(UUID().uuidString)"))
        let m = SocialModel(items: [], feeds: 4, now: { now })
        m.defaults = defaults
        m.loadSignals = { signals }
        m.load = { (items, 4) }
        m.expanded = ["tier:forYou"]
        await m.refresh()
        let first = try #require(m.rows.first { $0.context?.newToYou == true }?.item?.id)
        m.rebuild()
        #expect(m.rows.first { $0.context?.newToYou == true }?.item?.id == first, "a rebuild keeps today's pick")
        defaults.set(false, forKey: FeedLearningSettings.exploreKey)
        m.rebuild()
        #expect(!m.rows.contains { $0.context?.newToYou == true })
    }

    // MARK: Reading time in Feeds

    func readingModel() -> (SocialModel, FeedLearningHands, () -> [FeedSignal]) {
        let hands = FeedLearningHands()
        let m = SocialModel(items: [item(1, source: "Quiet Press"), item(2, source: "Fern Review", hours: 1),
                                    item(3, source: "Harbour Weekly", hours: 3)], feeds: 3, now: { hands.t })
        var recorded: [FeedSignal] = []
        m.recordSignals = { recorded += $0 }
        m.setLayout(.single)
        return (m, hands, { recorded.filter { $0.kind != .shown } })
    }

    @Test func readingTimePausesWhenTheWindowLosesKey() {
        let (m, hands, signals) = readingModel()
        m.select("i:2")
        hands.move(10)
        m.setReaderActive(false)                 // another window took key, or the app was hidden
        hands.move(300)
        #expect(m.readingSeconds == 10)
        m.setReaderActive(true)
        hands.move(10)
        m.select("i:1")
        #expect(signals().map(\.kind) == [.opened], "twenty seconds of reading, not five minutes")
        #expect(signals().first?.itemID == 2)
    }

    @Test func eachVisitIsOneSignalByItsTime() {
        let (m, hands, signals) = readingModel()
        m.select("i:1"); hands.move(2)           // opened from For you and left at once
        m.select("i:2"); hands.move(45)
        m.select("i:3"); hands.move(8)
        m.readerReachedEnd(3)                    // scrolled to the end
        m.select("i:1"); hands.move(3600)        // left open for an hour: capped, still one read
        m.select("i:2")
        #expect(signals().map(\.kind) == [.bounced, .read, .readDeeply, .readDeeply])
        #expect(signals().map(\.itemID) == [1, 2, 3, 1])
    }

    @Test func aQuickLookOutsideForYouIsNotABounce() {
        let (m, hands, signals) = readingModel()
        var seen = item(4, source: "Quiet Press", hours: 30)
        seen.seen = true
        m.show(m.items + [seen], feeds: 3)
        m.expanded = ["source:*other"]          // small sources share one group
        let row = m.rows.first { $0.item?.id == 4 }
        #expect(row != nil && row?.context?.section != .forYou)
        m.select("i:4"); hands.move(2)
        m.select("i:1")
        #expect(signals().isEmpty)
    }

    // MARK: Newsletters in Mail: the source

    @Test func aNewsletterTakesTheNameOfTheOneFeedOnItsDomain() {
        let feeds = [feed(1, "Harbour Weekly", site: "https://www.example.org", url: "https://feeds.example.org/rss"),
                     feed(2, "Fern Review", site: nil, url: "https://example.net/feed"),
                     feed(3, "Writer One", site: "https://one.substack.com", url: "https://one.substack.com/feed"),
                     feed(4, "Twin A", site: "https://a.example.com", url: "https://a.example.com/feed"),
                     feed(5, "Twin B", site: "https://b.example.com", url: "https://b.example.com/feed")]
        func source(_ from: String, _ addr: String) -> String? { MailNewsletterSignals.source(for: newsletter(1, from: from, addr: addr), feeds: feeds) }
        #expect(source("The Harbour Letter", "letters@news.example.org") == "Harbour Weekly", "same registrable domain as the feed's site")
        #expect(source("Fern", "hello@mail.example.net") == "Fern Review", "a feed without a site matches by its own address")
        #expect(source("Writer Two", "@substack.com") == "Writer Two", "a shared platform never matches a feed")
        #expect(source("Twin Letters", "news@example.com") == "Twin Letters", "two feeds on the domain: the sender's name")
        #expect(source("Garden Notes", "@gmail.com") == "Garden Notes", "a mail provider never matches")
        #expect(MailNewsletterSignals.source(for: newsletter(1, from: "", addr: "writer@lists.example.net"), feeds: []) == "example.net",
                "no name: the domain, never the local part")
        #expect(MailNewsletterSignals.source(for: newsletter(1, from: "\"Quay News\" <editor@quay.example.org>",
                                                           addr: "editor@quay.example.org"), feeds: []) == "Quay News",
                "no address in the name")
    }

    @Test func onlyNewslettersCount() {
        #expect(MailNewsletterSignals.counts(newsletter(1)))
        var person = newsletter(2); person.kind = .people
        var note = newsletter(3); note.noteToSelf = true
        var receipt = newsletter(4); receipt.category = .receipt
        #expect(!MailNewsletterSignals.counts(person) && !MailNewsletterSignals.counts(note) && !MailNewsletterSignals.counts(receipt))
        #expect(MailNewsletterSignals.signal(note, kind: .read, feeds: [], at: now) == nil)
    }

    // MARK: Newsletters in Mail: what is stored

    @Test func aStoredNewsletterSignalKeepsOnlyTheSenderTheActAndTheTime() throws {
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let mail = newsletter(4242, from: "Harbour Weekly", addr: "ada.reyes@example.org", subject: "Private subject about the quay")
        let signal = try #require(MailNewsletterSignals.signal(mail, kind: .read, feeds: [], at: now))
        #expect(signal.itemID == 0 && signal.topics.isEmpty && signal.fromMail)
        try feeds.record([signal])
        let row = try #require(try store.db.read { try Row.fetchOne($0, sql: "SELECT * FROM feed_signal") })
        #expect((row["item_id"] as Int64) == 0 && (row["source"] as String) == "Harbour Weekly" && (row["kind"] as String) == "read")
        #expect((row["origin"] as String) == "mail" && (row["topics"] as String) == "[]" && (row["ts"] as Int) == Int(now.timeIntervalSince1970))
        let stored = row.columnNames.map { "\(row[$0] as DatabaseValue)" }.joined(separator: " ")
        for secret in ["ada.reyes", "Private subject", "quay", "4242", "@"] {
            #expect(!stored.contains(secret), "\(secret) is never stored")
        }
        let back = try feeds.signals(now: now)
        #expect(back.count == 1 && back[0].fromMail && back[0].weight == 0.75)
        // Half of a feed read, and "skipped" never comes from a mail signal.
        #expect(try feeds.markSkipped(now: now.addingTimeInterval(3 * 86_400)) == 0)
    }

    // MARK: Newsletters in Mail: the reader and the actions

    func mailModel(_ items: [MailItem]) -> (MailViewModel, FeedLearningHands, () -> [(Int64, FeedSignalKind)]) {
        let hands = FeedLearningHands()
        let m = MailViewModel(items: items, actions: PreviewMailActions())
        m.wallClock = { hands.t }
        var told: [(Int64, FeedSignalKind)] = []
        m.newsletterSignal = { item, kind in told.append((item.id, kind)) }
        return (m, hands, { told })
    }

    @Test func aNewsletterReadInMailIsNotedByItsReadingTime() {
        var person = newsletter(3, from: "Ada Reyes", addr: "ada@example.org"); person.category = .other; person.kind = .people
        let (m, hands, told) = mailModel([newsletter(1), newsletter(2), person])
        m.open(m.items[0]); hands.move(40)
        m.open(m.items[1]); hands.move(15)
        m.setReaderActive(false); hands.move(600)       // the window lost key: the time stops
        m.setReaderActive(true); hands.move(10)
        m.open(m.items[2]); hands.move(400)              // a person's mail: never counted
        m.closeReader()
        #expect(told().map(\.0) == [1, 2] && told().map(\.1) == [.read, .opened])
        // Archived without being opened here: one signal; an opened one is not "unopened".
        m.perform(.archive, on: m.items[0])
        #expect(told().count == 2)
    }

    @Test func archivingOrSavingANewsletterUnopenedIsNotedOnce() {
        let (m, _, told) = mailModel([newsletter(1), newsletter(2, unread: false)])
        m.perform(.archive, on: m.items[0])
        m.noteNewsletter(.saved, newsletter(2, unread: false))
        m.noteNewsletter(.saved, newsletter(2, unread: false))
        #expect(told().map(\.1) == [.archivedUnopened, .saved])
    }
}
