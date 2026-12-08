import Foundation

// AI routing per purpose and privacy permissions (R1, docs/briefs/R1-ai-routing-privacy.md). Each
// purpose has its own provider; a cloud provider reads an item only when the user accepted the
// warning for that purpose and allowed the item's data class. Local providers are never blocked.

/// The job a model does. Each purpose has its own provider and its own permissions.
public enum AIPurpose: String, Codable, CaseIterable, Sendable, Hashable, CodingKeyRepresentable {
    /// Topline's own background work: triage, the briefing, suggestions, summaries and reply drafts.
    case organising
    /// The agent chat in the Suggestions pane.
    case chat
    /// Work handed to a model or agent (S0/S1). Only its routing and permissions exist so far.
    case delegation

    public var label: String {
        switch self {
        case .organising: "Organising"
        case .chat: "Chat"
        case .delegation: "Delegation"
        }
    }

    /// One line for Settings and the first-run setup.
    public var explanation: String {
        switch self {
        case .organising: "Triage, the briefing, suggestions, summaries and reply drafts."
        case .chat: "The chat in the Suggestions pane."
        case .delegation: "Work you hand to a model or agent."
        }
    }

    /// What a cloud provider receives for this purpose, in plain English.
    public var whatIsSent: String {
        switch self {
        case .organising:
            "Each new item's title, sender's name and text, cut to a bounded length, for triage, summaries and reply drafts. "
                + "The briefing gets titles and one-line gists."
        case .chat:
            "Only what Chat looks up for your question: titles, names and excerpts of up to 1,200 characters. "
                + "Email addresses and links are removed, and items appear under aliases such as i1."
        case .delegation:
            "The item you delegate and your instructions, and nothing else."
        }
    }
}

/// The privacy class of an item's content. Mapped centrally from `SourceKind` and `ItemKind`.
public enum DataClass: String, Codable, CaseIterable, Sendable, Hashable, Comparable {
    case mail
    /// Social direct messages and anything else private.
    case messages
    case calendar
    case tasks
    /// Feeds, videos and public social posts.
    case feeds
    case github

    public static func of(_ item: Item) -> DataClass {
        // A clip's class follows where it came from (P4-P): messaging is private, public pages are feeds.
        if item.sourceKind == .clip { return ClipOrigin.dataClass(url: item.webURL, origin: item.author?.address) }
        return of(sourceKind: item.sourceKind, kind: item.kind)
    }

    public static func of(sourceKind: SourceKind, kind: ItemKind) -> DataClass {
        switch sourceKind {
        case .mail: return .mail
        case .calendar: return .calendar
        case .reminders, .googleTasks, .microsoftToDo, .caldavTasks, .tickTick: return .tasks
        case .github: return .github
        case .rss, .youtube, .media: return kind == .message ? .messages : .feeds
        case .mastodon, .bluesky: return kind == .post || kind == .article || kind == .video ? .feeds : .messages
        // Web panes show private apps (chat, mail); treat whatever they surface as private.
        case .webPane: return .messages
        // Without the item, a clip's origin is unknown: treat it as private (`of(_:)` knows better).
        case .clip: return .messages
        }
    }

    /// Sensitive classes: delegation keeps them off until the user allows them.
    public var isSensitive: Bool {
        switch self {
        case .mail, .messages, .calendar, .tasks: true
        case .feeds, .github: false
        }
    }

    public var label: String {
        switch self {
        case .mail: "Mail"
        case .messages: "Messages and DMs"
        case .calendar: "Calendar"
        case .tasks: "Tasks"
        case .feeds: "Feeds and public posts"
        case .github: "GitHub"
        }
    }

    /// Lower case, for sentences: "Chat can't read mail…".
    public var noun: String {
        switch self {
        case .mail: "mail"
        case .messages: "messages"
        case .calendar: "your calendar"
        case .tasks: "tasks"
        case .feeds: "feeds"
        case .github: "GitHub notifications"
        }
    }

    public static func < (lhs: DataClass, rhs: DataClass) -> Bool {
        allCases.firstIndex(of: lhs)! < allCases.firstIndex(of: rhs)!
    }
}

