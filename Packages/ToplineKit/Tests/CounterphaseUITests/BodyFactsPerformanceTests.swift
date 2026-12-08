// P1 regression test (5 December 2026): bodyFacts builds sender-name and domain lookups in one message scan instead of
// two unindexed queries per "needs you" mail, and skips reading body.raw when ParsedBodyCache already holds the entry.
// Synthetic data only (.test domains).

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
@testable import CounterphaseUI

@Suite struct BodyFactsPerformanceTests {
    @Test func singleScanBuildsAccurateLookupsAndStaysFastOnLargeInbox() throws {
        let store = try CounterphaseStore.inMemory()
        let total = 4_000
        let wantedCount = 150
        let baseTS = 1_700_000_000
        let rawMIME = Data("Content-Type: text/html; charset=utf-8\r\n\r\n<p>Hello</p>".utf8)

        try store.db.write { db in
            for i in 1...total {
                let domainIndex = i % 40
                let name = i % 10 == 0 ? "Sam Taylor" : "Sender \(i % 80)"
                let domain = (i % 10 == 0 && i % 20 == 0) ? "alt\(domainIndex)-example.test" : "dom\(domainIndex)-example.test"
                let addr = "user\(i % 7)@sub.\(domain)"
                try db.execute(sql: """
                    INSERT INTO message(id, mid, account, ts, from_name, from_addr, to_addrs, subject, snippet)
                    VALUES (?, ?, 'acct', ?, ?, ?, 'owner@example.test', 'Synthetic', 'Snippet')
                    """, arguments: [Int64(i), "m\(i)@example.test", baseTS + i * 10, name, addr])
            }
            for i in (total - wantedCount + 1)...total {
                try db.execute(sql: """
                    INSERT INTO body(msg_id, raw, text, kind, rich, attachments, truncated, fetched, account)
                    VALUES (?, ?, 'Plain body', 'html', 1, '[]', 0, ?, 'acct')
                    """, arguments: [Int64(i), rawMIME, baseTS])
            }
        }

        let wanted = Set(((total - wantedCount + 1)...total).map(Int64.init))
        let runtime = RuntimeStore(store)

        // First call: populates ParsedBodyCache and computes lookups in one scan.
        let t0 = ContinuousClock.now
        let facts = try runtime.bodyFacts(wanted)
        let firstElapsed = ContinuousClock.now - t0

        #expect(facts.count == wantedCount)
        #expect(firstElapsed < .seconds(2), "single-scan bodyFacts on \(total) messages should finish quickly, took \(firstElapsed)")

        // Verify accuracy for a message with shared display name and earlier domain history.
        let sampleID = Int64(total)  // i = 4000: divisible by 20 -> name = "Sam Taylor", domain = alt0-example.test
        let sample = try #require(facts[sampleID])
        #expect(sample.html?.contains("<p>Hello</p>") == true)
        #expect(sample.knownDomains.contains("alt0-example.test"))
        #expect(sample.knownDomains.contains("dom10-example.test"))
        // Messages with alt0-example.test occur when i % 40 == 0 (40, 80, ..., 3960) -> 99 earlier.
        #expect(sample.earlierFromDomain == 99)

        // Second call: all wanted IDs are cached, so body.raw must not be queried at all, and query count is O(1).
        let queries = LockIsolated<[String]>([])
        try store.db.read { db in
            db.trace { event in
                if case .statement(let st) = event { queries.withValue { $0.append(st.sql) } }
            }
        }
        defer { try? store.db.read { $0.trace(nil) } }
        _ = try runtime.bodyFacts(wanted)
        try store.db.read { $0.trace(nil) }

        let selects = queries.value.filter { $0.trimmingCharacters(in: .whitespacesAndNewlines).uppercased().hasPrefix("SELECT") }
        #expect(!selects.contains { $0.contains("b.raw") || $0.contains("SELECT msg_id, raw FROM body") },
                "cached reload must not select raw bodies: \(selects)")
        #expect(selects.count == 2, "expected 2 SELECTs regardless of wanted count (\(wantedCount)), got \(selects.count): \(selects)")
    }
}

private final class LockIsolated<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: Value
    init(_ value: Value) { _value = value }
    var value: Value { lock.withLock { _value } }
    func withValue(_ body: (inout Value) -> Void) { lock.withLock { body(&_value) } }
}
