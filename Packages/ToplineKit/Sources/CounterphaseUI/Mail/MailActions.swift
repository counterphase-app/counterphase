// What a pill or a key asks the mailbox to do. The screen never changes the mailbox itself: it calls this
// protocol. `LiveMailActions` implements it on the guarded writer (one change at a time, read back, undoable);
// `PreviewMailActions` records calls for fixtures, previews and tests.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

public enum MailAction: Equatable, Sendable {
    /// Opens the reply composer (Send with Undo, or Save to Drafts).
    case reply
    case archive
    /// Moves the mail to the account's Trash (the row's checkmark when Settings → Mail says Delete). Undoable.
    case delete
    case pin
    case unpin
    case markRead
    case markUnread
    /// A local snooze until the given time.
    case later(until: Timestamp)
    case teachMatters
    case teachNotMatters

    /// The key the prototype shows beside the action.
    public var key: String {
        switch self {
        case .reply: "R"
        case .archive: "E"
        case .delete: ""
        case .pin, .unpin: "P"
        case .markRead, .markUnread: "M"
        case .later: "L"
        case .teachMatters, .teachNotMatters: ""      // ⇧I and ⇧U left Mail on 4 December 2026: + and − teach
        }
    }
}

public struct MailActionOutcome: Equatable, Sendable {
    /// One line for the status bar, e.g. "Archived · Z to undo".
    public var message: String
    public var undoable: Bool
    public init(message: String, undoable: Bool) { self.message = message; self.undoable = undoable }
}

/// A reply that was sent (after the undo pause, on the reader's Send).
public struct MailSendOutcome: Equatable, Sendable {
    /// "Sent · a copy is in Sent".
    public var message: String
    public var openInMail: URL?
    public init(message: String, openInMail: URL?) { self.message = message; self.openInMail = openInMail }
}

/// A reply saved to Drafts. Not sent.
public struct DraftOutcome: Equatable, Sendable {
    /// "Saved to Drafts, not sent".
    public var message: String
    /// `message://` link that shows the draft in Apple Mail, when the draft has a usable Message-ID.
    public var openInMail: URL?
    public init(message: String, openInMail: URL?) { self.message = message; self.openInMail = openInMail }
}

/// A failure the screen may show as it is: fixed text, never server text or message content.
public struct MailActionError: Error, Equatable, Sendable, CustomStringConvertible {
    public var message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }

    /// The writer was still busy with another change after the owner's change had waited its turn (nothing was done).
    public var isBusy: Bool { message == LiveMailActions.capitalised(MailWriteError.busy.description) }
}

/// Archive all on a Held back group: what happened to each mail, in the order tried.
public struct BulkArchiveOutcome: Equatable, Sendable {
    public var archived: [Int64]
    /// Still in the inbox: refused, or not tried after the connection kept failing.
    public var failed: [Int64]
    /// One per archived mail, to move exactly those back. Empty when these actions cannot undo a batch.
    public var undo: [UndoToken]
    /// The first failure's fixed text.
    public var firstError: String?
    public init(archived: [Int64] = [], failed: [Int64] = [], undo: [UndoToken] = [], firstError: String? = nil) {
        self.archived = archived; self.failed = failed; self.undo = undo; self.firstError = firstError
    }
}

/// Undo of an Archive all: the mails moved back, and those that could not be.
public struct BulkUndoOutcome: Equatable, Sendable {
    public var restored: [Int64]
    public var failed: [Int64]
    public init(restored: [Int64] = [], failed: [Int64] = []) { self.restored = restored; self.failed = failed }
}

/// A hide in Counterphase, kept so Undo shows exactly those mails again.
public struct HideReceipt: Equatable, Sendable {
    public var ids: [Int64]
    /// The local marks the hide replaced (a reply sent from here), put back on Undo.
    public var replaced: [CounterphaseStore.HandledMark]
    public init(ids: [Int64], replaced: [CounterphaseStore.HandledMark] = []) { self.ids = ids; self.replaced = replaced }
}

