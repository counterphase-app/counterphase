// Held back, a group at a time (owner, 2 December 2026): Archive all asks first and archives exactly the mail it
// named, one at a time, reporting a partial failure plainly; Hide in Counterphase hides here only and Undo brings back
// exactly those mails; E and H belong to the text while something is being typed. Synthetic data only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct HeldBulkTests {
    nonisolated static var stamp: Timestamp { Timestamp(MailFixtures.now.timeIntervalSince1970) }

    static func newsletter(_ id: Int64, ago: Int = 3600) -> MailItem {
        MailItem(id: id, mid: "<n\(id)@example.test>", account: "icloud", from: "Example List \(id)", addr: "list\(id)@example.test",
                 subject: "Issue \(id)", ts: stamp - ago, category: .newsletter, kind: .content, tier: .held, bulk: true)
    }

    static let items: [MailItem] = [
        MailItem(id: 1, mid: "<p1@example.test>", account: "icloud", from: "Pat Example", subject: "A question for you",
                 ts: stamp - 600, category: .other, matters: true, needs: .reply, tier: .new),
        newsletter(101), newsletter(102), newsletter(103), newsletter(104),
        MailItem(id: 201, mid: "<r1@example.test>", account: "icloud", from: "Shop Example", subject: "Your receipt",
                 ts: stamp - 7200, category: .receipt, tier: .held),
    ]

    /// Archives that fail for some ids; Archive all through the default loop (no undo tokens), or with tokens.
    actor Fake: MailActions {
        let failing: Set<Int64>
        let tokens: Bool
        private(set) var archived: [Int64] = []
        private(set) var undone: [Int64] = []
        private(set) var hidden: [[Int64]] = []
        private(set) var unhidden: [[Int64]] = []
        init(failing: Set<Int64> = [], tokens: Bool = false) { self.failing = failing; self.tokens = tokens }

        func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
            if failing.contains(item.id) { throw MailActionError("Could not reach the mail server") }
            archived.append(item.id)
            return MailActionOutcome(message: "Archived", undoable: true)
        }
        func archiveAll(_ items: [MailItem], progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BulkArchiveOutcome {
            guard tokens else {
                // The protocol's default: one perform at a time, no tokens.
                return await BulkArchive.run(items, progress: progress) { item in
                    _ = try await self.perform(.archive, on: item)
                    return nil
                }
            }
            return await BulkArchive.run(items, progress: progress) { item in
                _ = try await self.perform(.archive, on: item)
                return .later(msgID: item.id, until: 0, previous: nil)
            }
        }
        func undoArchiveAll(_ tokens: [UndoToken]) async -> BulkUndoOutcome {
            undone.append(contentsOf: tokens.map(\.msgID))
            return BulkUndoOutcome(restored: tokens.map(\.msgID))
        }
        func hide(_ ids: [Int64]) async throws -> HideReceipt { hidden.append(ids); return HideReceipt(ids: ids) }
        func unhide(_ receipt: HideReceipt) async throws { unhidden.append(receipt.ids) }
        func undo() async throws -> MailActionOutcome { MailActionOutcome(message: "Single undo", undoable: false) }
        func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome { DraftOutcome(message: "", openInMail: nil) }
    }

    static func model(_ actions: any MailActions, items: [MailItem] = items) -> MailViewModel {
        let m = MailViewModel(items: items, actions: actions, clock: MailFixtures.clock)
        m.bulkNoticeSeconds = 60
        return m
    }

    static func groupIDs(_ m: MailViewModel, _ cat: String) -> [Int64] {
        m.rows.first { $0.group?.cat == cat }?.group?.items.map(\.id) ?? []
    }

    // MARK: Which groups

    @Test func onlyHeldBackGroupsHaveTheActions() {
        for cat in ["newsletter", "notification", "promotion", "receipt", "delivery", "other", "older"] {
            #expect(HeldBulk.eligible(cat), "\(cat)")
        }
        for cat in ["todo", "newmore", "recentmore", "earlier", "later"] { #expect(!HeldBulk.eligible(cat), "\(cat)") }
    }

    @Test func theWordsAreShortAndPlain() {
        #expect(HeldBulk.confirmQuestion("newsletter", count: 12) == "Archive 12 newsletters in your mailbox?")
        #expect(HeldBulk.confirmQuestion("receipt", count: 1) == "Archive 1 receipt in your mailbox?")
        #expect(HeldBulk.confirmQuestion("older", count: 3) == "Archive 3 mails older than a week in your mailbox?")
        #expect(HeldBulk.archived(BulkArchiveOutcome(archived: Array(1...10), failed: [11, 12]), cat: "newsletter")
                == "Archived 10 of 12; 2 could not be moved")
        #expect(HeldBulk.archived(BulkArchiveOutcome(archived: [1, 2]), cat: "notification") == "Archived 2 notifications")
        #expect(HeldBulk.hideHelp.contains("stays in your mailbox untouched"))
    }

    // MARK: Archive all

    @Test func archiveAllAsksFirstAndArchivesExactlyTheIdsItNamed() async throws {
        let fake = Fake()
        let m = Self.model(fake)
        let named = Self.groupIDs(m, "newsletter")
        #expect(named == [101, 102, 103, 104])
        m.select("g:newsletter")
        #expect(m.handle(.char("e")))
        let request = try #require(m.bulkConfirm, "E opens the confirmation; nothing is archived yet")
        #expect(request.ids == named)
        #expect(request.question == "Archive 4 newsletters in your mailbox?")
        #expect(await fake.archived.isEmpty)

        // A new newsletter arrives while the confirmation shows: it is not included.
        m.update(items: Self.items + [Self.newsletter(105, ago: 30)])
        #expect(Self.groupIDs(m, "newsletter").contains(105))
        m.confirmArchiveAll()
        #expect(m.bulkConfirm == nil)
        #expect(!m.items.contains { named.contains($0.id) }, "they leave at once")
        #expect(m.items.contains { $0.id == 105 })
        await m.pending?.value
        #expect(await fake.archived == named, "one at a time, in order, and only those")
        #expect(m.bulkNotice?.text == "Archived 4 newsletters")
        #expect(m.bulkNotice?.canUndo == false, "the default loop has no tokens: no Undo is offered")
    }

    @Test func aPartialFailureIsReportedPlainlyAndTheFailedStay() async throws {
        let fake = Fake(failing: [102, 104])
        let m = Self.model(fake)
        m.beginArchiveAll("newsletter")
        m.confirmArchiveAll()
        await m.pending?.value
        #expect(m.bulkNotice?.text == "Archived 2 of 4; 2 could not be moved")
        #expect(m.bulkNotice?.tone == .done)
        #expect(m.status == "Archived 2 of 4; 2 could not be moved")
        // The fake changes no store, so the list shows what the mailbox has: the failed ones are back in the group.
        #expect(Set(Self.groupIDs(m, "newsletter")).isSuperset(of: [102, 104]))
    }

    @Test func noneMovedSaysWhy() async {
        let m = Self.model(Fake(failing: [101, 102, 103, 104]))
        m.beginArchiveAll("newsletter")
        m.confirmArchiveAll()
        await m.pending?.value
        #expect(m.bulkNotice?.text == "Could not reach the mail server · none of the 4 was moved")
        #expect(m.bulkNotice?.tone == .failed)
    }

    @Test func theLoopStopsTryingAfterThreeFailuresInARow() async {
        let list = (1...6).map { Self.newsletter(Int64($0)) }
        var tried: [Int64] = []
        let out = await BulkArchive.run(list, progress: { _ in }) { item in
            tried.append(item.id)
            throw MailActionError("Could not reach the mail server")
        }
        #expect(tried == [1, 2, 3])
        #expect(out.failed == [1, 2, 3, 4, 5, 6] && out.archived.isEmpty)
    }

    @Test func cancelArchivesNothing() async {
        let fake = Fake()
        let m = Self.model(fake)
        m.select("g:newsletter")
        _ = m.handle(.char("e"))
        #expect(m.handle(.escape))
        #expect(m.bulkConfirm == nil)
        await m.pending?.value
        #expect(await fake.archived.isEmpty)
        #expect(Self.groupIDs(m, "newsletter").count == 4)
    }

    @Test func undoAfterArchiveAllMovesBackExactlyThoseMails() async {
        let fake = Fake(failing: [103], tokens: true)
        let m = Self.model(fake)
        m.beginArchiveAll("newsletter")
        m.confirmArchiveAll()
        await m.pending?.value
        #expect(m.bulkNotice?.canUndo == true)
        #expect(m.status == "Archived 3 of 4; 1 could not be moved · Z to undo")
        _ = m.handle(.char("z"))
        await m.pending?.value
        #expect(await fake.undone == [101, 102, 104])
        #expect(m.bulkNotice?.text == "Back in the inbox: 3")
        #expect(m.bulkNotice?.canUndo == false)
    }

    // MARK: Hide

    @Test func hideIsLocalAndUndoShowsExactlyThoseMails() async {
        let preview = PreviewMailActions()
        let m = Self.model(preview)
        m.select("g:newsletter")
        #expect(m.handle(.char("h")), "no confirmation")
        #expect(m.bulkConfirm == nil)
        #expect(!m.items.contains { (101...104).contains($0.id) }, "gone at once")
        #expect(m.items.contains { $0.id == 201 }, "other groups are untouched")
        await m.pending?.value
        #expect(await preview.hidden == [[101, 102, 103, 104]])
        #expect(await preview.calls.isEmpty, "nothing asked of the mailbox")
        #expect(m.bulkNotice?.text == "Hid 4 newsletters in Counterphase · your mailbox is unchanged")
        #expect(m.bulkNotice?.canUndo == true)

        // A refresh while hidden keeps them hidden (the fixture store still has them).
        m.update(items: Self.items)
        #expect(!m.items.contains { (101...104).contains($0.id) })

        m.undoBulk()
        await m.pending?.value
        #expect(await preview.unhidden == [[101, 102, 103, 104]])
        #expect(Self.groupIDs(m, "newsletter") == [101, 102, 103, 104])
        #expect(m.bulkNotice?.text == "Showing all 4 again")
    }

    @Test func aSingleActionAfterABatchIsWhatZTakesBack() async {
        let fake = Fake()
        let m = Self.model(fake)
        m.hideGroup("receipt")
        await m.pending?.value
        m.perform(.pin, on: Self.items[0])
        await m.pending?.value
        m.undo()
        await m.pending?.value
        #expect(await fake.unhidden.isEmpty)
        #expect(m.status == "Single undo")
    }

    @Test func theStoreHidesAndUnhidesAndKeepsAReplyMark() throws {
        let store = try CounterphaseStore.inMemory()
        try store.markHandled(msgID: 7, at: 100)
        let replaced = try store.hide(msgIDs: [7, 8], at: 200)
        #expect(replaced == [CounterphaseStore.HandledMark(msgID: 7, how: "replied", at: 100)])
        #expect(try store.hiddenIDs() == [7, 8])
        #expect(try store.handledIDs().isEmpty, "hidden is not replied")
        try store.unhide(msgIDs: [7, 8], restoring: replaced)
        #expect(try store.hiddenIDs().isEmpty)
        #expect(try store.handledIDs() == [7], "the reply mark is back as it was")
    }

    @Test func liveHideLeavesTheMailboxAloneAndTheFeedDropsTheMail() async throws {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        let header = MessageHeader(mid: "k1@example.test", account: "icloud", ts: Self.stamp - 3600, fromName: "Example List",
                                   fromAddr: "list@example.test", subject: "Synthetic issue")
        try store.record([FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: 1),
                                         role: .inbox, flags: [])], now: Self.stamp)
        let id = try #require(try store.message(mid: "k1@example.test")).id
        let data = RuntimeStore(store)
        try data.runPipeline(now: Self.stamp)
        #expect(try data.items(now: Self.stamp, preferred: nil).contains { $0.id == id })

        let actions = LiveMailActions(writer: MailboxWriter(store: store, clock: { MailFixtures.now }), store: store,
                                      clock: { MailFixtures.now })
        let receipt = try await actions.hide([id])
        #expect(try !data.items(now: Self.stamp, preferred: nil).contains { $0.id == id })
        #expect(try store.writeLog().isEmpty, "nothing touched a mailbox")
        try await actions.unhide(receipt)
        #expect(try data.items(now: Self.stamp, preferred: nil).contains { $0.id == id })
    }

    // MARK: Keys

    @Test func eAndHBelongToTheTextWhileTyping() async {
        let preview = PreviewMailActions()
        let m = Self.model(preview)
        m.select("g:newsletter")
        m.editorFocused = true
        #expect(!m.handle(.char("e")))
        #expect(!m.handle(.char("h")))
        m.editorFocused = false
        m.beginSearch()
        m.searchFocused = true
        #expect(!m.handle(.char("e")))
        #expect(!m.handle(.char("h")))
        m.endSearch()
        m.searchFocused = false
        #expect(m.bulkConfirm == nil)
        await m.pending?.value
        #expect(await preview.hidden.isEmpty)
        #expect(Self.groupIDs(m, "newsletter").count == 4)
    }

    @Test func eAndHDoNothingToTheUpperFoldLinesOrAnOpenMail() async throws {
        let preview = PreviewMailActions()
        let older = (1...4).map { n in
            MailItem(id: Int64(300 + n), mid: "<e\(n)@example.test>", account: "icloud", from: "Someone \(n)", subject: "Earlier \(n)",
                     ts: Self.stamp - 86_400 * 2, matters: true, tier: .earlier)
        }
        let m = Self.model(preview, items: Self.items + older)
        m.select("g:earlier")
        #expect(m.selectedID == "g:earlier")
        #expect(m.selectedHeldGroup == nil)
        _ = m.handle(.char("h"))
        _ = m.handle(.char("e"))
        #expect(m.bulkConfirm == nil)
        // With a mail open, E archives that mail as before, not the selected group.
        let open = try #require(m.items.first { $0.id == 1 })
        m.open(open)
        #expect(m.selectedHeldGroup == nil)
        await m.pending?.value
        #expect(await preview.hidden.isEmpty)
    }

    @Test func multiSelectArchiveUsesBatchWithProgressUndoAndTracksPendingWrites() async {
        let fake = Fake(tokens: true)
        let m = Self.model(fake)
        m.multiSelectedIDs = [101, 102, 103]
        #expect(!m.hasPendingMailWrites)
        m.bulkPerform(.archive)
        #expect(m.multiSelectedIDs.isEmpty)
        #expect(m.hasPendingMailWrites, "pending write flag stays true while batch runs")
        #expect(m.bulkNotice?.tone == .working, "working progress toast shown instead of premature Archived status")
        #expect(m.bulkNotice?.text == "Archiving 0 of 3…")
        await m.waitForMailWrites()
        #expect(!m.hasPendingMailWrites)
        #expect(await fake.archived == [101, 102, 103])
        #expect(m.bulkNotice?.tone == .done)
        #expect(m.bulkNotice?.text == "Archived 3 messages")
        #expect(m.bulkNotice?.canUndo == true)
        m.undoBulk()
        await m.waitForMailWrites()
        #expect(await fake.undone == [101, 102, 103])
    }
}
