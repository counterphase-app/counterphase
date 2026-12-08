// S9 tests (5 December 2026): removing an account attempts each Keychain deletion independently, surfaces a plain
// warning when any deletion fails, and persists a cleanup record that clears when retried. Synthetic data only.

import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
import Foundation
import Testing
import ToplineSecrets
@testable import CounterphaseUI

@Suite struct AccountCredentialCleanupTests {
    final class ScriptedDeleter: MailCredentialDeleting, @unchecked Sendable {
        private let lock = NSLock()
        private var _failing: Set<String>
        private var _attempted: [String] = []

        init(failing: Set<String> = []) { _failing = failing }

        var attempted: [String] { lock.withLock { _attempted } }
        func setFailing(_ set: Set<String>) { lock.withLock { _failing = set } }

        struct SimulatedFailure: Error {}

        func deleteCredential(account: String) throws {
            let shouldFail: Bool = lock.withLock {
                _attempted.append(account)
                return _failing.contains(account)
            }
            if shouldFail { throw SimulatedFailure() }
        }
    }

    @Test func independentDeletionAttemptsBothKeysAndRetriesSucceed() throws {
        let store = try CounterphaseStore.inMemory()
        let outlook = MailAccount.outlook(username: "sam@example.test", clientID: "11111111-1111-1111-1111-111111111111", id: "outlook")
        let keys = CredentialCleanupStore.keychainAccounts(for: outlook)
        #expect(keys.count == 2, "Outlook account has both IMAP and OAuth Keychain entries")

        // Fail the first key (IMAP) and verify the second key (OAuth) is STILL attempted!
        let deleter = ScriptedDeleter(failing: [keys[0]])
        let failed = CredentialCleanupStore.removeCredentials(for: outlook, using: deleter)
        #expect(deleter.attempted == keys, "failure on the first Keychain key must not skip the second")
        #expect(failed == [keys[0]])

        // Record failure and verify retry clears it once Keychain recovers.
        try CredentialCleanupStore.record(failed, accountID: outlook.id, username: outlook.username, in: store)
        #expect(CredentialCleanupStore.load(from: store).count == 1)
        #expect(CredentialCleanupStore.load(from: store).first?.keychainAccounts == [keys[0]])

        deleter.setFailing([])
        let remaining = try CredentialCleanupStore.retryAll(in: store, using: deleter)
        #expect(remaining.isEmpty)
        #expect(CredentialCleanupStore.load(from: store).isEmpty)
    }

    @MainActor @Test func settingsReportsPlainNoticeAndRetriesPendingCleanup() throws {
        let store = try CounterphaseStore.inMemory()
        let outlook = MailAccount.outlook(username: "sam@example.test", clientID: "11111111-1111-1111-1111-111111111111", id: "outlook")
        try MailAccounts.save([outlook], to: store)
        let keys = CredentialCleanupStore.keychainAccounts(for: outlook)
        let deleter = ScriptedDeleter(failing: [keys[1]])

        let services = SettingsServices(
            store: store,
            secrets: NoopSecrets(),
            wiper: NoopSecrets(),
            connection: FakeConnection(),
            storedPassword: { _ in nil },
            saveAccount: { _, _ in },
            removeAccount: { id in
                let all = try MailAccounts.load(from: store)
                let failed = all.first(where: { $0.id == id }).map {
                    CredentialCleanupStore.removeCredentials(for: $0, using: deleter)
                } ?? []
                try MailAccounts.save(all.filter { $0.id != id }, to: store)
                if let a = all.first(where: { $0.id == id }), !failed.isEmpty {
                    try CredentialCleanupStore.record(failed, accountID: a.id, username: a.username, in: store)
                    throw CredentialRemovalError.leftInKeychain(failed)
                }
            },
            modelsChanged: {},
            preferencesChanged: {},
            profileChanged: {},
            afterWipe: {},
            models: { nil },
            installGLiNER: { _ in },
            detector: LocalServerDetector(),
            appleAvailable: { false },
            readPrototype: { try PrototypeImport.read(folder: $0) })

        let model = SettingsModel(services: services)
        model.removeAccount(outlook.id)
        #expect(model.accounts.isEmpty)
        #expect(model.pendingKeychainCleanups.count == 1)
        #expect(model.notice?.contains("Keychain") == true, "owner must be told plainly when Keychain cleanup fails")

        // Retry after Keychain succeeds.
        deleter.setFailing([])
        model.retryCredentialCleanup(using: deleter)
        #expect(model.pendingKeychainCleanups.isEmpty)
        #expect(model.notice?.contains("Removed the remaining saved credentials") == true)
    }

    struct NoopSecrets: SecretWriting, SecretWiping {
        func get(_ account: String) throws -> String? { nil }
        func set(_ secret: String, for account: String) throws {}
        func delete(_ account: String) throws {}
        func deleteAll() throws {}
    }
}
