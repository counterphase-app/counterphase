// The only code that changes a mailbox. Port of tools/nc/nclib/imapw.py and actions.py, behind WriteGuard.
//
// One change at a time, only when the reader pressed a key or a button. Each change is read back from the server before
// this returns, and only then is the local store updated. Every change writes one content-free row to `write_log`
// (time, account, mailbox, UID, action, result). Undoable changes leave a token in `undo_token`.
//
// Archive (iCloud, Outlook and other servers): UID MOVE (RFC 6851) when the server offers MOVE, which is atomic on the
// server; otherwise UID COPY, a verified copy, then \Deleted and UID EXPUNGE (RFC 4315) of that one UID. Either way the
// destination UID comes from the COPYUID response code (RFC 4315) and is read back by fetching its Message-ID; without
// COPYUID the new UIDs past the destination's UIDNEXT are read, then a Message-ID search with retries for index lag,
// using the header's own spelling (iCloud's header search is case-sensitive: a lower-cased Message-ID found nothing,
// which made every iCloud archive fail on 1–2 December 2026 and left a stray copy behind each time).
// It stops and keeps the original when the server offers neither MOVE nor UIDPLUS, the destination does not exist (it
// is never created), the message has no usable Message-ID, the mailbox's UIDVALIDITY changed, or the copy cannot be
// found and read back. The archive is the RFC 6154 \Archive mailbox unless the owner picked another in Settings.
// Gmail: the Inbox label is removed from the message in All Mail (X-GM-EXT-1); nothing is ever \Deleted there.
// Delete is the same verified move to the account's Trash (never on Gmail). Pin is \Flagged, Read is \Seen. Later is a local snooze. Save to Drafts is an APPEND to Drafts with \Draft.
// Send (Marc, 2 December 2026; only on the reader's explicit Send, after the composer's undo pause): the message leaves
// by SMTP (`SMTPSubmitter`), never retried; a connection lost after the message started to go is "uncertain" and that
// compose session can never send again. A copy goes to Sent where the provider does not file one (iCloud), read back;
// then the original gets \Answered. Each step writes a content-free row to `write_log`. A connection lost after a change
// was sent is reported as uncertain and never retried blind; the next sync shows what happened.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import ToplineSources

public enum MailWriteError: Error, Sendable, Equatable, CustomStringConvertible {
    case busy
    case missingPassword
    case unknownAccount
    case unknownMessage
    case notInInbox
    case notWhereItWas
    case noMessageID
    case noUIDPLUS
    case mailboxMissing
    case copyRefused
    case moveRefused
    case movedNotVerified
    case uncertain
    case loginRefused
    case noGmailExtensions
    case notOnGmail
    case copyNotFound
    case copyNotVerified
    case originalNotRemoved
    case serverRefused
    case readBackFailed
    case noArchiveMailbox
    case noDraftsMailbox
    case notExactlyOneInAllMail
    case emptyReply
    case noSendingAddress
    case noReplyAddress
    case nothingToUndo
    case pickFutureTime
    case refused
    case connection
    case noSendRoute
    case sendRefused
    case sendUncertain
    case alreadySent
    case gapsInReply
    case invalidRecipient
    case filedUnderLabel
    case notShownHere
    case noTrashMailbox
    case trashOnGmail
    case journalUnreadable

    public var description: String {
        switch self {
        case .busy: "another mail change is still running; try again in a moment"
        case .missingPassword: "no app password or sign-in in the Keychain"
        case .unknownAccount: "this account is not set up"
        case .unknownMessage: "unknown message"
        case .notInInbox: "this message is not in the inbox any more"
        case .notWhereItWas: "the message is no longer where it was; sync first"
        case .noMessageID: "this message has no usable Message-ID, so a copy could not be verified"
        case .noUIDPLUS: "the server cannot remove a single message by UID"
        case .mailboxMissing: "the mailbox does not exist on the server, and nothing here creates one"
        case .moveRefused: "the server refused the move; nothing changed"
        case .movedNotVerified: "moved, but its new place could not be read back; the next sync will show it"
        case .uncertain: "the connection dropped mid-change; the next sync shows whether it happened"
        case .loginRefused: "the server refused the login; check the password or sign in again"
        case .noGmailExtensions: "this server does not offer Gmail labels"
        case .notOnGmail: "Gmail mail is archived by its Inbox label, never removed"
        case .copyRefused: "the server refused the copy; the original was left alone"
        case .copyNotFound: "the copy could not be found in the destination; the original was left alone"
        case .copyNotVerified: "the copy could not be read back; the original was left alone"
        case .originalNotRemoved: "copied, but the original could not be removed; it is now in both places"
        case .serverRefused: "the server refused the change"
        case .readBackFailed: "the change could not be read back"
        case .noArchiveMailbox: "no archive mailbox is set for this account"
        case .noDraftsMailbox: "no drafts mailbox is set for this account"
        case .notExactlyOneInAllMail: "the message could not be found exactly once in All Mail"
        case .emptyReply: "the reply is empty"
        case .noSendingAddress: "no sending address is known for this account"
        case .noReplyAddress: "this message has no address to reply to"
        case .nothingToUndo: "nothing to undo"
        case .pickFutureTime: "pick a time in the future"
        case .refused: "refused by the write guard"
        case .connection: "could not reach the mail server"
        case .noSendRoute: "sending is not set up for this account; save to Drafts instead"
        case .sendRefused: "not sent: the mail server refused it, or could not be reached; nothing left this Mac"
        case .sendUncertain: "the connection dropped while sending, so it may have gone; check Sent before sending again"
        case .alreadySent: "this reply was already sent"
        case .gapsInReply: "fill the gaps in square brackets first"
        case .invalidRecipient: "check the recipients"
        case .filedUnderLabel: "Gmail files this under a label; remove the label in Gmail to archive it"
        case .notShownHere: "only mail from the inbox or a shown folder can be archived"
        case .noTrashMailbox: "no Trash mailbox is set for this account"
        case .trashOnGmail: "Gmail mail cannot be moved to Trash from here yet; archive it instead"
        case .journalUnreadable: "could not read the send record; nothing was sent"
        }
    }
}

/// How to reverse the last undoable change. Stored as JSON in `undo_token`.
public enum UndoToken: Codable, Sendable, Equatable {
    /// A flag was set (`on`) or cleared at this location.
    case flag(msgID: Int64, location: LocationKey, flag: String, on: Bool)
    /// The message was moved from `from` to `to` (a verified copy, then the original removed).
    case move(msgID: Int64, from: LocationKey, fromRole: FolderRole, to: LocationKey, toRole: FolderRole)
    /// Gmail: the Inbox label was removed from the message at `all`. `inbox` is the INBOX location that left with it.
    case inboxLabel(msgID: Int64, all: LocationKey, inbox: LocationKey?)
    /// A local snooze; `previous` is the snooze it replaced.
    case later(msgID: Int64, until: Timestamp, previous: Timestamp?)

    public var msgID: Int64 {
        switch self {
        case .flag(let id, _, _, _), .move(let id, _, _, _, _), .inboxLabel(let id, _, _), .later(let id, _, _): id
        }
    }
}

public enum MailFlag: String, Sendable {
    case flagged = "Flagged", seen = "Seen"
}

/// A draft that was saved and read back. It has not been sent.
public struct DraftReceipt: Sendable, Hashable {
    public var mid: String
    public var account: String
    public var folder: String
    public var uid: Int64
    public var from: String
    public var to: String
    /// `message://` link that shows the draft in Apple Mail.
    public var openInMail: URL? { MailIDs.openInMailURL(mid) }
}

/// A reply that left by SMTP. `sentCopy` says how its copy in Sent was confirmed.
public struct SendReceipt: Sendable, Hashable {
    public enum SentCopy: String, Sendable, Hashable {
        /// The provider filed it (Gmail, Outlook) and it was found there by Message-ID.
        case filedByServer
        /// Counterphase appended it (iCloud) and read it back.
        case appended
        /// Sent, but the copy in Sent could not be confirmed.
        case unconfirmed
    }

    public var mid: String
    public var account: String
    public var from: String
    public var to: String
    public var sentFolder: String?
    public var sentCopy: SentCopy
    /// The original now carries \Answered.
    public var answered: Bool
    public var openInMail: URL? { MailIDs.openInMailURL(mid) }
}

/// Where a compose session's send stands, kept in the store (`mail.sendJournal`) before any byte goes out.
public enum SendState: String, Codable, Sendable {
    /// Submission started; if the app stops here the outcome is unknown, so it counts as uncertain.
    case sending
    case uncertain
    case sent
}

/// What `MailboxWriter.archiveBatch` did: archived ids, failed ids, undo tokens and the first failure.
public struct BatchArchiveOutcome: Sendable, Equatable {
    public var archived: [Int64] = []
    public var failed: [Int64] = []
    public var undo: [UndoToken] = []
    public var firstError: MailWriteError?
    public init(archived: [Int64] = [], failed: [Int64] = [], undo: [UndoToken] = [], firstError: MailWriteError? = nil) {
        self.archived = archived; self.failed = failed; self.undo = undo; self.firstError = firstError
    }
}

