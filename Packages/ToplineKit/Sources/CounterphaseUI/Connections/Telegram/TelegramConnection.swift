// R3-C: the Telegram messages connection as the app holds it: credentials, the sign-in steps, the latest snapshot
// ("waiting on you" and group digests) and the reader's "Not now". Settings → Out there drives sign-in; Out there shows
// the Messages section; the Brief gets only the waiting items. Every action is on the reader's click.

import Foundation
import Observation
import AppKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

@MainActor @Observable
public final class TelegramConnection {
    public private(set) var auth: TelegramAuthState
    public private(set) var snapshot = TelegramSnapshot()
    public private(set) var notice: String?
    public private(set) var busy = false
    public private(set) var hasCredentials: Bool

    // Settings drafts. The secret ones are cleared as soon as they are used.
    public var apiIDDraft = ""
    public var apiHashDraft = ""
    public var phoneDraft = ""
    public var codeDraft = ""
    public var passwordDraft = ""

    @ObservationIgnored let client: any TelegramClient
    @ObservationIgnored let credentials: TelegramCredentialStore
    @ObservationIgnored let store: CounterphaseStore?
    @ObservationIgnored let databaseDirectory: URL?
    @ObservationIgnored public var now: @Sendable () -> Date
    /// Called after each refresh with the waiting items, for the Brief.
    @ObservationIgnored public var waitingChanged: (@MainActor ([TelegramWaiting]) -> Void)?
    /// Gists for group digests through the summary model, when one is configured (the model carries its consent).
    @ObservationIgnored public var summarise: (@Sendable ([TelegramDigest]) async -> [Int64: String])?
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { SafeOpen.open($0, provenance: .appBuilt) }
    /// The sorting model for messages the rules leave unsure. Nil with AI off (rules only): those are held.
    @ObservationIgnored public var judge: (any NoiseJudge)?
    /// Priority contacts and whether recent replies count (Settings → Feeds → Telegram messages).
    public private(set) var priority = TelegramNoiseSettings()

    public static let dismissedKey = "telegram.dismissed"
    public static let favouritesKey = "telegram.favourites"

    public init(client: any TelegramClient, secrets: any SecretWriting, store: CounterphaseStore?, databaseDirectory: URL? = nil,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.client = client
        self.credentials = TelegramCredentialStore(secrets: secrets)
        self.store = store
        self.databaseDirectory = databaseDirectory
        self.now = now
        self.hasCredentials = credentials.hasCredentials
        self.auth = !client.isAvailable ? .unavailable(UnavailableTelegramClient.reason)
            : credentials.hasCredentials ? .loggedOut : .needsCredentials
        self.priority = ((try? store?.setting(TelegramNoiseSettings.key, as: TelegramNoiseSettings.self)) ?? nil) ?? TelegramNoiseSettings()
    }

    /// False in this build: there is no Telegram library to connect with, so no credentials are asked for.
    public var canConnect: Bool { client.isAvailable }

    /// Whether Out there shows the Messages section.
    public var isConnected: Bool { auth.isReady }

    // MARK: Credentials and sign-in

    public var credentialProblem: String? {
        if apiIDDraft.isEmpty && apiHashDraft.isEmpty { return nil }
        if case .failure(let p) = TelegramCredentialStore.validate(apiID: apiIDDraft, apiHash: apiHashDraft) { return p.description }
        return nil
    }

    public func saveCredentials() async {
        guard case .success(let c) = TelegramCredentialStore.validate(apiID: apiIDDraft, apiHash: apiHashDraft) else { return }
        do {
            try credentials.save(c)
            apiIDDraft = ""; apiHashDraft = ""
            hasCredentials = true
            notice = "Saved in the Keychain."
            await connect()
        } catch {
            notice = "The Keychain did not accept them."
            return
        }
    }

    /// Starts TDLib with the saved credentials and the encrypted database.
    public func connect() async {
        guard let c = credentials.load() else { auth = .needsCredentials; return }
        await step {
            let db = try TelegramDatabase.open(directory: self.databaseDirectory, credentials: self.credentials)
            try await self.client.start(credentials: c, database: db)
        }
    }

