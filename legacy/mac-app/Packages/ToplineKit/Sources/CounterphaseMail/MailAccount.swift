// Mail accounts: configured in settings, secrets in the Keychain. App passwords for iCloud and Gmail (brief §7.2);
// Outlook.com and Microsoft 365 turned basic authentication off for IMAP, so Outlook signs in with OAuth 2.0 (XOAUTH2,
// a Microsoft Entra public client with PKCE) and keeps its refresh token in the Keychain.

import CounterphaseCore
import CounterphaseStore
import Foundation
import ToplineSecrets
import ToplineSources

public struct MailFolder: Codable, Sendable, Hashable {
    public var name: String
    public var role: FolderRole
    /// Whether the read sync pulls this folder. Drafts and Trash serve the guarded writes only.
    public var sync: Bool

    public init(_ name: String, _ role: FolderRole, sync: Bool? = nil) {
        self.name = name; self.role = role; self.sync = sync ?? role.syncedByDefault
    }

    enum CodingKeys: String, CodingKey { case name, role, sync }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        role = try c.decode(FolderRole.self, forKey: .role)
        sync = try c.decodeIfPresent(Bool.self, forKey: .sync) ?? role.syncedByDefault
    }
}

public struct MailAccount: Codable, Sendable, Hashable, Identifiable {
    public enum Provider: String, Codable, Sendable { case icloud, gmail, outlook, other }

    /// Short stable name stored with every message and location, e.g. "icloud", "gmail".
    public var id: String
    public var provider: Provider
    public var host: String
    public var port: Int
    public var username: String
    /// The account's folders and their roles (settings, `mail.accounts`). Defaults to the prototype's sources.
    public var folders: [MailFolder]
    /// Outlook: the Microsoft Entra application (client) id the owner registered. Not a secret; nil for app passwords.
    public var oauthClientID: String?
    /// Which filed folders show in the feed (3 December 2026). New accounts show every folder; an account saved before
    /// keeps its switches, now meaning "show" for filed folders (`choose`).
    public var folderChoice: FolderChoice
    /// Optional default sending account for replies to mail received in this account (nil = reply from this account).
    public var defaultReplyAccountID: String?
    /// Who uses this account (7 December 2026): a prior only, every message is still attributed on its own
    /// (`MailAttribution`). Me by default.
    public var usage: AccountUsage = .me
    /// The agents whose mail this account may carry (shared and agent-only accounts).
    public var agents: [AttributionAgent] = []
    /// Folder or Gmail label → agent id: mail filed there is that agent's.
    public var agentFolders: [String: String] = [:]

    /// What attribution reads of this account.
    public var attribution: AttributionAccount {
        // Gmail prepends its own Delivered-To, so the topmost one is the real delivery address.
        AttributionAccount(id: id, address: username, usage: usage, agents: agents, agentFolders: agentFolders,
                           trustsDeliveredTo: provider == .gmail)
    }

    public init(id: String, provider: Provider, host: String, port: Int = 993, username: String, folders: [MailFolder],
                oauthClientID: String? = nil, folderChoice: FolderChoice = .all, defaultReplyAccountID: String? = nil) {
        self.id = id; self.provider = provider; self.host = host; self.port = port; self.username = username; self.folders = folders
        self.oauthClientID = oauthClientID; self.folderChoice = folderChoice; self.defaultReplyAccountID = defaultReplyAccountID
    }

    /// Signs in with OAuth (XOAUTH2) rather than a password.
    public var usesOAuth: Bool { provider == .outlook }

    /// The version of the default folder list. An account saved before folder roles were read (no version) gains the
    /// default folders it lacks when loaded; a folder removed later stays removed. Version 3 (2 December 2026): Gmail
    /// reads Sent Mail, which tells Counterphase what you replied to.
    public static let foldersVersion = 3