public protocol MailActions: Sendable {
    func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome
    /// Archive all (Held back): archives these mails one at a time through the same guarded path as Archive, and calls
    /// `progress` with the number done after each. The ids are fixed by the caller; nothing else is touched.
    func archiveAll(_ items: [MailItem], progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BulkArchiveOutcome
    /// Moves exactly the mails of an Archive all back to where they were.
    func undoArchiveAll(_ tokens: [UndoToken]) async -> BulkUndoOutcome
    /// Hide in Counterphase: these mails leave every screen here. The mailbox is not touched.
    func hide(_ ids: [Int64]) async throws -> HideReceipt
    /// Shows the mails of a hide again.
    func unhide(_ receipt: HideReceipt) async throws
    /// Reverses the last undoable action.
    func undo() async throws -> MailActionOutcome
    /// Saves a reply to the mail's account's Drafts mailbox. Nothing is sent.
    func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome
    /// Saves the composer's reply (recipients, Cc, Bcc, subject) to Drafts. Nothing is sent.
    func saveDraft(_ request: ReplyRequest, replyingTo item: MailItem) async throws -> DraftOutcome
    /// Sends the composer's reply, once. Called only after the reader pressed Send and the undo pause ran out. `session`
    /// is the compose session: one whose send was uncertain can never send again.
    func send(_ request: ReplyRequest, session: String, replyingTo item: MailItem) async throws -> MailSendOutcome
    /// Sends a brand-new message from `accountID`, once.
    func sendNewMessage(_ request: NewMessageRequest, accountID: String, session: String) async throws -> MailSendOutcome
    /// Saves a brand-new message to `accountID`'s Drafts mailbox.
    func saveNewMessageDraft(_ request: NewMessageRequest, accountID: String) async throws -> DraftOutcome
    /// After an uncertain send: whether that session's message is in Sent (read-only).
    func checkSent(session: String) async throws -> Bool
    /// The mail's account has a way to send (an SMTP route). Without one the composer offers Save to Drafts only.
    func canSend(_ item: MailItem) -> Bool
    /// Records on this Mac that the mail was answered (Check Sent found an uncertain reply). `send` records its own.
    func markReplied(_ item: MailItem) async
    /// Waits until any in-flight mailbox writer operation has finished (used before "Delete everything", S3).
    func waitUntilIdle() async
    /// Agent exchanges (7 December 2026): files one copy into the account's Counterphase folder (Gmail: label), else
    /// Archive. Never an undo token: the owner's Undo stays theirs.
    func fileAgentMail(_ copy: AgentMailCopy) async throws -> AgentFiling
    /// Deletes one agent mail kept in the Counterphase folder (to Trash), when the owner switched that on.
    func deleteAgentMail(_ copy: AgentMailCopy) async throws
}

extension MailActions {
    /// One Archive at a time through `perform`, without undo tokens (so no Undo for the batch). After three failures
    /// in a row (the server is unreachable, say) the rest are not tried and count as failed.
    public func archiveAll(_ items: [MailItem], progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BulkArchiveOutcome {
        await BulkArchive.run(items, progress: progress) { item in
            _ = try await perform(.archive, on: item)
            return nil
        }
    }

    public func undoArchiveAll(_ tokens: [UndoToken]) async -> BulkUndoOutcome {
        BulkUndoOutcome(failed: tokens.map(\.msgID))
    }

    public func hide(_ ids: [Int64]) async throws -> HideReceipt {
        throw MailActionError("Hiding is not available here.")
    }

    public func unhide(_ receipt: HideReceipt) async throws {
        throw MailActionError("Hiding is not available here.")
    }

    /// Implementations without the composer's fields save the text as a plain reply.
    public func saveDraft(_ request: ReplyRequest, replyingTo item: MailItem) async throws -> DraftOutcome {
        try await saveDraft(request.text, replyingTo: item)
    }

    public func send(_ request: ReplyRequest, session: String, replyingTo item: MailItem) async throws -> MailSendOutcome {
        throw MailActionError("Sending is not available here.")
    }

    public func sendNewMessage(_ request: NewMessageRequest, accountID: String, session: String) async throws -> MailSendOutcome {
        throw MailActionError("Sending is not available here.")
    }

    public func saveNewMessageDraft(_ request: NewMessageRequest, accountID: String) async throws -> DraftOutcome {
        throw MailActionError("Saving drafts is not available here.")
    }

    public func checkSent(session: String) async throws -> Bool { false }

    public func canSend(_ item: MailItem) -> Bool { false }

    public func markReplied(_ item: MailItem) async {}
    public func waitUntilIdle() async {}
    public func fileAgentMail(_ copy: AgentMailCopy) async throws -> AgentFiling { .skipped }
    public func deleteAgentMail(_ copy: AgentMailCopy) async throws {}
}

/// The Archive all loop, shared by the live and the default actions: sequential, stops trying after
/// `giveUpAfter` failures in a row.
public enum BulkArchive {
    public static let giveUpAfter = 3

