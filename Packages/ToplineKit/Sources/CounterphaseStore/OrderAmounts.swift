// What order mail states it cost, kept beside the mail (Spending, 5 December 2026). The amount is read from the mail's
// full text, and that text is pruned once the mail leaves the inbox; this table is what the totals are read from after
// that, across relaunches. One row per mail whose text was read: an amount, or "states none".

import CounterphaseCore
import Foundation
import GRDB

/// One mail's reading: the amount its text states (nil when it states none) and its order number, when it gave one.
public struct StoredOrderAmount: Sendable, Equatable {
    public var msgID: Int64
    public var amount: OrderAmount?
    public var number: String?
    public init(msgID: Int64, amount: OrderAmount?, number: String? = nil) {
        self.msgID = msgID; self.amount = amount; self.number = number
    }
}

extension CounterphaseStore {
    /// The stored readings for these mails; mail whose text was never read has no entry.
    public func orderAmounts(ids: [Int64]) throws -> [Int64: StoredOrderAmount] {
        guard !ids.isEmpty else { return [:] }
        return try db.read { db in
            var out: [Int64: StoredOrderAmount] = [:]
            for chunk in stride(from: 0, to: ids.count, by: 200).map({ Array(ids[$0..<min($0 + 200, ids.count)]) }) {
                let marks = chunk.map { _ in "?" }.joined(separator: ",")
                for r in try Row.fetchAll(db, sql: "SELECT msg_id, minor, currency, number FROM order_amount WHERE msg_id IN (\(marks))",
                                          arguments: StatementArguments(chunk)) {
                    let minor: Int64? = r["minor"], currency: String? = r["currency"]
                    let amount = minor.flatMap { m in currency.map { OrderAmount(minor: m, currency: $0) } }
                    out[r["msg_id"]] = StoredOrderAmount(msgID: r["msg_id"], amount: amount, number: r["number"])
                }
            }
            return out
        }
    }

    /// Keeps these readings. A mail the store no longer has is skipped.
    public func saveOrderAmounts(_ readings: [StoredOrderAmount], at: Timestamp = Int(Date().timeIntervalSince1970)) throws {
        guard !readings.isEmpty else { return }
        try db.write { db in
            for r in readings {
                try db.execute(sql: """
                    INSERT INTO order_amount(msg_id, minor, currency, number, read_at)
                    SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM message WHERE id = ?)
                    ON CONFLICT(msg_id) DO UPDATE SET
                      minor = excluded.minor, currency = excluded.currency, number = excluded.number, read_at = excluded.read_at
                    """, arguments: [r.msgID, r.amount?.minor, r.amount?.currency, r.number, at, r.msgID])
            }
        }
    }
}