    public func submitPhone() async {
        let phone = phoneDraft
        await step { try await self.client.submitPhone(phone) }
        if case .waitingForCode = auth { phoneDraft = "" }
    }

    public func submitCode() async {
        let code = codeDraft
        codeDraft = ""
        await step { try await self.client.submitCode(code) }
    }

    public func submitPassword() async {
        let password = passwordDraft
        passwordDraft = ""
        await step { try await self.client.submitPassword(password) }
    }

    private func step(_ body: @escaping @MainActor () async throws -> Void) async {
        busy = true
        defer { busy = false }
        do {
            try await body()
            notice = nil
        } catch let e as TelegramClientError {
            notice = Self.explain(e)
        } catch {
            notice = "Telegram could not be reached."
        }
        auth = await client.authState()
        if auth.isReady { await refresh() }
    }

    /// Telegram's error codes in plain words. Never echoes what was typed.
    static func explain(_ e: TelegramClientError) -> String {
        switch e {
        case .unavailable(let why): return why
        case .wrongState: return "Telegram was not waiting for that step; start again."
        case .rejected(let code):
            switch code {
            case "PHONE_NUMBER_INVALID": return "Telegram did not recognise that phone number. Include the country code."
            case "PHONE_CODE_INVALID", "PHONE_CODE_EXPIRED": return "That code did not work. Ask for a new one and try again."
            case "PASSWORD_HASH_INVALID": return "That password did not work."
            case "API_ID_INVALID": return "Telegram did not accept the API ID and hash. Check them on my.telegram.org."
            default: return "Telegram said no (\(TelegramLog.redact(code, secrets: [])))."
            }
        }
    }

    /// Log out and Forget: signs out of Telegram, deletes TDLib's database, removes the credentials and the key.
    public func forget() async {
        busy = true
        try? await client.logOut()
        try? TelegramDatabase.delete(directory: databaseDirectory)
        try? credentials.forget()
        try? store?.setSetting(Self.dismissedKey, nil)
        try? store?.setSetting(TelegramNoiseSettings.key, nil)
        priority = TelegramNoiseSettings()
        snapshot = TelegramSnapshot()
        hasCredentials = false
        auth = .needsCredentials
        busy = false
        notice = "Signed out. Telegram's database and your API credentials were deleted from this Mac."
        waitingChanged?([])
    }

    // MARK: Reading

    public func refresh() async {
        auth = await client.authState()
        guard auth.isReady else { return }
        do {
            var s = try await TelegramDerive.read(client, favourites: favourites(), recentReplies: priority.recentReplies, judge: judge,
                                                  dismissed: dismissed(), now: now())
            if let summarise, !s.digests.isEmpty {
                let gists = await summarise(s.digests)
                for i in s.digests.indices { s.digests[i].gist = gists[s.digests[i].chatID] ?? "" }
            }
            snapshot = s
        } catch {
            notice = "Telegram could not be read just now."
        }
        waitingChanged?(snapshot.waiting)
    }

    /// Shows a snapshot directly (fixtures and screenshots).
    public func show(_ s: TelegramSnapshot, auth: TelegramAuthState) { snapshot = s; self.auth = auth; hasCredentials = true }

    /// "Not now": hidden until that person writes again.
    public func dismiss(_ w: TelegramWaiting) {
        var d = dismissed()
        d[w.chatID] = now()
        try? store?.setSetting(Self.dismissedKey, json: d.mapValues { $0.timeIntervalSince1970 })
        snapshot.waiting.removeAll { $0.chatID == w.chatID }
        waitingChanged?(snapshot.waiting)
    }

    /// Opens the chat in Telegram (the reader answers there; Counterphase never sends).
    public func open(_ w: TelegramWaiting) { if let url = w.openURL { openURL(url) } }

    func dismissed() -> [Int64: Date] {
        let raw = (try? store?.setting(Self.dismissedKey, as: [Int64: Double].self)) ?? nil
        return (raw ?? [:]).mapValues { Date(timeIntervalSince1970: $0) }
    }

