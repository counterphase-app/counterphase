// The data-protection keychain with a verified move from the file-based keychain: copy → read back → delete, the old
// copy kept on any failure, and a build without the entitlement staying on the file-based keychain. In-memory
// backends; one round trip on the real keychain for whichever path this test runner gets.

import Foundation
import Security
import Testing
@testable import ToplineSecrets

final class MemoryKeychain: KeychainBackend, @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String: Data]
    /// Every call fails as a build without the entitlement does.
    var unavailable = false
    /// Writes are stored altered, so a read-back does not match.
    var corruptsWrites = false
    var failsDelete = false

    init(_ items: [String: String] = [:]) { self.items = items.mapValues { Data($0.utf8) } }

    private func check() throws { if unavailable { throw KeychainStore.KeychainError.unexpectedStatus(errSecMissingEntitlement) } }
    func get(_ account: String) throws -> Data? { try check(); return lock.withLock { items[account] } }
    func set(_ value: Data, for account: String) throws {
        try check()
        lock.withLock { items[account] = corruptsWrites ? value + Data([0]) : value }
    }
    func delete(_ account: String) throws {
        try check()
        if failsDelete { throw KeychainStore.KeychainError.unexpectedStatus(errSecIO) }
        lock.withLock { _ = items.removeValue(forKey: account) }
    }
    func names() throws -> [String] { try check(); return lock.withLock { Array(items.keys) } }
    var snapshot: [String: String] { lock.withLock { items.mapValues { String(decoding: $0, as: UTF8.self) } } }
}

private func store(_ modern: MemoryKeychain, _ legacy: MemoryKeychain) -> KeychainStore {
    KeychainStore(service: "test", useDataProtectionKeychain: true, migrateFromLegacy: true, modern: modern, legacy: legacy)
}

@Suite struct KeychainMigrationTests {
    @Test func aLegacyItemMovesOnFirstRead() throws {
        let modern = MemoryKeychain(), legacy = MemoryKeychain(["imap:someone@example.test": "app-password"])
        let k = store(modern, legacy)
        #expect(try k.get("imap:someone@example.test") == "app-password")
        #expect(modern.snapshot == ["imap:someone@example.test": "app-password"])
        #expect(legacy.snapshot.isEmpty)
        #expect(try k.get("imap:someone@example.test") == "app-password")
    }

    @Test func aFailedReadBackKeepsTheOldCopy() throws {
        let modern = MemoryKeychain(), legacy = MemoryKeychain(["apikey.counterphase.anthropic": "sk-test"])
        modern.corruptsWrites = true
        let k = store(modern, legacy)
        #expect(try k.get("apikey.counterphase.anthropic") == "sk-test")
        #expect(legacy.snapshot["apikey.counterphase.anthropic"] == "sk-test")
        #expect(k.migrateLegacyItems() == KeychainStore.MigrationReport(moved: 0, kept: 1, unavailable: false))
    }

    @Test func migratingEverythingIsVerifiedAndRunsOnce() throws {
        let modern = MemoryKeychain(), legacy = MemoryKeychain(["a": "1", "b": "2", "personal-agent.hermes": String(repeating: "ab", count: 32)])
        let k = store(modern, legacy)
        #expect(k.migrateLegacyItems() == KeychainStore.MigrationReport(moved: 3, kept: 0, unavailable: false))
        #expect(legacy.snapshot.isEmpty && modern.snapshot.count == 3)
        #expect(k.migrateLegacyItems() == KeychainStore.MigrationReport())
        #expect(try k.accountNames() == ["a", "b", "personal-agent.hermes"])
    }

    @Test func anInterruptedMoveFinishesOnlyWhenTheCopiesMatch() throws {
        let modern = MemoryKeychain(["a": "1", "b": "other"]), legacy = MemoryKeychain(["a": "1", "b": "2"])
        let k = store(modern, legacy)
        #expect(k.migrateLegacyItems() == KeychainStore.MigrationReport(moved: 1, kept: 1, unavailable: false))
        #expect(legacy.snapshot == ["b": "2"])
    }

    @Test func aBuildWithoutTheEntitlementStaysOnTheFileKeychain() throws {
        let modern = MemoryKeychain(), legacy = MemoryKeychain(["a": "1"])
        modern.unavailable = true
        let k = store(modern, legacy)
        #expect(k.isUsingLegacyFallback)
        #expect(try k.get("a") == "1")
        try k.set("2", for: "b")
        #expect(legacy.snapshot == ["a": "1", "b": "2"])
        #expect(k.migrateLegacyItems().unavailable)
        try k.delete("a")
        #expect(legacy.snapshot == ["b": "2"])
    }

    @Test func writesGoToTheNewKeychainAndClearTheOldCopy() throws {
        let modern = MemoryKeychain(), legacy = MemoryKeychain(["a": "old"])
        let k = store(modern, legacy)
        try k.set("new", for: "a")
        #expect(modern.snapshot == ["a": "new"] && legacy.snapshot.isEmpty)
        #expect(try k.get("a") == "new")
        try k.delete("a")
        #expect(modern.snapshot.isEmpty)
    }

    @Test func counterphaseUsesTheDataProtectionKeychainWithMigration() {
        let k = KeychainStore.counterphase
        #expect(k.service == "dev.mpuricelli.counterphase" && k.useDataProtectionKeychain && k.migrateFromLegacy)
    }

    /// The real keychain: under `swift test` the data-protection keychain is usually refused (no entitlement), so this
    /// proves the fallback; in a signed runner it proves the new path. Either way the value round-trips.
    @Test func realKeychainRoundTrips() throws {
        let k = KeychainStore(service: "app.counterphase.tests.\(UUID().uuidString)", useDataProtectionKeychain: true, migrateFromLegacy: true)
        defer { try? k.delete("probe") }
        try k.set("value-1", for: "probe")
        #expect(try k.get("probe") == "value-1")
        #expect(try k.accountNames() == ["probe"])
        try k.delete("probe")
        #expect(try k.get("probe") == nil)
    }
}
