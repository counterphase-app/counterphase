// Spending from order mail (the side panel's Spending section, 3 December 2026): the amount an order confirmation or
// receipt states, read by code on this Mac from mail Counterphase already holds, and totals for this week and this month
// per currency. An estimate: one amount per order (the confirmation, not the shipping and delivery mails that repeat it),
// refunds and returns left out, nothing converted between currencies. Nothing is fetched and nothing leaves the Mac.

import Foundation

/// An amount in minor units (pence, cents) and its ISO currency code.
public struct OrderAmount: Codable, Sendable, Hashable {
    public var minor: Int64
    public var currency: String
    public init(minor: Int64, currency: String) { self.minor = minor; self.currency = currency }

    /// "£45.99", "€12.50", "CHF 30.00".
    public var text: String { OrderSpending.format(minor, currency: currency) }
}

/// One order and what it cost.
public struct SpendingOrder: Sendable, Hashable, Identifiable {
    public var msgId: Int64
    public var merchant: String
    public var subject: String
    public var ts: Timestamp
    public var amount: OrderAmount
    public var id: Int64 { msgId }
    public init(msgId: Int64, merchant: String, subject: String, ts: Timestamp, amount: OrderAmount) {
        self.msgId = msgId; self.merchant = merchant; self.subject = subject; self.ts = ts; self.amount = amount
    }
}

/// Totals per currency (minor units), with the orders behind them, newest first.
public struct SpendingPeriod: Sendable, Equatable {
    public var totals: [String: Int64]
    public var orders: [SpendingOrder]
    public init(totals: [String: Int64] = [:], orders: [SpendingOrder] = []) { self.totals = totals; self.orders = orders }
    public var isEmpty: Bool { orders.isEmpty }
    /// "£52.49 · €12.50": the largest currency first.
    public var text: String {
        totals.sorted { $0.value != $1.value ? $0.value > $1.value : $0.key < $1.key }
            .map { OrderSpending.format($0.value, currency: $0.key) }.joined(separator: " · ")
    }
}

public struct SpendingTotals: Sendable, Equatable {
    public var week: SpendingPeriod
    public var month: SpendingPeriod
    public init(week: SpendingPeriod = SpendingPeriod(), month: SpendingPeriod = SpendingPeriod()) { self.week = week; self.month = month }
}

public enum OrderSpending {
    /// How far back the mail is read: the start of this month or of this week, whichever is earlier.
    public static func since(now: Date, calendar: Calendar) -> Date {
        let week = calendar.dateInterval(of: .weekOfYear, for: now)?.start ?? now
        let month = calendar.dateInterval(of: .month, for: now)?.start ?? now
        return min(week, month)
    }

    // MARK: Reading an amount

    /// Labels in order of trust: a paid or grand total first, then a plain "Total" (never a subtotal).
    static let strongLabel = try! NSRegularExpression(pattern:
        #"(grand total|order total|total paid|amount paid|total charged|you paid|payment total|total \(inc|total incl|total amount|"#
        + #"montant total|total ttc|importe total|total pagado|gesamtbetrag|gesamtsumme|totale ordine|importo totale)"#,
        options: [.caseInsensitive])
    static let plainLabel = try! NSRegularExpression(pattern: #"(?<![a-z])(?<!sub)(?<!sub-)(?<!sub )(total|summe|totale)\b"#,
                                                     options: [.caseInsensitive])
    /// A currency then a number, or a number then a currency.
    static let money = try! NSRegularExpression(pattern:
        #"(?:(US\$|C\$|A\$|£|€|\$|CHF|EUR|GBP|USD|Fr\.)\s?(\d{1,3}(?:[.,\x{A0} ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?))"#
        + #"|(?:(\d{1,3}(?:[.,\x{A0} ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s?(€|£|CHF|EUR|GBP|USD|Fr\.))"#,
        options: [.caseInsensitive])
    static let refund = try! NSRegularExpression(pattern:
        #"\b(refund(ed)?|your return|return (label|received|request|confirmed)|remboursement|reembolso|erstattung|rimborso|r[üu]cksendung)\b"#,
        options: [.caseInsensitive])
    static let orderNumber = try! NSRegularExpression(pattern:
        #"(?:order|commande|pedido|bestellung|ordine)\s*(?:number|no\.?|n[°o]|#|:)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,24})"#,
        options: [.caseInsensitive])

    static func code(_ symbol: String) -> String {
        switch symbol.uppercased() {
        case "£", "GBP": "GBP"
        case "€", "EUR": "EUR"
        case "$", "US$", "USD": "USD"
        case "C$": "CAD"
        case "A$": "AUD"
        case "CHF", "FR.": "CHF"
        default: symbol.uppercased()
        }
    }

    /// "1,234.56", "1.234,56", "12,50", "1 234,56" → minor units. Nil when it is not a sensible price.
    static func minor(_ raw: String) -> Int64? {
        var s = raw.replacingOccurrences(of: "\u{00A0}", with: "").replacingOccurrences(of: " ", with: "")
        let comma = s.lastIndex(of: ","), dot = s.lastIndex(of: ".")
        var decimals = ""
        if let c = comma, let d = dot {
            let sep = max(c, d)
            decimals = String(s[s.index(after: sep)...])
            s = String(s[..<sep])
        } else if let sep = comma ?? dot {
            let tail = s[s.index(after: sep)...]
            if tail.count <= 2 { decimals = String(tail); s = String(s[..<sep]) }      // a decimal part
        }
        let whole = s.filter(\.isNumber)
        guard !whole.isEmpty, whole.count <= 7, let units = Int64(whole) else { return nil }
        let cents = decimals.isEmpty ? 0 : Int64(decimals.count == 1 ? decimals + "0" : String(decimals.prefix(2))) ?? 0
        let value = units * 100 + cents
        return value > 0 ? value : nil
    }

