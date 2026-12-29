// The live actions as the runtime hands them to the screens: every mail action still goes through the guarded
// writer (`LiveMailActions`), and afterwards the views are rebuilt from the store. Reminders complete through
// `RemindersSource` (read back there) behind the Brief's `ReminderCompletion`.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// Wraps the real actions and brings the screens up to date with the store after each one, success or failure.
/// A single action that worked settles just its mail (`settled`; an archive rebuilds nothing); a failure, an undo or
/// a batch rebuilds everything (`changed`).
public struct RefreshingMailActions: MailActions {
    let inner: any MailActions
    let changed: @Sendable () async -> Void
    let settled: @Sendable (MailAction, MailItem) async -> Void

    public init(_ inner: any MailActions, changed: @escaping @Sendable () async -> Void,
                settled: (@Sendable (MailAction, MailItem) async -> Void)? = nil) {
        self.inner = inner
        self.changed = changed
        self.settled = settled ?? { _, _ in await changed() }
    }

    /// The mailbox change runs off the main actor (`inner` is an actor or a plain value), inside the `mail.write`
    /// signpost. The screens are settled before the outcome reaches the status bar.
    public func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
        let signpost = MailSignposts.signposter.beginInterval("mail.write")
        let out: MailActionOutcome
        do {
            out = try await inner.perform(action, on: item)
        } catch {
            MailSignposts.signposter.endInterval("mail.write", signpost)
            await changed()
            throw error
        }
        MailSignposts.signposter.endInterval("mail.write", signpost)
        await settled(action, item)
        return out
    }

    public func undo() async throws -> MailActionOutcome {
        try await refreshing { try await inner.undo() }
    }

    /// The views are rebuilt once, after the whole batch.
    public func archiveAll(_ items: [MailItem], progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BulkArchiveOutcome {
        let out = await inner.archiveAll(items, progress: progress)
        await changed()
        return out
    }

    public func undoArchiveAll(_ tokens: [UndoToken]) async -> BulkUndoOutcome {
        let out = await inner.undoArchiveAll(tokens)
        await changed()
        return out
    }

    public func hide(_ ids: [Int64]) async throws -> HideReceipt {
        try await refreshing { try await inner.hide(ids) }
    }

    public func unhide(_ receipt: HideReceipt) async throws {
        try await refreshing { try await inner.unhide(receipt) }
    }

    /// The views are rebuilt before the outcome reaches the status bar, whether or not the action worked.
    private func refreshing<T>(_ body: () async throws -> T) async throws -> T {
        do {
            let out = try await body()
            await changed()
            return out
        } catch {
            await changed()
            throw error
        }
    }

    public func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome {
        try await inner.saveDraft(text, replyingTo: item)
    }

    public func saveDraft(_ request: ReplyRequest, replyingTo item: MailItem) async throws -> DraftOutcome {
        try await inner.saveDraft(request, replyingTo: item)
    }

    /// A send sets \Answered on the original, so the views are rebuilt afterwards.
    public func send(_ request: ReplyRequest, session: String, replyingTo item: MailItem) async throws -> MailSendOutcome {
        try await refreshing { try await inner.send(request, session: session, replyingTo: item) }
    }

    /// A new message (Mail's New Message sheet, a message to an email agent): forwarded, then the views rebuilt so its
    /// Sent copy is read. Without this the protocol's default ("Sending is not available here.") answered every send.
    public func sendNewMessage(_ request: NewMessageRequest, accountID: String, session: String) async throws -> MailSendOutcome {
        try await refreshing { try await inner.sendNewMessage(request, accountID: accountID, session: session) }
    }

    public func saveNewMessageDraft(_ request: NewMessageRequest, accountID: String) async throws -> DraftOutcome {
        try await inner.saveNewMessageDraft(request, accountID: accountID)
    }

    public func checkSent(session: String) async throws -> Bool { try await inner.checkSent(session: session) }

    public func markReplied(_ item: MailItem) async {
        await inner.markReplied(item)
        await changed()
    }

    public func canSend(_ item: MailItem) -> Bool { inner.canSend(item) }
    public func waitUntilIdle() async { await inner.waitUntilIdle() }
    public func fileAgentMail(_ copy: AgentMailCopy) async throws -> AgentFiling { try await inner.fileAgentMail(copy) }
    public func deleteAgentMail(_ copy: AgentMailCopy) async throws { try await inner.deleteAgentMail(copy) }
}

/// X on a Brief reminder tile: completes in Reminders and reads back; Z reopens the last one completed here.
public actor LiveReminderCompletion: ReminderCompletion {
    let source: RemindersSource
    let changed: @Sendable () async -> Void
    private var last: String?

    public init(source: RemindersSource, changed: @escaping @Sendable () async -> Void) {
        self.source = source
        self.changed = changed
    }

    public func complete(_ item: ReminderItem) async throws -> MailActionOutcome {
        let outcome: RemindersSource.CompleteOutcome
        do { outcome = try await source.complete(item.id) } catch { await changed(); throw error }
        await changed()
        switch outcome {
        case .completed:
            last = item.id
            return MailActionOutcome(message: "Completed", undoable: true)
        case .nextOccurrence:
            last = nil
            return MailActionOutcome(message: "Done; it repeats, so the next one is on the list", undoable: false)
        case .alreadyDone:
            return MailActionOutcome(message: "Already completed", undoable: false)
        }
    }

    public func undo() async throws -> MailActionOutcome {
        guard let id = last else { return MailActionOutcome(message: "Nothing to undo", undoable: false) }
        do { try await source.reopen(id) } catch { await changed(); throw error }
        last = nil
        await changed()
        return MailActionOutcome(message: "Reopened", undoable: false)
    }
}