public actor MailboxWriter {
    package typealias Connector = @Sendable (MailAccount) async throws -> any MailWire

    private let store: CounterphaseStore
    private let credentials: any MailCredentials
    private let submitter: any MailSubmitting
    private let connect: Connector
    private let clock: @Sendable () -> Date
    private let timeZone: TimeZone
    private let pause: @Sendable (Double) async -> Void
    private var busy = false
    private var idleWaiters: [CheckedContinuation<Void, Never>] = []
    /// The owner's changes waiting for the one running (Marc, 7 December 2026: a send to Muse failed "another change is
    /// still running" while the background filing pass held the writer). First come, first served; each gets the writer
    /// straight from the change before it, ahead of any background work.
    private var ownerWaiters: [(id: UInt64, go: CheckedContinuation<Void, any Error>)] = []
    private var nextWaiter: UInt64 = 0
    /// How long an owner's change waits for the one running before giving up with `.busy` (a hung connection; each
    /// change is itself bounded by its server timeouts). The agent outbox then tries again on its own.
    var ownerWait: Duration = .seconds(90)

    /// Who asked for a change. The owner's changes queue and never fail because another is running; background work
    /// (filing agent mail) runs only when the writer is free and no owner change is waiting, else it is refused with
    /// `.busy` at once and tried again on its next pass.
    public enum Lane: Sendable { case owner, background }

    /// Waits until any in-flight mailbox write has finished (used before "Delete everything", S3).
    public func waitUntilIdle() async {
        guard busy else { return }
        await withCheckedContinuation { idleWaiters.append($0) }
    }

    /// An owner's change is waiting for the writer (tests; the filing pass checks it between copies).
    public var ownerWaiting: Bool { !ownerWaiters.isEmpty }

    /// Tests: a shorter bounded wait.
    package func setOwnerWait(_ wait: Duration) { ownerWait = wait }
    /// Message-IDs of reply drafts not yet confirmed, so a retry after a lost connection reuses the same one and finds
    /// the draft that may already be there instead of saving a second.
    private var draftIDs: [DraftKey: String] = [:]
    private struct DraftKey: Hashable { var msgID: Int64; var request: ReplyRequest }
    /// Waits between Message-ID searches while a server's search index catches up with a copy.
    static let searchRetries: [Double] = [0.5, 1, 2]

    public init(store: CounterphaseStore, credentials: any MailCredentials = KeychainMailCredentials(),
                clock: @escaping @Sendable () -> Date = Date.init) {
        self.init(store: store, credentials: credentials, clock: clock) { account in
            try await NIOTSMailWire.connect(host: account.host, port: account.port)
        }
    }

    package init(store: CounterphaseStore, credentials: any MailCredentials, clock: @escaping @Sendable () -> Date = Date.init,
                 timeZone: TimeZone = .current, pause: @escaping @Sendable (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) },
                 submitter: any MailSubmitting = SMTPSubmitter(), connector: @escaping Connector) {
        self.store = store
        self.credentials = credentials
        self.submitter = submitter
        self.clock = clock
        self.timeZone = timeZone
        self.pause = pause
        connect = connector
    }

    private var now: Timestamp { Int(clock().timeIntervalSince1970) }

    // MARK: - Actions

    /// Pin (\Flagged) or Read (\Seen), set or cleared, read back. Returns the undo token, also stored.
    @discardableResult
    public func setFlag(_ flag: MailFlag, on: Bool, msgID: Int64) async throws -> UndoToken {
        try await exclusive {
            let (loc, mid, account) = try where_(msgID)
            try await setFlag(flag.rawValue, on: on, at: loc.location, msgID: msgID, mid: mid, account: account)
            return try remember(.flag(msgID: msgID, location: loc.location, flag: flag.rawValue, on: on))
        }
    }

    /// Archive: a verified move (iCloud and others) or removing the Inbox label (Gmail). Filed mail (3 December 2026)
    /// moves from its own shown folder to the archive, by the same verified move; Gmail mail shown through a label is
    /// not archived here (only the Inbox label may be changed).
    @discardableResult
    public func archive(msgID: Int64) async throws -> UndoToken {
        try await exclusive {
            let (loc, mid, account) = try where_(msgID)
            guard Self.mayArchive(from: loc, shown: try store.feedFolders()[account.id] ?? []) else {
                log(account.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.notShownHere)
                throw MailWriteError.notShownHere
            }
            if loc.filedByLabel {
                log(account.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.filedUnderLabel)
                throw MailWriteError.filedUnderLabel
            }
            if account.provider == .gmail {
                return try remember(try await gmailArchive(loc, mid: mid, account: account))
            }
            guard let dst = mailbox(.archive, of: account) else {
                log(account.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.noArchiveMailbox)
                throw MailWriteError.noArchiveMailbox
            }
            let new: LocationKey
            do {
                new = try await move(account: account, from: loc.location, to: dst, mid: mid, statsAction: .archived)
            } catch MailWriteError.movedNotVerified {
                // The server moved it (MOVE is atomic) but the new place was not read back: it left the inbox.
                _ = try? store.markGone(account: account.id, folder: loc.location.folder, uidvalidity: loc.location.uidvalidity,
                                        uids: [loc.location.uid], now: now)
                throw MailWriteError.movedNotVerified
            }
            try store.relocate(msgID: msgID, from: loc.location, to: new, role: .archive, now: now)
            return try remember(.move(msgID: msgID, from: loc.location, fromRole: loc.role, to: new, toRole: .archive))
        }
    }

    /// Archive many messages, reusing one authenticated IMAP `WriteSession` per account instead of reconnecting for
    /// every message. Each message still goes through the exact same `WriteGuard`, read-back verification, store
    /// relocation, `write_log` row and `UndoToken` as `archive(msgID:)`. Stops trying after `giveUpAfter` consecutive
    /// failures.
    public func archiveBatch(msgIDs: [Int64], giveUpAfter: Int = 3,
                             progress: @escaping @MainActor @Sendable (Int) -> Void = { _ in }) async -> BatchArchiveOutcome {
        guard !msgIDs.isEmpty else { return BatchArchiveOutcome() }
        return (try? await exclusive {
            await runArchiveBatch(msgIDs: msgIDs, giveUpAfter: giveUpAfter, progress: progress)
        }) ?? BatchArchiveOutcome(failed: msgIDs, firstError: .busy)
    }

    private func runArchiveBatch(msgIDs: [Int64], giveUpAfter: Int,
                                 progress: @escaping @MainActor @Sendable (Int) -> Void) async -> BatchArchiveOutcome {
        var out = BatchArchiveOutcome()
        let locations = (try? store.inboxLocations()) ?? [:]
        let accounts = (try? MailAccounts.load(from: store)) ?? []
        let byAccount = Dictionary(accounts.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        // Group messages by account in first-seen account order so we open at most one WriteSession per account.
        var accountOrder: [String] = []
        var grouped: [String: [Int64]] = [:]
        var unresolvable: [Int64] = []
        for id in msgIDs {
            if let loc = locations[id], byAccount[loc.location.account] != nil {
                if grouped[loc.location.account] == nil { accountOrder.append(loc.location.account) }
                grouped[loc.location.account, default: []].append(id)
            } else {
                unresolvable.append(id)
            }
        }

        var done = 0
        var streak = 0
        var lastToken: UndoToken?

        func recordFailure(_ id: Int64, _ err: MailWriteError) {
            out.failed.append(id)
            if out.firstError == nil { out.firstError = err }
            streak += 1
        }

        for id in unresolvable {
            recordFailure(id, locations[id] == nil ? .notInInbox : .unknownAccount)
            done += 1
            await progress(done)
        }

        var stopped = false
        for accountID in accountOrder {
            let ids = grouped[accountID] ?? []
            if stopped {
                out.failed.append(contentsOf: ids)
                continue
            }
            guard byAccount[accountID] != nil else {
                for id in ids { recordFailure(id, .unknownAccount) }
                continue
            }
            var session: WriteSession?
            defer {
                if let s = session { Task { await s.close() } }
            }
            for (idx, msgID) in ids.enumerated() {
                if streak >= giveUpAfter {
                    out.failed.append(contentsOf: ids[idx...])
                    stopped = true
                    break
                }
                do {
                    let (loc, mid, acct) = try where_(msgID)
                    guard Self.mayArchive(from: loc, shown: try store.feedFolders()[acct.id] ?? []) else {
                        log(acct.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.notShownHere)
                        throw MailWriteError.notShownHere
                    }
                    if loc.filedByLabel {
                        log(acct.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.filedUnderLabel)
                        throw MailWriteError.filedUnderLabel
                    }
                    guard MailIDs.usable(mid) else {
                        log(acct.id, loc.location.folder, loc.location.uid,
                            acct.provider == .gmail ? "-InboxLabel" : "move->?", MailWriteError.noMessageID)
                        throw MailWriteError.noMessageID
                    }
                    if session == nil {
                        session = try await openAuthenticatedSession(acct)
                    }
                    let token: UndoToken
                    if acct.provider == .gmail {
                        token = try await gmailArchiveUsingSession(&session!, loc: loc, mid: mid, account: acct)
                    } else {
                        guard let dst = mailbox(.archive, of: acct) else {
                            log(acct.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.noArchiveMailbox)
                            throw MailWriteError.noArchiveMailbox
                        }
                        let action = "move->" + dst
                        let new: LocationKey
                        do {
                            new = try await moveInSession(&session!, account: acct, from: loc.location, to: dst, mid: mid)
                            log(acct.id, loc.location.folder, loc.location.uid, action, nil, statsAction: .archived)
                        } catch MailWriteError.movedNotVerified {
                            log(acct.id, loc.location.folder, loc.location.uid, action, MailWriteError.movedNotVerified)
                            _ = try? store.markGone(account: acct.id, folder: loc.location.folder,
                                                    uidvalidity: loc.location.uidvalidity, uids: [loc.location.uid], now: now)
                            throw MailWriteError.movedNotVerified
                        } catch {
                            let err = session!.mutating && !(error is MailWriteError) && !(error is WriteGuard.Refusal)
                                ? MailWriteError.uncertain : Self.normalise(error)
                            log(acct.id, loc.location.folder, loc.location.uid, action, err)
                            throw err
                        }
                        try store.relocate(msgID: msgID, from: loc.location, to: new, role: .archive, now: now)
                        token = .move(msgID: msgID, from: loc.location, fromRole: loc.role, to: new, toRole: .archive)
                    }
                    out.archived.append(msgID)
                    out.undo.append(token)
                    lastToken = token
                    streak = 0
                } catch {
                    let err = Self.normalise(error)
                    recordFailure(msgID, err)
                    // Close the session on transport/login/uncertain errors so the next item reconnects cleanly.
                    if let s = session, s.mutating || err == .connection || err == .uncertain || err == .loginRefused {
                        await s.close()
                        session = nil
                    }
                }
                done += 1
                await progress(done)
            }
            if let s = session {
                await s.close()
                session = nil
            }
        }
        if let lastToken { _ = try? remember(lastToken) }
        return out
    }

    /// The archive's sources, and nothing else: the inbox (INBOX, or Gmail's All Mail with the Inbox label), or a filed
    /// folder the account shows. Never a done folder (Archive, Sent, Drafts, Junk, Trash). The destination is always
    /// the account's archive (`mailbox(.archive, of:)`).
    static func mayArchive(from loc: StoreInboxLocation, shown: Set<String>) -> Bool {
        if loc.filedIn == nil { return loc.role == .inbox || loc.role == .all }
        guard let folder = loc.filedIn, shown.contains(folder) else { return false }
        return loc.role.isFiled || (loc.role == .all && loc.filedByLabel)
    }

    /// Delete (the row's checkmark when Settings → Mail says Delete, 3 December 2026): the same verified move as
    /// Archive, to the account's Trash mailbox. Undoable. Never on Gmail: its Trash is a label, and nothing here may
    /// expunge or relabel there beyond the Inbox label.
    @discardableResult
    public func trash(msgID: Int64) async throws -> UndoToken {
        try await exclusive {
            let (loc, mid, account) = try where_(msgID)
            guard Self.mayArchive(from: loc, shown: try store.feedFolders()[account.id] ?? []) else {
                log(account.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.notShownHere)
                throw MailWriteError.notShownHere
            }
            guard account.provider != .gmail, !loc.filedByLabel else {
                log(account.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.trashOnGmail)
                throw MailWriteError.trashOnGmail
            }
            guard let dst = mailbox(.trash, of: account) else {
                log(account.id, loc.location.folder, loc.location.uid, "move->?", MailWriteError.noTrashMailbox)
                throw MailWriteError.noTrashMailbox
            }
            let new: LocationKey
            do {
                new = try await move(account: account, from: loc.location, to: dst, mid: mid, statsAction: .deleted)
            } catch MailWriteError.movedNotVerified {
                _ = try? store.markGone(account: account.id, folder: loc.location.folder, uidvalidity: loc.location.uidvalidity,
                                        uids: [loc.location.uid], now: now)
                throw MailWriteError.movedNotVerified
            }
            try store.relocate(msgID: msgID, from: loc.location, to: new, role: .trash, now: now)
            return try remember(.move(msgID: msgID, from: loc.location, fromRole: loc.role, to: new, toRole: .trash))
        }
    }

    /// Later: hidden locally until `until`. No server change.
    @discardableResult
    public func later(msgID: Int64, until: Timestamp) throws -> UndoToken {
        guard until > now else { throw MailWriteError.pickFutureTime }
        let key = String(msgID)
        let previous = try store.snoozed(kind: "mail", now: now)[key]
        try store.setSnooze(kind: "mail", key: key, until: until, now: now)
        return try remember(.later(msgID: msgID, until: until, previous: previous))
    }

    /// Save a reply to the account's Drafts mailbox with \Draft and read it back. Never sent; no undo.
    public func saveReplyDraft(msgID: Int64, text: String) async throws -> DraftReceipt {
        try await saveReplyDraft(msgID: msgID, request: ReplyRequest(text: text))
    }

    /// Resolves which account sends or saves a reply to mail received in `sourceAccountID`:
    /// an explicit per-reply choice wins, else the receiving account's Settings "Reply from" default (when valid),
    /// else the receiving account itself.
    private func sendingAccount(for sourceAccountID: String, requested: String?, requireSubmission: Bool) throws -> MailAccount {
        let receiving = try account(sourceAccountID)
        if let req = requested, !req.isEmpty {
            return try account(req)
        }
        if let defID = receiving.defaultReplyAccountID, !defID.isEmpty,
           let def = try? account(defID), !requireSubmission || def.submission != nil {
            return def
        }
        return receiving
    }

    /// Save the composer's reply (recipients, Cc, Bcc, subject) to Drafts. Never sent; no undo.
    public func saveReplyDraft(msgID: Int64, request: ReplyRequest) async throws -> DraftReceipt {
        try await exclusive {
            // Header, quote and account from the same copy (`replySource`), even when two accounts hold this Message-ID.
            guard let source = try store.replySource(msgID: msgID) else { throw MailWriteError.unknownMessage }
            let header = source.header
            let account = try sendingAccount(for: source.account, requested: request.fromAccountID, requireSubmission: false)
            guard let drafts = mailbox(.drafts, of: account) else { throw MailWriteError.noDraftsMailbox }
            let known = try MailAccounts.sendingAddresses(for: account, in: store)
            let key = DraftKey(msgID: msgID, request: request)
            let local = draftIDs[key] ?? UUID().uuidString.lowercased()
            draftIDs[key] = local
            let draft = try ReplyBuilder.build(header: header, quoteText: source.quoteText,
                                               request: request, known: known, now: clock(), timeZone: timeZone, makeID: { local })
            var uid: Int64?
            do {
                uid = try await withSession(account, drafts: drafts) { s in
                    let (_, before) = try await s.find(drafts, draft.mid)
                    // A previous attempt whose answer was lost may have saved it: use that draft, do not add a second.
                    if let there = before.max(), let looked = try await s.look(drafts, there), looked.mid == draft.mid,
                       looked.flags.contains("\\Draft") { return Int64(there) }
                    s.mutating = true
                    let cmd = try WriteGuard.appendDraft(to: drafts, size: draft.raw.count)
                    guard try await s.append(cmd, literal: draft.raw).ok else { throw MailWriteError.serverRefused }
                    let (_, after) = try await s.find(drafts, draft.mid)
                    guard let new = after.subtracting(before).max() else { throw MailWriteError.readBackFailed }
                    guard let there = try await s.look(drafts, new), there.mid == draft.mid, there.flags.contains("\\Draft")
                    else { throw MailWriteError.readBackFailed }
                    return Int64(new)
                }
            } catch {
                log(account.id, drafts, nil, "draft", error)
                throw Self.normalise(error)
            }
            draftIDs[key] = nil
            log(account.id, drafts, uid, "draft", nil)
            return DraftReceipt(mid: draft.mid, account: account.id, folder: drafts, uid: uid!, from: draft.from, to: draft.to)
        }
    }

    // MARK: - Send

    /// Waits while the provider files its own copy in Sent (Gmail, Outlook) before it counts as unconfirmed.
    static let sentWaits: [Double] = [0.5, 1, 2, 4]
    /// Legacy combined map key (still read for backwards compatibility and corruption checks).
    static let journalKey = "mail.sendJournal"
    static let journalPrefix = "mail.sendJournal."

    struct JournalEntry: Codable, Sendable { var mid: String; var account: String; var state: SendState; var ts: Timestamp }

    static func sessionJournalKey(_ session: String) -> String { journalPrefix + session }

    /// Reads one session's send record, distinguishing missing (nil) from unreadable/corrupt (throws `.journalUnreadable`)
    /// so the duplicate-send guard always fails closed (S4, 5 December 2026).
    private func readJournalEntry(_ session: String) throws -> JournalEntry? {
        do {
            return try store.db.read { db in
                try Self.readJournalEntry(session, in: db)
            }
        } catch let e as MailWriteError {
            throw e
        } catch {
            throw MailWriteError.journalUnreadable
        }
    }

    private static func readJournalEntry(_ session: String, in db: Database) throws -> JournalEntry? {
        if let raw = try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?",
                                         arguments: [sessionJournalKey(session)]) {
            guard let entry = try? JSONDecoder().decode(JournalEntry.self, from: Data(raw.utf8)) else {
                throw MailWriteError.journalUnreadable
            }
            return entry
        }
        if let legacyRaw = try String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?",
                                               arguments: [journalKey]) {
            guard let all = try? JSONDecoder().decode([String: JournalEntry].self, from: Data(legacyRaw.utf8)) else {
                throw MailWriteError.journalUnreadable
            }
            return all[session]
        }
        return nil
    }

    /// Atomically verifies the session has no prior send record (nor an unreadable journal) and claims its own key.
    private func claimSession(_ session: String, _ entry: JournalEntry) throws {
        let encoded = String(decoding: try JSONEncoder().encode(entry), as: UTF8.self)
        do {
            try store.db.write { db in
                if let prior = try Self.readJournalEntry(session, in: db) {
                    throw prior.state == .sent ? MailWriteError.alreadySent : MailWriteError.sendUncertain
                }
                try db.execute(sql: "INSERT INTO setting(key, value) VALUES (?, ?)",
                               arguments: [Self.sessionJournalKey(session), encoded])
                // Prune oldest per-session entries past 200 so the table stays bounded.
                let rows = try Row.fetchAll(db, sql: "SELECT key, value FROM setting WHERE key LIKE ?",
                                            arguments: [Self.journalPrefix + "%"])
                if rows.count > 200 {
                    let parsed: [(key: String, ts: Timestamp)] = rows.compactMap { r in
                        guard let k = r["key"] as String?, let v = r["value"] as String?,
                              let e = try? JSONDecoder().decode(JournalEntry.self, from: Data(v.utf8)) else { return nil }
                        return (k, e.ts)
                    }
                    let drop = parsed.sorted { $0.ts < $1.ts }.prefix(max(0, rows.count - 200))
                    for item in drop where item.key != Self.sessionJournalKey(session) {
                        try db.execute(sql: "DELETE FROM setting WHERE key = ?", arguments: [item.key])
                    }
                }
            }
        } catch let e as MailWriteError {
            throw e
        } catch {
            throw MailWriteError.journalUnreadable
        }
    }

    private func updateJournal(_ session: String, _ entry: JournalEntry?) throws {
        let key = Self.sessionJournalKey(session)
        if let entry {
            try store.setSetting(key, json: entry)
        } else {
            try store.db.write { db in
                try db.execute(sql: "DELETE FROM setting WHERE key = ?", arguments: [key])
            }
        }
    }

    /// Where this compose session's send stands; nil when it never started (or was refused, so nothing left).
    /// Fails closed as `.uncertain` when the journal cannot be read.
    public func sendState(session: String) -> SendState? {
        do { return try readJournalEntry(session)?.state }
        catch { return .uncertain }
    }

    /// Send the composer's reply by SMTP, once. Only ever called on the reader's explicit Send, after the undo pause.
    /// `session` is the compose session: a session whose send is uncertain or done can never send again.
    public func sendReply(msgID: Int64, request: ReplyRequest, session: String) async throws -> SendReceipt {
        do {
            return try await sendReplyOnce(msgID: msgID, request: request, session: session)
        } catch let e as MailWriteError where Self.stopsBeforeSending(e) {
            // Refused before anything left this Mac: logged too, so a send that "did nothing" can be explained.
            let account = (try? store.message(id: msgID))??.account ?? ""
            log(account, "SMTP", nil, "send-check", e)
            throw e
        }
    }

    /// Checks that refuse a send before any byte is handed to the server.
    static func stopsBeforeSending(_ e: MailWriteError) -> Bool {
        switch e {
        case .unknownMessage, .noSendRoute, .gapsInReply, .invalidRecipient, .missingPassword, .noSendingAddress, .noReplyAddress,
                .journalUnreadable: true
        default: false
        }
    }

    private func sendReplyOnce(msgID: Int64, request: ReplyRequest, session: String) async throws -> SendReceipt {
        try await exclusive {
            if let prior = try readJournalEntry(session) {
                throw prior.state == .sent ? MailWriteError.alreadySent : MailWriteError.sendUncertain
            }
            // Header, recipients' source, quote and receiving account all from one copy (`replySource`).
            // The sending account may be overridden per reply or by the receiving account's "Reply from" default.
            guard let source = try store.replySource(msgID: msgID) else { throw MailWriteError.unknownMessage }
            let header = source.header
            let receivingAccount = try account(source.account)
            let account = try sendingAccount(for: source.account, requested: request.fromAccountID, requireSubmission: true)
            guard account.submission != nil else { throw MailWriteError.noSendRoute }
            // Brackets in the reader's text are gaps still to fill; the quoted original is added below and never counts.
            guard ReplyGaps.count(in: request.text) == 0 else { throw MailWriteError.gapsInReply }
            if let to = request.to, to.isEmpty || !(to + request.cc + request.bcc).allSatisfy(SendReadinessAddress.ok) {
                throw MailWriteError.invalidRecipient
            }
            let known = try MailAccounts.sendingAddresses(for: account, in: store)
            let draft = try ReplyBuilder.build(header: header, quoteText: source.quoteText,
                                               request: request, known: known, now: clock(), timeZone: timeZone)
            guard let login = try await credentials.login(for: account), !login.isEmpty else { throw MailWriteError.missingPassword }

            // Written before any byte leaves: if the app stops mid-send, the session counts as uncertain, never resent.
            try claimSession(session, JournalEntry(mid: draft.mid, account: account.id, state: .sending, ts: now))
            let envelope = SMTPEnvelope(from: draft.from, recipients: draft.envelope, data: draft.transmit)
            do {
                do {
                    try await submitter.submit(envelope, account: account, login: login)
                } catch SubmitError.loginRefused {
                    // The login was refused before anything was handed over: an expired OAuth token is refreshed once.
                    guard let fresh = try? await credentials.refreshedLogin(for: account, rejecting: login) else { throw SubmitError.loginRefused }
                    try await submitter.submit(envelope, account: account, login: fresh)
                }
            } catch SubmitError.uncertain {
                try? updateJournal(session, JournalEntry(mid: draft.mid, account: account.id, state: .uncertain, ts: now))
                log(account.id, "SMTP", nil, "send", MailWriteError.sendUncertain)
                throw MailWriteError.sendUncertain
            } catch SubmitError.loginRefused {
                try? updateJournal(session, nil)
                log(account.id, "SMTP", nil, "send", MailWriteError.loginRefused)
                throw MailWriteError.loginRefused
            } catch SubmitError.notSent {
                try? updateJournal(session, nil)
                log(account.id, "SMTP", nil, "send", MailWriteError.sendRefused)
                throw MailWriteError.sendRefused
            } catch {
                try? updateJournal(session, JournalEntry(mid: draft.mid, account: account.id, state: .uncertain, ts: now))
                log(account.id, "SMTP", nil, "send", MailWriteError.sendUncertain)
                throw MailWriteError.sendUncertain
            }
            try? updateJournal(session, JournalEntry(mid: draft.mid, account: account.id, state: .sent, ts: now))
            log(account.id, "SMTP", nil, "send", nil, statsAction: .sent)

            // Sent: from here nothing may throw. Record locally at once so the reply shows in threads and Sent search.
            let sent = mailbox(.sent, of: account)
            let refs = (header.refs.split(separator: " ").map(String.init) + [header.mid]).filter(MailIDs.usable).suffix(12).joined(separator: " ")
            _ = try? store.recordSent(
                mid: draft.mid, account: account.id, sentFolder: sent, from: draft.from, to: draft.to,
                cc: request.cc.joined(separator: ", "), subject: draft.subject,
                inReplyTo: MailIDs.usable(header.mid) ? header.mid : "", refs: refs,
                plainText: request.signedText, ts: now
            )
            var copy = SendReceipt.SentCopy.unconfirmed
            if let sent {
                do {
                    copy = try await fileSentCopy(account: account, sent: sent, draft: draft)
                    log(account.id, sent, nil, "sent-copy", copy == .unconfirmed ? MailWriteError.readBackFailed : nil,
                        ok: copy == .appended ? "appended" : "found")
                } catch {
                    log(account.id, sent, nil, "sent-copy", error)
                }
            }
            var answered = false
            if let at = source.location,
               (try? await setFlag("Answered", on: true, at: at, msgID: msgID, mid: header.mid, account: receivingAccount)) != nil {
                answered = true
            }
            return SendReceipt(mid: draft.mid, account: account.id, from: draft.from, to: draft.to, sentFolder: sent, sentCopy: copy,
                               answered: answered)
        }
    }

    /// Send a new message (Share) from `accountID`, once, by SMTP. Only ever called on the reader's explicit Send. The
    /// same journal as replies: a session whose send is uncertain or done can never send again. A copy is filed in Sent
    /// where the provider does not file one; nothing is marked answered.
    public func sendNew(accountID: String, request: NewMessageRequest, session: String) async throws -> SendReceipt {
        do {
            return try await sendNewOnce(accountID: accountID, request: request, session: session)
        } catch let e as MailWriteError where Self.stopsBeforeSending(e) || e == .invalidRecipient || e == .emptyReply {
            log(accountID, "SMTP", nil, "send-check", e)
            throw e
        }
    }

    private func sendNewOnce(accountID: String, request: NewMessageRequest, session: String) async throws -> SendReceipt {
        try await exclusive {
            if let prior = try readJournalEntry(session) {
                throw prior.state == .sent ? MailWriteError.alreadySent : MailWriteError.sendUncertain
            }
            let account = try account(accountID)
            guard account.submission != nil else { throw MailWriteError.noSendRoute }
            guard !request.to.isEmpty, request.everyone.allSatisfy(SendReadinessAddress.ok) else { throw MailWriteError.invalidRecipient }
            var known = try store.sentFromAddresses(account: account.id)
            if ReplyBuilder.isAddress(account.username) { known.insert(account.username.lowercased(), at: 0) }
            let from: String
            if let asked = request.fromAddress?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
               !asked.isEmpty, known.map({ $0.lowercased() }).contains(asked) {
                from = asked
            } else if let first = known.first(where: ReplyBuilder.isAddress) {
                from = first
            } else {
                throw MailWriteError.noSendingAddress
            }
            let draft = try NewMessageBuilder.build(request, from: from, now: clock(), timeZone: timeZone)
            guard let login = try await credentials.login(for: account), !login.isEmpty else { throw MailWriteError.missingPassword }

            try claimSession(session, JournalEntry(mid: draft.mid, account: account.id, state: .sending, ts: now))
            let envelope = SMTPEnvelope(from: draft.from, recipients: draft.envelope, data: draft.transmit)
            do {
                do {
                    try await submitter.submit(envelope, account: account, login: login)
                } catch SubmitError.loginRefused {
                    guard let fresh = try? await credentials.refreshedLogin(for: account, rejecting: login) else { throw SubmitError.loginRefused }
                    try await submitter.submit(envelope, account: account, login: fresh)
                }
            } catch SubmitError.uncertain {
                try? updateJournal(session, JournalEntry(mid: draft.mid, account: account.id, state: .uncertain, ts: now))
                log(account.id, "SMTP", nil, "send", MailWriteError.sendUncertain)
                throw MailWriteError.sendUncertain
            } catch SubmitError.loginRefused {
                try? updateJournal(session, nil)
                log(account.id, "SMTP", nil, "send", MailWriteError.loginRefused)
                throw MailWriteError.loginRefused
            } catch SubmitError.notSent {
                try? updateJournal(session, nil)
                log(account.id, "SMTP", nil, "send", MailWriteError.sendRefused)
                throw MailWriteError.sendRefused
            } catch {
                try? updateJournal(session, JournalEntry(mid: draft.mid, account: account.id, state: .uncertain, ts: now))
                log(account.id, "SMTP", nil, "send", MailWriteError.sendUncertain)
                throw MailWriteError.sendUncertain
            }
            try? updateJournal(session, JournalEntry(mid: draft.mid, account: account.id, state: .sent, ts: now))
            log(account.id, "SMTP", nil, "send", nil, statsAction: .sent)

            // Sent: from here nothing may throw. Record locally at once so it appears in Sent search and threads.
            let sent = mailbox(.sent, of: account)
            _ = try? store.recordSent(
                mid: draft.mid, account: account.id, sentFolder: sent, from: draft.from, to: draft.to,
                cc: request.cc.joined(separator: ", "), subject: draft.subject,
                plainText: request.plain, ts: now
            )
            var copy = SendReceipt.SentCopy.unconfirmed
            if let sent {
                do {
                    copy = try await fileSentCopy(account: account, sent: sent, draft: draft)
                    log(account.id, sent, nil, "sent-copy", copy == .unconfirmed ? MailWriteError.readBackFailed : nil,
                        ok: copy == .appended ? "appended" : "found")
                } catch {
                    log(account.id, sent, nil, "sent-copy", error)
                }
            }
            return SendReceipt(mid: draft.mid, account: account.id, from: draft.from, to: draft.to, sentFolder: sent, sentCopy: copy,
                               answered: false)
        }
    }

    /// Saves a brand-new message to `accountID`'s Drafts mailbox with \Draft and reads it back. Never sent.
    public func saveNewDraft(accountID: String, request: NewMessageRequest) async throws -> DraftReceipt {
        try await exclusive {
            let account = try account(accountID)
            guard let drafts = mailbox(.drafts, of: account) else { throw MailWriteError.noDraftsMailbox }
            var known = try store.sentFromAddresses(account: account.id)
            if ReplyBuilder.isAddress(account.username) { known.insert(account.username.lowercased(), at: 0) }
            let from: String
            if let asked = request.fromAddress?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
               !asked.isEmpty, known.map({ $0.lowercased() }).contains(asked) {
                from = asked
            } else if let first = known.first(where: ReplyBuilder.isAddress) {
                from = first
            } else {
                throw MailWriteError.noSendingAddress
            }
            let draft = try NewMessageBuilder.build(request, from: from, now: clock(), timeZone: timeZone)
            let uid = try await withSession(account, drafts: drafts) { s in
                let (_, before) = try await s.find(drafts, draft.mid)
                if let there = before.max(), let looked = try await s.look(drafts, there), looked.mid == draft.mid,
                   looked.flags.contains("\\Draft") { return Int64(there) }
                s.mutating = true
                let cmd = try WriteGuard.appendDraft(to: drafts, size: draft.raw.count)
                guard try await s.append(cmd, literal: draft.raw).ok else { throw MailWriteError.serverRefused }
                let (_, after) = try await s.find(drafts, draft.mid)
                guard let new = after.subtracting(before).max() else { throw MailWriteError.readBackFailed }
                guard let there = try await s.look(drafts, new), there.mid == draft.mid, there.flags.contains("\\Draft")
                else { throw MailWriteError.readBackFailed }
                return Int64(new)
            }
            log(account.id, drafts, nil, "draft-new", nil, ok: "uid \(uid)")
            return DraftReceipt(mid: draft.mid, account: account.id, folder: drafts, uid: uid, from: draft.from, to: draft.to)
        }
    }

    /// Finds the provider's copy in Sent; where the provider files none (iCloud), appends the sent message with \Seen and
    /// reads it back. Never appends where the provider files its own (no duplicates).
    private func fileSentCopy(account: MailAccount, sent: String, draft: ReplyDraft) async throws -> SendReceipt.SentCopy {
        let waits = account.serverFilesSent ? Self.sentWaits : []
        let pause = pause
        return try await withSession(account, sent: sent) { s in
            for delay in [0] + waits {
                if delay > 0 { await pause(delay) }
                if !(try await s.find(sent, draft.mid).1.isEmpty) { return .filedByServer }
            }
            guard !account.serverFilesSent else { return .unconfirmed }
            s.mutating = true
            guard try await s.append(try WriteGuard.appendSent(to: sent, size: draft.raw.count), literal: draft.raw).ok else {
                throw MailWriteError.serverRefused
            }
            s.mutating = false
            let (_, after) = try await s.find(sent, draft.mid)
            guard let uid = after.max(), let there = try await s.look(sent, uid), there.mid == draft.mid else { return .unconfirmed }
            return .appended
        }
    }

    /// After an uncertain send: looks in Sent for that session's message (read-only). Found means it went; the session is
    /// then recorded as sent. Not found leaves it uncertain: Counterphase still never sends it again.
    public func checkSent(session: String) async throws -> Bool {
        try await exclusive {
            guard let entry = try readJournalEntry(session) else { return false }
            if entry.state == .sent { return true }
            let account = try account(entry.account)
            guard let sent = mailbox(.sent, of: account) else { return false }
            let found: Bool
            do {
                found = try await withSession(account) { s in !(try await s.find(sent, entry.mid).1.isEmpty) }
            } catch {
                throw Self.normalise(error)
            }
            if found { try? updateJournal(session, JournalEntry(mid: entry.mid, account: entry.account, state: .sent, ts: entry.ts)) }
            log(account.id, sent, nil, "check-sent", nil, ok: found ? "found" : "not found")
            return found
        }
    }

    // MARK: - Undo

    /// The stored token of the last undoable change, if any.
    public func lastUndo() throws -> UndoToken? {
        try store.undoToken().flatMap { try? JSONDecoder().decode(UndoToken.self, from: Data($0.utf8)) }
    }

    /// Reverse the last undoable change, on the server where it happened there. The token is cleared on success.
    @discardableResult
    public func undo() async throws -> UndoToken {
        guard let token = try lastUndo() else { throw MailWriteError.nothingToUndo }
        try await undo(token)
        try store.clearUndoToken()
        return token
    }

    public func undo(_ token: UndoToken) async throws {
        switch token {
        case .later(let msgID, _, let previous):
            if let previous, previous > now {
                try store.setSnooze(kind: "mail", key: String(msgID), until: previous, now: now)
            } else {
                try store.removeSnooze(kind: "mail", key: String(msgID))
            }
        case .flag(let msgID, let loc, let flag, let on):
            try await exclusive {
                let account = try account(loc.account)
                let mid = try store.message(id: msgID)?.mid ?? ""
                try await setFlag(flag, on: !on, at: loc, msgID: msgID, mid: mid, account: account)
            }
        case .move(let msgID, let from, let fromRole, let to, let toRole):
            try await exclusive {
                let account = try account(from.account)
                guard let mid = try store.message(id: msgID)?.mid else { throw MailWriteError.unknownMessage }
                let back = try await move(account: account, from: to, to: from.folder, mid: mid)
                try store.relocate(msgID: msgID, from: to, to: back, role: fromRole, now: now)
                if toRole == .archive || toRole == .trash {
                    try? store.reverseMailAction(toRole == .archive ? .archived : .deleted, at: from, write: "move->" + to.folder, now: now)
                }
            }
        case .inboxLabel(let msgID, let all, let inbox):
            try await exclusive {
                let account = try account(all.account)
                guard let mid = try store.message(id: msgID)?.mid else { throw MailWriteError.unknownMessage }
                let labels = try await inboxLabel(on: true, all: all, mid: mid, account: account, findInbox: inbox?.folder)
                if let inbox {
                    if let uid = labels.inboxUID {
                        try store.relocate(msgID: msgID, from: inbox, to: LocationKey(account: inbox.account, folder: inbox.folder,
                                                                                      uidvalidity: labels.inboxValidity ?? inbox.uidvalidity,
                                                                                      uid: Int64(uid)), role: .inbox, now: now)
                    }   // else the next sync records where the message came back
                } else {
                    try store.setLabels(labels.labels.sorted(), at: all, now: now)
                }
                try? store.reverseMailAction(.archived, at: all, write: "-InboxLabel", now: now)
            }
        }
    }

    // MARK: - Flags

    private func setFlag(_ flag: String, on: Bool, at loc: LocationKey, msgID: Int64, mid: String, account: MailAccount) async throws {
        let action = (on ? "+" : "-") + flag
        let uid = try Self.uid(loc)
        let flags: Set<String>
        do {
            flags = try await withSession(account) { s in
                guard let before = try await s.look(loc.folder, uid), s.validity == loc.uidvalidity,
                      !MailIDs.usable(mid) || before.mid == mid else { throw MailWriteError.notWhereItWas }
                // The SELECT that authorises the change must still show the same UIDVALIDITY.
                try await s.select(loc.folder, expecting: loc.uidvalidity)
                s.mutating = true
                guard try await s.command(try WriteGuard.store(uid, flag, on: on)).ok else { throw MailWriteError.serverRefused }
                s.mutating = false
                guard let after = try await s.look(loc.folder, uid), after.flags.contains("\\" + flag) == on else {
                    throw MailWriteError.readBackFailed
                }
                return after.flags
            }
        } catch {
            log(account.id, loc.folder, loc.uid, action, error)
            throw Self.normalise(error)
        }
        try store.setFlags(flags.sorted(), at: loc, now: now)
        log(account.id, loc.folder, loc.uid, action, nil)
    }

    // MARK: - Move

    /// Move one message to an existing mailbox and read it back there. With MOVE (RFC 6851) the server moves it
    /// atomically; without it, a copy is read back before the one original is marked and expunged by UID.
    private func move(account: MailAccount, from src: LocationKey, to dst: String, mid: String,
                      statsAction: StatsMailAction? = nil) async throws -> LocationKey {
        let action = "move->" + dst
        do {
            let new = try await withSession(account) { s in
                try await moveInSession(&s, account: account, from: src, to: dst, mid: mid)
            }
            log(account.id, src.folder, src.uid, action, nil, statsAction: statsAction)
            return new
        } catch {
            log(account.id, src.folder, src.uid, action, error)
            throw Self.normalise(error)
        }
    }

    private func moveInSession(_ s: inout WriteSession, account: MailAccount, from src: LocationKey, to dst: String,
                               mid: String) async throws -> LocationKey {
        // Gmail folders are labels: \Deleted + expunge there would remove a label, or worse. Never.
        guard account.provider != .gmail else { throw MailWriteError.notOnGmail }
        guard MailIDs.usable(mid) else { throw MailWriteError.noMessageID }
        let uid = try Self.uid(src)
        let atomic = s.capabilities.contains("MOVE")
        guard atomic || s.capabilities.contains("UIDPLUS") else { throw MailWriteError.noUIDPLUS }
        guard let here = try await s.look(src.folder, uid), s.validity == src.uidvalidity, here.mid == mid else {
            throw MailWriteError.notWhereItWas
        }
        let spellings = Self.spellings(here.rawMid, mid)
        // The destination must exist (nothing creates it). Its UIDNEXT bounds where a copy can appear.
        try await s.examineOrMissing(dst)
        let dstValidity = s.validity
        let next = s.selectedUIDNext
        let before: Set<UInt32> = next == nil ? try await s.findAny(dst, spellings) : []
        try await s.select(src.folder, expecting: src.uidvalidity)
        s.mutating = true
        let reply = try await s.command(atomic ? try WriteGuard.move(uid, to: dst) : try WriteGuard.copy(uid, to: dst))
        guard reply.ok else {
            s.mutating = false
            throw atomic ? MailWriteError.moveRefused : MailWriteError.copyRefused
        }
        var copy: UInt32?
        if let c = reply.copyUID, dstValidity == nil || c.validity == dstValidity { copy = c.map[uid] }
        if copy == nil, let next { copy = try await s.newArrival(dst, mid: mid, from: next) }
        // Without UIDNEXT, search (the header's own spelling first), again while the server's index catches up.
        if copy == nil, next == nil {
            copy = try await s.findNew(dst, spellings, before: before, pauses: Self.searchRetries, pause: pause)
        }
        guard let copy else { throw atomic ? MailWriteError.movedNotVerified : MailWriteError.copyNotFound }
        guard let there = try await s.look(dst, copy), there.mid == mid else {
            throw atomic ? MailWriteError.movedNotVerified : MailWriteError.copyNotVerified
        }
        let key = LocationKey(account: account.id, folder: dst, uidvalidity: s.validity ?? dstValidity ?? 0, uid: Int64(copy))
        if !atomic {
            log(account.id, dst, key.uid, "copy<-" + src.folder, nil, ok: "verified")
            // Remove the one original, on a SELECT that still shows the same UIDVALIDITY. The last command clears
            // the mark again in case the expunge was refused.
            try await s.select(src.folder, expecting: src.uidvalidity)
            if try await s.command(try WriteGuard.store(uid, "Deleted", on: true)).ok {
                _ = try await s.command(WriteGuard.expunge(uid))
                _ = try await s.command(try WriteGuard.store(uid, "Deleted", on: false))
            }
        }
        s.mutating = false
        guard try await s.look(src.folder, uid) == nil else { throw MailWriteError.originalNotRemoved }
        return key
    }

    /// The header's own spelling first (iCloud matches it case-sensitively), then the stored lower-case form.
    static func spellings(_ raw: String, _ stored: String) -> [String] {
        MailIDs.usable(raw) && raw != stored ? [raw, stored] : [stored]
    }

    // MARK: - Gmail

    private func gmailArchive(_ loc: StoreInboxLocation, mid: String, account: MailAccount) async throws -> UndoToken {
        guard MailIDs.usable(mid) else {
            log(account.id, loc.location.folder, loc.location.uid, "-InboxLabel", MailWriteError.noMessageID)
            throw MailWriteError.noMessageID
        }
        if loc.role == .all {
            let labels = try await inboxLabel(on: false, all: loc.location, mid: mid, account: account, findInbox: nil)
            try store.setLabels(labels.labels.sorted(), at: loc.location, now: now)
            return .inboxLabel(msgID: loc.msgID, all: loc.location, inbox: nil)
        }
        guard let allFolder = mailbox(.all, of: account) else { throw MailWriteError.noArchiveMailbox }
        // Find the message in All Mail, where it stays when the label goes.
        let all: LocationKey
        do {
            let uid = try Self.uid(loc.location)
            all = try await withSession(account) { s in
                guard s.capabilities.contains("X-GM-EXT-1") else { throw MailWriteError.noGmailExtensions }
                guard let here = try await s.look(loc.location.folder, uid), s.validity == loc.location.uidvalidity, here.mid == mid else {
                    throw MailWriteError.notWhereItWas
                }
                let found = try await s.findAny(allFolder, Self.spellings(here.rawMid, mid))
                guard found.count == 1, let one = found.first else { throw MailWriteError.notExactlyOneInAllMail }
                return LocationKey(account: account.id, folder: allFolder, uidvalidity: s.validity ?? 0, uid: Int64(one))
            }
        } catch {
            log(account.id, loc.location.folder, loc.location.uid, "-InboxLabel", error)
            throw Self.normalise(error)
        }
        _ = try await inboxLabel(on: false, all: all, mid: mid, account: account, findInbox: nil)
        try store.markGone(account: account.id, folder: loc.location.folder, uidvalidity: loc.location.uidvalidity,
                           uids: [loc.location.uid], now: now)
        return .inboxLabel(msgID: loc.msgID, all: all, inbox: loc.location)
    }

    private func gmailArchiveUsingSession(_ s: inout WriteSession, loc: StoreInboxLocation, mid: String,
                                          account: MailAccount) async throws -> UndoToken {
        if loc.role == .all {
            let labels: LabelResult
            do {
                labels = try await inboxLabelInSession(&s, on: false, all: loc.location, mid: mid, findInbox: nil)
                log(account.id, loc.location.folder, loc.location.uid, "-InboxLabel", nil, statsAction: .archived)
            } catch {
                let err = s.mutating && !(error is MailWriteError) && !(error is WriteGuard.Refusal)
                    ? MailWriteError.uncertain : Self.normalise(error)
                log(account.id, loc.location.folder, loc.location.uid, "-InboxLabel", err)
                throw err
            }
            try store.setLabels(labels.labels.sorted(), at: loc.location, now: now)
            return .inboxLabel(msgID: loc.msgID, all: loc.location, inbox: nil)
        }
        guard let allFolder = mailbox(.all, of: account) else { throw MailWriteError.noArchiveMailbox }
        let all: LocationKey
        do {
            let uid = try Self.uid(loc.location)
            guard s.capabilities.contains("X-GM-EXT-1") else { throw MailWriteError.noGmailExtensions }
            guard let here = try await s.look(loc.location.folder, uid), s.validity == loc.location.uidvalidity, here.mid == mid else {
                throw MailWriteError.notWhereItWas
            }
            let found = try await s.findAny(allFolder, Self.spellings(here.rawMid, mid))
            guard found.count == 1, let one = found.first else { throw MailWriteError.notExactlyOneInAllMail }
            all = LocationKey(account: account.id, folder: allFolder, uidvalidity: s.validity ?? 0, uid: Int64(one))
        } catch {
            let err = Self.normalise(error)
            log(account.id, loc.location.folder, loc.location.uid, "-InboxLabel", err)
            throw err
        }
        do {
            _ = try await inboxLabelInSession(&s, on: false, all: all, mid: mid, findInbox: nil)
            log(account.id, all.folder, all.uid, "-InboxLabel", nil, statsAction: .archived)
        } catch {
            let err = s.mutating && !(error is MailWriteError) && !(error is WriteGuard.Refusal)
                ? MailWriteError.uncertain : Self.normalise(error)
            log(account.id, all.folder, all.uid, "-InboxLabel", err)
            throw err
        }
        try store.markGone(account: account.id, folder: loc.location.folder, uidvalidity: loc.location.uidvalidity,
                           uids: [loc.location.uid], now: now)
        return .inboxLabel(msgID: loc.msgID, all: all, inbox: loc.location)
    }

    struct LabelResult { var labels: Set<String>; var inboxUID: UInt32?; var inboxValidity: Int64? }

    /// Add or remove the Inbox label on one All Mail UID and read the labels back. Port of imapw.py `gmail_inbox`.
    private func inboxLabel(on: Bool, all: LocationKey, mid: String, account: MailAccount, findInbox: String?) async throws -> LabelResult {
        let action = (on ? "+" : "-") + "InboxLabel"
        do {
            let result = try await withSession(account) { s in
                try await inboxLabelInSession(&s, on: on, all: all, mid: mid, findInbox: findInbox)
            }
            log(account.id, all.folder, all.uid, action, nil, statsAction: on ? nil : .archived)
            return result
        } catch {
            log(account.id, all.folder, all.uid, action, error)
            throw Self.normalise(error)
        }
    }

    private func inboxLabelInSession(_ s: inout WriteSession, on: Bool, all: LocationKey, mid: String,
                                     findInbox: String?) async throws -> LabelResult {
        let uid = try Self.uid(all)
        guard s.capabilities.contains("X-GM-EXT-1") else { throw MailWriteError.noGmailExtensions }
        try await s.select(all.folder, expecting: all.uidvalidity)
        s.mutating = true
        guard try await s.command(WriteGuard.inboxLabel(uid, on: on)).ok else {
            s.mutating = false
            throw MailWriteError.serverRefused
        }
        s.mutating = false
        guard let after = try await s.look(all.folder, uid, labels: true), after.mid == mid, let labels = after.labels,
              labels.contains("\\Inbox") == on else { throw MailWriteError.readBackFailed }
        var out = LabelResult(labels: labels)
        if let findInbox {
            let found = try await s.findAny(findInbox, Self.spellings(after.rawMid, mid))
            out.inboxUID = found.max()
            out.inboxValidity = s.validity
        }
        return out
    }

    // MARK: - Stray copies (the archive failures of 1–2 December 2026)

    /// Read-only: for each archive that failed with "the copy could not be found", whether the original is still where
    /// it was and how many copies of it sit in the destination. Counts and UIDs only; nothing is changed.
    public func strayCopies(accountID: String) async throws -> StrayCopyReport {
        try await exclusive {
            let account = try account(accountID)
            return try await withSession(account) { s in try await self.findStrays(&s, account: account) }
        }
    }

    /// Explicit, from a click only: removes the stray copies `strayCopies` reports, one UID at a time, each read back
    /// first (same Message-ID) and only while the original is verified in place. The originals are never touched.
    /// Returns how many copies were removed.
    @discardableResult
    public func removeStrayCopies(accountID: String) async throws -> Int {
        try await exclusive {
            let account = try account(accountID)
            guard account.provider != .gmail else { throw MailWriteError.notOnGmail }
            return try await withSession(account) { s in
                guard s.capabilities.contains("UIDPLUS") else { throw MailWriteError.noUIDPLUS }
                let report = try await self.findStrays(&s, account: account)
                var removed = 0
                for item in report.items where item.originalPresent {
                    for copy in item.copies {
                        // The original is still there, the copy is the same message, and the mailbox has not changed.
                        guard let o = try await s.look(item.folder, item.uid), s.validity == item.validity, o.mid == item.mid,
                              let c = try await s.look(item.destination, copy), c.mid == item.mid else { continue }
                        try await s.select(item.destination, expecting: s.validity ?? -1)
                        s.mutating = true
                        if try await s.command(try WriteGuard.store(copy, "Deleted", on: true)).ok {
                            _ = try await s.command(WriteGuard.expunge(copy))
                            _ = try await s.command(try WriteGuard.store(copy, "Deleted", on: false))
                        }
                        s.mutating = false
                        let gone = try await s.look(item.destination, copy) == nil
                        self.log(account.id, item.destination, Int64(copy), "tidy-copy", gone ? nil : MailWriteError.originalNotRemoved,
                                 ok: "removed")
                        if gone { removed += 1 }
                    }
                }
                return removed
            }
        }
    }

    private func findStrays(_ s: inout WriteSession, account: MailAccount) async throws -> StrayCopyReport {
        let notFound = "failed: " + MailWriteError.copyNotFound.description.prefix(80)
        var seen: Set<String> = []
        var report = StrayCopyReport(account: account.id)
        for row in try store.writeLog() where row.account == account.id && row.action.hasPrefix("move->") && row.result == notFound {
            guard let uid64 = row.uid, let uid = UInt32(exactly: uid64) else { continue }
            let dst = String(row.action.dropFirst("move->".count))
            guard seen.insert("\(row.folder)\u{1}\(uid)\u{1}\(dst)").inserted else { continue }
            var item = StrayCopyReport.Item(folder: row.folder, uid: uid, destination: dst)
            if let o = try await s.look(row.folder, uid), MailIDs.usable(o.mid) {
                item.originalPresent = true
                item.validity = s.validity
                item.mid = o.mid
                for copy in try await s.findAny(dst, Self.spellings(o.rawMid, o.mid)).sorted() {
                    if let c = try await s.look(dst, copy), c.mid == o.mid { item.copies.append(copy) }
                }
            }
            report.items.append(item)
        }
        return report
    }

    // MARK: - Plumbing

    /// The mailbox for a role: the one the owner picked in Settings, else the server's RFC 6154 special-use mailbox
    /// (localised names work), else the configured default name.
    func mailbox(_ role: FolderRole, of account: MailAccount) -> String? {
        let configured = account.folder(role)?.name
        let standard = MailAccount.defaultFolders(account.provider).first { $0.role == role }?.name
        if let configured, configured != standard { return configured }
        return SpecialUse.load(account: account.id, from: store)[role] ?? configured
    }

    private func exclusive<T: Sendable>(_ lane: Lane = .owner, _ body: () async throws -> T) async throws -> T {
        switch lane {
        case .background:
            // Background work yields: never queued, never ahead of the owner.
            guard !busy, ownerWaiters.isEmpty else { throw MailWriteError.busy }
            busy = true
        case .owner:
            if busy { try await waitForTurn() } else { busy = true }
        }
        defer { release() }
        return try await body()
    }

    /// Queues an owner's change; returns holding the writer (handed over by `release`), or throws `.busy` after
    /// `ownerWait` with nothing done.
    private func waitForTurn() async throws {
        nextWaiter += 1
        let id = nextWaiter
        let wait = ownerWait
        let timer = Task { [weak self] in
            try? await Task.sleep(for: wait)
            await self?.giveUp(id)
        }
        defer { timer.cancel() }
        try await withCheckedThrowingContinuation { (go: CheckedContinuation<Void, any Error>) in
            ownerWaiters.append((id, go))
        }
    }

    private func giveUp(_ id: UInt64) {
        guard let i = ownerWaiters.firstIndex(where: { $0.id == id }) else { return }
        ownerWaiters.remove(at: i).go.resume(throwing: MailWriteError.busy)
    }

    /// The running change ended: the next owner's change takes the writer at once (busy stays set), else it is free.
    private func release() {
        if !ownerWaiters.isEmpty {
            ownerWaiters.removeFirst().go.resume()
            return
        }
        busy = false
        let waiters = idleWaiters
        idleWaiters = []
        for w in waiters { w.resume() }
    }

    private func where_(_ msgID: Int64) throws -> (StoreInboxLocation, String, MailAccount) {
        guard let loc = try store.inboxLocations()[msgID] else { throw MailWriteError.notInInbox }
        guard let mid = try store.message(id: msgID)?.mid else { throw MailWriteError.unknownMessage }
        return (loc, mid, try account(loc.location.account))
    }

    private func account(_ id: String) throws -> MailAccount {
        guard let a = try MailAccounts.load(from: store).first(where: { $0.id == id }) else { throw MailWriteError.unknownAccount }
        return a
    }

    private func remember(_ token: UndoToken) throws -> UndoToken {
        let json = String(decoding: try JSONEncoder().encode(token), as: UTF8.self)
        try store.setUndoToken(json, now: now)
        return token
    }

    private static func uid(_ loc: LocationKey) throws -> UInt32 {
        guard let uid = UInt32(exactly: loc.uid) else { throw MailWriteError.notWhereItWas }
        return uid
    }

    private func openAuthenticatedSession(_ account: MailAccount, drafts: String? = nil, sent: String? = nil) async throws -> WriteSession {
        guard let login = try await credentials.login(for: account), !login.isEmpty else { throw MailWriteError.missingPassword }
        let allowed = Set([drafts, mailbox(.drafts, of: account), account.folder(.drafts)?.name].compactMap { $0 })
        let sentAllowed = Set([sent].compactMap { $0 })
        do {
            return try await open(account, login: login, drafts: allowed, sent: sentAllowed)
        } catch is WriteSession.LoginRefused {
            // An OAuth token the server refused: refresh once and try again.
            guard let fresh = try? await credentials.refreshedLogin(for: account, rejecting: login) else { throw MailWriteError.loginRefused }
            do { return try await open(account, login: fresh, drafts: allowed, sent: sentAllowed) } catch is WriteSession.LoginRefused {
                throw MailWriteError.loginRefused
            }
        }
    }

    private func withSession<T: Sendable>(_ account: MailAccount, drafts: String? = nil, sent: String? = nil,
                                          _ body: (inout WriteSession) async throws -> T) async throws -> T {
        var session = try await openAuthenticatedSession(account, drafts: drafts, sent: sent)
        do {
            let out = try await body(&session)
            await session.close()
            return out
        } catch {
            await session.close()
            // A change was on the wire when the connection failed: its outcome is unknown. Say so; never retry blind.
            if session.mutating, !(error is MailWriteError), !(error is WriteGuard.Refusal) { throw MailWriteError.uncertain }
            throw error
        }
    }

    private func open(_ account: MailAccount, login: MailLogin, drafts: Set<String>, sent: Set<String> = []) async throws -> WriteSession {
        do {
            return try await WriteSession.open(try await connect(account), username: account.username, login: login, drafts: drafts,
                                               sent: sent)
        } catch let e as WriteSession.LoginRefused {
            throw e
        } catch let e as MailWriteError {
            throw e
        } catch {
            throw MailWriteError.connection
        }
    }

    /// One content-free row: never a subject, sender, address or text.
    private func log(_ account: String, _ folder: String, _ uid: Int64?, _ action: String, _ error: (any Error)?, ok: String = "ok",
                     statsAction: StatsMailAction? = nil) {
        let result = error.map { "failed: " + String(Self.normalise($0).description.prefix(80)) } ?? ok
        try? store.appendWriteLog(WriteLogEntry(ts: now, account: account, folder: folder, uid: uid, action: action, result: result),
                                  statsAction: statsAction)
    }

    static func normalise(_ error: any Error) -> MailWriteError {
        switch error {
        case let e as MailWriteError: e
        case is WriteGuard.Refusal, is ReadGuard.Refusal: .refused
        case is WriteSession.LoginRefused: .loginRefused
        default: .connection
        }
    }
}