    enum CodingKeys: String, CodingKey {
        case id, provider, host, port, username, folders, foldersVersion, oauthClientID, folderChoice, defaultReplyAccountID
        case usage, agents, agentFolders
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        provider = try c.decode(Provider.self, forKey: .provider)
        host = try c.decode(String.self, forKey: .host)
        port = try c.decodeIfPresent(Int.self, forKey: .port) ?? 993
        username = try c.decode(String.self, forKey: .username)
        folders = try c.decode([MailFolder].self, forKey: .folders)
        oauthClientID = try c.decodeIfPresent(String.self, forKey: .oauthClientID)
        // Saved before the choice existed: the switches keep their meaning. Archive-role folders stay context only.
        folderChoice = try c.decodeIfPresent(FolderChoice.self, forKey: .folderChoice) ?? .choose
        defaultReplyAccountID = try c.decodeIfPresent(String.self, forKey: .defaultReplyAccountID)
        usage = try c.decodeIfPresent(AccountUsage.self, forKey: .usage) ?? .me
        agents = try c.decodeIfPresent([AttributionAgent].self, forKey: .agents) ?? []
        agentFolders = try c.decodeIfPresent([String: String].self, forKey: .agentFolders) ?? [:]
        let version = try c.decodeIfPresent(Int.self, forKey: .foldersVersion) ?? 1
        if version < 2 {
            // Before version 2 only the inbox was read: take the default sync choice for each folder, add what is missing.
            let defaults = Self.defaultFolders(provider)
            folders = folders.map { f in defaults.first { $0.name == f.name && $0.role == f.role } ?? MailFolder(f.name, f.role) }
            folders += defaults.filter { d in !folders.contains { $0.name == d.name } }
        } else if version < 3, provider == .gmail {
            // Version 2 left Gmail's Sent Mail off by default. The stored choice cannot tell a default from a choice,
            // so it is switched on once; saved again at version 3, a later "off" stays off.
            for i in folders.indices where folders[i].role == .sent { folders[i].sync = true }
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(provider, forKey: .provider)
        try c.encode(host, forKey: .host)
        try c.encode(port, forKey: .port)
        try c.encode(username, forKey: .username)
        try c.encode(folders, forKey: .folders)
        try c.encode(Self.foldersVersion, forKey: .foldersVersion)
        try c.encodeIfPresent(oauthClientID, forKey: .oauthClientID)
        try c.encode(folderChoice, forKey: .folderChoice)
        try c.encodeIfPresent(defaultReplyAccountID, forKey: .defaultReplyAccountID)
        if usage != .me { try c.encode(usage, forKey: .usage) }
        if !agents.isEmpty { try c.encode(agents, forKey: .agents) }
        if !agentFolders.isEmpty { try c.encode(agentFolders, forKey: .agentFolders) }
    }

    /// The prototype's sources (tools/nc/nclib/ingest.py `DEFAULT_SOURCES`) plus the folders the guarded writes need.
    /// iCloud: every role folder is read. Gmail: All Mail with its labels is read, INBOX only when All Mail is absent.
    /// Every provider reads its Sent folder, which tells Counterphase what you replied to (Gmail's Sent Mail too, since
    /// 2 December 2026). Junk and Spam are off by default everywhere; Settings → Accounts can switch them on.
    public static func defaultFolders(_ provider: Provider) -> [MailFolder] {
        switch provider {
        case .icloud, .other:
            [MailFolder("INBOX", .inbox), MailFolder("Archive", .archive), MailFolder("Archive/2025", .archive),
             MailFolder("Archive/2026", .archive), MailFolder("Important", .important), MailFolder("Newsletters", .newsletters),
             MailFolder("Junk", .junk, sync: false), MailFolder("Sent Messages", .sent), MailFolder("Sent", .sent),
             MailFolder("Starred", .starred), MailFolder("Trash/To Read", .later), MailFolder("Drafts", .drafts),
             MailFolder("Deleted Messages", .trash)]
        case .gmail:
            [MailFolder("INBOX", .inbox), MailFolder("[Gmail]/All Mail", .all), MailFolder("[Gmail]/Drafts", .drafts),
             MailFolder("[Gmail]/Sent Mail", .sent), MailFolder("[Gmail]/Spam", .junk, sync: false),
             MailFolder("[Gmail]/Trash", .trash)]
        case .outlook:
            // Outlook.com's IMAP names. The archive is confirmed by its \Archive special-use attribute at write time.
            [MailFolder("INBOX", .inbox), MailFolder("Archive", .archive), MailFolder("Sent", .sent),
             MailFolder("Junk", .junk, sync: false), MailFolder("Drafts", .drafts), MailFolder("Deleted", .trash)]
        }
    }

    /// The account with only the configured folders the server listed (the inbox always stays). Used when an account
    /// is added after a login that listed its folders, so a new account never shows default folders its mailbox does
    /// not have (beta test, 5 December 2026). An empty listing changes nothing.
    public func keepingFolders(onServer names: [String]) -> MailAccount {
        guard !names.isEmpty else { return self }
        let keys = Set(names.map(MailSync.folderKey))
        var a = self
        a.folders = folders.filter { $0.role == .inbox || keys.contains(MailSync.folderKey($0.name)) }
        return a
    }

