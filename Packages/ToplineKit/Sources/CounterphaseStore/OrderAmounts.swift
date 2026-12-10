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

    /// Recent order / receipt / dispatch senders across all synced mail (including archived), for 100% local
    /// buy-reminder retailer matching. Groups by registrable domain, newest first.
    public func archivedOrderHints(limit: Int = 300) throws -> [OrderHistoryHint] {
        try db.read { db in
            let rows = try Row.fetchAll(db, sql: """
                SELECT from_name, from_addr, subject, snippet
                FROM message
                WHERE from_addr LIKE '%@%'
                  AND (
                    lower(subject) LIKE '%order%' OR lower(subject) LIKE '%receipt%' OR lower(subject) LIKE '%dispatch%'
                    OR lower(subject) LIKE '%shipped%' OR lower(subject) LIKE '%delivery%' OR lower(subject) LIKE '%invoice%'
                    OR lower(subject) LIKE '%commande%' OR lower(subject) LIKE '%facture%'
                    OR lower(subject) LIKE '%bestellung%' OR lower(subject) LIKE '%rechnung%'
                    OR lower(from_addr) LIKE 'order%@%' OR lower(from_addr) LIKE 'shop%@%' OR lower(from_addr) LIKE 'store%@%'
                  )
                ORDER BY ts DESC
                LIMIT ?
                """, arguments: [limit])
            var out: [OrderHistoryHint] = []
            var indexByDomain: [String: Int] = [:]
            for r in rows {
                let addr: String = r["from_addr"] ?? ""
                guard let domain = Self.retailerDomain(from: addr) else { continue }
                let fromName = ((r["from_name"] as String?) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let subject: String = r["subject"] ?? ""
                let snippet: String = r["snippet"] ?? ""
                let merchant = fromName.isEmpty ? domain : fromName
                // Subjects and bodies stay apart: the matcher trusts a subject far more than a body's footer.
                if let idx = indexByDomain[domain] {
                    if out[idx].subject.count < 400 { out[idx].subject += " " + subject }
                    if out[idx].text.count < 600 { out[idx].text += " " + snippet }
                    continue
                }
                indexByDomain[domain] = out.count
                out.append(OrderHistoryHint(merchant: merchant, domain: domain, text: snippet, subject: subject))
            }
            return out
        }
    }

    private static let ignoredMailDomains: Set<String> = [
        "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com",
        "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com",
        "yahoo.com", "yahoo.co.uk", "proton.me", "protonmail.com", "fastmail.com", "aol.com",
        "privaterelay.appleid.com", "appleid.com"
    ]

    private static let twoPartTLDs: Set<String> = [
        "co.uk", "org.uk", "ac.uk", "com.au", "co.nz", "co.jp", "com.br", "co.za"
    ]

    private static let relayTLDs: Set<String> = [
        "com", "net", "org", "uk", "fr", "de", "es", "it", "nl", "ch", "ca", "au", "eu", "io", "co", "shop", "store", "app"
    ]

    package static func retailerDomain(from address: String) -> String? {
        guard let at = address.lastIndex(of: "@") else { return nil }
        let local = address[..<at]
            .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "<\"'")))
            .lowercased()
        let host = address[address.index(after: at)...]
            .trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ">\"'")))
            .lowercased()
        if let reg = registrable(fromHost: host) {
            if !ignoredMailDomains.contains(reg) { return reg }
            // Apple Hide My Email relay: `<local>_at_<domain_with_underscores>_<token1>_<token2>@icloud.com`
            if reg == "icloud.com", let decoded = decodeHideMyEmailHost(local: local),
               let relayReg = registrable(fromHost: decoded), !ignoredMailDomains.contains(relayReg) {
                return relayReg
            }
        }
        return nil
    }

    private static func registrable(fromHost host: String) -> String? {
        let parts = host.split(separator: ".").map(String.init).filter { !$0.isEmpty }
        guard parts.count >= 2 else { return nil }
        let lastTwo = parts.suffix(2).joined(separator: ".")
        return (parts.count >= 3 && twoPartTLDs.contains(lastTwo))
            ? parts.suffix(3).joined(separator: ".")
            : lastTwo
    }

    private static func decodeHideMyEmailHost(local: String) -> String? {
        guard let marker = local.range(of: "_at_") else { return nil }
        let parts = local[marker.upperBound...].split(separator: "_").map(String.init)
        // A relay ends in two random token segments after the domain, so `meet_me_at_the_shop` (an ordinary address
        // that happens to hold "_at_") is not read as `the.shop`.
        guard parts.count >= 4 else { return nil }
        // Check two-part TLDs first (e.g. `co_uk`, `com_au`), then single-part TLDs (e.g. `com`, `uk`, `fr`).
        if parts.count >= 5 {
            for i in stride(from: parts.count - 4, through: 1, by: -1) {
                let pair = parts[i] + "." + parts[i + 1]
                if twoPartTLDs.contains(pair) {
                    return parts[0...(i + 1)].joined(separator: ".")
                }
            }
        }
        for i in stride(from: parts.count - 3, through: 1, by: -1) {
            if relayTLDs.contains(parts[i]) {
                return parts[0...i].joined(separator: ".")
            }
        }
        return nil
    }
}
