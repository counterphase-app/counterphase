import Foundation
import Security

/// Minimal generic-password Keychain wrapper for API keys and account credentials.
/// Values never leave this type except to the caller that asked; never log them.
///
/// With `useDataProtectionKeychain` items live in the data-protection keychain (TN3137: the modern macOS keychain,
/// `kSecUseDataProtectionKeychain`), readable only after first unlock, never synchronised and never migrated to
/// another device. With `migrateFromLegacy` an item still in the old file-based keychain is moved the first time it
/// is read (copy → read back → delete the old one; the old copy stays if any step fails), and `migrateLegacyItems()`
/// moves them all at once. A build that is not allowed to use the data-protection keychain (unsigned, `swift test`,
/// missing entitlement: `errSecMissingEntitlement`) keeps working on the file-based keychain; `isUsingLegacyFallback`
/// reports it.
public struct KeychainStore: Sendable {
    public let service: String
    public let useDataProtectionKeychain: Bool
    public let migrateFromLegacy: Bool
    let modern: any KeychainBackend
    let legacy: any KeychainBackend

    public init(service: String = "app.topline.secrets", useDataProtectionKeychain: Bool = false, migrateFromLegacy: Bool = false) {
        self.init(service: service, useDataProtectionKeychain: useDataProtectionKeychain, migrateFromLegacy: migrateFromLegacy,
                  modern: SecItemBackend(service: service, dataProtection: true),
                  legacy: SecItemBackend(service: service, dataProtection: false))
    }

    /// Tests pass in-memory backends to exercise the migration and fallback paths.
    public init(service: String, useDataProtectionKeychain: Bool, migrateFromLegacy: Bool,
                modern: any KeychainBackend, legacy: any KeychainBackend) {
        self.service = service
        self.useDataProtectionKeychain = useDataProtectionKeychain
        self.migrateFromLegacy = migrateFromLegacy
        self.modern = modern
        self.legacy = legacy
    }

    /// Counterphase's store: mail passwords, model API keys and personal-agent keys, in the data-protection keychain,
    /// moved from the file-based keychain on first read. Items saved by the app under its former name
    /// (`dev.mpuricelli.antiphase`) belong to that app's access group and are not read: the user enters them again.
    public static let counterphaseService = "dev.mpuricelli.counterphase"
    public static var counterphase: KeychainStore {
        KeychainStore(service: counterphaseService, useDataProtectionKeychain: true, migrateFromLegacy: true)
    }

    public enum KeychainError: Error, Equatable {
        case unexpectedStatus(OSStatus)
        case invalidData
    }

    /// True when the data-protection keychain refuses this build, so items stay in the file-based keychain.
    public var isUsingLegacyFallback: Bool {
        guard useDataProtectionKeychain else { return true }
        do { _ = try modern.names(); return false } catch { return Self.isUnavailable(error) }
    }

    public func set(_ value: String, for account: String) throws {
        guard useDataProtectionKeychain else { return try legacy.set(Data(value.utf8), for: account) }
        do {
            try modern.set(Data(value.utf8), for: account)
            if migrateFromLegacy { try? legacy.delete(account) }   // a stale old copy must not shadow the new value
        } catch where Self.isUnavailable(error) {
            try legacy.set(Data(value.utf8), for: account)
        }
    }

    public func get(_ account: String) throws -> String? {
        guard useDataProtectionKeychain else { return try legacy.get(account).map(Self.string) }
        let found: Data?
        do { found = try modern.get(account) } catch where Self.isUnavailable(error) {
            return try legacy.get(account).map(Self.string)
        }
        if let found { return try Self.string(found) }
        guard migrateFromLegacy, let old = try legacy.get(account) else { return nil }
        _ = migrate(account, value: old)
        return try Self.string(old)
    }

    public func delete(_ account: String) throws {
        guard useDataProtectionKeychain else { return try legacy.delete(account) }
        do { try modern.delete(account) } catch where Self.isUnavailable(error) {}
        if migrateFromLegacy || isUsingLegacyFallback { try legacy.delete(account) }
    }

