// `MailActions` on the real mailbox: every change goes through `MailboxWriter` (one at a time, read back before the
// store changes, logged, undoable). Teaching is a local feedback event. Errors reach the screen as fixed text only.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

public struct LiveMailActions: MailActions, MailMaintenance {
    private let writer: MailboxWriter
    private let store: CounterphaseStore
    private let clock: @Sendable () -> Date

    public init(writer: MailboxWriter, store: CounterphaseStore, clock: @escaping @Sendable () -> Date = Date.init) {
        self.writer = writer
        self.store = store
        self.clock = clock
    }

    /// The writer on the app's store, with passwords from the Keychain.
    public init(store: CounterphaseStore) {
        self.init(writer: MailboxWriter(store: store), store: store)
    }

    public func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
        try await translated {
            switch action {
            case .reply:
                return MailActionOutcome(message: canSend(item) ? "Write the reply below; Send has a pause to undo"
                                                                : "Write the reply below; it is saved to Drafts", undoable: false)
            case .archive:
                try await writer.archive(msgID: item.id)
                return MailActionOutcome(message: "Archived", undoable: true)
            case .delete:
                try await writer.trash(msgID: item.id)
                return MailActionOutcome(message: "Moved to Trash", undoable: true)
            case .pin, .unpin:
                try await writer.setFlag(.flagged, on: action == .pin, msgID: item.id)
                return MailActionOutcome(message: action == .pin ? "Pinned" : "Unpinned", undoable: true)
            case .markRead, .markUnread:
                try await writer.setFlag(.seen, on: action == .markRead, msgID: item.id)
                return MailActionOutcome(message: action == .markRead ? "Marked read" : "Marked unread", undoable: true)
            case .later(let until):
                try await writer.later(msgID: item.id, until: until)
                return MailActionOutcome(message: "Hidden until later", undoable: true)
            case .teachMatters, .teachNotMatters:
                // One teach path (`StoreMailFeedback`): the sender, or the whole list for bulk mail, keyed like the
                // pipeline's nudges (a relayed sender's key is the person, not the platform address).
                _ = try await StoreMailFeedback(store: store, clock: clock)
                    .apply(action == .teachMatters ? .up : .down, scope: item.bulk ? .list : .sender, to: item)
                return MailActionOutcome(message: action == .teachMatters ? "Noted: mail like this matters"
                                                                          : "Noted: mail like this can wait", undoable: false)
            }
        }
    }

    public func fileAgentMail(_ copy: AgentMailCopy) async throws -> AgentFiling {
        try await writer.fileAgentMail(msgID: copy.msgID, at: copy.key)
    }

    public func deleteAgentMail(_ copy: AgentMailCopy) async throws {
        try await writer.deleteAgentMail(msgID: copy.msgID, at: copy.key)
    }

    public func undo() async throws -> MailActionOutcome {
        do {
            let token = try await writer.undo()
            let what: String = switch token {
            case .move(_, let from, _, _, _) where from.folder.uppercased() != "INBOX":
                "Back in " + AccountFolders.friendlyName(from.folder)
            case .move, .inboxLabel: "Back in the inbox"
            case .flag(_, _, let flag, let on): flag == "Flagged" ? (on ? "Unpinned again" : "Pinned again")
                : (on ? "Unread again" : "Read again")
            case .later: "Back from later"
            }
            return MailActionOutcome(message: what, undoable: false)
        } catch MailWriteError.nothingToUndo {
            return MailActionOutcome(message: "Nothing to undo", undoable: false)
        } catch let e as MailWriteError {
            throw MailActionError("Could not undo: " + e.description)
        } catch {
            throw MailActionError("Could not undo that.")
        }
    }

    /// Each mail through `MailboxWriter.archiveBatch` (reusing one authenticated IMAP session per account); every
    /// message still keeps its own undo token, read-back verification and `write_log` entry.
    public func archiveAll(_ items: [MailItem], progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BulkArchiveOutcome {
        let out = await writer.archiveBatch(msgIDs: items.map(\.id), giveUpAfter: BulkArchive.giveUpAfter, progress: progress)
        return BulkArchiveOutcome(archived: out.archived, failed: out.failed, undo: out.undo,
                                  firstError: out.firstError.map { Self.capitalised($0.description) })
    }

    /// Moves each mail of the batch back, one at a time. The writer's own last-undo (the batch's last mail) is cleared,
    /// so a later Z cannot try to move it back twice.
    public func undoArchiveAll(_ tokens: [UndoToken]) async -> BulkUndoOutcome {
        var out = BulkUndoOutcome()
        for t in tokens {
            do { try await writer.undo(t); out.restored.append(t.msgID) } catch { out.failed.append(t.msgID) }
        }
        if let last = try? await writer.lastUndo(), tokens.contains(last) { try? store.clearUndoToken() }
        return out
    }

    /// Local only: the mails are marked hidden on this Mac. Nothing goes to the server.
    public func hide(_ ids: [Int64]) async throws -> HideReceipt {
        do {
            let replaced = try store.hide(msgIDs: ids, at: Int(clock().timeIntervalSince1970))
            return HideReceipt(ids: ids, replaced: replaced)
        } catch {
            throw MailActionError("Could not hide them; nothing was changed.")
        }
    }

    public func unhide(_ receipt: HideReceipt) async throws {
        do { try store.unhide(msgIDs: receipt.ids, restoring: receipt.replaced) } catch {
            throw MailActionError("Could not show them again.")
        }
    }

    public func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome {
        try await translated {
            let receipt = try await writer.saveReplyDraft(msgID: item.id, text: text)
            return DraftOutcome(message: "Saved to Drafts, not sent", openInMail: receipt.openInMail)
        }
    }

    public func saveDraft(_ request: ReplyRequest, replyingTo item: MailItem) async throws -> DraftOutcome {
        try await translated {
            let receipt = try await writer.saveReplyDraft(msgID: item.id, request: request)
            return DraftOutcome(message: "Saved to Drafts, not sent", openInMail: receipt.openInMail)
        }
    }

    public func send(_ request: ReplyRequest, session: String, replyingTo item: MailItem) async throws -> MailSendOutcome {
        try await translated {
            let r = try await writer.sendReply(msgID: item.id, request: request, session: session)
            // It went: handled here at once, whatever the next sync reads before the server shows \Answered.
            try? store.markHandled(msgID: item.id, at: Int(clock().timeIntervalSince1970))
            let line: String = switch r.sentCopy {
            case .filedByServer, .appended: "Sent · a copy is in Sent"
            case .unconfirmed: "Sent · the copy in Sent could not be confirmed"
            }
            return MailSendOutcome(message: r.answered ? line : line + " · not marked answered", openInMail: r.openInMail)
        }
    }

    /// Share…: a new message from `accountID`, once (`MailboxWriter.sendNew`). Errors keep their `MailWriteError`.
    public func sendNew(_ request: NewMessageRequest, accountID: String, session: String) async throws -> SendReceipt {
        try await writer.sendNew(accountID: accountID, request: request, session: session)
    }

    public func sendNewMessage(_ request: NewMessageRequest, accountID: String, session: String) async throws -> MailSendOutcome {
        try await translated {
            let r = try await writer.sendNew(accountID: accountID, request: request, session: session)
            let line: String = switch r.sentCopy {
            case .filedByServer, .appended: "Sent · a copy is in Sent"
            case .unconfirmed: "Sent · the copy in Sent could not be confirmed"
            }
            return MailSendOutcome(message: line, openInMail: r.openInMail)
        }
    }

    public func saveNewMessageDraft(_ request: NewMessageRequest, accountID: String) async throws -> DraftOutcome {
        try await translated {
            let r = try await writer.saveNewDraft(accountID: accountID, request: request)
            return DraftOutcome(message: "Saved to Drafts, not sent", openInMail: r.openInMail)
        }
    }

    public func checkSent(session: String) async throws -> Bool {
        try await translated { try await writer.checkSent(session: session) }
    }

    public func markReplied(_ item: MailItem) async {
        try? store.markHandled(msgID: item.id, at: Int(clock().timeIntervalSince1970))
    }

    public func waitUntilIdle() async {
        await writer.waitUntilIdle()
    }

    /// iCloud, Gmail and Outlook have a submission server; other accounts save to Drafts only unless their
    /// Settings "Reply from" default routes replies through a send-capable account.
    public func canSend(_ item: MailItem) -> Bool {
        guard let accounts = try? MailAccounts.load(from: store) else { return false }
        let account = accounts.first { $0.id == item.account } ?? (accounts.count == 1 ? accounts.first : nil)
        if let defID = account?.defaultReplyAccountID,
           let def = accounts.first(where: { $0.id == defID }), def.submission != nil {
            return true
        }
        return account?.submission != nil
    }

    public func strayCopies(account: String) async throws -> StrayCopyReport {
        try await translated { try await writer.strayCopies(accountID: account) }
    }

    public func removeStrayCopies(account: String) async throws -> Int {
        try await translated { try await writer.removeStrayCopies(accountID: account) }
    }

    private func translated<T>(_ body: () async throws -> T) async throws -> T {
        do {
            return try await body()
        } catch let e as MailWriteError {
            throw MailActionError(Self.capitalised(e.description))
        } catch {
            throw MailActionError("That did not work; nothing was changed.")
        }
    }

    static func capitalised(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }
}