    /// Priority contacts, with the marks kept before noise cancellation.
    func favourites() -> Set<Int64> {
        Set(((try? store?.setting(Self.favouritesKey, as: [Int64].self)) ?? nil) ?? []).union(priority.ids)
    }

    // MARK: Priority contacts

    public func isPriority(_ userID: Int64) -> Bool { priority.contains(userID) }

    /// "Always show messages from …".
    public func alwaysShow(userID: Int64, name: String) {
        var p = priority
        p.add(userID: userID, name: name)
        savePriority(p)
        notice = "\(name) always shows from now on."
    }

    public func stopAlwaysShowing(_ userID: Int64) {
        let name = priority.contacts.first { $0.userID == userID }?.name ?? "They"
        var p = priority
        p.remove(userID)
        savePriority(p)
        notice = "\(name) shows only when something needs you."
    }

    public func setRecentReplies(_ on: Bool) {
        var p = priority
        p.recentReplies = on
        savePriority(p)
    }

    private func savePriority(_ p: TelegramNoiseSettings) {
        priority = p
        try? store?.setSetting(TelegramNoiseSettings.key, json: p)
        if isConnected { Task { await refresh() } }
    }

    public var statusLine: String {
        switch auth {
        case .needsCredentials: "Not set up"
        case .waitingForPhone: "Waiting for your phone number"
        case .waitingForCode: "Waiting for the code Telegram sent"
        case .waitingForPassword: "Waiting for your two-step verification password"
        case .ready(let me): "Signed in as \(me.name) · read-only"
        case .loggedOut: hasCredentials ? "Credentials saved · not signed in" : "Not set up"
        case .unavailable: "Not available in this build"
        }
    }

    // MARK: Fixtures

    public static func fixture(now: Date = Date(timeIntervalSince1970: 1_780_000_000)) -> TelegramConnection {
        let c = TelegramConnection(client: InMemoryTelegramClient(), secrets: InMemoryTelegramSecrets(), store: nil, now: { now })
        c.show(TelegramFixtures.snapshot(now: now), auth: .ready(TelegramUser(id: 1, name: "Reader")))
        c.priority = TelegramNoiseSettings(contacts: [TelegramPriorityContact(userID: 101, name: "Noor Halloway")])
        return c
    }
}

/// A dictionary secret store for previews and tests.
public final class InMemoryTelegramSecrets: SecretWriting, @unchecked Sendable {
    private var values: [String: String] = [:]
    private let lock = NSLock()
    public init(_ values: [String: String] = [:]) { self.values = values }
    public func get(_ account: String) throws -> String? { lock.withLock { values[account] } }
    public func set(_ value: String, for account: String) throws { lock.withLock { values[account] = value } }
    public func delete(_ account: String) throws { lock.withLock { _ = values.removeValue(forKey: account) } }
    public var accounts: [String] { lock.withLock { values.keys.sorted() } }
}

public enum TelegramFixtures {
    /// Invented people and groups.
    public static func snapshot(now: Date) -> TelegramSnapshot {
        let h = { (x: Double) in now.addingTimeInterval(-x * 3600) }
        return TelegramSnapshot(
            waiting: [
                TelegramWaiting(chatID: 11, userID: 101, person: "Noor Halloway", text: "Can you send me the plot map before Saturday?",
                                unanswered: 2, since: h(30), reason: "Priority: Noor Halloway is on your list"),
                TelegramWaiting(chatID: 12, userID: 102, person: "Tomas Reyna", text: "Still on for the walk on Thursday?", unanswered: 1, since: h(5),
                                reason: "Needs you: asks you a question"),
            ],
            digests: [
                TelegramDigest(chatID: 21, title: "Allotment committee", count: 12, ask: "asks about Friday", mentionsYou: true, latest: h(1),
                               gist: "Water troughs are being moved; a volunteer is needed Friday morning."),
                TelegramDigest(chatID: 22, title: "Choir altos", count: 4, ask: nil, mentionsYou: false, latest: h(6)),
            ],
            quiet: 9)
    }
}
