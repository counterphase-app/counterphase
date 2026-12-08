// After acting on an item, the lists update at once (owner, 2 December 2026). A sent reply marks the mail handled:
// it leaves Matters now, Still relevant and Still to do in the same tick (Mail and the Brief), Undo or a failed send
// puts it back, a sync that still reads the old flags cannot bring it back, a saved draft changes nothing, and a pin
// stays a pin. The other verbs show in both screens at once through the one shared overlay. Synthetic data only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct HandledReplyTests {
    /// Mail, the Brief and the shell that shares one overlay between them.
    @MainActor struct Screens {
        let shell: ShellModel
        let actions: PreviewMailActions
        var mail: MailViewModel { shell.mail }
        var brief: BriefModel { shell.brief }
    }

    static func screens(items: [MailItem] = MailFixtures.items, reminders: [ReminderItem] = [],
                        reminderActions: any ReminderCompletion = PreviewReminderCompletion(),
                        pause: @escaping @Sendable (Double) async throws -> Void = { _ in }) -> Screens {
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        mail.undoPause = pause
        mail.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []), replyAll: (["sender@example.test"], []),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }
        let brief = BriefModel(inputs: BriefInputs(mail: mail.storeItems, reminders: reminders), mailActions: actions,
                               reminderActions: reminderActions, calendar: MailFixtures.clock.calendar, now: { MailFixtures.now })
        let shell = ShellModel(tab: .mail, mail: mail, brief: brief)
        return Screens(shell: shell, actions: actions)
    }

    /// Opens the mail, writes a reply and presses Send. Returns before the undo pause has run.
    static func reply(to id: Int64, in s: Screens) throws {
        let item = try #require(s.mail.items.first { $0.id == id })
        s.mail.startReply(item)
        s.mail.updateText("Yes, that works.")
        s.mail.send()
    }

    static func needsYou(_ m: MailViewModel) -> Set<Int64> {
        var ids = Set<Int64>()
        for row in m.rows {
            if case .card(let it) = row.kind { ids.insert(it.id) }
            if case .compact(let it, _, let solo, _) = row.kind, solo { ids.insert(it.id) }      // Still relevant rows
            if let g = row.group, ["todo", "newmore", "recentmore"].contains(g.cat) { ids.formUnion(g.items.map(\.id)) }
        }
        return ids
    }

    static func todoGroup(_ m: MailViewModel) -> [Int64] { m.rows.first { $0.group?.cat == "todo" }?.group?.items.map(\.id) ?? [] }
    static func earlierGroup(_ m: MailViewModel) -> [Int64] { m.rows.first { $0.group?.cat == "earlier" }?.group?.items.map(\.id) ?? [] }

    // MARK: Reply sent

    @Test func aSentReplyLeavesEveryNeedsYouListInTheSameTick() async throws {
        let s = Self.screens()
        #expect(Self.needsYou(s.mail).contains(1) && Self.todoGroup(s.mail).contains(1))
        #expect(s.brief.cards.contains { $0.mail?.id == 1 })
        let todoBefore = s.brief.content.todo
        try Self.reply(to: 1, in: s)
        // No await: the same tick as Send.
        #expect(!Self.needsYou(s.mail).contains(1), "gone from Matters now, Still relevant and Still to do")
        #expect(!Self.todoGroup(s.mail).contains(1))
        #expect(!s.brief.cards.contains { $0.mail?.id == 1 }, "gone from the Brief")
        #expect(s.brief.content.todo == todoBefore - 1, "Still to do · N drops")
        let shown = try #require(s.mail.items.first { $0.id == 1 })
        #expect(shown.replied && shown.tier == .earlier && !shown.todo, "handled: still in the inbox, in Earlier")
        #expect(Self.earlierGroup(s.mail).contains(1), "replied mail appears under Earlier and never vanishes")
        let convoNow = s.mail.conversation(of: shown)
        #expect(convoNow.contains { $0.mine && s.mail.conversationMessageText(for: $0) == "Yes, that works." },
                "Marc's reply shows immediately in the conversation")
        #expect(s.mail.openItem?.id == 1, "the reader keeps the mail while the send runs")

        await s.mail.pending?.value
        #expect(s.mail.compose?.isSent == true && s.mail.openItem?.id == 1, "the confirmation stays until Done")
        #expect(!Self.needsYou(s.mail).contains(1))
        #expect(Self.earlierGroup(s.mail).contains(1), "stays under Earlier after commit")
        #expect(await s.actions.sends.count == 1)

        // Done: the next mail opens, as after Archive, and the selection follows it.
        s.mail.discardReply()
        let next = try #require(s.mail.openItem, "the reader moves on instead of closing")
        #expect(next.id != 1)
        let selected = try #require(s.mail.selectedRow)
        #expect(selected.item?.id == next.id && selected.isSelectable)
    }

    @Test func escOnTheSentConfirmationAlsoClosesTheReader() async throws {
        let s = Self.screens()
        try Self.reply(to: 1, in: s)
        await s.mail.pending?.value
        #expect(s.mail.handle(.escape))
        #expect(s.mail.openItem == nil && s.mail.compose == nil)
    }

    @Test func undoPutsTheMailBack() throws {
        let s = Self.screens(pause: { _ in try await Task.sleep(for: .seconds(600)) })
        let rowsBefore = Self.needsYou(s.mail)
        let todoBefore = s.brief.content.todo
        try Self.reply(to: 1, in: s)
        #expect(!Self.needsYou(s.mail).contains(1))
        s.mail.undoSend()
        #expect(Self.needsYou(s.mail) == rowsBefore)
        #expect(s.brief.cards.contains { $0.mail?.id == 1 } && s.brief.content.todo == todoBefore)
        #expect(s.mail.items.first { $0.id == 1 }?.replied == false)
        let restored = try #require(s.mail.items.first { $0.id == 1 })
        #expect(!s.mail.conversation(of: restored).contains { $0.mine }, "undo removes the optimistic reply from the conversation")
        #expect(s.mail.overlay.isEmpty)
    }

    @Test func aFailedSendPutsItBackWithTheReason() async throws {
        let s = Self.screens()
        await s.actions.failNextSend(MailActionError("The server refused it, so nothing was sent"))
        try Self.reply(to: 1, in: s)
        #expect(!Self.needsYou(s.mail).contains(1))
        await s.mail.pending?.value
        #expect(Self.needsYou(s.mail).contains(1) && s.brief.cards.contains { $0.mail?.id == 1 })
        let back = try #require(s.mail.items.first { $0.id == 1 })
        #expect(!s.mail.conversation(of: back).contains { $0.mine }, "a failed send removes the reply from the conversation")
        #expect(s.mail.status == "The server refused it, so nothing was sent")
        #expect(s.mail.compose?.phase == .failed("The server refused it, so nothing was sent"))
    }

    @Test func anUncertainSendComesBackUntilCheckSentFindsIt() async throws {
        let s = Self.screens()
        await s.actions.failNextSend(MailActionError(MailWriteError.sendUncertain.description))
        try Self.reply(to: 1, in: s)
        await s.mail.pending?.value
        #expect(Self.needsYou(s.mail).contains(1), "not known to have gone: it stays in the lists")
        await s.actions.answerCheckSent(true)
        s.mail.checkSent()
        await s.mail.pending?.value
        #expect(!Self.needsYou(s.mail).contains(1) && !s.brief.cards.contains { $0.mail?.id == 1 })
        #expect(await s.actions.marked == [1], "recorded as handled on this Mac")
    }

    @Test func aSyncWithTheOldFlagsDoesNotBringItBack() async throws {
        let s = Self.screens()
        try Self.reply(to: 1, in: s)
        await s.mail.pending?.value
        // The two-minute sync reads the server before it shows \Answered.
        s.mail.update(items: MailFixtures.items)
        s.brief.update(BriefInputs(mail: s.mail.storeItems))
        #expect(!Self.needsYou(s.mail).contains(1) && !s.brief.cards.contains { $0.mail?.id == 1 })
        // The store reads it as replied: the overlay goes and nothing moves.
        let confirmed = MailFixtures.items.map { m -> MailItem in
            guard m.id == 1 else { return m }
            var r = m
            r.replied = true
            return MailHandled.applied(r)
        }
        s.mail.update(items: confirmed)
        #expect(s.mail.overlay.isEmpty)
        #expect(!Self.needsYou(s.mail).contains(1) && s.mail.items.first { $0.id == 1 }?.tier == .earlier)
    }

    @Test func savingADraftIsNotHandling() async throws {
        let s = Self.screens()
        let item = try #require(s.mail.items.first { $0.id == 1 })
        s.mail.startReply(item)
        s.mail.updateText("Draft only")
        s.mail.saveReply()
        await s.mail.pending?.value
        #expect(s.mail.compose?.isSaved == true)
        #expect(Self.needsYou(s.mail).contains(1) && Self.todoGroup(s.mail).contains(1))
        #expect(s.brief.cards.contains { $0.mail?.id == 1 })
        #expect(s.mail.overlay.isEmpty)
        // Done on a saved draft leaves the reader open on the mail.
        s.mail.discardReply()
        #expect(s.mail.openItem?.id == 1)
    }

    @Test func aPinnedMailStaysAPinOnly() async throws {
        let now = Timestamp(MailFixtures.now.timeIntervalSince1970)
        let pinned = MailItem(id: 70, from: "Pat Example", addr: "pat@example.test", subject: "Plans", ts: now - 3600, pinned: true,
                              matters: true, why: "Pinned", needs: .reply, tier: .new, todo: true)
        let other = MailItem(id: 71, from: "Sam Example", addr: "sam@example.test", subject: "Lunch", ts: now - 7200,
                             matters: true, why: "Written to you by a person", tier: .new)
        let s = Self.screens(items: [pinned, other])
        #expect(s.brief.cards.contains { $0.mail?.id == 70 })
        let todoBefore = s.brief.content.todo
        try Self.reply(to: 70, in: s)
        #expect(Self.todoGroup(s.mail) == [70], "still in Still to do, as a pin")
        #expect(!s.mail.rows.contains { if case .card(let it) = $0.kind { it.id == 70 } else { false } }, "not in Matters now")
        #expect(!s.brief.cards.contains { $0.mail?.id == 70 } && s.brief.content.todo == todoBefore, "the pin still counts")
        let shown = try #require(s.mail.items.first { $0.id == 70 })
        #expect(shown.pinned && shown.todo && shown.tier == .earlier)
        await s.mail.pending?.value
    }

    @Test func theRuleIsPure() {
        var m = MailItem(id: 1, from: "A", subject: "S", ts: 0, replied: true, matters: true, why: "Waiting for your reply", tier: .recent, todo: true)
        MailHandled.apply(&m)
        #expect(m.tier == .earlier && !m.todo)
        var held = MailItem(id: 2, from: "A", subject: "S", ts: 0, replied: true, tier: .held)
        MailHandled.apply(&held)
        #expect(held.tier == .held)
        var open = MailItem(id: 3, from: "A", subject: "S", ts: 0, matters: true, tier: .new, todo: true)
        MailHandled.apply(&open)
        #expect(open.tier == .new && open.todo, "not replied: unchanged")
        #expect(BriefPicks.heldMail([MailItem(id: 4, from: "A", subject: "S", ts: 0, replied: true, tier: .earlier)]) == 0,
                "handled mail is not 'held back'")
    }

    // MARK: Other verbs show in both screens at once

    @Test func archiveInMailLeavesTheBriefInTheSameTick() throws {
        let s = Self.screens()
        let card = try #require(s.brief.cards.compactMap(\.mail).first)
        s.mail.perform(.archive, on: card)
        #expect(!s.mail.items.contains { $0.id == card.id })
        #expect(!s.brief.cards.contains { $0.mail?.id == card.id })
    }

    @Test func pinAndLaterFromTheBriefShowInMailInTheSameTick() throws {
        let s = Self.screens()
        let card = try #require(s.brief.cards.compactMap(\.mail).first { !$0.pinned })
        s.brief.perform(.pin, on: card)
        #expect(s.mail.items.first { $0.id == card.id }?.pinned == true)
        #expect(Self.todoGroup(s.mail).contains(card.id))
        let next = try #require(s.brief.cards.compactMap(\.mail).first { $0.id != card.id })
        s.brief.perform(.later(until: Timestamp(MailFixtures.now.timeIntervalSince1970) + 86_400), on: next)
        #expect(!Self.needsYou(s.mail).contains(next.id))
        #expect(s.mail.rows.first { $0.group?.cat == "later" }?.group?.items.contains { $0.id == next.id } == true)
    }

    @Test func aReplyStartedFromTheBriefLeavesTheBriefWhenSent() throws {
        let s = Self.screens()
        s.shell.select(.brief)
        let card = try #require(s.brief.cards.compactMap(\.mail).first { $0.id == 1 })
        s.brief.perform(.reply, on: card)          // opens Mail's reader with the reply box
        #expect(s.shell.tab == .mail && s.mail.compose?.itemID == 1)
        s.mail.updateText("Yes, that works.")
        s.mail.send()
        #expect(!s.brief.cards.contains { $0.mail?.id == 1 })
    }

    /// Completes after the test answers.
    actor HeldReminders: ReminderCompletion {
        private var waiting: [CheckedContinuation<Bool, Never>] = []
        var isWaiting: Bool { !waiting.isEmpty }
        func complete(_ item: ReminderItem) async throws -> MailActionOutcome {
            let ok = await withCheckedContinuation { waiting.append($0) }
            guard ok else { throw MailActionError("no") }
            return MailActionOutcome(message: "Completed", undoable: true)
        }
        func undo() async throws -> MailActionOutcome { MailActionOutcome(message: "Reopened", undoable: false) }
        func answer(_ ok: Bool) { waiting.removeFirst().resume(returning: ok) }
    }

    @Test func aReminderDoneInTheBriefLeavesAtOnceAndComesBackOnFailure() async throws {
        let due = Timestamp(MailFixtures.now.timeIntervalSince1970) + 600
        let r = ReminderItem(id: "rem-1", title: "Call the plumber", due: due, matters: true, rank: 1, tier: .new)
        let held = HeldReminders()
        let s = Self.screens(reminders: [r], reminderActions: held)
        #expect(s.brief.cards.contains { $0.reminder?.id == "rem-1" })
        s.brief.complete(r)
        #expect(!s.brief.cards.contains { $0.reminder?.id == "rem-1" }, "gone before Reminders answers")
        while !(await held.isWaiting) { await Task.yield() }
        await held.answer(false)
        await s.brief.pending?.value
        #expect(s.brief.cards.contains { $0.reminder?.id == "rem-1" })
        #expect(s.brief.status == "That did not work; Reminders was not changed.")

        s.brief.complete(r)
        while !(await held.isWaiting) { await Task.yield() }
        await held.answer(true)
        await s.brief.pending?.value
        #expect(!s.brief.cards.contains { $0.reminder?.id == "rem-1" }, "still gone while Reminders is read again")
        // Its next occurrence reads differently and shows.
        var next = r
        next.due = due + 7 * 86_400
        s.brief.update(BriefInputs(mail: s.mail.storeItems, reminders: [next]))
        #expect(s.brief.cards.contains { $0.reminder?.id == "rem-1" })
    }

    @Test func aReminderAddedFromAnEventAsksForARereadAtOnce() async {
        let s = Self.screens()
        var reread = 0
        s.brief.changed = { reread += 1 }
        let e = BriefEvent(id: "e1:1", title: "Dentist", start: Timestamp(MailFixtures.now.timeIntervalSince1970) + 7200,
                           end: Timestamp(MailFixtures.now.timeIntervalSince1970) + 9000, location: "", calendar: "", url: "", color: "")
        s.brief.remind(e, leadMinutes: 30, listID: nil)
        await s.brief.pending?.value
        #expect(reread == 1)
    }

    // MARK: The store keeps it

    nonisolated static let now = Date(timeIntervalSince1970: 1_796_083_200)
    nonisolated static var stamp: Timestamp { Timestamp(now.timeIntervalSince1970) }

    @Test func theStoreKeepsAReplySentHereWhateverTheFlagsSay() async throws {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([.iCloud(username: "reader@example.test")], to: store)
        let header = MessageHeader(mid: "h1@example.test", account: "icloud", ts: Self.stamp - 3600, fromName: "Pat Example",
                                   fromAddr: "pat@example.test", toAddrs: "reader@example.test", subject: "Synthetic question")
        try store.record([FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: 1),
                                         role: .inbox, flags: [])], now: Self.stamp)
        let id = try #require(try store.message(mid: "h1@example.test")).id
        let data = RuntimeStore(store)
        try data.runPipeline(now: Self.stamp)
        try store.appendFeedback(kind: "teach_imp", msgID: id, now: Self.stamp)          // it matters
        let before = try #require(try data.items(now: Self.stamp, preferred: nil).first { $0.id == id })
        #expect(before.matters && before.tier == .new && !before.replied)

        let actions = LiveMailActions(writer: MailboxWriter(store: store, clock: { Self.now }), store: store, clock: { Self.now })
        await actions.markReplied(before)
        #expect(try store.handledIDs() == [id])
        // The location still has no \Answered (the server has not been read since): the mail stays handled.
        let after = try #require(try data.items(now: Self.stamp, preferred: nil).first { $0.id == id })
        #expect(after.replied && after.tier == .earlier && !after.todo)
        #expect(try store.writeLog().isEmpty, "recording it locally never touches a mailbox")
    }

    // MARK: Replied mail moves to Earlier & rises on new inbound

    @Test func repliedMailMovesToEarlierAndRisesAgainWhenOtherPersonReplies() async throws {
        let now = Self.stamp
        let first = MailItem(id: 501, mid: "t1@example.test", account: "icloud", from: "Sam Example",
                             addr: "sam@example.test", subject: "Friday dinner", ts: now - 3600, unread: true,
                             pinned: false, replied: false, inbox: true, matters: true, why: "Waiting for your reply",
                             needs: .reply, tier: .new, todo: true)
        let s = Self.screens(items: [first])
        s.mail.conversations = [501: "t1@example.test"]

        // Marc replies: moves to Earlier immediately, leaves Matters now and the Brief, reply shows in conversation.
        try Self.reply(to: 501, in: s)
        #expect(!Self.needsYou(s.mail).contains(501))
        #expect(!s.brief.cards.contains { $0.mail?.id == 501 })
        #expect(Self.earlierGroup(s.mail) == [501], "replied mail appears under Earlier, never vanishes")
        await s.mail.pending?.value
        #expect(Self.earlierGroup(s.mail) == [501])

        // Once the store records the real Sent turn, conversation(of:) deduplicates cleanly (only one "You" turn).
        var persistedSent = MailItem(id: 502, mid: "reply-501@example.test", account: "icloud", from: "",
                                     addr: "reader@example.test", subject: "Re: Friday dinner", ts: now - 10,
                                     unread: false, pinned: false, replied: false, inbox: false,
                                     snippet: "Yes, that works.", tier: .earlier)
        persistedSent.mine = true
        persistedSent.toLine = "sender@example.test"
        let sent = persistedSent
        s.mail.loadStoredConversation = { id in id == 501 ? [first, sent] : nil }
        await s.mail.refreshReaderConversation(itemID: 501, revision: s.mail.conversationRevision)
        let shown = try #require(s.mail.items.first { $0.id == 501 })
        let turns = s.mail.conversation(of: shown)
        #expect(turns.filter(\.mine).count == 1, "local sent turn deduplicates against the stored Sent turn")

        // Sam replies back: thread rises again to Matters now and Brief's Needs you.
        s.mail.discardReply()
        var repliedFirst = first
        repliedFirst.replied = true
        MailHandled.apply(&repliedFirst)
        let followUp = MailItem(id: 503, mid: "t2@example.test", account: "icloud", from: "Sam Example",
                                addr: "sam@example.test", subject: "Re: Friday dinner", ts: now - 60, unread: true,
                                pinned: false, replied: false, inbox: true, matters: true, why: "Waiting for your reply",
                                needs: .reply, tier: .new, todo: true)
        s.mail.conversations = [501: "t1@example.test", 503: "t1@example.test"]
        s.mail.update(items: [followUp, repliedFirst])
        s.brief.update(BriefInputs(mail: s.mail.storeItems))

        #expect(Self.needsYou(s.mail).contains(503), "new inbound reply rises back into Matters now")
        #expect(s.brief.cards.contains { $0.mail?.id == 503 }, "new inbound reply rises back onto the Brief")
        let card = try #require(s.mail.rows.first { $0.item?.id == 503 })
        #expect(card.related.map(\.id) == [501], "the earlier replied message clusters under the new reply")
    }

    // MARK: Send & archive (⇧⌘↩)

    /// Controllable pause gate so tests can assert exact state during the Undo pause without sleeping.
    actor PauseGate {
        private var continuation: CheckedContinuation<Void, any Error>?
        private var waiting = false
        private var cancelled = false
        var isWaiting: Bool { waiting }

        func wait() async throws {
            if cancelled || Task.isCancelled { throw CancellationError() }
            waiting = true
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, any Error>) in
                    if cancelled || Task.isCancelled {
                        waiting = false
                        c.resume(throwing: CancellationError())
                    } else {
                        continuation = c
                    }
                }
            } onCancel: {
                Task { await self.cancel() }
            }
        }

        func release() {
            waiting = false
            continuation?.resume()
            continuation = nil
        }

        func cancel() {
            cancelled = true
            waiting = false
            continuation?.resume(throwing: CancellationError())
            continuation = nil
        }
    }

    /// Actions mock that supports real undoable archives (so tests can verify Z / Undo after Send & archive).
    actor UndoablePreviewActions: MailActions {
        private(set) var sends: [(ReplyRequest, String, Int64)] = []
        private(set) var archives: [Int64] = []
        private(set) var undos: [Int64] = []
        private var archivedStack: [Int64] = []
        var failArchive: MailActionError?

        func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
            if action == .archive {
                if let err = failArchive { failArchive = nil; throw err }
                archives.append(item.id)
                archivedStack.append(item.id)
                return MailActionOutcome(message: "Archived", undoable: true)
            }
            return MailActionOutcome(message: "Done", undoable: false)
        }

        func archiveAll(_ items: [MailItem], progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BulkArchiveOutcome {
            var out = BulkArchiveOutcome()
            for (n, it) in items.enumerated() {
                archives.append(it.id)
                out.archived.append(it.id)
                out.undo.append(.inboxLabel(msgID: it.id, all: LocationKey(account: it.account, folder: "Archive", uidvalidity: 1, uid: it.id), inbox: nil))
                await progress(n + 1)
            }
            return out
        }

        func undoArchiveAll(_ tokens: [UndoToken]) async -> BulkUndoOutcome {
            let ids = tokens.map(\.msgID)
            undos.append(contentsOf: ids)
            return BulkUndoOutcome(restored: ids)
        }

        func undo() async throws -> MailActionOutcome {
            guard let id = archivedStack.popLast() else { return MailActionOutcome(message: "Nothing to undo", undoable: false) }
            undos.append(id)
            return MailActionOutcome(message: "Back in the inbox", undoable: false)
        }

        func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome { DraftOutcome(message: "", openInMail: nil) }
        func send(_ request: ReplyRequest, session: String, replyingTo item: MailItem) async throws -> MailSendOutcome {
            sends.append((request, session, item.id))
            return MailSendOutcome(message: "Sent · a copy is in Sent", openInMail: nil)
        }
        nonisolated func canSend(_ item: MailItem) -> Bool { true }
    }

    @Test func sendAndArchiveWaitsForUndoPauseThenArchivesWithNormalUndo() async throws {
        let gate = PauseGate()
        let actions = UndoablePreviewActions()
        let mail = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock)
        mail.undoPause = { _ in try await gate.wait() }
        mail.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []), replyAll: (["sender@example.test"], []),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }
        let item = try #require(mail.items.first { $0.id == 1 })
        mail.startReply(item)
        #expect(mail.compose?.canArchive == true)
        mail.updateText("Sounds great, see you then.")

        // Trigger via ⇧⌘↩.
        #expect(mail.composeKey(.commandShiftReturn))
        while !(await gate.isWaiting) { await Task.yield() }

        // During the Undo pause: moved to Earlier, NOT sent and NOT archived yet.
        #expect(mail.pendingSend?.phase == .waiting)
        #expect(mail.pendingSend?.archiveAfter == true)
        #expect(Self.earlierGroup(mail).contains(1), "in Earlier while waiting out the send Undo pause")
        #expect(await actions.sends.isEmpty)
        #expect(await actions.archives.isEmpty, "must not archive during the send Undo pause")

        // Release the pause: send commits first, then archives through the normal path with Undo.
        await gate.release()
        await mail.pending?.value
        #expect(await actions.sends.map(\.2) == [1])
        #expect(await actions.archives == [1])
        #expect(mail.pendingSend?.phase == .sent)
        #expect(mail.pendingSend?.archived == true)
        #expect(mail.pendingSend?.canUndoArchive == true)
        #expect(mail.status == "Sent & archived · Z to undo")

        // Pressing Z / Undo moves the mail back to the inbox without unsending the reply.
        mail.editorFocused = false
        #expect(mail.handle(.char("z")))
        await mail.pending?.value
        #expect(await actions.undos == [1])
        #expect(mail.pendingSend == nil)
    }

    @Test func sendAndArchiveShowsSentIfTheThreadWasAlreadyArchived() async throws {
        let gate = PauseGate()
        let s = Self.screens(pause: { _ in try await gate.wait() })
        var item = try #require(s.mail.items.first { $0.id == 1 })
        s.mail.startReply(item)
        s.mail.updateText("Thanks.")
        s.mail.sendAndArchive()
        #expect(s.mail.pendingSend?.archiveAfter == true)

        while !(await gate.isWaiting) { await Task.yield() }
        item.inbox = false
        s.mail.update(items: [item])
        await gate.release()
        await s.mail.pending?.value

        #expect(s.mail.pendingSend?.phase == .sent)
        #expect(s.mail.pendingSend?.archived == false)
        #expect(s.mail.status == "Preview only: nothing was sent")
        #expect((await s.actions.calls).isEmpty)
    }

    @Test func undoDuringSendAndArchivePausePreventsBothSendAndArchive() async throws {
        let gate = PauseGate()
        let s = Self.screens(pause: { _ in try await gate.wait() })
        let item = try #require(s.mail.items.first { $0.id == 1 })
        s.mail.startReply(item)
        s.mail.updateText("Actually, wait.")
        s.mail.sendAndArchive()
        while !(await gate.isWaiting) { await Task.yield() }

        #expect(s.mail.pendingSend?.archiveAfter == true)
        let sendsDuringPause = await s.actions.sends
        let callsDuringPause = await s.actions.calls
        #expect(sendsDuringPause.isEmpty && callsDuringPause.isEmpty)

        s.mail.undoSend()
        await s.mail.pending?.value
        #expect(await s.actions.sends.isEmpty, "send was undone")
        #expect((await s.actions.calls).isEmpty, "archive never ran when send was undone")
        #expect(Self.needsYou(s.mail).contains(1) && s.brief.cards.contains { $0.mail?.id == 1 })
        #expect(s.mail.compose?.phase == .writing && s.mail.compose?.text == "Actually, wait.")
    }

    @Test func failedSendWithSendAndArchiveNeverArchives() async throws {
        let s = Self.screens()
        await s.actions.failNextSend(MailActionError("The server refused it, so nothing was sent"))
        let item = try #require(s.mail.items.first { $0.id == 1 })
        s.mail.startReply(item)
        s.mail.updateText("Confirming.")
        s.mail.sendAndArchive()
        await s.mail.pending?.value
        #expect((await s.actions.calls).isEmpty, "a failed send must not archive")
        #expect(Self.needsYou(s.mail).contains(1))
    }

    @Test func replyFramingAndDraftKeyUseTheLoadedReaderConversation() async throws {
        let first = MailItem(id: 601, mid: "first@example.test", account: "icloud", from: "Pat",
                             addr: "pat@example.test", subject: "Plans", ts: Self.stamp + 36_000,
                             unread: false, pinned: false, replied: false, inbox: false, tier: .earlier)
        let middle = MailItem(id: 602, mid: "middle@example.test", account: "icloud", from: "Pat",
                              addr: "pat@example.test", subject: "Re: Plans", ts: Self.stamp + 39_600,
                              unread: true, pinned: false, replied: false, inbox: true, tier: .new)
        let latest = MailItem(id: 603, mid: "latest@example.test", account: "icloud", from: "Pat",
                              addr: "pat@example.test", subject: "Re: Plans", ts: Self.stamp + 41_400,
                              unread: true, pinned: false, replied: false, inbox: false, tier: .earlier)
        let s = Self.screens(items: [middle])
        s.mail.startReply(middle)
        let compose = try #require(s.mail.compose)
        let originalKey = s.mail.cacheKey(middle, compose: compose, intent: "plans")
        #expect(!s.mail.omitsFrame(middle))

        s.mail.loadStoredConversation = { _ in [first, middle, latest] }
        await s.mail.refreshReaderConversation(itemID: middle.id, revision: s.mail.conversationRevision)

        #expect(s.mail.omitsFrame(middle))
        #expect(s.mail.cacheKey(middle, compose: compose, intent: "plans") != originalKey)
        #expect(s.mail.conversation(of: latest).map(\.id) == [latest.id])
    }

    @Test func sendAndArchiveArchivesAllInboxMessagesInThreadAndUndoesTogether() async throws {
        let now = Self.stamp
        let m1 = MailItem(id: 601, mid: "th-1@example.test", account: "icloud", from: "Pat Example",
                          addr: "pat@example.test", subject: "Weekend plan", ts: now - 7200, unread: false,
                          pinned: false, replied: false, inbox: true, matters: true, tier: .recent)
        let m2 = MailItem(id: 602, mid: "th-2@example.test", account: "icloud", from: "Pat Example",
                          addr: "pat@example.test", subject: "Re: Weekend plan", ts: now - 1800, unread: true,
                          pinned: false, replied: false, inbox: true, matters: true, needs: .reply, tier: .new, todo: true)
        let actions = UndoablePreviewActions()
        let mail = MailViewModel(items: [m2, m1], actions: actions, clock: MailFixtures.clock)
        mail.undoPause = { _ in }
        mail.loadStoredConversation = { id in id == m2.id ? [m1, m2] : nil }
        mail.replyContext = { item in
            ReplyContext(reply: (["pat@example.test"], []), replyAll: (["pat@example.test"], []),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "")
        }

        mail.startReply(m2)
        mail.updateText("Saturday afternoon works.")
        mail.sendAndArchive()
        await mail.pending?.value

        #expect(await actions.sends.map(\.2) == [602])
        #expect(Set(await actions.archives) == [601, 602], "every inbox message in the thread is archived")
        #expect(mail.pendingSend?.archived == true && mail.pendingSend?.canUndoArchive == true)

        mail.undoSentArchive()
        await mail.pending?.value
        #expect(Set(await actions.undos) == [601, 602], "Undo moves the whole archived thread back")
    }

    @Test func sendAndArchiveIsUnavailableOnAlreadyArchivedOrLabelFiledMail() throws {
        let s = Self.screens()
        var archived = MailItem(id: 701, mid: "arc@example.test", account: "icloud", from: "Sam", addr: "sam@example.test",
                                subject: "Old note", ts: Self.stamp - 86_400, unread: false, pinned: false, replied: false,
                                inbox: false, tier: .earlier)
        s.mail.openResult(archived)
        s.mail.startReply(archived)
        #expect(s.mail.compose?.canArchive == false, "already-archived mail does not offer Send & archive")
        s.mail.updateText("Following up.")
        #expect(s.mail.composeKey(.commandShiftReturn))
        #expect(s.mail.pendingSend == nil && s.mail.compose?.notice?.contains("already out of the inbox") == true)

        s.mail.closeReader()
        archived.id = 702
        archived.inbox = true
        archived.filedByLabel = true
        archived.folder = "Trips"
        s.mail.update(items: [archived])
        s.mail.startReply(archived)
        #expect(s.mail.compose?.canArchive == false, "Gmail label-filed mail cannot be archived")
        s.mail.updateText("Thanks.")
        #expect(s.mail.composeKey(.commandShiftReturn))
        #expect(s.mail.pendingSend == nil && s.mail.compose?.notice == MailPresentation.archiveRefusal(archived))
    }
}
