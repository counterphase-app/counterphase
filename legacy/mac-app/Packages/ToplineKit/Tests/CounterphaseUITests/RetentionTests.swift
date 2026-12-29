// Retention (3 December 2026): Feeds' "Keep items for" window (lists, prune, kept items), "Kept while you were away",
// feed categories (filter, hidden, remembered), Mail's list window, Tracking's expiry and Clear delivered, and
// Settings → Storage (sizes, clears that keep the Reading list). Synthetic feeds, mail and parcels; temporary folders;
// no window, model or network.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)
private let day: TimeInterval = 86_400

private func entry(_ guid: String, daysAgo: Double) -> FeedEntry {
    FeedEntry(guid: guid, title: "Story \(guid)", link: "https://northwind.example.org/\(guid)", author: nil,
              published: now.addingTimeInterval(-daysAgo * day), text: "Text \(guid).")
}

private func feedStore(_ entries: [FeedEntry], feeds n: Int = 1) throws -> (CounterphaseStore, FeedStore, [Int64]) {
    let store = try CounterphaseStore.inMemory()
    let feeds = FeedStore(store.db)
    var ids: [Int64] = []
    for k in 0..<n {
        let id = try feeds.add(URL(string: "https://northwind\(k).example.org/feed")!, kind: .blog, title: "Northwind \(k)", now: now)
        try feeds.record(ParsedFeed(title: "Northwind \(k)", link: nil, entries: entries.map { var e = $0; e.guid += "-\(k)"; e.title += "-\(k)"; return e }),
                         feedID: id, now: now)
        ids.append(id)
    }
    return (store, feeds, ids)
}

private func id(_ feeds: FeedStore, _ guid: String) throws -> Int64 {
    try #require(try feeds.items().first { $0.title == "Story \(guid)" }?.id)
}

