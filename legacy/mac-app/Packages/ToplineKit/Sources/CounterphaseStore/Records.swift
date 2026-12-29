// Value types the store reads and writes. Field names follow the prototype's `messages`, `locations` and `bodies`.

import CounterphaseCore
import Foundation

/// The header fields kept for every message, whichever folder it was seen in.
public struct MessageHeader: Sendable, Hashable, Codable {
    /// Message-ID, lower case without angle brackets, or `nomid:<hash>` when the message has none.
    public var mid: String
    public var account: String
    /// INTERNALDATE when known, else the Date header, else the time it was first seen.
    public var ts: Timestamp
    public var hdrTs: Timestamp?
    public var fromName: String
    public var fromAddr: String
    public var toAddrs: String
    public var ccAddrs: String
    public var replyTo: String
    public var subject: String
    public var inReplyTo: String
    public var refs: String
    public var listUnsub: Bool
    public var listID: String
    public var precedence: String
    public var autoSubmitted: String
    public var esp: Bool
    public var returnPath: String
    public var size: Int?
    public var snippet: String
    public var replyLine: String?
    /// A one-click List-Unsubscribe-Post header, and the host + URL of the List-Unsubscribe link.
    public var listUnsubPost: Bool
    public var listUnsubHost: String
    public var listUnsubURL: String
    /// `X-Counterphase-Agent` (lower case): the agent that sent it, as its stamp says. Stored only from the account's
    /// own Sent copy (`CounterphaseStore.record`); counts only there (`MailAttribution`).
    public var agentStamp = ""
    /// The topmost Delivered-To address (the provider's own, where it prepends one).
    public var deliveredTo = ""
    /// The topmost X-Original-To address.
    public var originalTo = ""
    /// Header facts of an automatic reply (`AutoReplyFlags`): X-Auto-Response-Suppress, a null Return-Path, a report.
    public var autoFlags = 0

    public init(mid: String, account: String, ts: Timestamp, hdrTs: Timestamp? = nil, fromName: String = "", fromAddr: String = "",
                toAddrs: String = "", ccAddrs: String = "", replyTo: String = "", subject: String = "", inReplyTo: String = "",
                refs: String = "", listUnsub: Bool = false, listID: String = "", precedence: String = "", autoSubmitted: String = "",
                esp: Bool = false, returnPath: String = "", size: Int? = nil, snippet: String = "", listUnsubPost: Bool = false,
                listUnsubHost: String = "", listUnsubURL: String = "", replyLine: String? = nil) {
        self.listUnsubPost = listUnsubPost; self.listUnsubHost = listUnsubHost; self.listUnsubURL = listUnsubURL
        self.mid = mid; self.account = account; self.ts = ts; self.hdrTs = hdrTs; self.fromName = fromName; self.fromAddr = fromAddr
        self.toAddrs = toAddrs; self.ccAddrs = ccAddrs; self.replyTo = replyTo; self.subject = subject; self.inReplyTo = inReplyTo
        self.refs = refs; self.listUnsub = listUnsub; self.listID = listID; self.precedence = precedence
        self.autoSubmitted = autoSubmitted; self.esp = esp; self.returnPath = returnPath; self.size = size; self.snippet = snippet; self.replyLine = replyLine
    }
}

/// Where one copy of a message sits: account, folder, UIDVALIDITY and UID.
public struct LocationKey: Sendable, Hashable, Codable {
    public var account: String
    public var folder: String
    public var uidvalidity: Int64
    public var uid: Int64
    public init(account: String, folder: String, uidvalidity: Int64, uid: Int64) {
        self.account = account; self.folder = folder; self.uidvalidity = uidvalidity; self.uid = uid
    }
}

/// Folder roles, named as the prototype's (`ingest.DEFAULT_SOURCES`). `later` is the prototype's "Trash/To Read".
/// `drafts` and `trash` serve the guarded writes and are not read by the sync.
///
/// 3 December 2026: two kinds of folder besides the inbox. "Done" folders (archive, sent, drafts, junk, trash) are
/// context only and never show in the feed. "Filed" folders (`filed`, a folder the owner or a mail rule files into,
/// and the prototype's newsletters, important, starred and later) show in the feed when the account's folder choice
/// says so (`feed_folder`). Gmail's `all` stands for the inbox through its labels.
public enum FolderRole: String, Sendable, Codable, CaseIterable {
    case inbox, archive, drafts, sent, junk, trash, all
    case important, newsletters, starred, later
    /// A user folder: Receipts, Family, whatever a rule files into.
    case filed

    /// Roles the read sync pulls by default: every role the prototype reads, not Drafts or Trash.
    public var syncedByDefault: Bool { self != .drafts && self != .trash }

    /// Mail here is dealt with: context for the pipeline, never in the feed.
    public var isDone: Bool { [.archive, .sent, .drafts, .junk, .trash].contains(self) }

    /// Mail here was filed by the owner or a rule and can show in the feed.
    public var isFiled: Bool { [.filed, .newsletters, .important, .starred, .later].contains(self) }

    /// The role `pipeline.load` sees for a copy here. Folders the prototype never reads count as archive, as its
    /// `roles.get(..., 'archive')`.
    public var pipelineRole: String { syncedByDefault ? rawValue : FolderRole.archive.rawValue }
}