/// What the stray-copy check found. Counts, mailbox names and UIDs only: never a subject, sender or Message-ID text
/// in anything shown or logged (`mid` stays in memory to verify removals).
public struct StrayCopyReport: Sendable, Hashable {
    public struct Item: Sendable, Hashable {
        public var folder: String
        public var uid: UInt32
        public var destination: String
        public var originalPresent = false
        public var copies: [UInt32] = []
        var validity: Int64?
        var mid = ""
    }

    public var account: String
    public var items: [Item] = []
    /// Messages whose failed archive left copies while the original is still in place.
    public var affected: Int { items.filter { $0.originalPresent && !$0.copies.isEmpty }.count }
    public var copies: Int { items.filter(\.originalPresent).map(\.copies.count).reduce(0, +) }
    public var summary: String {
        copies == 0 ? "No stray copies: every failed archive left nothing behind."
            : "\(copies) stray \(copies == 1 ? "copy" : "copies") of \(affected) \(affected == 1 ? "message" : "messages") "
            + "still in the inbox. Removing them leaves each original where it is."
    }
}

// MARK: - Verifying reads on the write session

extension WriteSession {
    /// The UIDVALIDITY of the last SELECT or EXAMINE.
    var validity: Int64? { selectedValidity }

    mutating func examineOrMissing(_ folder: String) async throws {
        let r = try await command(try WriteGuard.examine(folder))
        guard r.ok else { throw MailWriteError.mailboxMissing }
        selectedValidity = r.uidvalidity
        selectedUIDNext = r.uidnext
    }

