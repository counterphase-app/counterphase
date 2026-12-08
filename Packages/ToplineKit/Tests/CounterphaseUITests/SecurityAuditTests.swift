// Slice G: content-free security audit persistence, Settings → Privacy loading/clearing, and SafeOpen audit hook.

import Foundation
import Testing
@testable import CounterphaseCore
@testable import CounterphaseStore
@testable import CounterphaseUI

@Suite struct SecurityAuditTests {
    @Test func storePersistsDeduplicatesCapsAndClearsContentFreeAuditLog() throws {
        let store = try CounterphaseStore.inMemory()
        let first = SecurityAuditEntry(
            ts: 1_796_120_000,
            source: .mail,
            score: 75,
            signals: [.ignorePrevious, .hiddenHTML],
            action: .flagged,
            target: "mail:reader"
        )
        try store.appendSecurityAudit(first)
        // Duplicate within 60 seconds is collapsed.
        try store.appendSecurityAudit(SecurityAuditEntry(
            ts: 1_796_120_030,
            source: .mail,
            score: 75,
            signals: [.ignorePrevious, .hiddenHTML],
            action: .flagged,
            target: "mail:reader"
        ))
        #expect(try store.securityAuditLog().count == 1)

        // Entry after 60 seconds is kept.
        try store.appendSecurityAudit(SecurityAuditEntry(
            ts: 1_796_120_090,
            source: .handover,
            score: 80,
            signals: [.ignorePrevious],
            action: .blockedOneClickHandover,
            target: "agent:codex"
        ))
        let rows = try store.securityAuditLog()
        #expect(rows.count == 2)
        #expect(rows[0].source == .mail && rows[0].target == "mail:reader")
        #expect(rows[1].action == .blockedOneClickHandover && rows[1].target == "agent:codex")

        // Ring buffer caps at 200 entries.
        for i in 0..<210 {
            try store.appendSecurityAudit(SecurityAuditEntry(
                ts: Timestamp(1_796_121_000 + i * 120),
                source: .feed,
                score: 45,
                signals: [.markerLookalike],
                action: .flagged,
                target: "feed:reader"
            ))
        }
        #expect(try store.securityAuditLog().count == 200)

        try store.clearSecurityAuditLog()
        #expect(try store.securityAuditLog().isEmpty)
    }

    @MainActor
    @Test func settingsModelLoadsAndClearsSecurityAuditWithoutLeakingRawText() throws {
        let store = try CounterphaseStore.inMemory()
        let canary = "CANARY_SUBJECT_SECRET_4412"
        // Passing raw subject text as target is forced to "redacted" by SecurityAuditEntry.
        try store.appendSecurityAudit(SecurityAuditEntry(
            ts: 1_796_120_000,
            source: .mail,
            score: 65,
            signals: [.ignorePrevious],
            action: .flagged,
            target: canary
        ))

        let harness = try SettingsHarness(store: store)
        let model = harness.model
        #expect(model.securityAudit.count == 1)
        #expect(model.securityAudit[0].target == "redacted")

        let storedRaw = try store.setting("security.audit.log") ?? ""
        #expect(!storedRaw.contains(canary))

        model.clearSecurityAudit()
        #expect(model.securityAudit.isEmpty)
        #expect(try store.securityAuditLog().isEmpty)
    }

    @MainActor
    @Test func safeOpenRecordsContentFreeAuditWhenBlockingDisallowedScheme() {
        let previous = SafeOpen.onAudit
        defer { SafeOpen.onAudit = previous }

        let box = AuditBox()
        SafeOpen.onAudit = { entry in box.append(entry) }

        let canary = "CANARY_PROMPT_SECRET_8821"
        let bad = URL(string: "claude-cli://run?prompt=\(canary)")!
        let opened = SafeOpen.open(bad, provenance: .untrusted, opener: { _ in true })
        #expect(!opened)

        let recorded = box.snapshot()
        #expect(recorded.count == 1)
        #expect(recorded[0].action == .blockedLink)
        #expect(recorded[0].target == "scheme:claude-cli")
        #expect(!recorded[0].target.contains(canary))
    }
}

private final class AuditBox: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [SecurityAuditEntry] = []
    func append(_ entry: SecurityAuditEntry) {
        lock.lock(); defer { lock.unlock() }
        entries.append(entry)
    }
    func snapshot() -> [SecurityAuditEntry] {
        lock.lock(); defer { lock.unlock() }
        return entries
    }
}