/// One message as fetched from a folder, ready to record.
public struct FetchedMessage: Sendable, Hashable {
    public var header: MessageHeader
    public var location: LocationKey
    public var role: FolderRole
    public var flags: [String]
    public var labels: [String]
    public init(header: MessageHeader, location: LocationKey, role: FolderRole, flags: [String], labels: [String] = []) {
        self.header = header; self.location = location; self.role = role; self.flags = flags; self.labels = labels
    }
}

/// Where a message sits in an inbox right now.
public struct InboxLocation: Sendable, Hashable {
    public var msgID: Int64
    public var location: LocationKey
    public var role: FolderRole
    public var flags: [String]
    /// The filed folder (or Gmail label) the message shows from, nil when it is in the inbox itself.
    public var filedIn: String? = nil
    public var unread: Bool { !flags.contains("\\Seen") }
    public var pinned: Bool { flags.contains("\\Flagged") }
    public var replied: Bool { flags.contains("\\Answered") }
    /// Gmail: shown through a user label on All Mail, not a folder of its own.
    public var filedByLabel: Bool { filedIn != nil && role == .all }

    public init(msgID: Int64, location: LocationKey, role: FolderRole, flags: [String], filedIn: String? = nil) {
        self.msgID = msgID; self.location = location; self.role = role; self.flags = flags; self.filedIn = filedIn
    }
}

/// The full message, kept only while it is in the inbox.
public struct StoredBody: Sendable, Hashable {
    public var msgID: Int64
    /// The raw RFC 822 bytes, at most the sync cap.
    public var raw: Data
    /// Readable plain text (the plain part, or the HTML part reduced to text).
    public var text: String
    /// "plain", "html" or "" when no text part was found.
    public var kind: String
    public var rich: Bool
    public var attachments: [String]
    public var truncated: Bool
    public var fetched: Timestamp
    /// The account whose copy this was read from; nil for bodies stored before 5 December 2026.
    public var account: String?
    public init(msgID: Int64, raw: Data, text: String, kind: String, rich: Bool, attachments: [String] = [], truncated: Bool = false,
                fetched: Timestamp, account: String? = nil) {
        self.msgID = msgID; self.raw = raw; self.text = text; self.kind = kind; self.rich = rich; self.attachments = attachments
        self.truncated = truncated; self.fetched = fetched; self.account = account
    }
}

/// One row of the inbox as the UI lists it. Everything comes from the local store.
public struct InboxRow: Sendable, Hashable, Identifiable {
    public var id: Int64
    public var mid: String
    public var account: String
    public var folder: String
    public var fromName: String
    public var fromAddr: String
    public var subject: String
    public var ts: Timestamp
    public var snippet: String
    public var unread: Bool
    public var pinned: Bool
    public var replied: Bool
    public var hasBody: Bool
}

/// A revealed-preference or teaching event (`open`, `act_*`, `teach_*`, `refine`, `note`).
public struct FeedbackEvent: Sendable, Hashable {
    public var id: Int64
    public var ts: Timestamp
    public var kind: String
    public var msgID: Int64?
    public var sender: String?
    /// JSON object.
    public var payload: String
}

/// A content-free record of one folder sync and its read-only proof.
public struct SyncRun: Sendable, Hashable, Codable {
    public var ts: Timestamp
    public var account: String
    public var folder: String
    public var firstPull: Bool
    public var inWindow: Int
    public var newMessages: Int
    public var flagUpdates: Int
    public var gone: Int
    public var bodies: Int
    public var unreadBefore: Int
    public var unreadAfter: Int
    /// Messages that were unread before the sync and read after it. Anything above zero is a fault.
    public var unreadLost: Int
    public var fault: String?
    /// The kind of failure only, never server text or message data.
    public var error: String?
    /// The folder is configured but missing on the server: skipped, never created. Not a failure.
    public var skipped: Bool

    public init(ts: Timestamp, account: String, folder: String, firstPull: Bool = false, inWindow: Int = 0, newMessages: Int = 0,
                flagUpdates: Int = 0, gone: Int = 0, bodies: Int = 0, unreadBefore: Int = 0, unreadAfter: Int = 0, unreadLost: Int = 0,
                fault: String? = nil, error: String? = nil, skipped: Bool = false) {
        self.skipped = skipped
        self.ts = ts; self.account = account; self.folder = folder; self.firstPull = firstPull; self.inWindow = inWindow
        self.newMessages = newMessages; self.flagUpdates = flagUpdates; self.gone = gone; self.bodies = bodies
        self.unreadBefore = unreadBefore; self.unreadAfter = unreadAfter; self.unreadLost = unreadLost; self.fault = fault
        self.error = error
    }
}

/// Unambiguous name for modules that also import CounterphaseCore, which has its own InboxLocation.
public typealias StoreInboxLocation = InboxLocation

/// Everything a reply to one message is built from, all from the same account's copy (`CounterphaseStore.replySource`).
public struct ReplySource: Sendable, Hashable {
    public var header: MessageHeader
    /// The account the reply goes out from: the one whose copy supplied `header`.
    public var account: String
    /// That account's live shown copy (where \Answered goes); nil when it holds none.
    public var location: LocationKey?
    /// The text the reply quotes: the body read from that copy, else the header's snippet.
    public var quoteText: String
}