    mutating func select(_ folder: String) async throws {
        let r = try await command(try WriteGuard.select(folder))
        guard r.ok else { throw MailWriteError.mailboxMissing }
        selectedValidity = r.uidvalidity
        selectedUIDNext = r.uidnext
    }

    /// SELECT for a change: the UIDVALIDITY on this very SELECT must be the one the UID was read under.
    mutating func select(_ folder: String, expecting validity: Int64) async throws {
        try await select(folder)
        guard selectedValidity == validity else { throw MailWriteError.notWhereItWas }
    }

    /// One message's flags (and Gmail labels) and Message-ID, or nil when the UID is not there.
    mutating func look(_ folder: String, _ uid: UInt32, labels: Bool = false) async throws -> Reply.Looked? {
        try await examineOrMissing(folder)
        let r = try await command(WriteGuard.look(uid, labels: labels))
        guard r.ok else { throw MailWriteError.serverRefused }
        return r.fetched.first { $0.uid == uid }
    }

    /// UIDs in a mailbox whose Message-ID matches. Fails when the mailbox does not exist.
    mutating func find(_ folder: String, _ mid: String) async throws -> (Int64, Set<UInt32>) {
        try await examineOrMissing(folder)
        let r = try await command(try WriteGuard.searchMessageID(mid))
        guard r.ok else { throw MailWriteError.serverRefused }
        return (selectedValidity ?? 0, r.searchUIDs)
    }

