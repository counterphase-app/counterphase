import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

/// Mail and Brief show a change the moment it is chosen, and put it back with a clear line when the mailbox did not
/// confirm it. Synthetic fixtures only.
@MainActor @Suite struct OptimisticActionsTests {
    /// Actions that wait until the test answers, then succeed or fail.
    actor Held: MailActions {
        private var waiting: [CheckedContinuation<Bool, Never>] = []
        private(set) var calls: [MailAction] = []
        var isWaiting: Bool { !waiting.isEmpty }

        func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
            calls.append(action)
            let ok = await withCheckedContinuation { waiting.append($0) }
            guard ok else { throw MailActionError("The copy could not be found in the destination; the original was left alone") }
            return MailActionOutcome(message: "Archived", undoable: true)
        }
        func undo() async throws -> MailActionOutcome { throw MailActionError("Could not undo: nothing to undo") }
        func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome {
            DraftOutcome(message: "", openInMail: nil)
        }
        func answer(_ ok: Bool) { waiting.removeFirst().resume(returning: ok) }
    }

    static func waitForCall(_ a: Held) async {
        while !(await a.isWaiting) { await Task.yield() }
    }

    @Test func archiveLeavesAtOnceAndComesBackWhenTheMailboxRefuses() async {
        let held = Held()
        let m = MailViewModel(items: MailFixtures.items, actions: held, clock: MailFixtures.clock)
        m.select("i:1")
        m.perform(.archive)
        #expect(!m.items.contains { $0.id == 1 }, "gone before the server answers")
        #expect(m.status == "Archiving…")
        await Self.waitForCall(held)
        await held.answer(false)
        await m.pending?.value
        #expect(m.items.contains { $0.id == 1 })
        #expect(m.status == "The copy could not be found in the destination; the original was left alone · the mail is back in the inbox")
    }

    @Test func archivingTheOpenMailOpensTheNextOne() async throws {
        let held = Held()
        let m = MailViewModel(items: MailFixtures.items, actions: held, clock: MailFixtures.clock)
        let first = try #require(m.rows.first { $0.isSelectable && $0.item != nil }?.item)
        m.open(first)
        m.select(try #require(m.rows.first { $0.item?.id == first.id }).id)
        m.perform(.archive)
        let next = try #require(m.openID, "the reader stays open on the next mail, not closed")
        #expect(next != first.id && m.items.contains { $0.id == next })
        #expect(m.rows.first { $0.id == m.selectedID }?.item?.id == next, "the selection follows the open mail")
        await Self.waitForCall(held)
        await held.answer(true)
        await m.pending?.value
    }

    /// Live mail (2 December): a mail archived on another device no longer closes the reader; it stays, with a note.
    @Test func aMailRemovedBySyncKeepsTheReaderWithANote() async throws {
        let m = MailViewModel(items: MailFixtures.items, actions: Held(), clock: MailFixtures.clock)
        let first = try #require(m.rows.first { $0.isSelectable && $0.item != nil }?.item)
        m.open(first)
        m.update(items: MailFixtures.items.filter { $0.id != first.id })
        #expect(m.openID == first.id, "not the reader's own action: no jump to another mail, and no close")
        #expect(m.openItem?.id == first.id)
        #expect(m.departedNote == "Archived on another device")
        #expect(!m.items.contains { $0.id == first.id }, "the list no longer shows it")
        m.closeReader()
        #expect(m.openID == nil && m.departedNote == nil)
    }

    @Test func archiveStaysGoneWhenConfirmedAndTheStoreFollows() async {
        let held = Held()
        let m = MailViewModel(items: MailFixtures.items, actions: held, clock: MailFixtures.clock)
        m.perform(.archive, on: MailFixtures.items[0])
        await Self.waitForCall(held)
        // A refresh from the store arrives mid-flight (the two-minute sync): the mail stays hidden.
        m.update(items: MailFixtures.items)
        #expect(!m.items.contains { $0.id == MailFixtures.items[0].id })
        // The writer confirmed and the store no longer has it in the inbox.
        m.update(items: Array(MailFixtures.items.dropFirst()))
        await held.answer(true)
        await m.pending?.value
        #expect(!m.items.contains { $0.id == MailFixtures.items[0].id })
        #expect(m.status == "Archived · Z to undo")
    }

    @Test func pinAndReadFlipAtOnceAndFlipBackOnFailure() async throws {
        let held = Held()
        let item = try #require(MailFixtures.items.first { !$0.pinned && $0.unread })
        let m = MailViewModel(items: MailFixtures.items, actions: held, clock: MailFixtures.clock)
        m.perform(.pin, on: item)
        #expect(m.items.first { $0.id == item.id }?.pinned == true)
        await Self.waitForCall(held)
        await held.answer(false)
        await m.pending?.value
        #expect(m.items.first { $0.id == item.id }?.pinned == false)
        #expect(m.status.hasSuffix("· the pin is as it was"))

        m.perform(.markRead, on: item)
        #expect(m.items.first { $0.id == item.id }?.unread == false)
        await Self.waitForCall(held)
        await held.answer(false)
        await m.pending?.value
        #expect(m.items.first { $0.id == item.id }?.unread == true)
    }

    @Test func undoShowsTheWritersReason() async {
        let m = MailViewModel(items: MailFixtures.items, actions: Held(), clock: MailFixtures.clock)
        m.undo()
        await m.pending?.value
        #expect(m.status == "Could not undo: nothing to undo")
    }

    @Test func theBriefCardLeavesAtOnceAndComesBackOnFailure() async throws {
        let held = Held()
        let brief = BriefModel(inputs: BriefInputs(mail: MailFixtures.items), mailActions: held, now: { MailFixtures.now })
        let card = try #require(brief.cards.compactMap(\.mail).first)
        brief.perform(.archive, on: card)
        #expect(!brief.cards.contains { $0.mail?.id == card.id })
        await Self.waitForCall(held)
        await held.answer(false)
        await brief.pending?.value
        #expect(brief.cards.contains { $0.mail?.id == card.id })
        #expect(brief.status.hasSuffix("· the mail is back in the inbox"))

        brief.perform(.later(until: Timestamp(MailFixtures.now.timeIntervalSince1970) + 86_400), on: card)
        #expect(!brief.cards.contains { $0.mail?.id == card.id }, "a mail put off until tomorrow leaves today's Brief")
        await Self.waitForCall(held)
        await held.answer(true)
        await brief.pending?.value
        #expect(brief.status == "Archived · Z to undo")
    }
}
