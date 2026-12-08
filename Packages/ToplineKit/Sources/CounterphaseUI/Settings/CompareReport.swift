// Settings → Models → Compare: each classifier with rows in the `classification` table (the primary and any shadow)
// measured against behaviour only, as the prototype's `nclib/shadow.py report`. Truth is what the reader did: replied
// (in the mailbox), pinned, opened here, taught as mattering, or drafted a reply. Aggregates only; no mail text.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

public struct CompareRow: Sendable, Hashable, Identifiable {
    public var classifier: String
    public var shadow: Bool
    /// Mail this classifier labelled.
    public var labelled: Int
    /// Of the labelled mail the reader replied to: how many it flagged (needs reply or action), and how many there were.
    public var repliedCaught: Int
    public var replied: Int
    /// Labelled mail the reader engaged with, and the share this classifier flagged.
    public var engaged: Int
    public var surfacedEngaged: Int?
    /// Labelled mail at least two days old with no engagement, and the share this classifier flagged anyway.
    public var ignored: Int
    public var flaggedIgnored: Int?
    public var flaggedPerDay: Double
    public var medianLatencyMs: Int?
    /// Rows where at least one question was abstained.
    public var abstentions: Int
    public var isLocal: Bool
    public var id: String { classifier + (shadow ? "#shadow" : "") }

    public var repliedMissed: Int { replied - repliedCaught }
}

public enum CompareReport {
    /// Feedback kinds that count as engagement (shadow.py `_engaged`, plus `act_*` in general).
    static let engagedKinds: Set<String> = ["open", "teach_imp", "act_reply_draft", "act_pin"]

    public struct Behaviour: Sendable, Hashable {
        public var replied: Set<Int64>
        public var engaged: Set<Int64>
        public var ts: [Int64: Timestamp]
        public init(replied: Set<Int64>, engaged: Set<Int64>, ts: [Int64: Timestamp]) {
            self.replied = replied; self.engaged = engaged.union(replied); self.ts = ts
        }
    }

    /// Flagged: the top `needs` answer is reply or action.
    static func flags(_ c: Classification) -> Bool { ["reply", "action"].contains(c.top("needs") ?? "none") }

    public static func compute(_ rows: [ClassificationStore.Row], behaviour b: Behaviour, now: Timestamp) -> [CompareRow] {
        let groups = Dictionary(grouping: rows) { "\($0.classification.classifier.rawValue)|\($0.shadow)" }
        return groups.values.map { group in
            let first = group[0]
            let ids = Set(group.map(\.messageID))
            let flagged = Set(group.filter { flags($0.classification) }.map(\.messageID))
            let replied = b.replied.intersection(ids), engaged = b.engaged.intersection(ids)
            let settled = Set(ids.filter { now - (b.ts[$0] ?? now) > 2 * 86_400 })
            let ignored = settled.subtracting(engaged)
            let pct: (Int, Int) -> Int? = { n, d in d == 0 ? nil : Int((100 * Double(n) / Double(d)).rounded()) }
            let times = ids.compactMap { b.ts[$0] }
            let days = max(1, Double(now - (times.min() ?? now)) / 86_400)
            let latencies = group.map(\.classification.latencyMs).sorted()
            let id = first.classification.classifier.rawValue
            return CompareRow(classifier: id, shadow: first.shadow, labelled: ids.count,
                              repliedCaught: replied.intersection(flagged).count, replied: replied.count,
                              engaged: engaged.count, surfacedEngaged: pct(engaged.intersection(flagged).count, engaged.count),
                              ignored: ignored.count, flaggedIgnored: pct(ignored.intersection(flagged).count, ignored.count),
                              flaggedPerDay: Double(flagged.count) / days,
                              medianLatencyMs: latencies.isEmpty ? nil : latencies[latencies.count / 2],
                              abstentions: group.filter { !$0.classification.abstained.isEmpty }.count,
                              isLocal: !ClassifierSetting.Choice.hostedChoices.contains { id.hasPrefix($0.hosted!.kind.rawValue + "/") })
        }
        .sorted { ($0.shadow ? 1 : 0, $0.classifier) < ($1.shadow ? 1 : 0, $1.classifier) }
    }

    /// Behaviour from the store: decisions (replied, flagged), engagement events, message times.
    public static func behaviour(_ db: any DatabaseReader) throws -> Behaviour {
        try db.read { db in
            var replied = Set<Int64>(), engaged = Set<Int64>()
            for r in try Row.fetchAll(db, sql: """
                SELECT msg_id, json_extract(detail, '$.replied') AS replied, json_extract(detail, '$.flagged') AS flagged FROM decision
                """) {
                let id: Int64 = r["msg_id"]
                if (r["replied"] as Int?) == 1 { replied.insert(id) }
                if (r["flagged"] as Int?) == 1 { engaged.insert(id) }
            }
            let kinds = engagedKinds.map { "'\($0)'" }.joined(separator: ",")
            for id in try Int64.fetchAll(db, sql: """
                SELECT DISTINCT msg_id FROM feedback WHERE msg_id IS NOT NULL AND (kind IN (\(kinds)) OR kind LIKE 'act\\_%' ESCAPE '\\')
                """) { engaged.insert(id) }
            var ts: [Int64: Timestamp] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, ts FROM message") { ts[r["id"]] = r["ts"] }
            return Behaviour(replied: replied, engaged: engaged, ts: ts)
        }
    }

    public static func load(_ store: CounterphaseStore, now: Timestamp) async throws -> [CompareRow] {
        let rows = try await ClassificationStore(store.db).rows()
        return compute(rows, behaviour: try behaviour(store.db), now: now)
    }
}