    /// The account names saved under this service, sorted. Reads attributes only: values are never
    /// requested, so they cannot leak through this call (Settings → Your data lists names only).
    public func accountNames() throws -> [String] {
        guard useDataProtectionKeychain else { return try legacy.names().sorted() }
        var names: Set<String> = []
        do { names.formUnion(try modern.names()) } catch where Self.isUnavailable(error) {
            return try legacy.names().sorted()
        }
        if migrateFromLegacy { names.formUnion((try? legacy.names()) ?? []) }
        return names.sorted()
    }

    public struct MigrationReport: Sendable, Equatable {
        public var moved: Int = 0
        /// Items left in the file-based keychain because a step failed (they still work from there).
        public var kept: Int = 0
        /// The data-protection keychain is not available to this build; nothing was moved.
        public var unavailable = false
    }

    /// Moves every item of this service from the file-based keychain. Safe to run on every launch: once the old
    /// keychain is empty it does nothing.
    @discardableResult
    public func migrateLegacyItems() -> MigrationReport {
        var report = MigrationReport()
        guard useDataProtectionKeychain, migrateFromLegacy else { return report }
        if isUsingLegacyFallback { report.unavailable = true; return report }
        for account in (try? legacy.names()) ?? [] {
            guard let value = try? legacy.get(account) else { report.kept += 1; continue }
            if migrate(account, value: value) { report.moved += 1 } else { report.kept += 1 }
        }
        return report
    }

    /// Copy → read back and compare → delete the old copy. Any failure leaves the old copy where it was.
    private func migrate(_ account: String, value: Data) -> Bool {
        do {
            if let existing = try modern.get(account) {
                // Already copied (an earlier run stopped before deleting): only delete when the copy is identical.
                guard existing == value else { return false }
            } else {
                try modern.set(value, for: account)
                guard try modern.get(account) == value else { return false }
            }
            try legacy.delete(account)
            return true
        } catch {
            return false
        }
    }

    static func string(_ data: Data) throws -> String {
        guard let s = String(data: data, encoding: .utf8) else { throw KeychainError.invalidData }
        return s
    }

    /// The data-protection keychain is refused to this process (unsigned or missing entitlement).
    static func isUnavailable(_ error: any Error) -> Bool {
        guard case KeychainError.unexpectedStatus(let s) = error else { return false }
        return s == errSecMissingEntitlement || s == errSecNotAvailable
    }
}

/// One keychain: the data-protection keychain or the file-based one. Statuses other than success and not-found
/// throw `KeychainStore.KeychainError.unexpectedStatus`.
public protocol KeychainBackend: Sendable {
    func get(_ account: String) throws -> Data?
    func set(_ value: Data, for account: String) throws
    func delete(_ account: String) throws
    func names() throws -> [String]
}

struct SecItemBackend: KeychainBackend {
    let service: String
    let dataProtection: Bool

    func set(_ data: Data, for account: String) throws {
        let update: [String: Any] = [kSecValueData as String: data]
        let status = SecItemUpdate(query(account) as CFDictionary, update as CFDictionary)
        switch status {
        case errSecSuccess:
            return
        case errSecItemNotFound:
            var add = query(account)
            add[kSecValueData as String] = data
            if dataProtection {
                add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
                add[kSecAttrSynchronizable as String] = false
            } else {
                add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            }
            let addStatus = SecItemAdd(add as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw KeychainStore.KeychainError.unexpectedStatus(addStatus) }
        default:
            throw KeychainStore.KeychainError.unexpectedStatus(status)
        }
    }

    func get(_ account: String) throws -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data else { throw KeychainStore.KeychainError.invalidData }
            return data
        case errSecItemNotFound:
            return nil
        default:
            throw KeychainStore.KeychainError.unexpectedStatus(status)
        }
    }

    func delete(_ account: String) throws {
        let status = SecItemDelete(query(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainStore.KeychainError.unexpectedStatus(status) }
    }

    func names() throws -> [String] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        if dataProtection { q[kSecUseDataProtectionKeychain as String] = true }
        var result: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            let items = result as? [[String: Any]] ?? []
            return items.compactMap { $0[kSecAttrAccount as String] as? String }
        case errSecItemNotFound:
            return []
        default:
            throw KeychainStore.KeychainError.unexpectedStatus(status)
        }
    }

    private func query(_ account: String) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if dataProtection { q[kSecUseDataProtectionKeychain as String] = true }
        return q
    }
}

/// Well-known Keychain account names.
public enum SecretAccount {
    public static func apiKey(provider: String) -> String { "apikey.\(provider)" }
}