@Suite struct FeedRetentionTests {
    @Test func theWindowDefaultsToAWeekAndOnlyTakesItsChoices() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(FeedRetention.days(store) == 7)
        try FeedRetention.set(3, in: store)
        #expect(FeedRetention.days(store) == 3)
        try store.setSetting(FeedRetention.key, "11")
        #expect(FeedRetention.days(store) == 7)
        #expect(FeedRetention.choices == [2, 3, 5, 7, 14, 30])
        #expect(FeedRetention.label(14) == "2 weeks" && FeedRetention.label(3) == "3 days")
    }

    @Test func olderItemsLeaveTheListsAndArePrunedAfterTheGrace() throws {
        let (store, feeds, _) = try feedStore([entry("a", daysAgo: 1), entry("b", daysAgo: 4), entry("c", daysAgo: 12)])
        try FeedRetention.set(3, in: store)
        // 12 days is past 7 + 3 grace with the default window: not stored at all.
        #expect(try feeds.items().map(\.title).sorted() == ["Story a-0", "Story b-0"])
        // With a 3-day window, b (4 days) leaves the lists but stays stored for the grace.
        #expect(try feeds.items(now: now).map(\.title) == ["Story a-0"])
        #expect(try feeds.outThere(now: now).map(\.title) == ["Story a-0"])
        // Longer again: it comes back.
        try FeedRetention.set(5, in: store)
        #expect(try feeds.items(now: now).count == 2)
        // Past 3 + 3 days it is deleted.
        try FeedRetention.set(3, in: store)
        #expect(try feeds.purge(now: now.addingTimeInterval(3 * day)) == 1)
        #expect(try feeds.items().map(\.title) == ["Story a-0"])
    }

    @Test func savedReadingListAndKeptItemsStay() throws {
        let (store, feeds, _) = try feedStore([entry("s", daysAgo: 5), entry("r", daysAgo: 5), entry("k", daysAgo: 5), entry("x", daysAgo: 5)])
        try FeedRetention.set(2, in: store)
        let s = try id(feeds, "s-0"), r = try id(feeds, "r-0"), k = try id(feeds, "k-0")
        try feeds.setSaved(s)
        try store.db.write { db in
            try db.execute(sql: "INSERT INTO saved_item(ref, kind, feed_item_id, saved, status) VALUES ('feed:1:r', 'article', ?, ?, 'saved')",
                           arguments: [r, Int64(now.timeIntervalSince1970)])
            try db.execute(sql: "UPDATE feed_item SET kept_until = ? WHERE id = ?", arguments: [Int64(now.timeIntervalSince1970 + day), k])
        }
        #expect(Set(try feeds.items(now: now).map(\.id)) == [s, r, k])
        // A week later only the kept one has run out.
        #expect(try feeds.purge(now: now.addingTimeInterval(7 * day)) == 2)
        #expect(Set(try feeds.items().map(\.id)) == [s, r])
    }

    @Test func awayKeepsAFewItemsTheModelRatedThree() throws {
        let entries = (0..<6).map { entry("o\($0)", daysAgo: 3 + Double($0) * 0.1) } + [entry("new", daysAgo: 0.5)]
        let (store, feeds, _) = try feedStore(entries, feeds: 3)
        try FeedRetention.set(2, in: store)
        let all = try feeds.items()
        var scores: [Int64: FeedRelevanceScore] = [:]
        for i in all { scores[i.id] = FeedRelevanceScore(score: i.title.hasPrefix("Story o5") ? 1 : 3, why: "Rail news you follow", topic: "Rail") }
        try feeds.setRelevance(scores, model: "test", now: now)
        let kept = try feeds.keepWhileAway(now: now)
        // Cap 5, two per feed at most, never the 1, never an item still in the window.
        #expect(kept.count == 5)
        let byID = Dictionary(uniqueKeysWithValues: all.map { ($0.id, $0) })
        #expect(Dictionary(grouping: kept, by: { byID[$0]!.feedID }).values.allSatisfy { $0.count <= 2 })
        #expect(!kept.contains { byID[$0]!.title.hasPrefix("Story new") || byID[$0]!.title.hasPrefix("Story o5") })
        // Never more than the cap at once, never twice.
        #expect(try feeds.keepWhileAway(now: now).isEmpty)
        let shown = try feeds.items(now: now)
        let away = shown.filter(\.keptAway)
        #expect(Set(away.map(\.id)) == Set(kept))
        // In For you, with the reason on the row.
        let first = try #require(away.first)
        #expect(FeedRanking.section(first, favourites: FeedFavourites(), now: now) == .forYou)
        #expect(FeedRanking.listReason(first, section: .forYou, favourites: FeedFavourites()) == "Kept while you were away")
        #expect(FeedRanking.reason(first, favourites: FeedFavourites())?.hasPrefix("Kept while you were away") == true)
        // One window later they leave like the rest.
        #expect(try feeds.items(now: now.addingTimeInterval(2 * day + 60)).filter(\.keptAway).isEmpty)
    }

    @Test func anAbsenceLongerThanTheWindowIsNotedOnce() throws {
        let store = try CounterphaseStore.inMemory()
        try FeedRetention.set(3, in: store)
        #expect(FeedRetention.noteActivity(store, now: now) == nil)              // first launch: nothing to compare
        #expect(FeedRetention.noteActivity(store, now: now.addingTimeInterval(2 * day)) == nil)
        #expect(FeedRetention.takeAway(store) == nil)
        let back = now.addingTimeInterval(9 * day)
        #expect(FeedRetention.noteActivity(store, now: back) == now.addingTimeInterval(2 * day))
        #expect(FeedRetention.takeAway(store) == now.addingTimeInterval(2 * day))
        #expect(FeedRetention.takeAway(store) == nil)
        #expect(FeedRetention.away(lastActive: now, now: now.addingTimeInterval(3 * day - 1), days: 3) == nil)
    }

    @Test func awayCandidatesAreUnreadUnscoredItemsThatLeftTheWindow() throws {
        let (store, feeds, _) = try feedStore([entry("old", daysAgo: 4), entry("fresh", daysAgo: 1)])
        try FeedRetention.set(2, in: store)
        #expect(try feeds.awayCandidates(now: now).map(\.title) == ["Story old-0"])
    }
}

@MainActor @Suite struct FeedCategoryTests {
    func item(_ id: Int64, _ kind: FeedURL.Kind, source: SourceProvenance = .standard) -> SocialItem {
        var i = SocialItem(id: id, feedID: id, creator: "Writer \(id)", title: "Story \(id)", link: URL(string: "https://example.org/\(id)"),
                           published: now.addingTimeInterval(-3600), text: "Text", kind: kind)
        if kind == .podcast { i.episode = EpisodeMedia(audio: "https://example.org/\(id).mp3") }
        i.source = source
        i.sourceTitle = "Source \(id)"
        return i
    }

