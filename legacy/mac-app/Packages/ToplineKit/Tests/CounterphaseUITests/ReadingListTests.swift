// The Reading list: saving from Mail and Feeds (with Q, labels by kind, "Already saved"), the sections and filters,
// Done / Remove / Clear all / Clear done with Undo, how each kind opens under each video setting, the tidy on a fake
// model (sections plus let-go suggestions that are never removed by themselves), and the sidebar badge. In-memory
// store, synthetic data; no window, no web view and no media.

import Foundation
import GRDB
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReadingListTests {
    static let now = Date(timeIntervalSince1970: 1_796_000_000)
    static var cal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }

    func model() throws -> ReadingListModel {
        let m = ReadingListModel(store: try CounterphaseStore.inMemory(), now: { Self.now }, calendar: Self.cal)
        m.openURL = { _ in Issue.record("nothing should open a browser here") }
        return m
    }

    static func item(_ n: Int64, kind: SavedKind, daysAgo: Double = 0, url: String? = nil, text: String = "Words to read.",
                     mailID: Int64? = nil, favourite: Bool = false) -> SavedItem {
        SavedItem(ref: mailID.map { "<m\($0)@example.test>" } ?? "feed:9:\(n)", kind: kind, title: "\(kind.noun) \(n)", source: "Example Source",
                  url: url.flatMap(URL.init(string:)), mailID: mailID, feedID: mailID == nil ? 9 : nil, feedItemID: mailID == nil ? n : nil,
                  text: text, saved: now.addingTimeInterval(-daysAgo * 86_400), gist: "Gist \(n)", minutes: kind.isReading ? 5 : nil,
                  favourite: favourite)
    }

    /// Saves straight into the store at its own date (the model saves at "now").
    func seed(_ m: ReadingListModel, _ items: [SavedItem]) throws {
        for i in items { _ = try m.store.saveForLater(i, now: i.saved) }
        m.reload()
    }

    // MARK: Saving

    @Test func saveFromMailLeavesTheListAndDedupes() async throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let mail = try #require(shell.mail.items.first)
        shell.saveForLater(mail)
        await shell.mail.pending?.value
        #expect(shell.mail.status.hasPrefix("Saved to Reading list"))
        #expect(shell.readingList.saved.count == 1 && shell.readingList.saved.first?.mailID == mail.id)
        #expect(!shell.mail.items.contains { $0.id == mail.id })        // out of Mail (3 December 2026), Undo brings it back
        shell.saveForLater(mail)
        await shell.mail.pending?.value
        #expect(shell.mail.status.hasPrefix(ReadingListCopy.alreadySaved))
        #expect(shell.readingList.saved.count == 1)
        #expect(shell.tab == .mail)                                     // a quiet confirmation, no jump
    }

    @Test func sharedMessageIDsKeepSeparateReadingStateAndThreads() async throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let store = try CounterphaseStore.inMemory()
        shell.readingList.store = store
        shell.focus.services = StoreFocusServices(store: store)
        let first = MailItem(id: 800, mid: "shared@example.test", account: "first", from: "Synthetic",
                             addr: "writer@example.test", subject: "Same subject", ts: Int(Self.now.timeIntervalSince1970),
                             inbox: false, snippet: "First copy of the text.", tier: .new)
        var second = first
        second.id = 801
        second.account = "second"
        second.snippet = "Second copy of the text."
        shell.mail.update(items: [first, second])
        let clusters = MailThreads.clusters([first, second], conversations: [first.id: first.mid, second.id: second.mid])
        #expect(clusters.map(\.all.count) == [1, 1])

        let firstKey = CounterphaseStore.mailReadingKey(first.id)
        try store.addHighlight(mid: firstKey, start: 0, length: 5, text: "First", now: first.ts)
        shell.openFocusReader(second.id)
        #expect(shell.focus.session?.highlights.isEmpty == true)
        shell.openFocusReader(first.id)
        #expect(shell.focus.session?.highlights.map(\.text) == ["First"])
        shell.closeFocusReader()

        shell.saveForLater(first)
        await shell.mail.pending?.value
        #expect(shell.readLaterAction.isSaved(first))
        #expect(!shell.readLaterAction.isSaved(second))
        shell.saveForLater(second)
        await shell.mail.pending?.value
        #expect(Set(shell.readingList.saved.compactMap(\.mailID)) == [first.id, second.id])
        let savedFirst = try #require(shell.readingList.saved.first { $0.mailID == first.id })
        shell.openSavedInFocus(savedFirst)
        #expect(shell.focus.session?.highlights.map(\.text) == ["First"])
        shell.closeFocusReader()
    }

    @Test func savingUnreadMailKeepsItsStoredBodyAfterDoneAndPrune() async throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let store = try CounterphaseStore.inMemory()
        shell.readingList.store = store
        let text = String(repeating: "Synthetic words. ", count: 300) + "The full ending."
        try await store.db.write { db in
            try seedStoredMail(db, 4900, subject: "A synthetic essay", snippet: "Preview only")
            try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (4900, ?, 0)", arguments: [text])
        }
        shell.mail.body = { _ in "<p>Reader fallback</p>" }
        let mail = MailItem(id: 4900, mid: "m4900@example.org", from: "An author", subject: "A synthetic essay",
                            ts: Int(Self.now.timeIntervalSince1970), inbox: false, snippet: "Preview only")
        shell.saveForLater(mail)
        await shell.mail.pending?.value
        let saved = try #require(try store.savedItems().first)
        #expect(saved.text == text)
        #expect(saved.minutes == 3)
        shell.readingList.toggleDone(saved.id)
        #expect(try store.pruneBodies() == 1)
        #expect(try store.bodyText(msgID: mail.id) == nil)
        let done = try #require(try store.savedItem(ref: saved.ref))
        #expect(done.status == .done)
        #expect(done.text == text && done.minutes == 3)
        #expect(shell.readingDraft(mail).text == "Reader fallback")
    }

    @Test func qSavesInMailAndFeeds() throws {
        let shell = ShellModel.fixtures(tab: .mail)
        let row = try #require(shell.mail.rows.first { $0.item != nil })
        shell.mail.select(row.id)
        #expect(shell.handle(.char("q")))
        #expect(shell.readingList.saved.count == 1)
        #expect(shell.mail.choosingLater == false)                      // Q is not the snooze

        shell.select(.social)
        let video = try #require(shell.social.items.first { $0.kind == .video })
        shell.social.select("i:\(video.id)")
        #expect(shell.handle(.char("q")))
        #expect(shell.social.notice?.hasPrefix("Saved to Reading list to watch later") == true)
        #expect(shell.readingList.saved.contains { $0.kind == .video && $0.feedItemID == video.id })
        #expect(!shell.social.items.contains { $0.id == video.id })     // out of Feeds (3 December 2026)
    }

    @Test func labelAdaptsForVideos() {
        let video = SocialItem(id: 1, feedID: 1, creator: "Channel", title: "A film", link: URL(string: "https://video.example.org/1"),
                               published: Self.now, text: "", kind: .video)
        let youtubeInBlog = SocialItem(id: 2, feedID: 1, creator: "Blog", title: "Watch this", link: URL(string: "https://www.youtube.com/watch?v=abc123"),
                                       published: Self.now, text: "", kind: .blog)
        let post = SocialItem(id: 3, feedID: 1, creator: "Jo", title: "A post", link: nil, published: Self.now, text: "Hello", kind: .post)
        #expect(ActionCommand.saveForLater(SavedDraft.kind(video)).title == "Watch later")
        #expect(SavedDraft.kind(youtubeInBlog) == .video)
        #expect(ActionCommand.saveForLater(SavedDraft.kind(post)).title == "Read later")
        #expect(ActionCommand.saveForLater(.mail).title == "Read later" && ActionCommand.saveForLater(.mail).key == "Q")
        #expect(ActionCommand.saveForLater(.mail).title != ActionCommand.later.title)
    }

    @Test func feedSnapshotKeepsTextAfterTheFeedDropsIt() throws {
        let m = try model()
        let item = SocialItem(id: 42, feedID: 3, creator: "Writer", title: "Long read", link: URL(string: "https://example.test/long"),
                              published: Self.now, text: String(repeating: "Calm words. ", count: 300), kind: .blog, gist: "About calm")
        m.save(SavedDraft.feed(item))
        let saved = try #require(m.saved.first)
        #expect(saved.text.hasPrefix("Calm words.") && saved.gist == "About calm" && saved.minutes == 3)
        #expect(saved.ref == KnowledgeSubject.feed(item).key && KnowledgeSubject.saved(saved).key == saved.ref)
        #expect(try m.store.savedText(ref: saved.ref)?.isEmpty == false)
    }

    // MARK: Sections and filters

    @Test func groupedByTierAndFiltered() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .video, url: "https://www.youtube.com/watch?v=v2"),
                     Self.item(3, kind: .newsletter, daysAgo: 2), Self.item(4, kind: .podcast, url: "https://pod.example.test/4"),
                     Self.item(5, kind: .article, daysAgo: 30)])
        #expect(m.sections.map(\.title) == ["Top picks", "Coming up", "Someday"])
        #expect(m.sections.first { $0.kind == .tier(.someday) }?.items.map(\.id) == [m.saved.first { $0.title == "Article 5" }!.id])
        #expect(m.count(.all) == 5 && m.count(.read) == 3 && m.count(.watch) == 1 && m.count(.listen) == 1)
        m.filter = .watch
        #expect(m.ordered.map(\.kind) == [.video])
        m.filter = .listen
        #expect(m.ordered.map(\.kind) == [.podcast])
        m.filter = .read
        #expect(Set(m.ordered.map(\.kind)) == [.article, .newsletter])
    }

    // MARK: Done, Remove, Clear (with Undo)

    @Test func doneAndUndo() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .article)])
        let id = m.saved[0].id
        m.toggleDone(id)
        #expect(m.items.first { $0.id == id }?.status == .done)
        #expect(m.sections.last?.kind == .done && m.undoNotice?.text == "Marked done")
        m.undo()
        #expect(m.items.first { $0.id == id }?.status == .saved && m.undoNotice == nil)
    }

    @Test func doneOnTheOpenItemMovesTheReaderOn() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .article), Self.item(3, kind: .article)])
        let order = m.ordered.map(\.id)
        m.select(order[0])
        m.toggleDone(order[0])
        #expect(m.selectedID == order[1], "the next item opens, not the one just done")
        m.remove(order[1])
        #expect(m.selectedID == order[2])
        m.toggleDone(order[2])
        #expect(m.saved.isEmpty && m.selectedID == nil, "nothing left to read, so nothing stays open")
    }

    @Test func removeAndUndo() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article)])
        let id = m.saved[0].id
        m.remove(id)
        #expect(m.items.isEmpty)
        m.undo()
        #expect(m.saved.map(\.id) == [id])
    }

    @Test func clearAllAsksFirstThenUndoes() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .video, url: "https://video.example.test/2")])
        m.toggleDone(m.saved[0].id)
        m.beginClearAll()
        #expect(m.confirmingClearAll && m.items.count == 2)            // nothing yet: it asks first
        #expect(m.handle(.escape) && !m.confirmingClearAll && m.items.count == 2)
        m.beginClearAll()
        m.clearAll()
        #expect(m.items.isEmpty && m.undoNotice?.text == "Cleared 2 items")
        m.undo()
        #expect(m.items.count == 2 && m.hasDone)                       // done stays done
    }

    @Test func clearDoneAndUndo() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .article)])
        m.toggleDone(m.saved[0].id)
        m.clearDone()
        #expect(m.items.count == 1 && !m.hasDone && m.undoNotice?.text == "Cleared 1 done")
        m.undo()
        #expect(m.hasDone && m.items.count == 2)
    }

    // MARK: Opening

    @Test func routeByKindAndSetting() {
        let yt = Self.item(1, kind: .video, url: "https://www.youtube.com/watch?v=abc_123")
        #expect(ReadingOpenRoute.route(yt, videos: .inApp) == .player(URL(string: "https://www.youtube-nocookie.com/embed/abc_123")!))
        #expect(ReadingOpenRoute.route(yt, videos: .browser) == .browser(URL(string: "https://www.youtube.com/watch?v=abc_123")!))
        let other = Self.item(2, kind: .video, url: "https://video.example.org/watch/canal")
        #expect(ReadingOpenRoute.route(other, videos: .inApp) == .player(URL(string: "https://video.example.org/watch/canal")!))
        #expect(ReadingOpenRoute.route(Self.item(3, kind: .article), videos: .inApp) == .text)
        #expect(ReadingOpenRoute.route(Self.item(4, kind: .newsletter, mailID: 77), videos: .browser) == .mail(77))
        #expect(ReadingOpenRoute.route(Self.item(5, kind: .article, url: "https://example.test/5", text: ""), videos: .inApp)
                == .browser(URL(string: "https://example.test/5")!))
        #expect(ReadingOpenRoute.route(Self.item(6, kind: .podcast, url: "https://pod.example.test/6"), videos: .inApp)
                == .browser(URL(string: "https://pod.example.test/6")!))
        #expect(ReadingOpenRoute.route(Self.item(7, kind: .article, text: ""), videos: .inApp) == .none)
        #expect(VideoEmbed.url(for: URL(string: "https://youtu.be/xyz")!) == URL(string: "https://www.youtube-nocookie.com/embed/xyz"))
        #expect(VideoEmbed.url(for: URL(string: "https://vimeo.com/12345")!) == URL(string: "https://player.vimeo.com/video/12345"))
        #expect(VideoEmbed.url(for: URL(string: "https://example.test/watch?v=1")!) == nil)
    }

    @Test func openFollowsTheSetting() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .video, url: "https://www.youtube.com/watch?v=v1"), Self.item(2, kind: .article)])
        let video = try #require(m.saved.first { $0.kind == .video }), article = try #require(m.saved.first { $0.kind == .article })
        var focused: [Int64] = [], opened: [URL] = []
        m.openFocus = { focused.append($0.id) }
        m.openURL = { opened.append($0) }
        m.videoOpening = { .inApp }
        m.open(video.id)
        #expect(m.playingID == video.id && opened.isEmpty)               // plays in the right pane; the test draws nothing
        m.videoOpening = { .browser }
        m.open(video.id)
        #expect(m.playingID == nil && opened == [URL(string: "https://www.youtube.com/watch?v=v1")!])
        m.open(article.id)
        #expect(focused.isEmpty && m.selectedID == article.id && m.playingID == nil)    // shown in full on the right
        #expect(m.handle(.char("f")) && focused == [article.id])                       // Focus by choice
    }

    @Test func anArchivedMailOpensInFocusFromItsKeptText() throws {
        let shell = ShellModel.fixtures(tab: .saved)
        let saved = Self.item(1, kind: .newsletter, text: "The whole issue, kept when it was saved.", mailID: 987_654)
        #expect(!shell.mail.items.contains { $0.id == 987_654 })        // not in the inbox any more
        _ = try shell.readingList.store.saveForLater(saved, now: Self.now)
        shell.readingList.reload()
        let row = try #require(shell.readingList.saved.first)
        shell.readingList.open(row.id)
        #expect(shell.focus.session == nil)                             // the reader on the right, not Focus
        shell.readingList.focus(row.id)
        let session = try #require(shell.focus.session)
        #expect(session.item.id == 987_654 && session.item.snippet.contains("kept when it was saved"))
        #expect(shell.tab == .saved)                                    // the list stays behind Focus
        #expect(shell.knowledgeSubject()?.key == row.ref)
        shell.closeFocusReader()
    }

    @Test func aDroppedFeedItemOpensInFocus() throws {
        let shell = ShellModel.fixtures(tab: .saved)
        let saved = Self.item(500, kind: .article, text: "Kept text from a feed that has since dropped it.")
        _ = try shell.readingList.store.saveForLater(saved, now: Self.now)
        shell.readingList.reload()
        shell.readingList.focus(try #require(shell.readingList.saved.first).id)
        let session = try #require(shell.focus.session)
        #expect(session.item.mid == "feed:9:500" && session.item.snippet.hasPrefix("Kept text"))
        #expect(shell.knowledgeSubject()?.kind == .feed)
        shell.closeFocusReader()
    }

    // MARK: Badge

    @Test func badgeCountsUnopened() throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .article), Self.item(3, kind: .article)])
        m.openFocus = { _ in }
        #expect(m.unreadCount == 3)
        m.open(m.saved[0].id)
        #expect(m.unreadCount == 2)
        m.toggleDone(m.saved[1].id)
        #expect(m.unreadCount == 1)
    }

    // MARK: Tidy

    @Test func tidyOnAFakeModelSortsAndSuggestsButNeverRemoves() async throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .article, daysAgo: 1), Self.item(3, kind: .article, daysAgo: 25),
                     Self.item(4, kind: .video, daysAgo: 3, url: "https://video.example.test/4")])
        var asked: [ReadingTidyInput] = []
        m.tidyModel = { inputs in
            asked = inputs
            var r = ReadingTidyResult()
            for i in inputs {
                switch i.title {
                case "Article 2": r.tags[i.id] = ReadingTidyTag(tier: .top, why: "Short and from a writer you follow")
                case "Article 1": r.tags[i.id] = ReadingTidyTag(tier: .soon, why: "This week")
                default: r.tags[i.id] = ReadingTidyTag(tier: .someday, why: "No hurry")
                }
                if i.title == "Video 4" { r.letGo[i.id] = "Old news by now" }
            }
            return r
        }
        await m.tidy()
        #expect(asked.count == 4 && !m.tidying)
        #expect(m.sections.map(\.title) == ["Top picks", "Coming up", "Someday"])
        #expect(m.sections[0].items.map(\.title) == ["Article 2"])
        #expect(m.saved.first { $0.title == "Article 2" }?.tierWhy == "Short and from a writer you follow")
        // Let go: the model's pick and the stale rule, shown as a suggestion; all four are still saved.
        #expect(Set(m.letGo.map(\.item.title)) == ["Video 4", "Article 3"])
        #expect(m.letGo.first { $0.item.title == "Article 3" }?.why == "Saved 3 weeks ago, never opened")
        #expect(m.saved.count == 4)
        m.clearLetGo()
        #expect(m.saved.count == 2 && m.undoNotice?.text == "Let go of 2 items")
        m.undo()
        #expect(m.saved.count == 4)
    }

    @Test func tidyRunsWhenTenNewArrive() async throws {
        let m = try model()
        var calls = 0
        m.tidyModel = { _ in calls += 1; return ReadingTidyResult() }
        try m.store.setSetting(ReadingTidySchedule.key, json: ReadingTidySchedule(lastRun: Self.now, lastMaxID: 0))
        try seed(m, (1...9).map { Self.item(Int64($0), kind: .article) })
        await m.tidyIfDue()
        #expect(calls == 0)                                             // ran today, nine new: not yet
        try seed(m, [Self.item(10, kind: .article)])
        await m.tidyIfDue()
        #expect(calls == 1)
        await m.tidyIfDue()
        #expect(calls == 1)                                             // the count starts again
    }

    @Test func aFailedTidyKeepsTheOrder() async throws {
        let m = try model()
        try seed(m, [Self.item(1, kind: .article), Self.item(2, kind: .article), Self.item(3, kind: .article)])
        m.tidyModel = { _ in nil }
        let before = m.ordered.map(\.id)
        await m.tidy()
        #expect(m.tidyNote != nil && m.ordered.map(\.id) == before && m.saved.count == 3)
    }

    // MARK: Shell

    @Test func sidebarTabAndKeys() throws {
        let shell = ShellModel.fixtures()
        #expect(shell.tabs.contains(.saved) && ShellTab.saved.title == "Reading list")
        #expect(shell.handle(.char("6")) && shell.tab == .saved)
        #expect(shell.keyHints.contains { $0.0 == "X" })
    }
}