    /// Runs on the caller's actor, so `archive` need not be sendable.
    public static func run(_ items: [MailItem], isolation: isolated (any Actor)? = #isolation,
                           progress: @escaping @MainActor @Sendable (Int) -> Void,
                           archive: (MailItem) async throws -> UndoToken?) async -> BulkArchiveOutcome {
        var out = BulkArchiveOutcome()
        var streak = 0
        for (n, item) in items.enumerated() {
            if streak >= giveUpAfter {
                out.failed.append(contentsOf: items[n...].map(\.id))
                break
            }
            do {
                let token = try await archive(item)
                out.archived.append(item.id)
                if let token { out.undo.append(token) }
                streak = 0
            } catch {
                out.failed.append(item.id)
                if out.firstError == nil { out.firstError = (error as? MailActionError)?.message ?? "That did not work" }
                streak += 1
            }
            await progress(n + 1)
        }
        return out
    }
}

/// Changes nothing; records what was asked. The fixture app, previews and the tests use it.
public actor PreviewMailActions: MailActions {
    public private(set) var calls: [(MailAction, Int64)] = []
    public private(set) var undos = 0
    public private(set) var drafts: [(String, Int64)] = []
    /// The composer's full requests, in order.
    public private(set) var requests: [(ReplyRequest, Int64)] = []
    /// Sends asked for: the request, the compose session and the mail. Nothing leaves.
    public private(set) var sends: [(ReplyRequest, String, Int64)] = []
    /// What the next send does (tests): nil records it as sent.
    public var nextSendError: MailActionError?
    nonisolated let sendable: Bool

    public init(canSend: Bool = true) { sendable = canSend }

    public func failNextSend(_ error: MailActionError?) { nextSendError = error }

    public func send(_ request: ReplyRequest, session: String, replyingTo item: MailItem) async throws -> MailSendOutcome {
        if let e = nextSendError { nextSendError = nil; throw e }
        sends.append((request, session, item.id))
        return MailSendOutcome(message: "Preview only: nothing was sent", openInMail: nil)
    }

    /// New messages sent in preview/tests.
    public private(set) var newSends: [(NewMessageRequest, String, String)] = []
    public private(set) var newDrafts: [(NewMessageRequest, String)] = []

    public func sendNewMessage(_ request: NewMessageRequest, accountID: String, session: String) async throws -> MailSendOutcome {
        if let e = nextSendError { nextSendError = nil; throw e }
        newSends.append((request, accountID, session))
        return MailSendOutcome(message: "Preview only: nothing was sent", openInMail: nil)
    }

    public func saveNewMessageDraft(_ request: NewMessageRequest, accountID: String) async throws -> DraftOutcome {
        newDrafts.append((request, accountID))
        return DraftOutcome(message: "Preview only: nothing was saved", openInMail: nil)
    }

    public nonisolated func canSend(_ item: MailItem) -> Bool { sendable }

    /// Mail marked replied after Check Sent found the reply.
    public private(set) var marked: [Int64] = []
    public func markReplied(_ item: MailItem) async { marked.append(item.id) }
    /// What the next Check Sent answers (tests).
    public var nextCheckSent = false
    public func answerCheckSent(_ found: Bool) { nextCheckSent = found }
    public func checkSent(session: String) async throws -> Bool { nextCheckSent }

    /// What the next action does (tests): the mailbox refuses it with this, or nil records it as done.
    public var nextActionError: MailActionError?
    public func failNextAction(_ error: MailActionError?) { nextActionError = error }

    public func perform(_ action: MailAction, on item: MailItem) async throws -> MailActionOutcome {
        calls.append((action, item.id))
        if let e = nextActionError { nextActionError = nil; throw e }
        let verb: String = switch action {
        case .reply: "Reply"
        case .archive: "Archive"
        case .delete: "Delete"
        case .pin: "Pin"
        case .unpin: "Unpin"
        case .markRead: "Mark read"
        case .markUnread: "Mark unread"
        case .later: "Later"
        case .teachMatters: "Matters"
        case .teachNotMatters: "Does not matter"
        }
        return MailActionOutcome(message: "\(verb): preview only, the mailbox was not changed", undoable: false)
    }

    public func undo() async throws -> MailActionOutcome {
        undos += 1
        return MailActionOutcome(message: "Nothing to undo", undoable: false)
    }

    /// Hides asked for, and hides taken back. A hide is local, so the fixture app shows it as it would be.
    public private(set) var hidden: [[Int64]] = []
    public private(set) var unhidden: [[Int64]] = []
    public func hide(_ ids: [Int64]) async throws -> HideReceipt {
        hidden.append(ids)
        return HideReceipt(ids: ids)
    }
    public func unhide(_ receipt: HideReceipt) async throws { unhidden.append(receipt.ids) }

    public func saveDraft(_ text: String, replyingTo item: MailItem) async throws -> DraftOutcome {
        drafts.append((text, item.id))
        return DraftOutcome(message: "Preview only: nothing was saved", openInMail: nil)
    }

    public func saveDraft(_ request: ReplyRequest, replyingTo item: MailItem) async throws -> DraftOutcome {
        requests.append((request, item.id))
        return try await saveDraft(request.text, replyingTo: item)
    }
}

/// A change shown before the mailbox (or the send) confirmed it.
public enum MailChange: Equatable, Sendable {
    /// Archive, pin, read, later: settled when the action finishes (undone on failure).
    case action(MailAction)
    /// A reply was sent, or is waiting out its undo pause: the mail is handled (`MailHandled`). Taken back by Undo or a
    /// failed send; after the send it stays until the store reads the mail as replied.
    case replied
    /// Hidden in Counterphase (Held back's Hide): gone from every screen at once, until the store no longer gives the
    /// mail, or Undo.
    case hidden
    /// Dragged (or moved) to a sorting lane: applied at once in Mail and the Brief until the store agrees or Undo.
    case lane(Lane, why: String, now: Timestamp, opened: Bool)
}

/// Optimistic changes: what a mail looks like the moment its action is chosen, and the line shown when the mailbox
/// did not confirm it (the mail is then back where it was).
public enum MailOptimism {
    /// The mail as shown with a change laid over it; nil when it leaves the list (archive).
    public static func apply(_ change: MailChange, to item: MailItem) -> MailItem? {
        switch change {
        case .action(let a): return apply(a, to: item)
        case .replied:
            var m = item
            m.replied = true
            return MailHandled.applied(m)
        case .hidden: return nil
        case .lane(let lane, let why, let now, let opened):
            var m = item
            m.lane = lane
            m.matters = lane == .needsYou && m.later == nil
            if lane == .worthReading { m.explicitShow = true }
            m.why = why
            m.confidence = .high
            (m.tier, m.todo) = Freshness.mail(m, now: now, opened: opened ? [m.id] : [])
            MailHandled.apply(&m)
            return m
        }
    }