    @Test func itemsFallIntoTheirCategory() {
        #expect(FeedCategory.of(item(1, .blog)) == .news)
        #expect(FeedCategory.of(item(2, .hackernews)) == .news)
        #expect(FeedCategory.of(item(3, .newsletter)) == .news)
        #expect(FeedCategory.of(item(4, .video)) == .videos)
        #expect(FeedCategory.of(item(5, .podcast)) == .podcasts)
        #expect(FeedCategory.of(item(6, .post)) == .social)
        #expect(FeedCategory.of(item(7, .blog, source: .telegramChannel)) == .social)
    }

    @Test func theFilterNarrowsTheListAndIsRemembered() throws {
        let defaults = try #require(UserDefaults(suiteName: "retention-tests-\(UUID().uuidString)"))
        let items = [item(1, .blog), item(2, .video), item(3, .podcast), item(4, .post)]
        let m = SocialModel(items: items, feeds: 4, now: { now })
        m.listStore = defaults
        #expect(m.categoryChoices == [.all, .news, .videos, .podcasts, .social])
        m.category = .videos
        #expect(m.categorised(m.items).map(\.id) == [2])
        let again = SocialModel(items: items, feeds: 4, now: { now })
        again.listStore = defaults
        #expect(again.category == .videos && again.categorised(again.items).map(\.id) == [2])
        // Nothing in the category: its own empty line.
        let quiet = SocialModel(items: [item(1, .blog), item(4, .post)], feeds: 2, now: { now })
        quiet.category = .videos
        #expect(quiet.rows.first?.id == "empty:all")
        if case .empty(let text) = quiet.rows.first?.kind { #expect(text == "No videos right now.") }
    }

    @Test func hiddenCategoriesLeaveFeedsEntirely() throws {
        let defaults = try #require(UserDefaults(suiteName: "retention-tests-\(UUID().uuidString)"))
        FeedCategorySettings.setHidden([.social], defaults)
        let m = SocialModel(items: [item(1, .blog), item(2, .video), item(4, .post)], feeds: 3, now: { now })
        m.listStore = defaults
        #expect(m.hiddenCategories == [.social])
        #expect(m.categorised(m.items).map(\.id) == [1, 2])
        #expect(!m.categoryChoices.contains(.social))
        m.category = .videos
        m.setHiddenCategories([.videos])
        #expect(m.category == .all && m.categorised(m.items).map(\.id) == [1, 4])
        // One kind left: no chips at all.
        m.setHiddenCategories([.videos, .social])
        #expect(m.categoryChoices.isEmpty)
    }
}

@MainActor @Suite struct MailRetentionTests {
    let ts = Timestamp(now.timeIntervalSince1970)

    func mail(_ id: Int64, daysAgo: Int, unread: Bool = false, matters: Bool = false, pinned: Bool = false, todo: Bool = false,
              later: Timestamp? = nil) -> MailItem {
        MailItem(id: id, from: "Sender \(id)", subject: "Subject \(id)", ts: ts - daysAgo * 86_400, unread: unread, pinned: pinned,
                 matters: matters, later: later, todo: todo)
    }

    @Test func olderReadOrUnimportantMailLeavesTheListsOnly() {
        let items = [mail(1, daysAgo: 1), mail(2, daysAgo: 10), mail(3, daysAgo: 10, unread: true),
                     mail(4, daysAgo: 10, unread: true, matters: true), mail(5, daysAgo: 10, pinned: true),
                     mail(6, daysAgo: 10, todo: true), mail(7, daysAgo: 10, later: ts + 3600)]
        #expect(MailRetention.listed(items, days: 7, now: ts).map(\.id) == [1, 4, 5, 6, 7])
        #expect(MailRetention.listed(items, days: 14, now: ts).count == 7)
    }