/// Which cloud providers the user accepted the warning for, per purpose, and the one-time
/// confirmation for installs from before R1. Stored apart from the rest of `AIPrivacy`, under the
/// `aiConsent` settings key, because it belongs to this Mac: it is never written to the data folder,
/// so a warning accepted on one Mac never lets another Mac send data to the cloud.
public struct AIConsent: Codable, Equatable, Sendable {
    /// Cloud providers (`RuntimeSettings.Provider` raw values) whose warning the user accepted, per
    /// purpose. A purpose sends nothing to a cloud provider that is not listed here.
    public var consents: [AIPurpose: Set<String>]
    /// An install from before R1 with a cloud key: it keeps working and shows the one-time
    /// confirmation on next launch.
    public var pendingConfirmation: Bool
    /// When the user answered the one-time confirmation.
    public var confirmedAt: Date?

    public init(consents: [AIPurpose: Set<String>] = [:], pendingConfirmation: Bool = false, confirmedAt: Date? = nil) {
        self.consents = consents
        self.pendingConfirmation = pendingConfirmation
        self.confirmedAt = confirmedAt
    }

    private enum CodingKeys: String, CodingKey { case consents, pendingConfirmation, confirmedAt }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        consents = (try? c.decodeIfPresent([AIPurpose: Set<String>].self, forKey: .consents)) ?? [:]
        pendingConfirmation = try c.decodeIfPresent(Bool.self, forKey: .pendingConfirmation) ?? false
        confirmedAt = try c.decodeIfPresent(Date.self, forKey: .confirmedAt)
    }
}

/// Settings → Privacy: what each purpose may read with a cloud model, and which cloud providers the
/// user accepted the warning for. Additive: older settings decode to the defaults.
///
/// Only `allowed` and `askBeforeSending` are encoded here; they are preferences and travel with the
/// data folder. `consent` is encoded separately by `RuntimeSettings` and stays on this Mac.
public struct AIPrivacy: Codable, Equatable, Sendable {
    /// Data classes each purpose may send to a cloud provider. Local providers ignore this.
    public var allowed: [AIPurpose: Set<DataClass>]
    /// Chat asks once per conversation before it reads a sensitive class with a cloud model.
    public var askBeforeSending: Bool
    /// This Mac's accepted warnings and the one-time confirmation.
    public var consent: AIConsent

    public var consents: [AIPurpose: Set<String>] {
        get { consent.consents }
        set { consent.consents = newValue }
    }

    public var pendingConfirmation: Bool {
        get { consent.pendingConfirmation }
        set { consent.pendingConfirmation = newValue }
    }

    public var confirmedAt: Date? {
        get { consent.confirmedAt }
        set { consent.confirmedAt = newValue }
    }

    public static let defaultAllowed: [AIPurpose: Set<DataClass>] = [
        .organising: Set(DataClass.allCases),
        .chat: Set(DataClass.allCases),
        // Delegation of sensitive content is off until the user allows it.
        .delegation: Set(DataClass.allCases.filter { !$0.isSensitive }),
    ]

    public init(allowed: [AIPurpose: Set<DataClass>] = AIPrivacy.defaultAllowed, consents: [AIPurpose: Set<String>] = [:],
                askBeforeSending: Bool = false, pendingConfirmation: Bool = false, confirmedAt: Date? = nil) {
        self.allowed = allowed
        self.askBeforeSending = askBeforeSending
        consent = AIConsent(consents: consents, pendingConfirmation: pendingConfirmation, confirmedAt: confirmedAt)
    }

    private enum CodingKeys: String, CodingKey { case allowed, askBeforeSending }

    /// Settings written by the R1 branch before the D0 split kept the consent fields here; they still
    /// decode, and `RuntimeSettings` replaces them with this Mac's `aiConsent` entry when it has one.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = AIPrivacy()
        var allowed = (try? c.decodeIfPresent([AIPurpose: Set<DataClass>].self, forKey: .allowed)) ?? d.allowed
        for purpose in AIPurpose.allCases where allowed[purpose] == nil { allowed[purpose] = d.allowed[purpose] }
        self.allowed = allowed
        askBeforeSending = try c.decodeIfPresent(Bool.self, forKey: .askBeforeSending) ?? d.askBeforeSending
        consent = (try? AIConsent(from: decoder)) ?? AIConsent()
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(allowed, forKey: .allowed)
        try c.encode(askBeforeSending, forKey: .askBeforeSending)
    }

    public func allows(_ purpose: AIPurpose, _ dataClass: DataClass) -> Bool {
        allowed[purpose]?.contains(dataClass) ?? false
    }

    public mutating func set(_ purpose: AIPurpose, _ dataClass: DataClass, allowed value: Bool) {
        if value { allowed[purpose, default: []].insert(dataClass) } else { allowed[purpose]?.remove(dataClass) }
    }

    public func hasConsent(_ purpose: AIPurpose, provider: String) -> Bool {
        consents[purpose]?.contains(provider) ?? false
    }

    public mutating func grantConsent(_ purpose: AIPurpose, provider: String) {
        consents[purpose, default: []].insert(provider)
    }

    public mutating func revokeConsent(_ purpose: AIPurpose) {
        consents[purpose] = nil
    }

    /// The gate for `purpose` on a provider. A local provider reads everything; a cloud provider
    /// reads nothing without consent, and otherwise only the allowed classes.
    public func gate(for purpose: AIPurpose, provider: String, isLocal: Bool) -> PrivacyGate {
        if isLocal { return .local(purpose) }
        let consented = hasConsent(purpose, provider: provider)
        return PrivacyGate(purpose: purpose, provider: provider, isLocal: false,
                           allowed: consented ? allowed[purpose] ?? [] : [],
                           consented: consented, asksFirst: purpose == .chat && askBeforeSending)
    }

    /// Whether "Delegate" may hand `item` to a target. Sensitive classes stay off until the user
    /// allows them in Settings → Privacy, even for a local target, so nothing private reaches an agent
    /// by mistake. Non-sensitive items follow the Delegation target.
    public func allowsDelegation(of item: Item) -> Bool {
        allows(.delegation, DataClass.of(item))
    }
}

