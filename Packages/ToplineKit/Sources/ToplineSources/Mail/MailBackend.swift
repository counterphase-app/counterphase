import Foundation
import ToplineCore

public enum MailMailbox: String, Sendable {
    case inbox, archive, trash, snoozed
}

public enum MailFlag: Sendable {
    case seen, flagged
}

/// The backend supplies a stable fallback ID when a message has no RFC Message-ID.
public struct MailSummary: Sendable {
    public var backendID: String
    public var messageID: String?
    public var references: [String]
    public var inReplyTo: String?
    public var author: Person?
    public var recipients: [Person]
    public var subject: String
    /// The sender's Date header when the provider has one (IMAP), else the receipt time. Shown in the reader.
    public var timestamp: Date
    /// When the provider received the message: IMAP INTERNALDATE, Gmail internalDate, Graph
    /// receivedDateTime. Places it in Today or Earlier (P3-N); nil when the provider gave none.
    public var receivedAt: Date?
    public var listID: String?
    public var listUnsubscribe: String?
    public var body: String
    public var isHTML: Bool
    public var isSeen: Bool
    public var isFlagged: Bool
    public var hasAttachments: Bool

    public var externalID: String { messageID ?? backendID }

    public init(backendID: String, messageID: String? = nil, references: [String] = [], inReplyTo: String? = nil,
                author: Person? = nil, recipients: [Person] = [], subject: String, timestamp: Date,
                receivedAt: Date? = nil, listID: String? = nil, listUnsubscribe: String? = nil, body: String = "", isHTML: Bool = false,
                isSeen: Bool = false, isFlagged: Bool = false, hasAttachments: Bool = false) {
        self.backendID = backendID
        self.messageID = messageID
        self.references = references
        self.inReplyTo = inReplyTo
        self.author = author
        self.recipients = recipients
        self.subject = subject
        self.timestamp = timestamp
        self.receivedAt = receivedAt
        self.listID = listID
        self.listUnsubscribe = listUnsubscribe
        self.body = body
        self.isHTML = isHTML
        self.isSeen = isSeen
        self.isFlagged = isFlagged
        self.hasAttachments = hasAttachments
    }
}

public struct MailChangePage: Sendable {
    public var summaries: [MailSummary]
    public var removedExternalIDs: [String]
    public var cursor: Data
    public var hasMore: Bool

    public init(summaries: [MailSummary], removedExternalIDs: [String] = [], cursor: Data, hasMore: Bool = false) {
        self.summaries = summaries
        self.removedExternalIDs = removedExternalIDs
        self.cursor = cursor
        self.hasMore = hasMore
    }
}

public struct MailSubmission: Sendable {
    public let message: OutgoingMessage
    public let messageID: String
    public let inReplyTo: String?
    public let references: [String]

    public init(message: OutgoingMessage, inReplyTo: String?, references: [String]) {
        self.message = message
        messageID = "<\(message.idempotencyKey.uuidString.lowercased())@topline.local>"
        self.inReplyTo = inReplyTo
        self.references = references
    }
}

/// An account's mail operations, independent of transport. Cursors and message locators belong
/// to the backend. A change sweep delivers each external ID once, even when a mailbox has copies.
public protocol MailBackend: Sendable {
    func connect() async throws
    func listChanges(since cursor: Data?, limit: Int) async throws -> MailChangePage
    func fetchMessageSummaries(externalIDs: [String], in mailbox: MailMailbox) async throws -> [MailSummary]
    /// Fetch the rich body on demand without changing the message's read state.
    func fetchHTMLBody(externalID: String, in mailbox: MailMailbox) async throws -> String?
    func ensureMailbox(_ mailbox: MailMailbox) async throws
    func move(externalID: String, from: MailMailbox, to: MailMailbox) async throws -> ActionOutcome
    /// Delete undo: move a message from the service's trash back to the inbox. `.alreadyDone` when it
    /// is already in the inbox; throws when it is in neither (for example, the trash was emptied).
    func untrash(externalID: String) async throws -> ActionOutcome
    func setFlag(_ flag: MailFlag, enabled: Bool, externalID: String, in mailbox: MailMailbox) async throws -> ActionOutcome
    func sentContains(messageID: String) async throws -> Bool
    /// Atomically check Sent and submit. Calls with the same Message-ID must be safe to retry.
    func send(_ submission: MailSubmission) async throws -> ActionOutcome
}

public extension MailBackend {
    func fetchHTMLBody(externalID: String, in mailbox: MailMailbox) async throws -> String? { nil }
}
