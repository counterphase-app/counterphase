// "Test the connection" in onboarding and Settings → Accounts: log in on the read guard, list the folders, log out.
// Nothing is selected, fetched or changed; the password is used for this one login and not stored here.

import CounterphaseStore
import Foundation
import ToplineCore
import ToplineSources

public struct ConnectionTestResult: Sendable, Hashable {
    /// The login worked.
    public var ok: Bool
    /// Configured folders the server has, and the ones it lacks (skipped at sync time, never created).
    public var found: [String]
    public var missing: [String]
    /// Every selectable folder on the server, for the folder list in Settings.
    public var serverFolders: [String]
    /// The kind of failure in plain words, never server text.
    public var error: String?
    /// RFC 6154 special-use folders the listing named (Sent, Archive, Junk, Trash, Drafts, All Mail…), by role: the real
    /// names on localised servers ("Corbeille", "[Google Mail]/Gesendet") from the first login, before any sync.
    public var specialUse: [FolderRole: String] = [:]
    /// The listed folders that "All folders" would show (not the inbox, done folders or server views).
    public var filedFolders: [String] = []
    /// The failure may pass by itself: no connection, a dropped one, an answer that could not be used, or a brand-new
    /// OAuth token the mailbox does not accept yet. Not a wrong password, a missing login or a refused folder.
    public var transient = false

    public init(ok: Bool, found: [String] = [], missing: [String] = [], serverFolders: [String] = [], error: String? = nil) {
        self.ok = ok; self.found = found; self.missing = missing; self.serverFolders = serverFolders; self.error = error
    }
}

/// The read-only connection check. The app uses `MailConnectionTester()`; tests pass a scripted wire.
public protocol ConnectionTesting: Sendable {
    func test(_ account: MailAccount, password: String) async -> ConnectionTestResult
    /// The same check with any login (an Outlook OAuth token after sign-in).
    func test(_ account: MailAccount, login: MailLogin) async -> ConnectionTestResult
}

extension ConnectionTesting {
    public func test(_ account: MailAccount, login: MailLogin) async -> ConnectionTestResult {
        guard case .password(let p) = login else { return ConnectionTestResult(ok: false, error: "this check needs a password") }
        return await test(account, password: p)
    }
}

public struct MailConnectionTester: ConnectionTesting {
    package typealias Connector = @Sendable (MailAccount) async throws -> any MailWire
    private let connect: Connector

    public init() {
        connect = { account in try await NIOTSMailWire.connect(host: account.host, port: account.port) }
    }

    package init(connector: @escaping Connector) { connect = connector }

    public func test(_ account: MailAccount, password: String) async -> ConnectionTestResult {
        await test(account, login: .password(password))
    }

    public func test(_ account: MailAccount, login: MailLogin) async -> ConnectionTestResult {
        guard !login.isEmpty else { return ConnectionTestResult(ok: false, error: MailSyncError.missingPassword.description) }
        do {
            var s = try await ReadOnlySession.open(try await connect(account), username: account.username, login: login)
            // The listing with its special-use attributes (7 December 2026), so Junk, Trash and Drafts are known by
            // attribute on localised servers from the first login.
            let listed = ((try? await s.folders()) ?? [])
                .filter { !$0.attributes.contains("\\noselect") && !$0.attributes.contains("\\nonexistent") }
            await s.close()
            let names = listed.map(\.name)
            let keys = Set(names.map(MailSync.folderKey))
            let configured = account.folders.map(\.name)
            var result = ConnectionTestResult(ok: true, found: configured.filter { keys.contains(MailSync.folderKey($0)) },
                                              missing: names.isEmpty ? [] : configured.filter { !keys.contains(MailSync.folderKey($0)) },
                                              serverFolders: names.sorted())
            result.specialUse = SpecialUse.map(listed)
            result.filedFolders = FeedFolders.discover(listed, account: account)
            return result
        } catch {
            var result = ConnectionTestResult(ok: false, error: Self.plain(error, login: login, provider: account.provider))
            result.transient = Self.isTransient(error, login: login)
            return result
        }
    }

    /// Whether a failed check may pass if tried again shortly (see `ConnectionTestResult.transient`).
    static func isTransient(_ error: any Error, login: MailLogin) -> Bool {
        guard let e = error as? SourceError else { return false }
        switch e {
        case .unauthorised:
            if case .bearer = login { return true }   // Exchange Online takes a moment to accept a new token
            return false
        case .transient, .notConnected, .invalidResponse: return true
        case .permissionDenied, .unsupported: return false
        }
    }

    /// Why the check failed, as the words that follow "That did not work: " in onboarding and Settings → Accounts (no
    /// capital, no full stop). It names what to try next and never carries server text. The sync log keeps the fixed
    /// technical form (`MailSync.describe`), which Needs a hand reads.
    static func plain(_ error: any Error, login: MailLogin, provider: MailAccount.Provider) -> String {
        switch error {
        case let e as MailSyncError:
            return e.description
        case let refusal as ReadGuard.Refusal:
            return refusal.description
        case let e as SourceError:
            switch e {
            case .unauthorised:
                if case .bearer = login {
                    return "Microsoft signed you in, but the mailbox refused the login. IMAP may be switched off for this account"
                }
                switch provider {
                case .gmail: return "Google refused the login. Check the address, and use an app password, not your Google password"
                case .icloud: return "Apple refused the login. Check the address, and use an app-specific password, not your Apple Account password"
                case .outlook, .other: return "the server refused the login. Check the address and the password"
                }
            case .transient, .notConnected:
                // No connection, a dropped one, or a server that closed the session (ToplineSources `MailConnection`).
                return "the mail server could not be reached. Check your connection and try again"
            case .invalidResponse, .permissionDenied, .unsupported:
                return "the mail server gave an answer Counterphase could not use. Try again in a moment"
            }
        default:
            return "the login did not work"
        }
    }
}

extension ConnectionTestResult {
    /// Keeps what the listing said for the account (special-use names and the filed folders), as a sync would, so the
    /// folder sheet and the first sync know them at once. Nothing when the listing was empty.
    public func remember(account: String, in store: CounterphaseStore) {
        guard ok, !serverFolders.isEmpty else { return }
        try? SpecialUse.save(specialUse, account: account, in: store)
        try? FeedFolders.saveDiscovered(filedFolders, account: account, in: store)
    }
}