/// The one check every engine and the chat toolbox run before building model input. Built per
/// purpose from `AIPrivacy` and carried with the provider (see `PrivacyScoped` in ToplineAI).
public struct PrivacyGate: Sendable, Hashable {
    /// Nil for providers built outside the app's routing (evals and tests).
    public let purpose: AIPurpose?
    public let provider: String
    public let isLocal: Bool
    public let allowed: Set<DataClass>
    /// The user accepted the cloud warning for this purpose and provider.
    public let consented: Bool
    /// Chat asks once per conversation before reading a sensitive class.
    public let asksFirst: Bool

    public init(purpose: AIPurpose?, provider: String, isLocal: Bool, allowed: Set<DataClass>, consented: Bool,
                asksFirst: Bool = false) {
        self.purpose = purpose
        self.provider = provider
        self.isLocal = isLocal
        self.allowed = allowed
        self.consented = consented
        self.asksFirst = asksFirst
    }

    /// Everything allowed: providers not built through the app's routing.
    public static let unrestricted = PrivacyGate(purpose: nil, provider: "", isLocal: false,
                                                 allowed: Set(DataClass.allCases), consented: true)

    /// On this Mac: never blocked.
    public static func local(_ purpose: AIPurpose?) -> PrivacyGate {
        PrivacyGate(purpose: purpose, provider: "", isLocal: true, allowed: Set(DataClass.allCases), consented: true)
    }

    public func allows(_ dataClass: DataClass) -> Bool { isLocal || allowed.contains(dataClass) }

    public func allows(_ item: Item) -> Bool { allows(DataClass.of(item)) }

    public func allows(sourceKind: SourceKind, kind: ItemKind) -> Bool {
        allows(DataClass.of(sourceKind: sourceKind, kind: kind))
    }

    /// Whether Chat should ask before reading `dataClass` (cloud only, sensitive classes only).
    public func asks(_ dataClass: DataClass) -> Bool { !isLocal && asksFirst && dataClass.isSensitive }

    /// Throws when `item` may not reach this provider.
    public func check(_ item: Item, feature: String) throws {
        let dataClass = DataClass.of(item)
        guard allows(dataClass) else { throw PrivacyDenial(feature: feature, dataClass: dataClass) }
    }

    /// Splits `items` into those that may be sent and a count of the rest, by class.
    public func partition(_ items: [Item]) -> (allowed: [Item], excluded: [DataClass: Int]) {
        var kept: [Item] = []
        var excluded: [DataClass: Int] = [:]
        for item in items {
            let dataClass = DataClass.of(item)
            if allows(dataClass) { kept.append(item) } else { excluded[dataClass, default: 0] += 1 }
        }
        return (kept, excluded)
    }
}

/// A model call refused by the privacy settings. Says what the feature would need.
public struct PrivacyDenial: Error, LocalizedError, Sendable, Hashable {
    /// "Summaries", "Reply drafts", "Chat".
    public let feature: String
    public let dataClass: DataClass

    public init(feature: String, dataClass: DataClass) {
        self.feature = feature
        self.dataClass = dataClass
    }

    public var errorDescription: String? {
        "\(feature) can't read \(dataClass.noun) with the current privacy settings. You can change this in Settings → Privacy & Storage."
    }
}
