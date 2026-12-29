// What the runtime is built from. `RuntimeDependencies.live` is the app on the real store, mailboxes, EventKit and
// models; tests pass fakes for each part. The classifier choice is a setting; the summary route is M4's
// `ModelRouteSetting`, with its backups in `ModelFallbackSetting`. None holds a key or any mail text.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
import ToplineSecrets

/// The read sync as the runtime needs it. `MailSync` is the real one; tests script a fake that records into the store.
public protocol MailSyncing: Sendable {
    func syncAll() async -> [AccountSyncReport]
    /// Live mail's light sync: the inbox only, of these accounts (all when nil).
    func syncInbox(accounts: Set<String>?) async -> [AccountSyncReport]
    /// The same two, telling `landed` of each batch of feed mail as it is recorded (RuntimeLanding.swift).
    func syncAll(landed: MailLanded?) async -> [AccountSyncReport]
    func syncInbox(accounts: Set<String>?, landed: MailLanded?) async -> [AccountSyncReport]
}

extension MailSyncing {
    /// A sync without a light mode reads everything.
    public func syncInbox(accounts: Set<String>?) async -> [AccountSyncReport] { await syncAll() }
    /// A sync that does not report progress: the screens fill when it ends.
    public func syncAll(landed: MailLanded?) async -> [AccountSyncReport] { await syncAll() }
    public func syncInbox(accounts: Set<String>?, landed: MailLanded?) async -> [AccountSyncReport] { await syncInbox(accounts: accounts) }
}

extension MailSync: MailSyncing {}

/// "Classifier": GLiNER on this Mac (default), rules only, or a hosted decision API with a key; and an optional shadow.
/// A hosted choice is built only with a saved consent covering its host; its key lives in the Keychain.
public struct ClassifierSetting: Codable, Sendable, Hashable {
    public enum Choice: String, Codable, Sendable, Hashable, CaseIterable {
        case gliner, rules
        case openAIDecisions, typeSafeJev, geminiDecision1

        /// The hosted provider behind a choice, nil for the two on this Mac.
        public var hosted: DecisionProvider? {
            switch self {
            case .gliner, .rules: nil
            case .openAIDecisions: .openAIDecisions
            case .typeSafeJev: .typeSafeJev
            case .geminiDecision1: .geminiDecision1
            }
        }

        public var isLocal: Bool { hosted == nil }

        public static let hostedChoices: [Choice] = [.openAIDecisions, .typeSafeJev, .geminiDecision1]

        /// How the screens name it.
        public var title: String {
            switch self {
            case .gliner: "GLiNER on this Mac"
            case .rules: "Rules only"
            case .openAIDecisions: "OpenAI Decisions"
            case .typeSafeJev: "TypeSafe Jev"
            case .geminiDecision1: "Gemini Decision 1"
            }
        }

        /// The host items go to on a hosted choice.
        public var host: String? { hosted?.endpoint.host(percentEncoded: false)?.lowercased() }

        /// The Keychain account for a hosted choice's API key.
        public var keychainAccount: String? { hosted.map { SecretAccount.apiKey(provider: "counterphase.decision.\($0.kind.rawValue)") } }
    }
    public static let key = "models.classifier"

    public var primary: Choice
    /// A second classifier labelling the same mail quietly (shadow rows, never on screen).
    public var shadow: Choice?
    /// Accepted "Items are sent to <provider>." statements for hosted choices, one per host.
    public var consents: [CloudConsent]

    public init(primary: Choice = .gliner, shadow: Choice? = nil, consents: [CloudConsent] = []) {
        self.primary = primary; self.shadow = shadow; self.consents = consents
    }

    enum CodingKeys: String, CodingKey { case primary, shadow, consents }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        primary = try c.decode(Choice.self, forKey: .primary)
        shadow = try c.decodeIfPresent(Choice.self, forKey: .shadow)
        consents = try c.decodeIfPresent([CloudConsent].self, forKey: .consents) ?? []
    }

    /// The consent covering a hosted choice's exact origin, if the user gave one.
    public func consent(for choice: Choice) -> CloudConsent? {
        guard let endpoint = choice.hosted?.endpoint else { return nil }
        return consents.first { $0.covers(endpoint) }
    }

    /// True when every hosted choice in use has its consent.
    public var isConsented: Bool {
        [primary, shadow].compactMap { $0 }.allSatisfy { $0.isLocal || consent(for: $0) != nil }
    }

    public static func load(from store: CounterphaseStore) -> ClassifierSetting {
        (try? store.setting(key, as: ClassifierSetting.self)) ?? ClassifierSetting()
    }

    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }
}