    /// UIDs matching any of the spellings (the header's own first).
    mutating func findAny(_ folder: String, _ spellings: [String]) async throws -> Set<UInt32> {
        var out = Set<UInt32>()
        for m in spellings { out.formUnion(try await find(folder, m).1) }
        return out
    }

    /// The message that arrived at or after `next` (the destination's UIDNEXT before the change) with this
    /// Message-ID. Needs no search index, so it is right even while the server's index lags.
    mutating func newArrival(_ folder: String, mid: String, from next: UInt32) async throws -> UInt32? {
        try await examineOrMissing(folder)
        let r = try await command(WriteGuard.lookFrom(next))
        guard r.ok else { return nil }
        let hits = r.fetched.filter { $0.uid >= next && $0.mid == mid }
        return hits.count == 1 ? hits[0].uid : nil
    }

    /// A new UID with this Message-ID, searching again after each pause while the index catches up.
    mutating func findNew(_ folder: String, _ spellings: [String], before: Set<UInt32>, pauses: [Double],
                          pause: @Sendable (Double) async -> Void) async throws -> UInt32? {
        for delay in [0] + pauses {
            if delay > 0 { await pause(delay) }
            let fresh = try await findAny(folder, spellings).subtracting(before)
            if fresh.count == 1 { return fresh.first }
            if fresh.count > 1 { return nil }
        }
        return nil
    }
}