    /// iCloud over IMAP with an app-specific password. Reads every role folder the prototype reads; Drafts and Deleted
    /// Messages serve the guarded writes.
    public static func iCloud(username: String, id: String = "icloud") -> MailAccount {
        MailAccount(id: id, provider: .icloud, host: "imap.mail.me.com", username: username, folders: defaultFolders(.icloud))
    }

    /// Gmail over IMAP with an app password (OAuth later). Reads All Mail with X-GM-LABELS; archive is "remove the Inbox
    /// label" (M6).
    public static func gmail(username: String, id: String = "gmail") -> MailAccount {
        MailAccount(id: id, provider: .gmail, host: "imap.gmail.com", username: username, folders: defaultFolders(.gmail))
    }

    /// Outlook.com or Microsoft 365 over IMAP with OAuth 2.0 (XOAUTH2). `clientID` is the app's built-in registration or
    /// the owner's own (`OutlookClientID.resolve`, docs/outlook-oauth.md).
    public static func outlook(username: String, clientID: String, id: String = "outlook") -> MailAccount {
        MailAccount(id: id, provider: .outlook, host: "outlook.office365.com", username: username, folders: defaultFolders(.outlook),
                    oauthClientID: clientID)
    }

    /// The folders the read sync pulls, in order. Folders missing on the server are skipped at sync time.
    public var syncedFolders: [MailFolder] { folders.filter(\.sync) }

    public func folder(_ role: FolderRole) -> MailFolder? { folders.first { $0.role == role } }
}

/// Accounts as stored in settings (`mail.accounts`, JSON).
public enum MailAccounts {
    public static let settingKey = "mail.accounts"

    public static func load(from store: CounterphaseStore) throws -> [MailAccount] {
        try store.setting(settingKey, as: [MailAccount].self) ?? []
    }

    public static func save(_ accounts: [MailAccount], to store: CounterphaseStore) throws {
        try store.setSetting(settingKey, json: accounts)
    }

    /// Valid, deduplicated lowercase addresses `account` can send from (Sent-folder history plus sign-in address).
    public static func sendingAddresses(for account: MailAccount, in store: CounterphaseStore) throws -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for raw in try store.sentFromAddresses(account: account.id) + [account.username] {
            let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if ReplyBuilder.isAddress(clean), seen.insert(clean).inserted { out.append(clean) }
        }
        return out
    }
}

/// How a session logs in: LOGIN with an app password, or AUTHENTICATE XOAUTH2 with a bearer token.
public enum MailLogin: Sendable, Equatable {
    case password(String)
    case bearer(String)

    var isEmpty: Bool {
        switch self { case .password(let v), .bearer(let v): v.isEmpty }
    }
}

/// Where the sessions get their logins. Values are never logged or stored outside the Keychain.
public protocol MailCredentials: Sendable {
    func password(for account: MailAccount) throws -> String?
    /// The login for one session. OAuth accounts return a current access token, refreshed when it is about to expire.
    func login(for account: MailAccount) async throws -> MailLogin?
    /// After the server refused `login`: a fresh OAuth token, or nil when there is nothing to refresh (passwords).
    func refreshedLogin(for account: MailAccount, rejecting login: MailLogin) async throws -> MailLogin?
}

extension MailCredentials {
    public func login(for account: MailAccount) async throws -> MailLogin? {
        try password(for: account).map(MailLogin.password)
    }

    public func refreshedLogin(for account: MailAccount, rejecting login: MailLogin) async throws -> MailLogin? { nil }
}

/// Deletes one Keychain entry by account key. `KeychainStore` conforms; tests inject a fake to simulate partial failures.
public protocol MailCredentialDeleting: Sendable {
    func deleteCredential(account: String) throws
}

extension KeychainStore: MailCredentialDeleting {
    public func deleteCredential(account: String) throws { try delete(account) }
}

/// Keychain items that could not be deleted when an account was removed, kept so cleanup can be retried (S9).
public struct PendingCredentialCleanup: Codable, Sendable, Hashable, Identifiable {
    public var accountID: String
    public var username: String
    public var keychainAccounts: [String]
    public var id: String { accountID }

    public init(accountID: String, username: String, keychainAccounts: [String]) {
        self.accountID = accountID; self.username = username; self.keychainAccounts = keychainAccounts
    }
}