    /// The store already shows the change, so the overlay can go without the mail moving.
    public static func agrees(_ change: MailChange, base: MailItem?) -> Bool {
        switch change {
        case .replied: base?.replied == true
        case .hidden: base == nil
        case .action: false
        case .lane(let lane, _, _, _): base?.lane == lane
        }
    }

    /// The mail as shown while the action runs; nil when it leaves the list (archive). Unchanged for the rest.
    public static func apply(_ action: MailAction, to item: MailItem) -> MailItem? {
        var m = item
        switch action {
        case .archive, .delete: return nil
        case .pin: m.pinned = true
        case .unpin: m.pinned = false
        case .markRead: m.unread = false
        case .markUnread: m.unread = true
        case .later(let until): m.later = until
        case .reply, .teachMatters, .teachNotMatters: break
        }
        return m
    }

    public static func progress(_ action: MailAction) -> String {
        switch action {
        case .archive: "Archiving…"
        case .delete: "Moving to Trash…"
        case .pin: "Pinning…"
        case .unpin: "Unpinning…"
        case .markRead: "Marking read…"
        case .markUnread: "Marking unread…"
        default: ""
        }
    }

    /// The failure line: the writer's own fixed text, and what the screen did about it.
    public static func failure(_ action: MailAction, _ error: any Error) -> String {
        let why = ((error as? MailActionError)?.message ?? "That did not work").trimmingCharacters(in: CharacterSet(charactersIn: ". "))
        let back: String = switch action {
        case .archive, .delete: "the mail is back in the inbox"
        case .later: "the mail is back in the list"
        case .pin, .unpin: "the pin is as it was"
        case .markRead, .markUnread: "it is as it was"
        default: "nothing was changed"
        }
        return why + " · " + back
    }
}

/// Mailbox upkeep started from Settings, never from a key in the feed: the stray-copy check and its explicit clean-up.
public protocol MailMaintenance: Sendable {
    func strayCopies(account: String) async throws -> StrayCopyReport
    func removeStrayCopies(account: String) async throws -> Int
}

/// The optimistic changes laid over the store's mail, shared by Mail and the Brief, so a change made in one shows in
/// both in the same tick. Each screen keeps the store's items and shows `apply(_:)` of them; a change, a settle or a
/// rollback re-renders every screen that observes it.
@MainActor
public final class MailOverlay {
    public private(set) var changes: [Int64: [MailChange]] = [:]
    private var observers: [@MainActor () -> Void] = []