// MARK: - Agent mail: the Counterphase folder (7 December 2026)

/// What filing one agent mail did.
public enum AgentFiling: String, Sendable, Equatable {
    /// In the Counterphase folder (Gmail: labelled Counterphase, out of the inbox).
    case filed
    /// The folder could not be made: archived instead (inbox mail only).
    case archived
    /// Nothing to do here (already filed, or a Sent copy with nowhere better to go).
    case skipped
}

extension MailboxWriter {
    /// Files one copy of an agent-exchange mail (an agent's update or reply, or the owner's own message to an agent) into
    /// the account's Counterphase folder, made once if missing; on Gmail it gets the Counterphase label and loses the
    /// Inbox label. When the folder cannot be made, inbox mail is archived instead and a Sent copy is left where it is.
    /// Every step is read back, as Archive's. No undo token: the owner's own Undo is never replaced.
    public func fileAgentMail(msgID: Int64, at loc: LocationKey) async throws -> AgentFiling {
        try await exclusive(.background) {
            let account = try account(loc.account)
            guard let here = try store.location(msgID: msgID, account: loc.account, folder: loc.folder), here.key == loc else {
                throw MailWriteError.notWhereItWas
            }
            guard let mid = try store.message(id: msgID)?.mid, MailIDs.usable(mid) else { throw MailWriteError.noMessageID }
            if account.provider == .gmail { return try await gmailFileAgent(msgID: msgID, loc: loc, role: here.role, mid: mid, account: account) }
            guard loc.folder != AgentMailbox.name, [.inbox, .sent].contains(here.role) else { return .skipped }
            let ready = await ensureAgentMailbox(account)
            let dst: String
            let role: FolderRole
            if ready {
                dst = AgentMailbox.name; role = .archive
            } else {
                guard here.role == .inbox, let archive = mailbox(.archive, of: account) else { return .skipped }
                dst = archive; role = .archive
            }
            let new: LocationKey
            do {
                new = try await move(account: account, from: loc, to: dst, mid: mid)
            } catch MailWriteError.movedNotVerified {
                _ = try? store.markGone(account: account.id, folder: loc.folder, uidvalidity: loc.uidvalidity, uids: [loc.uid], now: now)
                throw MailWriteError.movedNotVerified
            }
            try store.relocate(msgID: msgID, from: loc, to: new, role: role, now: now)
            return ready ? .filed : .archived
        }
    }