    /// Every amount in a stretch of text, in order.
    static func amounts(_ text: String) -> [(range: NSRange, amount: OrderAmount)] {
        let ns = text as NSString
        return money.matches(in: text, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            let sym = m.range(at: 1).location != NSNotFound ? m.range(at: 1) : m.range(at: 4)
            let num = m.range(at: 2).location != NSNotFound ? m.range(at: 2) : m.range(at: 3)
            guard sym.location != NSNotFound, num.location != NSNotFound, let v = minor(ns.substring(with: num)) else { return nil }
            return (m.range, OrderAmount(minor: v, currency: code(ns.substring(with: sym))))
        }
    }

    /// The first amount within a short reach after each label match; the largest at the best label level wins.
    static func labelled(_ text: String, _ label: NSRegularExpression) -> OrderAmount? {
        let ns = text as NSString
        var found: [OrderAmount] = []
        for m in label.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            let start = m.range.location + m.range.length
            let reach = NSRange(location: start, length: min(48, ns.length - start))
            guard reach.length > 0, let first = amounts(ns.substring(with: reach)).first else { continue }
            found.append(first.amount)
        }
        return found.max { $0.minor < $1.minor }
    }

    /// The order's total as the mail states it, or nil. A labelled total wins; otherwise a lone amount in the subject or
    /// the opening lines of a receipt.
    public static func amount(subject: String, text: String, receipt: Bool) -> OrderAmount? {
        let body = String(text.prefix(20_000))
        let all = subject + "\n" + body
        if let a = labelled(all, strongLabel) ?? labelled(all, plainLabel) { return a }
        guard receipt else { return nil }
        let opening = subject + "\n" + String(body.prefix(400))
        let distinct = Set(amounts(opening).map(\.amount))
        return distinct.count == 1 ? distinct.first : nil
    }

    // MARK: Orders and totals

    /// One order per order number (else per sender and amount), from the first mail that states its amount. Refunds and
    /// returns are left out; delivery mail counts only when it reads as an order.
    /// `number` gives the order number an earlier reading of the mail's text found, for mail whose text is gone.
    public static func orders(_ mail: [TrackerMail], cache: ((Int64) -> OrderAmount??)? = nil,
                              number stored: ((Int64) -> String?)? = nil,
                              store: ((Int64, OrderAmount?) -> Void)? = nil) -> [SpendingOrder] {
        var seen = Set<String>()
        var out: [SpendingOrder] = []
        for m in mail.sorted(by: { $0.ts != $1.ts ? $0.ts < $1.ts : $0.id < $1.id }) where m.junk != true {
            let subject = m.subject ?? "", text = [m.snippet ?? "", m.text ?? ""].joined(separator: "\n")
            let head = subject + "\n" + (m.snippet ?? "")
            if refund.firstMatch(in: head, range: NSRange(location: 0, length: (head as NSString).length)) != nil { continue }
            let receipt = m.category == "receipt"
            if !receipt && Trackers.stages.last?.2.search(head) == nil && orderNumber.firstMatch(in: head, range: NSRange(location: 0, length: (head as NSString).length)) == nil {
                continue
            }
            let amount: OrderAmount?
            if let hit = cache?(m.id) { amount = hit } else {
                amount = Self.amount(subject: subject, text: text, receipt: receipt)
                store?(m.id, amount)
            }
            guard let amount else { continue }
            let sender = (m.fromAddr ?? "").split(separator: "@").last.map(String.init) ?? ""
            let number = Self.orderNumber(m) ?? stored?(m.id)
            let key = number.map { "n:" + $0 } ?? "a:\(sender):\(amount.currency):\(amount.minor)"
            guard seen.insert(key).inserted else { continue }
            let merchant = (m.fromName?.isEmpty == false ? m.fromName! : sender)
            out.append(SpendingOrder(msgId: m.id, merchant: merchant, subject: subject, ts: m.ts, amount: amount))
        }
        return out
    }

    /// The order number in the mail's subject, snippet or the opening of its text.
    public static func orderNumber(_ m: TrackerMail) -> String? {
        number((m.subject ?? "") + "\n" + (m.snippet ?? "") + "\n" + (m.text ?? "").prefix(2000))
    }

    static func number(_ text: String) -> String? {
        let ns = text as NSString
        guard let m = orderNumber.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
        let n = ns.substring(with: m.range(at: 1)).uppercased()
        return n.contains(where: \.isNumber) ? n : nil
    }

    /// This week (the calendar's own first weekday) and this month, per currency.
    public static func totals(_ orders: [SpendingOrder], now: Date, calendar: Calendar) -> SpendingTotals {
        func period(_ unit: Calendar.Component) -> SpendingPeriod {
            guard let range = calendar.dateInterval(of: unit, for: now) else { return SpendingPeriod() }
            let inside = orders.filter { o in
                let d = Date(timeIntervalSince1970: TimeInterval(o.ts))
                return d >= range.start && d < range.end && d <= now.addingTimeInterval(60)
            }.sorted { $0.ts > $1.ts }
            var totals: [String: Int64] = [:]
            for o in inside { totals[o.amount.currency, default: 0] += o.amount.minor }
            return SpendingPeriod(totals: totals, orders: inside)
        }
        return SpendingTotals(week: period(.weekOfYear), month: period(.month))
    }

    /// "£1,234.50", "€12.50", "CHF 30.00", in British style.
    public static func format(_ minor: Int64, currency: String) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.numberStyle = .currency
        f.currencyCode = currency
        f.minimumFractionDigits = 2
        f.maximumFractionDigits = 2
        return f.string(from: NSDecimalNumber(value: Double(minor) / 100)) ?? "\(currency) \(Double(minor) / 100)"
    }
}