    public init() {}

    public var isEmpty: Bool { changes.isEmpty }

    /// Called after every change to the overlay (not after `prune`, which changes nothing on screen).
    public func observe(_ f: @escaping @MainActor () -> Void) { observers.append(f) }

    public func add(_ change: MailChange, to id: Int64) {
        changes[id, default: []].append(change)
        notify()
    }

    /// Takes one change back (settled, undone or refused). Returns whether it was there.
    @discardableResult
    public func remove(_ change: MailChange, from id: Int64) -> Bool {
        guard var list = changes[id], let n = list.firstIndex(of: change) else { return false }
        list.remove(at: n)
        changes[id] = list.isEmpty ? nil : list
        notify()
        return true
    }

    public func has(_ change: MailChange, on id: Int64) -> Bool { changes[id]?.contains(change) ?? false }

    /// Replaces any prior optimistic `.lane` changes for the given ids in one atomic notification.
    /// Returns the removed prior `.lane` changes per id so Undo can restore them cleanly.
    @discardableResult
    public func applyLaneChanges(_ updates: [(Int64, MailChange)]) -> [(Int64, [MailChange])] {
        var previous: [(Int64, [MailChange])] = []
        for (id, change) in updates {
            var list = changes[id] ?? []
            let old = list.filter { if case .lane = $0 { true } else { false } }
            if !old.isEmpty {
                previous.append((id, old))
                list.removeAll { if case .lane = $0 { true } else { false } }
            }
            list.append(change)
            changes[id] = list
        }
        if !updates.isEmpty { notify() }
        return previous
    }

    /// Reverts optimistic `.lane` changes applied by a drag-sort batch and restores any prior `.lane` changes in one
    /// atomic notification.
    public func revertLaneChanges(removing: [(Int64, MailChange)], restoring: [(Int64, [MailChange])]) {
        var mutated = false
        for (id, change) in removing {
            guard var list = changes[id], let n = list.firstIndex(of: change) else { continue }
            list.remove(at: n)
            changes[id] = list.isEmpty ? nil : list
            mutated = true
        }
        for (id, prev) in restoring {
            changes[id, default: []].append(contentsOf: prev)
            mutated = true
        }
        if mutated { notify() }
    }

    /// The store's items as the screens show them: each change applied in order; nil (archive) leaves.
    public func apply(_ items: [MailItem]) -> [MailItem] {
        guard !changes.isEmpty else { return items }
        return items.compactMap { item in
            guard let list = changes[item.id] else { return item }
            var shown: MailItem? = item
            for c in list { shown = shown.flatMap { MailOptimism.apply(c, to: $0) } }
            return shown
        }
    }

    /// Drops the changes the store already shows (a sent reply once the store reads the mail as replied). Quiet: what
    /// the screens show does not change.
    /// The store's items with only the lane moves applied (the phone's snapshot: no unconfirmed mailbox action).
    public func applyLanes(_ items: [MailItem]) -> [MailItem] {
        guard !changes.isEmpty else { return items }
        return items.map { item in
            guard let list = changes[item.id] else { return item }
            var shown = item
            for c in list { if case .lane = c, let m = MailOptimism.apply(c, to: shown) { shown = m } }
            return shown
        }
    }

    public func prune(base: [MailItem]) {
        guard !changes.isEmpty else { return }
        let byID = Dictionary(base.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for (id, list) in changes {
            let kept = list.filter { !MailOptimism.agrees($0, base: byID[id]) }
            if kept.count != list.count { changes[id] = kept.isEmpty ? nil : kept }
        }
    }

    private func notify() { for f in observers { f() } }
}