    /// Deletes one agent mail kept in the Counterphase folder: the same verified move as Delete, to the account's
    /// Trash. Only from that folder, never on Gmail (its Trash is a label). No undo token.
    public func deleteAgentMail(msgID: Int64, at loc: LocationKey) async throws {
        try await exclusive(.background) {
            let account = try account(loc.account)
            guard loc.folder == AgentMailbox.name,
                  let here = try store.location(msgID: msgID, account: loc.account, folder: loc.folder), here.key == loc else {
                throw MailWriteError.notWhereItWas
            }
            guard account.provider != .gmail else { throw MailWriteError.trashOnGmail }
            guard let mid = try store.message(id: msgID)?.mid, MailIDs.usable(mid) else { throw MailWriteError.noMessageID }
            guard let dst = mailbox(.trash, of: account) else { throw MailWriteError.noTrashMailbox }
            let new: LocationKey
            do {
                new = try await move(account: account, from: loc, to: dst, mid: mid, statsAction: .deleted)
            } catch MailWriteError.movedNotVerified {
                _ = try? store.markGone(account: account.id, folder: loc.folder, uidvalidity: loc.uidvalidity, uids: [loc.uid], now: now)
                throw MailWriteError.movedNotVerified
            }
            try store.relocate(msgID: msgID, from: loc, to: new, role: .trash, now: now)
        }
    }