    @Test func theMailListFollowsTheSetting() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(MailRetention.days(store) == 7)
        try MailRetention.set(3, in: store)
        #expect(MailRetention.days(store) == 3)
        let m = MailViewModel(items: [mail(1, daysAgo: 1), mail(2, daysAgo: 5)], actions: PreviewMailActions(), clock: MailFixtures.clock)
        let both = Set(m.rows.compactMap(\.item?.id))
        m.listClock = { now }
        m.listDays = 3
        #expect(!m.rows.contains { $0.item?.id == 2 } && m.items.contains { $0.id == 2 })   // hidden from the list, not dropped
        m.listDays = nil
        #expect(Set(m.rows.compactMap(\.item?.id)) == both)
    }
}

@MainActor @Suite struct TrackingRetentionTests {
    let at = Timestamp(MailFixtures.now.timeIntervalSince1970)

    func tracker(_ key: String, rank: Int, hoursAgo: Int, deliveredHoursAgo: Int? = nil) -> Tracker {
        Tracker(key: key, merchant: "Shop \(key)", carrier: "DPD", status: rank >= 5 ? "Delivered" : "Shipped", rank: rank, kind: "delivery",
                order: "", eta: "", msgId: Int64(key.count), ts: at - hoursAgo * 3600,
                stageTimes: deliveredHoursAgo.map { [5: at - $0 * 3600] })
    }

    @Test func deliveredParcelsGoAfter48HoursAndStaleOnesAfter30Days() throws {
        let list = [tracker("fresh", rank: 5, hoursAgo: 2, deliveredHoursAgo: 2), tracker("old", rank: 5, hoursAgo: 50, deliveredHoursAgo: 50),
                    tracker("moving", rank: 3, hoursAgo: 24 * 29), tracker("stale", rank: 3, hoursAgo: 24 * 31)]
        let m = TrackingFixtures.model(trackers: list)
        #expect(Set(m.cards.map(\.id)) == ["fresh", "moving"])
    }

    @Test func markedReceivedGoes48HoursAfterTheMark() throws {
        let store = TrackerStateStore(try CounterphaseStore.inMemory().db)
        try store.set("moving", state: TrackerMark.received.rawValue, at: at - 49 * 3600)
        try store.set("today", state: TrackerMark.received.rawValue, at: at - 3600)
        let m = TrackingFixtures.model(store: store, trackers: [tracker("moving", rank: 3, hoursAgo: 60), tracker("today", rank: 3, hoursAgo: 60)])
        #expect(m.cards.map(\.id) == ["today"])
    }

    @Test func clearDeliveredRemovesThemAllWithOneUndo() throws {
        let store = TrackerStateStore(try CounterphaseStore.inMemory().db)
        let list = [tracker("a", rank: 5, hoursAgo: 2, deliveredHoursAgo: 2), tracker("b", rank: 5, hoursAgo: 3, deliveredHoursAgo: 3),
                    tracker("c", rank: 3, hoursAgo: 3)]
        let m = TrackingFixtures.model(store: store, trackers: list)
        m.clearDelivered()
        #expect(m.cards.map(\.id) == ["c"] && m.undo?.label == "Cleared 2 delivered")
        #expect(TrackingFixtures.model(store: store, trackers: list).cards.map(\.id) == ["c"])     // kept in the store
        m.undoLast()
        #expect(Set(m.cards.map(\.id)) == ["a", "b", "c"])
        #expect(Set(TrackingFixtures.model(store: store, trackers: list).cards.map(\.id)) == ["a", "b", "c"])
        // Remove one: "Removed", Undo brings it back.
        m.hide(list[2])
        #expect(m.undo?.label == "Removed" && !m.cards.contains { $0.id == "c" })
    }
}

@Suite struct StorageTests {
    func folder(_ name: String, bytes: Int) throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("retention-\(UUID().uuidString)/\(name)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data(repeating: 7, count: bytes).write(to: dir.appendingPathComponent("file.bin"))
        return dir
    }