/// The classifiers in use. `primary` is what the rules read; `floor` answers when the primary cannot (no weights).
public struct ClassifierSet: Sendable {
    public var primary: any Classifier
    public var shadow: (any Classifier)?
    /// How the model sheet and the footer name the primary, e.g. "GLiNER on this Mac", "rules only".
    public var name: String

    public init(primary: any Classifier, shadow: (any Classifier)? = nil, name: String) {
        self.primary = primary; self.shadow = shadow; self.name = name
    }

    /// The rules classifier on CounterphaseCore's categoriser, reading stored headers. Always present.
    public static func rules(_ store: CounterphaseStore) -> RulesClassifier {
        RulesClassifier(rules: CoreCategoryRules(), headers: StoreHeaderLookup(store.db), revision: "categoriser-1")
    }

    /// A hosted decision classifier, or nil without consent for its host. The key is read per request.
    public static func hosted(_ choice: ClassifierSetting.Choice, setting: ClassifierSetting,
                              secrets: any SecretReading = KeychainStore.counterphase) -> HostedDecisionClassifier? {
        guard let provider = choice.hosted, let account = choice.keychainAccount else { return nil }
        return try? HostedDecisionClassifier(provider: provider, consent: setting.consent(for: choice),
                                             apiKey: { try secrets.get(account) })
    }

    /// The configured classifiers. GLiNER needs its downloaded weights; without them the rules floor is the primary.
    /// Avoids synchronous SHA-256 hashing on the main actor at launch: checks file presence/sizes here and warms the
    /// integrity marker on a background task (GLiNERClassifier still enforces full SHA-256 verification before loading).
    public static func live(_ store: CounterphaseStore) -> ClassifierSet {
        let setting = ClassifierSetting.load(from: store)
        let gliner: GLiNERClassifier? = (try? GLiNERModelStore.applicationSupport()).flatMap { modelStore in
            let readiness = modelStore.readiness
            guard readiness != .missing else { return nil }
            if readiness == .needsCheck {
                Task.detached(priority: .utility) { _ = await modelStore.checkInstalled() }
            }
            return GLiNERClassifier(store: modelStore)
        }
        func build(_ c: ClassifierSetting.Choice) -> (any Classifier)? {
            switch c {
            case .gliner: gliner
            case .rules: rules(store)
            case .openAIDecisions, .typeSafeJev, .geminiDecision1: hosted(c, setting: setting)
            }
        }
        let primary = build(setting.primary) ?? rules(store)
        let shadow = setting.shadow.flatMap { $0 == setting.primary ? nil : build($0) }
        // Each model classifier is wrapped so its calls show in Settings → Usage; the name is read from the bare one.
        let ledger = UsageLedger(store.db)
        return ClassifierSet(primary: MeteredClassifier.wrap(primary, ledger: ledger),
                             shadow: shadow.map { MeteredClassifier.wrap($0, ledger: ledger) }, name: name(setting.primary, built: primary))
    }

    static func name(_ choice: ClassifierSetting.Choice, built: any Classifier) -> String {
        switch choice {
        case .gliner: built is GLiNERClassifier ? "GLiNER on this Mac" : "rules only (GLiNER not downloaded)"
        case .rules: "rules only"
        case .openAIDecisions, .typeSafeJev, .geminiDecision1:
            built is HostedDecisionClassifier ? "\(choice.title) (items are sent to \(choice.hosted!.displayName))"
                : "rules only (\(choice.title) needs consent)"
        }
    }
}

