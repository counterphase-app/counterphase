import Foundation

/// The shared verbs every item supports (PROJECT.md §3). Same keys on every surface.
public enum Verb: String, Codable, Sendable, CaseIterable {
    case done, later, pin, reply, remind, save, accept, decline, maybe, summarise, open
    /// Delete: moves the item to the service's trash (mail only). Key ⌫ (Delete).
    case trash
    /// Delegate (S1): hand the item to a local agent (Claude Code, Codex) with a brief. Key G, because
    /// D is Decline. Sources do not list it; the router offers it on every item.
    case delegate

    /// Default Mac shortcut, without modifiers. `nil` = no single-key shortcut.
    public var defaultKey: Character? {
        switch self {
        case .done: "e"
        case .later: "l"
        case .pin: "p"
        case .reply: "r"
        case .remind: "m"
        case .save: "s"
        case .accept: "a"
        case .decline: "d"
        // The Delete (backspace) key; macOS reports it as U+007F. Shown as ⌫.
        case .trash: "\u{7F}"
        case .delegate: "g"
        case .maybe, .summarise, .open: nil
        }
    }

    /// Where the verb's effect lands. Used by the action router (docs/contracts.md §Actions, docs/upstream-sync.md).
    public var route: Route {
        switch self {
        case .done, .later, .pin, .trash, .reply, .accept, .decline, .maybe: .upstreamFirst
        case .remind, .save, .delegate: .destination
        case .summarise: .engine
        case .open: .handOff
        }
    }

    public enum Route: Sendable {
        /// Upstream first (decision 25 Nov 2026): the source mirrors the change in the real service
        /// (archive, flag, RSVP, send), then the index updates. Only when the source reports
        /// `UpstreamSupport.localOnly` does the change stay in Topline, and the UI says so.
        case upstreamFirst
        /// A destination outside the source (Reminders, Obsidian) receives something.
        case destination
        /// The AI engine runs a template; no upstream side effect.
        case engine
        /// Open the deep link in the native app or browser.
        case handOff
    }
}

/// How far a source can mirror a verb in the real service. Drives honest UI ("only in Topline").
public enum UpstreamSupport: Sendable, Hashable {
    /// The real service reflects the change exactly.
    case full
    /// Mirrored approximately; `note` explains how (e.g. "Snoozed by moving to the Topline/Snoozed folder").
    case approximate(note: String)
    /// The service has no API for it; the change exists only in Topline. `reason` is shown to the user.
    case localOnly(reason: String)
}

/// A side effect a `Source` performs upstream. Built by the action router from a `Verb` plus user input.
public enum SourceAction: Sendable, Hashable {
    /// Archive mail, mark post read, complete a reminder. Sources that cannot act upstream treat it as a no-op.
    case markDone
    /// Delete: move to the service's trash (IMAP `\Trash`, Gmail `messages.trash`, Graph `deleteditems`).
    /// Sources without a trash do not offer `Verb.trash`.
    case trash
    /// Undo of `trash` (additive, P1-L): move the item from the service's trash back to the inbox
    /// (IMAP Trash→INBOX by Message-ID, Gmail `messages.untrash` plus `INBOX`, Graph `deleteditems`→`inbox`).
    /// Not a verb: only the router's Delete undo sends it. Sources without a trash throw `unsupported`.
    case untrash
    /// Mail: \Seen, Gmail UNREAD label, Graph isRead. Sent when the user opens an item (setting) or toggles it.
    case setRead(Bool)
    /// Pin mirrors to the service's flag/star where one exists.
    case setFlagged(Bool)
    /// Later. `nil` clears the snooze. Most services have no snooze API; see docs/upstream-sync.md.
    case snooze(until: Date?)
    case send(OutgoingMessage)
    case respond(EventInfo.Response, comment: String?)
}

/// A message to send. Idempotency is mandatory: a source must check its Sent store for `idempotencyKey`
/// before sending, and must never send the same key twice (PROJECT.md §6 "no duplicate sends").
public struct OutgoingMessage: Codable, Hashable, Sendable {
    public var idempotencyKey: UUID
    public var inReplyTo: ItemID?
    public var to: [Person]
    public var cc: [Person]
    public var subject: String
    public var body: String
    public init(idempotencyKey: UUID = UUID(), inReplyTo: ItemID?, to: [Person], cc: [Person] = [],
                subject: String, body: String) {
        self.idempotencyKey = idempotencyKey
        self.inReplyTo = inReplyTo
        self.to = to
        self.cc = cc
        self.subject = subject
        self.body = body
    }
}

public enum ActionOutcome: Sendable, Hashable {
    case completed
    /// Already done upstream (e.g. idempotency key found in Sent). Treated as success.
    case alreadyDone
    /// The source cannot do this upstream; caller should hand off via the deep link instead.
    case handOffRequired(URL?)
}