public enum CredentialRemovalError: Error, Sendable, Equatable {
    case leftInKeychain([String])
}

public enum CredentialCleanupStore {
    public static let settingKey = "mail.pendingKeychainCleanup"

    /// Every Keychain entry associated with `account` (IMAP password + Outlook OAuth token when applicable).
    public static func keychainAccounts(for account: MailAccount) -> [String] {
        var keys = [KeychainMailCredentials.keychainAccount(for: account)]
        if account.usesOAuth {
            keys.append(OAuthClient.keychainAccount(provider: OutlookOAuth.keychainProvider, account: account.username.lowercased()))
        }
        return keys
    }

    /// Attempts each Keychain deletion independently and returns the keys that failed.
    public static func removeCredentials(for account: MailAccount, using deleter: any MailCredentialDeleting) -> [String] {
        var failed: [String] = []
        for key in keychainAccounts(for: account) {
            do { try deleter.deleteCredential(account: key) } catch { failed.append(key) }
        }
        return failed
    }

    public static func load(from store: CounterphaseStore) -> [PendingCredentialCleanup] {
        ((try? store.setting(settingKey, as: [PendingCredentialCleanup].self)) ?? nil) ?? []
    }

    public static func save(_ items: [PendingCredentialCleanup], to store: CounterphaseStore) throws {
        try store.setSetting(settingKey, json: items)
    }

    public static func record(_ keys: [String], accountID: String, username: String, in store: CounterphaseStore) throws {
        guard !keys.isEmpty else { return }
        var all = load(from: store).filter { $0.accountID != accountID }
        all.append(PendingCredentialCleanup(accountID: accountID, username: username, keychainAccounts: keys))
        try save(all, to: store)
    }

    /// Retries every pending Keychain deletion independently; keeps only entries that still fail.
    @discardableResult
    public static func retryAll(in store: CounterphaseStore, using deleter: any MailCredentialDeleting) throws -> [PendingCredentialCleanup] {
        let pending = load(from: store)
        guard !pending.isEmpty else { return [] }
        var remaining: [PendingCredentialCleanup] = []
        for item in pending {
            var stillFailed: [String] = []
            for key in item.keychainAccounts {
                do { try deleter.deleteCredential(account: key) } catch { stillFailed.append(key) }
            }
            if !stillFailed.isEmpty {
                remaining.append(PendingCredentialCleanup(accountID: item.accountID, username: item.username,
                                                          keychainAccounts: stillFailed))
            }
        }
        try save(remaining, to: store)
        return remaining
    }
}

/// App passwords in the Keychain, one generic-password item per account.
public struct KeychainMailCredentials: MailCredentials {
    public static let service = KeychainStore.counterphaseService
    public let keychain: KeychainStore

    public init(keychain: KeychainStore = KeychainStore.counterphase) { self.keychain = keychain }

    /// Keychain account name, e.g. "imap:someone@example.test@imap.mail.me.com".
    public static func keychainAccount(for account: MailAccount) -> String { "imap:\(account.username)@\(account.host)" }

    public func password(for account: MailAccount) throws -> String? { try keychain.get(Self.keychainAccount(for: account)) }

    public func setPassword(_ password: String, for account: MailAccount) throws {
        try keychain.set(password, for: Self.keychainAccount(for: account))
    }

    /// Attempts each Keychain deletion independently so a failure on one never skips the other (S9, 5 December 2026).
    public func removePassword(for account: MailAccount) throws {
        let failed = CredentialCleanupStore.removeCredentials(for: account, using: keychain)
        if !failed.isEmpty { throw CredentialRemovalError.leftInKeychain(failed) }
    }

    public func login(for account: MailAccount) async throws -> MailLogin? {
        guard account.usesOAuth else { return try password(for: account).map(MailLogin.password) }
        guard let client = Self.oauth(account, keychain: keychain), try await client.hasStoredTokens() else { return nil }
        return .bearer(try await client.accessToken())
    }

    public func refreshedLogin(for account: MailAccount, rejecting login: MailLogin) async throws -> MailLogin? {
        guard case .bearer(let token) = login, let client = Self.oauth(account, keychain: keychain) else { return nil }
        return .bearer(try await client.refreshAccessToken(rejecting: token))
    }