    /// The Counterphase mailbox exists, made now if it was missing (CREATE of that one name, read back by EXAMINE).
    private func ensureAgentMailbox(_ account: MailAccount) async -> Bool {
        do {
            let created = try await withSession(account) { s -> Bool? in
                if (try? await s.examineOrMissing(AgentMailbox.name)) != nil { return false }
                s.mutating = true
                let r = try await s.command(WriteGuard.createAgentMailbox)
                s.mutating = false
                guard r.ok, (try? await s.examineOrMissing(AgentMailbox.name)) != nil else { return nil }
                return true
            }
            guard let created else {
                log(account.id, AgentMailbox.name, nil, "create", MailWriteError.mailboxMissing)
                return false
            }
            if created { log(account.id, AgentMailbox.name, nil, "create", nil) }
            return true
        } catch {
            log(account.id, AgentMailbox.name, nil, "create", error)
            return false
        }
    }

    /// Gmail: the message in All Mail gets the Counterphase label (the label made first if missing) and loses the Inbox
    /// label; both read back. Without the label it is only archived (Inbox label removed); a Sent copy is then left.
    private func gmailFileAgent(msgID: Int64, loc: LocationKey, role: FolderRole, mid: String, account: MailAccount) async throws -> AgentFiling {
        guard let allFolder = mailbox(.all, of: account) else { throw MailWriteError.noArchiveMailbox }
        let action = "+" + AgentMailbox.name + "Label"
        struct Done: Sendable { var all: LocationKey; var labels: Set<String>; var labelled: Bool; var changed: Bool }
        let done: Done
        do {
            let uid = try Self.uid(loc)
            done = try await withSession(account) { s -> Done in
                guard s.capabilities.contains("X-GM-EXT-1") else { throw MailWriteError.noGmailExtensions }
                guard let here = try await s.look(loc.folder, uid), s.validity == loc.uidvalidity, here.mid == mid else {
                    throw MailWriteError.notWhereItWas
                }
                let allUID: UInt32, allValidity: Int64
                if loc.folder == allFolder {
                    allUID = uid; allValidity = loc.uidvalidity
                } else {
                    let found = try await s.findAny(allFolder, Self.spellings(here.rawMid, mid))
                    guard found.count == 1, let one = found.first else { throw MailWriteError.notExactlyOneInAllMail }
                    allUID = one; allValidity = s.validity ?? 0
                }
                guard let before = try await s.look(allFolder, allUID, labels: true), before.mid == mid else { throw MailWriteError.notWhereItWas }
                let labels = before.labels ?? []
                let inInbox = labels.contains("\\Inbox")
                var labelled = labels.contains(AgentMailbox.name) || labels.contains("\"\(AgentMailbox.name)\"")
                if !labelled {
                    // The label is a mailbox on Gmail: make it once if missing.
                    if (try? await s.examineOrMissing(AgentMailbox.name)) == nil {
                        s.mutating = true
                        let r = try await s.command(WriteGuard.createAgentMailbox)
                        s.mutating = false
                        if r.ok { self.log(account.id, AgentMailbox.name, nil, "create", nil) }
                    }
                    labelled = (try? await s.examineOrMissing(AgentMailbox.name)) != nil
                }
                let key = LocationKey(account: account.id, folder: allFolder, uidvalidity: allValidity, uid: Int64(allUID))
                let addLabel = labelled && !(labels.contains(AgentMailbox.name) || labels.contains("\"\(AgentMailbox.name)\""))
                guard addLabel || inInbox else { return Done(all: key, labels: labels, labelled: labelled, changed: false) }
                try await s.select(allFolder, expecting: allValidity)
                s.mutating = true
                if addLabel { guard try await s.command(WriteGuard.agentLabel(allUID)).ok else { throw MailWriteError.serverRefused } }
                if inInbox { guard try await s.command(WriteGuard.inboxLabel(allUID, on: false)).ok else { throw MailWriteError.serverRefused } }
                s.mutating = false
                guard let after = try await s.look(allFolder, allUID, labels: true), after.mid == mid, let now = after.labels,
                      !now.contains("\\Inbox"), !labelled || now.contains(AgentMailbox.name) || now.contains("\"\(AgentMailbox.name)\"") else {
                    throw MailWriteError.readBackFailed
                }
                return Done(all: key, labels: now, labelled: labelled, changed: true)
            }
        } catch {
            log(account.id, loc.folder, loc.uid, action, error)
            throw Self.normalise(error)
        }
        guard done.changed else { return done.labelled ? .skipped : .skipped }
        log(account.id, done.all.folder, done.all.uid, done.labelled ? action : "-InboxLabel", nil)
        try store.setLabels(done.labels.sorted(), at: done.all, now: now)
        if role == .inbox, loc.folder != done.all.folder {
            try store.markGone(account: account.id, folder: loc.folder, uidvalidity: loc.uidvalidity, uids: [loc.uid], now: now)
        }
        return done.labelled ? .filed : .archived
    }
}
