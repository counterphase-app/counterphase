// Archive and move on, without waiting (3 December 2026: "archiving an email and moving to the next one is laggy").
// The mail leaves and the selection, or the reader, moves on in the same call; the mailbox works afterwards, off the
// main actor; a refusal brings the mail back with the writer's reason; one archive rebuilds nothing from the store;
// and an archive pressed during a reply's undo pause does not wait for it. Synthetic data only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

/// A mailbox that waits until the test answers. An archive it confirms leaves the inbox in the store, as the guarded
/// writer's does.
actor HeldMailbox: MailActions {
    let store: CounterphaseStore
    private var waiting: [CheckedContinuation<Bool, Never>] = []
    private(set) var calls: [(MailAction, Int64)] = []
    var waitingCount: Int { waiting.count }

    init(store: CounterphaseStore) { self.store = store }

    func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
        calls.append((action, item.id))
        let ok = await withCheckedContinuation { waiting.append($0) }
        guard ok else { throw MailActionError("The server did not confirm the move") }
        if action == .archive {
            _ = try store.markGone(account: "icloud", folder: "INBOX", uidvalidity: 7, uids: [item.id], now: ArchiveFixture.stamp)
        }
        return MailActionOutcome(message: action == .archive ? "Archived" : "Done", undoable: true)
    }

    func answer(_ ok: Bool) { waiting.removeFirst().resume(returning: ok) }
    func undo() async throws -> MailActionOutcome { MailActionOutcome(message: "Nothing to undo", undoable: false) }
    func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome { DraftOutcome(message: "", openInMail: nil) }

    static func waitForCalls(_ m: HeldMailbox, _ n: Int) async {
        while await m.waitingCount < n { await Task.yield() }
    }
}

@MainActor @Suite struct ArchiveLatencyTests {
    /// A runtime over 40 synthetic mails with every group open, so each mail is a row of its own.
    static func setUp() async throws -> (CounterphaseRuntime, HeldMailbox) {
        let store = try ArchiveFixture.store(40)
        let mailbox = HeldMailbox(store: store)
        let runtime = ArchiveFixture.runtime(store, actions: mailbox)
        await runtime.reload()
        let mail = runtime.shell.mail
        for g in mail.rows.compactMap(\.group) { mail.toggleGroup(g.cat, open: true) }
        return (runtime, mailbox)
    }

    /// A mail row with another mail row below it: the one to archive, and the one the selection should move to.
    static func pair(_ mail: MailViewModel) throws -> (MailItem, MailItem) {
        let rows = mail.rows
        for (n, row) in rows.enumerated() {
            guard let item = row.item, n + 1 < rows.count, let next = rows[n + 1].item, row.group == nil, rows[n + 1].group == nil
            else { continue }
            return (item, next)
        }
        throw CancellationError()
    }