    /// The OAuth client for an Outlook account: tokens in this Keychain service under `oauth.outlook-imap.<address>`.
    public static func oauth(_ account: MailAccount, keychain: KeychainStore = KeychainStore(service: service)) -> OAuthClient? {
        guard account.usesOAuth, let id = account.oauthClientID, OutlookOAuth.validClientID(id) else { return nil }
        return OAuthClient(configuration: .outlookIMAP(clientID: id, username: account.username), provider: OutlookOAuth.keychainProvider,
                           account: account.username.lowercased(), keychain: keychain)
    }
}

/// Outlook OAuth settings (docs/outlook-oauth.md). The client id is the app's built-in one or the owner's own registration.
public enum OutlookOAuth {
    public static let keychainProvider = "outlook-imap"
    /// The redirect the Entra registration must list under "Mobile and desktop applications". A custom scheme is
    /// caught by ASWebAuthenticationSession; a loopback listener would need a sandbox server entitlement.
    public static let redirectURI = URL(string: "msauth.dev.mpuricelli.counterphase://auth")!
    /// An Entra application (client) id is a GUID.
    public static func validClientID(_ id: String) -> Bool {
        id.wholeMatch(of: /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/) != nil
    }
}

/// Which Microsoft client id "Sign in with Microsoft" uses (3 December 2026). The app ships one public client id (PKCE,
/// no secret) in Info.plist under `CounterphaseMicrosoftClientID`, filled from the build setting
/// `COUNTERPHASE_MS_CLIENT_ID` in the untracked Config/Secrets.xcconfig. A reader's own id (Settings → Accounts, or
/// `counterphase.toml`) overrides it. Without either, Outlook needs setup and the button says so.
public enum OutlookClientID {
    public enum Source: Sendable, Hashable { case override, builtIn }

    /// The Info.plist key the build setting fills.
    public static let infoKey = "CounterphaseMicrosoftClientID"

    /// The built-in id from the app's Info.plist; nil in a build without Config/Secrets.xcconfig (and in tests).
    public static var builtIn: String? { usable(Bundle.main.object(forInfoDictionaryKey: infoKey) as? String) }

    /// A usable id: a GUID that is not all zeros (the example file's placeholder) and not an unexpanded "$(…)".
    public static func usable(_ raw: String?) -> String? {
        guard let id = raw?.trimmingCharacters(in: .whitespacesAndNewlines), OutlookOAuth.validClientID(id) else { return nil }
        return id.allSatisfy { $0 == "0" || $0 == "-" } ? nil : id
    }

    /// The id to sign in with, and where it came from: a usable override first, then the built-in one, else nil.
    public static func resolve(override: String?, builtIn: String?) -> (id: String, source: Source)? {
        if let id = usable(override) { return (id, .override) }
        if let id = usable(builtIn) { return (id, .builtIn) }
        return nil
    }
}

extension OAuthConfiguration {
    /// Outlook.com and Microsoft 365 IMAP: the `common` authority (personal and work accounts), the Exchange Online
    /// IMAP scope, SMTP.Send for Send (2 December 2026; an account signed in before then signs in again to send) and
    /// offline access for a refresh token. A public client: PKCE, no secret.
    /// A personal address (Outlook.com, Hotmail, Live, MSN) uses the `consumers` authority, so a registration limited to
    /// personal Microsoft accounts works too (Entra refuses `common` for those, AADSTS9002331).
    public static func outlookIMAP(clientID: String, username: String = "", redirectURI: URL = OutlookOAuth.redirectURI) -> OAuthConfiguration {
        let tenant = OutlookOAuth.isPersonal(username) ? "consumers" : "common"
        let authority = "https://login.microsoftonline.com/\(tenant)/oauth2/v2.0"
        return OAuthConfiguration(clientID: clientID, clientSecret: nil,
                                  authorizationEndpoint: URL(string: "\(authority)/authorize")!,
                                  tokenEndpoint: URL(string: "\(authority)/token")!,
                                  scopes: ["https://outlook.office.com/IMAP.AccessAsUser.All", "https://outlook.office.com/SMTP.Send",
                                           "offline_access"],
                                  redirectURI: redirectURI, authorizationParameters: ["prompt": "select_account"])
    }
}

extension OutlookOAuth {
    /// Microsoft's personal (consumer) mail domains, including country variants such as outlook.fr and hotmail.co.uk.
    public static func isPersonal(_ address: String) -> Bool {
        guard let domain = address.lowercased().split(separator: "@").last.map(String.init), address.contains("@") else { return false }
        let first = domain.split(separator: ".").first.map(String.init) ?? ""
        return ["outlook", "hotmail", "live", "msn", "windowslive", "passport"].contains(first)
    }
}