    @Test func sizesByKindAndClearsThatKeepTheReadingList() throws {
        let (store, feeds, _) = try feedStore([entry("a", daysAgo: 1), entry("b", daysAgo: 1)])
        let saved = try id(feeds, "b-0")
        try store.db.write { db in
            try db.execute(sql: "INSERT INTO saved_item(ref, kind, title, text, feed_item_id, saved, status) VALUES ('feed:1:b', 'article', 'Story b', ?, ?, ?, 'saved')",
                           arguments: [String(repeating: "word ", count: 200), saved, Int64(now.timeIntervalSince1970)])
            try db.execute(sql: "INSERT INTO write_log(ts, account, folder, action, result) VALUES (1, 'a', 'INBOX', 'archive', 'ok')")
        }
        let images = try folder("FeedImages", bytes: 50_000), model = try folder("Model", bytes: 20_000)
        let locations = StorageLocations(feedImages: [images], builtInModel: model)
        let snap = StorageReport.measure(store, locations: locations)
        #expect(snap.bytes(.feeds) > 0 && snap.bytes(.readingList) >= 1000 && snap.bytes(.logs) > 0)
        #expect(snap.bytes(.images) >= 50_000 && snap.bytes(.builtInModel) >= 20_000)
        #expect(!snap.entries.contains { $0.kind == .gliner })          // not set up here: no row
        #expect(snap.total >= snap.entries.reduce(0) { $0 + $1.bytes })

        for kind in StorageCleaner.caches { try StorageCleaner.clear(kind, store: store, locations: locations, now: now) }
        let after = StorageReport.measure(store, locations: locations)
        #expect(after.bytes(.images) == 0 && after.bytes(.logs) == 0)
        #expect(after.bytes(.readingList) == snap.bytes(.readingList))
        #expect(try feeds.items().map(\.id) == [saved])                  // the Reading list's item stays
        #expect(after.bytes(.builtInModel) == snap.bytes(.builtInModel)) // models are not caches
        #expect(!StorageCleaner.caches.contains(.readingList) && !StorageCleaner.caches.contains(.knowledge))

        try StorageCleaner.clear(.builtInModel, store: store, locations: locations, now: now)
        #expect(!FileManager.default.fileExists(atPath: model.path))
        try StorageCleaner.clear(.readingList, store: store, locations: locations, now: now)
        #expect(StorageReport.measure(store, locations: locations).bytes(.readingList) == 0)
    }

    @Test func clearingFeedItemsFetchesThemAgainInFull() throws {
        let (store, feeds, ids) = try feedStore([entry("a", daysAgo: 1)])
        try store.db.write { try $0.execute(sql: "UPDATE feed SET etag = 'x' WHERE id = ?", arguments: [ids[0]]) }
        try StorageCleaner.clear(.feeds, store: store, locations: .none, now: now)
        #expect(try feeds.items().isEmpty)
        #expect(try feeds.validators(ids[0]).etag == nil)
        #expect(try feeds.feeds().first?.fetched == nil)
    }

    @Test func sizesReadPlainly() {
        #expect(StorageReport.format(0) == "Empty")
        #expect(StorageReport.format(2_500_000).contains("MB"))
        #expect(StorageKind.readingList.clearTitle == "Empty Reading list…" && StorageKind.knowledge.isYours)
    }

    @Test func clearingTranscriptsRemovesRowsAndOrphanedTempAudioOnly() throws {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { db in
            try db.execute(
                sql: "INSERT INTO episode_text(ref, transcript, transcript_source, fetched) VALUES (?, ?, ?, ?)",
                arguments: ["ep-1", String(repeating: "hello ", count: 200), "local", Int64(now.timeIntervalSince1970)]
            )
        }
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("cp-storage-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }
        let orphan = tmp.appendingPathComponent("counterphase-podcast-orphan.mp3")
        let unrelated = tmp.appendingPathComponent("other-app-file.txt")
        try Data(repeating: 1, count: 4096).write(to: orphan)
        try Data(repeating: 2, count: 512).write(to: unrelated)

        let locations = StorageLocations(tempAudioDirectory: tmp)
        let before = StorageReport.measure(store, locations: locations)
        #expect(before.bytes(.transcripts) > 4096)
        #expect(StorageCleaner.caches.contains(.transcripts))

        try StorageCleaner.clear(.transcripts, store: store, locations: locations, now: now)
        let after = StorageReport.measure(store, locations: locations)
        #expect(after.bytes(.transcripts) == 0)
        #expect(!FileManager.default.fileExists(atPath: orphan.path))
        #expect(FileManager.default.fileExists(atPath: unrelated.path))
    }
}