/// Everything the runtime is made of.
public struct RuntimeDependencies: Sendable {
    public var store: CounterphaseStore
    public var sync: any MailSyncing
    /// The guarded writer's actions (`LiveMailActions`). Only an explicit key or click reaches them.
    public var mailActions: any MailActions
    public var reminders: RemindersSource
    public var events: EventsSource
    public var classifiers: @Sendable (CounterphaseStore) -> ClassifierSet
    /// The summary model for the configured route, or nil when none is configured. Throws when a route is set but
    /// cannot be built (missing consent, Apple's model unavailable); the reason shows in the footer.
    public var summaries: @Sendable (CounterphaseStore) throws -> ConfiguredModel?
    public var now: @Sendable () -> Date
    public var calendar: Calendar
    /// The poll interval while the app is active (two minutes); background and Low Power Mode poll less often.
    public var interval: Duration
    /// Live mail (IMAP IDLE). Nil in tests and previews: every account is then polled.
    public var liveMail: (any MailLiveWatching)?
    /// Push-first agents: the inbox in the home folder and the Keychain for tokens (RuntimePush.swift). Nil in
    /// previews; tests pass a temporary home and tokens in memory.
    public var push: PushSetup?
    /// One reminder or event in full, for the Brief's and Agenda's detail popover. Nil (tests, previews): the popover
    /// shows what the row already knows.
    public var details: (any CalendarDetails)?
    /// Edits and deletes one event or reminder from that popover. Nil (tests, previews): no Edit and no Delete.
    public var editor: (any ItemEditing)?

    public init(store: CounterphaseStore, sync: any MailSyncing, mailActions: any MailActions, reminders: RemindersSource,
                events: EventsSource, classifiers: @escaping @Sendable (CounterphaseStore) -> ClassifierSet,
                summaries: @escaping @Sendable (CounterphaseStore) throws -> ConfiguredModel?,
                now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .autoupdatingCurrent, interval: Duration = .seconds(120),
                liveMail: (any MailLiveWatching)? = nil, push: PushSetup? = nil) {
        self.store = store; self.sync = sync; self.mailActions = mailActions; self.reminders = reminders; self.events = events
        self.classifiers = classifiers; self.summaries = summaries; self.now = now; self.calendar = calendar; self.interval = interval
        self.liveMail = liveMail; self.push = push
    }

    /// The summary model from the saved route, built only with the consent saved beside it; with the backups the
    /// person chose behind it (ModelChain: a hosted backup only with its own consent, then the model on this Mac).
    public static func liveSummaries(_ store: CounterphaseStore) throws -> ConfiguredModel? {
        try ModelChain.live(store)
    }

    /// The app: the store in Application Support, IMAP with Keychain passwords, EventKit, the configured models.
    public static func live() throws -> RuntimeDependencies {
        let store = try CounterphaseStore(url: CounterphaseStore.defaultURL())
        // One-off move of passwords and keys into the data-protection keychain (verified copy, then delete the old
        // item). Does nothing once done; an unsigned build keeps the file-based keychain.
        KeychainStore.counterphase.migrateLegacyItems()
        // The Counterphase-only calendar (0.1.2) reads beside EventKit in Agenda and the Brief, and edits in place.
        let local = LocalCalendarStore(store: store)
        var deps = RuntimeDependencies(
            store: store, sync: MailSync(store: store), mailActions: LiveMailActions(store: store),
            reminders: RemindersSource(store: EventKitReminderStore(), snoozes: store),
            events: EventsSource(store: MergedEventStore(base: EventKitEventStore(), local: local)),
            classifiers: { ClassifierSet.live($0) }, summaries: { try liveSummaries($0) }, liveMail: MailIdle(), push: .live())
        deps.details = EventKitCalendarDetails()
        deps.editor = LocalAwareItemEditor(base: EventKitItemEditor(), local: local)
        return deps
    }
}

/// Saves a new account: the password into the Keychain, the account into settings. Nothing is checked against the
/// server here; the next sync reports a refused login plainly.
public protocol AccountSaving: Sendable {
    func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws
}

public struct KeychainAccountSaver: AccountSaving {
    let credentials: KeychainMailCredentials
    public init(credentials: KeychainMailCredentials = KeychainMailCredentials()) { self.credentials = credentials }

    public func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws {
        // Outlook signs in with OAuth: its tokens are already in the Keychain, there is no password to keep.
        if !account.usesOAuth { try credentials.setPassword(password, for: account) }
        var accounts = try MailAccounts.load(from: store).filter { $0.id != account.id }
        accounts.append(account)
        try MailAccounts.save(accounts, to: store)
    }
}