    @Test func theMailLeavesAndTheSelectionMovesBeforeTheMailboxAnswers() async throws {
        let (runtime, mailbox) = try await Self.setUp()
        let mail = runtime.shell.mail
        let (item, next) = try Self.pair(mail)
        mail.select(try #require(mail.rows.first { $0.item?.id == item.id }).id)
        let reloads = runtime.reloadCount

        mail.perform(.archive)
        // In the same call: gone, and the selection on the mail that was below it.
        #expect(!mail.items.contains { $0.id == item.id })
        #expect(mail.selectedRow?.item?.id == next.id)
        #expect(mail.status == "Archiving…")

        await HeldMailbox.waitForCalls(mailbox, 1)
        await mailbox.answer(true)
        await mail.pending?.value
        await runtime.waitUntilIdle()
        #expect(!mail.items.contains { $0.id == item.id })
        #expect(!mail.storeItems.contains { $0.id == item.id }, "the store's list follows the mailbox")
        #expect(mail.selectedRow?.item?.id == next.id, "the selection stays where it moved")
        #expect(mail.status == "Archived · Z to undo")
        #expect(runtime.reloadCount == reloads, "one archive rebuilds nothing from the store")
        #expect(!runtime.shell.brief.inputs.mail.contains { $0.id == item.id }, "the Brief follows too")
    }

    @Test func aRefusedArchiveComesBackWithTheReason() async throws {
        let (runtime, mailbox) = try await Self.setUp()
        let mail = runtime.shell.mail
        let (item, _) = try Self.pair(mail)
        mail.perform(.archive, on: item)
        #expect(!mail.items.contains { $0.id == item.id })
        await HeldMailbox.waitForCalls(mailbox, 1)
        await mailbox.answer(false)
        await mail.pending?.value
        await runtime.waitUntilIdle()
        #expect(mail.items.contains { $0.id == item.id }, "back in the list")
        #expect(mail.status == "The server did not confirm the move · the mail is back in the inbox")
    }

    @Test func archivingInTheReaderOpensTheNextMailWithoutAFullRebuild() async throws {
        let (runtime, mailbox) = try await Self.setUp()
        let mail = runtime.shell.mail
        let (item, _) = try Self.pair(mail)
        mail.select(try #require(mail.rows.first { $0.item?.id == item.id }).id)
        mail.open(item)
        await runtime.waitUntilIdle()
        let reloads = runtime.reloadCount, refreshes = runtime.refreshCount

        mail.perform(.archive)
        let opened = try #require(mail.openID, "the reader stays open, on the next mail")
        #expect(opened != item.id)
        #expect(mail.selectedRow?.item?.id == opened)

        await HeldMailbox.waitForCalls(mailbox, 1)
        await mailbox.answer(true)
        await mail.pending?.value
        await runtime.waitUntilIdle()
        #expect(mail.openID == opened)
        #expect(runtime.reloadCount == reloads, "no full rebuild for the archive or for opening the next mail")
        #expect(runtime.refreshCount > refreshes, "the opened mail alone was read again")
    }

    @Test func quickArchivesAllLeaveAtOnceAndReachTheMailboxInTurn() async throws {
        let (runtime, mailbox) = try await Self.setUp()
        let mail = runtime.shell.mail
        let first = try #require(mail.rows.first { $0.item != nil && $0.group == nil })
        mail.select(first.id)
        let reloads = runtime.reloadCount
        var gone: [Int64] = []
        for _ in 0..<3 {
            let item = try #require(mail.selectedRow?.item)
            mail.perform(.archive)
            gone.append(item.id)
        }
        #expect(Set(gone).count == 3)
        #expect(!mail.items.contains { gone.contains($0.id) }, "all three left in the same tick")
        for n in 0..<3 {
            await HeldMailbox.waitForCalls(mailbox, 1)
            #expect(await mailbox.calls.count == n + 1, "one mailbox change at a time")
            await mailbox.answer(true)
        }
        await mail.pending?.value
        await runtime.waitUntilIdle()
        #expect(await mailbox.calls.map(\.1) == gone)
        #expect(!mail.storeItems.contains { gone.contains($0.id) })
        #expect(runtime.reloadCount == reloads)
    }

    @Test func pinsSettleAtOnceAndTheirRebuildsMergeIntoOne() async throws {
        let (runtime, mailbox) = try await Self.setUp()
        let mail = runtime.shell.mail
        let (a, b) = try Self.pair(mail)
        runtime.reloadDelay = .seconds(5)       // wide enough that a slow machine cannot split the two requests
        let reloads = runtime.reloadCount
        mail.perform(.pin, on: a)
        mail.perform(.pin, on: b)
        for _ in 0..<2 {
            await HeldMailbox.waitForCalls(mailbox, 1)
            await mailbox.answer(true)
        }
        await mail.pending?.value
        #expect(mail.storeItems.first { $0.id == a.id }?.pinned == true, "the store's list takes the pin before the overlay clears")
        #expect(mail.items.first { $0.id == b.id }?.pinned == true)
        await runtime.waitUntilIdle()
        #expect(runtime.reloadCount == reloads + 1, "the two pins' rebuilds merged into one")
    }

    /// C2: an archive pressed after Send does not wait for the undo pause (or the SMTP exchange behind it).
    @Test(.timeLimit(.minutes(3))) func anArchiveDoesNotWaitForASendsUndoPause() async throws {
        let gate = HandledReplyTests.PauseGate()
        let s = HandledReplyTests.screens(pause: { _ in try await gate.wait() })
        defer { s.mail.undoSend() }
        let replied = try #require(s.mail.items.first { $0.inbox })
        try HandledReplyTests.reply(to: replied.id, in: s)
        #expect(s.mail.pendingSend?.phase == .waiting)
        let other = try #require(s.mail.items.first { $0.id != replied.id })
        s.mail.perform(.archive, on: other)
        await s.mail.pending?.value
        #expect(await s.actions.calls.contains { $0.0 == .archive && $0.1 == other.id }, "archived while the reply waits")
        #expect(s.mail.pendingSend?.phase == .waiting, "the reply is still in its pause")
        s.mail.undoSend()
        #expect(await s.actions.sends.isEmpty)
    }
}
