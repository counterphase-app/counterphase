// The Tracking side panel's model (docs/briefs/counterphase-side-panel.md, v1, 2 December 2026): things on their way
// from CounterphaseCore.Trackers, grouped, with local marks (Received, Hide, Not a delivery) kept in `tracker_state`
// and never written to a mailbox. Trackers the rules are unsure of wait for the model ("Checking 1 more…"); with AI
// off they stay out. Item names come from the mail's markup or a checked model answer, cached per tracker key.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseStore

public enum TrackingGroup: String, CaseIterable, Sendable {
    case arriving, onTheWay, delivered, returns

    public var title: String {
        switch self {
        case .arriving: "Arriving"
        case .onTheWay: "On the way"
        case .delivered: "Delivered"
        case .returns: "Returns"
        }
    }

    /// What the group holds, for the header's hover.
    public var help: String {
        switch self {
        case .arriving: "Due today or tomorrow, out for delivery, or late"
        case .onTheWay: "Ordered or shipped, arriving later"
        case .delivered: "Delivered, or marked received here"
        case .returns: "Returns and refunds"
        }
    }
}

/// One local mark on a tracker.
public enum TrackerMark: String, Sendable {
    case received, hidden
}

/// A card as the panel shows it.
public struct TrackingCard: Identifiable, Sendable, Hashable {
    public var tracker: Tracker
    public var group: TrackingGroup
    /// Marked received here: shown as delivered.
    public var received: Bool
    public var receivedAt: Timestamp?
    public var id: String { tracker.key }
    public var title: String { tracker.title }
    public var delivered: Bool { received || tracker.delivered }
    public var late: Bool { tracker.late == true && !delivered }
    /// The timeline's filled stage: 2 Ordered … 5 Delivered.
    public var stage: Int { delivered ? 5 : max(2, tracker.rank) }

    /// "Home Goods · DPD", or the merchant's carrier alone when the title is the merchant.
    public var subtitle: String {
        var parts: [String] = []
        if tracker.item?.isEmpty == false { parts.append(tracker.merchant) }
        if !tracker.carrier.isEmpty { parts.append(tracker.carrier) }
        if !parts.isEmpty { return parts.joined(separator: " · ") }
        if tracker.kind == "return" { return tracker.rank >= 5 ? "Refund" : "Return" }
        return received ? "Marked received" : tracker.status
    }

    public var initial: String {
        let letters = tracker.merchant.unicodeScalars.first { CharacterSet.letters.contains($0) || CharacterSet.decimalDigits.contains($0) }
        return letters.map { String($0).uppercased() } ?? "•"
    }
}

/// What Undo puts back.
public struct TrackingUndo: Sendable, Equatable {
    public var label: String
    var key: String
    var previous: String?
    var previousAt: Timestamp?
    /// Further marks the same action set ("Clear delivered").
    var others: [Entry] = []

    struct Entry: Sendable, Equatable {
        var key: String
        var previous: String?
        var previousAt: Timestamp?
    }
}

/// The model's help for uncertain trackers and item names. The runtime sets it; nil means AI is off.
public struct TrackingReferee: Sendable {
    /// The classifier's verdict for one mail, or nil when it abstained or failed.
    public var classify: @Sendable (TrackerMail) async -> TrackerVerdict?
    /// A proposed item name (unchecked), or nil. Nil closure when no writing model is set up.
    public var name: (@Sendable (TrackerMail) async -> String?)?
    public init(classify: @escaping @Sendable (TrackerMail) async -> TrackerVerdict?, name: (@Sendable (TrackerMail) async -> String?)? = nil) {
        self.classify = classify; self.name = name
    }
}

@MainActor @Observable
public final class TrackingModel {
    /// The trackers from the Brief's content (all of them, sure and unsure).
    @ObservationIgnored var source: @MainActor () -> [Tracker] = { [] }
    @ObservationIgnored let store: TrackerStateStore?
    /// key → (state, at), as in `tracker_state`.
    private(set) var marks: [String: (state: String, at: Timestamp)] = [:]
    /// Keys the model is being asked about now.
    private(set) var asking: Set<String> = []
    /// Keys already asked this session (an abstention or failure is not asked again until relaunch).
    @ObservationIgnored private var asked: Set<String> = []
    @ObservationIgnored private var named: Set<String> = []
    @ObservationIgnored private var consulting = false
    public var referee: TrackingReferee?
    public var calendar: Calendar
    @ObservationIgnored var now: () -> Date
    public private(set) var undo: TrackingUndo?
    /// The Delivered group starts collapsed.
    public var deliveredOpen = false
    /// Keyboard focus is in the panel (⇧]); the selected card shows its actions.
    public private(set) var focused = false
    public private(set) var selection: String?
    /// Set by the shell: opens a tracker's mail; opens its tracking link (consent and the tracked-link warning apply).
    @ObservationIgnored public var openMail: @MainActor (Tracker) -> Void = { _ in }
    @ObservationIgnored public var openTrack: @MainActor (Tracker, URL) -> Void = { _, _ in }

    public init(store: TrackerStateStore? = nil, calendar: Calendar = .current, now: @escaping () -> Date = { Date() }) {
        self.store = store; self.calendar = calendar; self.now = now
        reloadMarks()
    }

    public func reloadMarks() {
        guard let store else { return }
        marks = (try? store.all()) ?? marks
    }

    // MARK: What shows

    var notDelivery: Set<String> {
        Set(marks.compactMap { k, v in k.hasPrefix("sender|") && v.state == "not_delivery" ? String(k.dropFirst(7)) : nil })
    }

    func verdict(_ key: String) -> TrackerVerdict? { marks[TrackerStateStore.Namespace.verdict(key)].flatMap { TrackerVerdict(rawValue: $0.state) } }
    func cachedName(_ key: String) -> String? {
        marks[TrackerStateStore.Namespace.name(key)].map(\.state).flatMap { $0.isEmpty ? nil : $0 }
    }

    // Keeping the panel short (Retention, 3 December 2026).
    /// A delivered parcel leaves the panel this long after it arrived (or was marked received).
    public static let deliveredKeep: TimeInterval = 48 * 3600
    /// A parcel with no news for this long leaves the panel (a tracker that stopped updating).
    public static let staleAfter: TimeInterval = 30 * 86_400

    /// Gone by itself: delivered more than 48 hours ago, or no news for 30 days. Hidden marks are separate.
    func expired(_ t: Tracker, now: Date) -> Bool {
        let at = now.timeIntervalSince1970
        let mark = marks[t.key]
        if mark?.state == TrackerMark.received.rawValue, let m = mark { return at - TimeInterval(m.at) > Self.deliveredKeep }
        if t.delivered { return at - TimeInterval(t.stageTimes?[5] ?? t.ts) > Self.deliveredKeep }
        return at - TimeInterval(t.ts) > Self.staleAfter
    }

    /// Trackers that may show: not hidden, not expired, not from a sender taught "not a delivery", and either sure or
    /// confirmed a parcel by the model. Items carry the cached name when the mail had none.
    public var trackers: [Tracker] {
        let taught = notDelivery
        let now = now()
        let list: [Tracker] = source().compactMap { t0 in
            var t = t0
            if let s = t.sender, taught.contains(s) { return nil }
            if marks[t.key]?.state == TrackerMark.hidden.rawValue { return nil }
            if expired(t, now: now) { return nil }
            if t.check != nil {
                guard verdict(t.key) == .parcel else { return nil }
                t.check = nil
            }
            if t.item == nil { t.item = cachedName(t.key) }
            return t
        }
        return Self.foldSameMerchantDuplicates(list)
    }

    /// Merges a generic merchant-only delivery update (e.g. "Argos · Out for delivery" with no item name) into the
    /// single open delivery from the same merchant within 10 days that has a product name ("Apple Mac mini Desktop"),
    /// keeping the product name and the more advanced delivery status.
    static func foldSameMerchantDuplicates(_ list: [Tracker]) -> [Tracker] {
        var result = list
        var absorbed = Set<Int>()
        for i in result.indices {
            guard !absorbed.contains(i) else { continue }
            let t = result[i]
            guard t.kind == "delivery", !t.merchant.isEmpty else { continue }
            let hasItem = !(t.item ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            guard !hasItem else { continue }
            let mKey = FactCheck.fold(t.merchant).trimmingCharacters(in: .whitespaces)
            let matches = result.indices.filter { j in
                guard j != i, !absorbed.contains(j) else { return false }
                let other = result[j]
                guard other.kind == "delivery", !other.merchant.isEmpty else { return false }
                guard FactCheck.fold(other.merchant).trimmingCharacters(in: .whitespaces) == mKey else { return false }
                let otherHasItem = !(other.item ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                guard otherHasItem else { return false }
                guard abs(t.ts - other.ts) <= 10 * 86_400 else { return false }
                return t.order.isEmpty || other.order.isEmpty || t.order.lowercased() == other.order.lowercased()
            }
            if matches.count == 1, let target = matches.first {
                var merged = result[target]
                if t.rank > merged.rank {
                    merged.rank = t.rank
                    merged.status = t.status
                    merged.ts = max(merged.ts, t.ts)
                }
                if merged.order.isEmpty { merged.order = t.order }
                if merged.carrier.isEmpty { merged.carrier = t.carrier }
                if merged.eta.isEmpty || (t.rank > result[target].rank && !t.eta.isEmpty) { merged.eta = t.eta }
                if merged.trackURL == nil { merged.trackURL = t.trackURL }
                if let times = t.stageTimes { merged.stageTimes = (merged.stageTimes ?? [:]).merging(times) { a, _ in a } }
                result[target] = merged
                absorbed.insert(i)
            }
        }
        return result.enumerated().compactMap { absorbed.contains($0.offset) ? nil : $0.element }
    }

    /// Unsure trackers still waiting for the model. Zero when AI is off: those stay out without a word.
    public var checking: Int {
        guard referee != nil else { return 0 }
        let taught = notDelivery
        return source().filter { t in
            t.check != nil && verdict(t.key) == nil && !(t.sender.map(taught.contains) ?? false) && marks[t.key]?.state != TrackerMark.hidden.rawValue
                && (asking.contains(t.key) || !asked.contains(t.key))
        }.count
    }

    public var cards: [TrackingCard] {
        let today = PyDate.from(timestamp: Timestamp(now().timeIntervalSince1970), in: calendar.timeZone)
        return trackers.map { t in
            let mark = marks[t.key], received = mark?.state == TrackerMark.received.rawValue
            return TrackingCard(tracker: t, group: Self.group(t, received: received, today: today), received: received,
                                receivedAt: received ? mark?.at : nil)
        }
    }

    /// Groups in the panel's order, each sorted, empty groups left out.
    public var groups: [(group: TrackingGroup, cards: [TrackingCard])] {
        let all = cards
        return TrackingGroup.allCases.compactMap { g in
            let list = all.filter { $0.group == g }
            guard !list.isEmpty else { return nil }
            return (g, Self.sorted(list, in: g))
        }
    }

    /// Cards in the order the keyboard walks them (the Delivered group only when open).
    public var navigable: [TrackingCard] {
        groups.flatMap { $0.group == .delivered && !deliveredOpen ? [] : $0.cards }
    }

    public var isEmpty: Bool { cards.isEmpty }

    /// The edge tab: "2 arriving", else "3 on the way", else "1 return", else nil (nothing to show).
    public var tabLabel: String? {
        let all = cards
        let arriving = all.filter { $0.group == .arriving }.count
        if arriving > 0 { return "\(arriving) arriving" }
        let onTheWay = all.filter { $0.group == .onTheWay }.count
        if onTheWay > 0 { return "\(onTheWay) on the way" }
        let returns = all.filter { $0.group == .returns }.count
        if returns > 0 { return returns == 1 ? "1 return" : "\(returns) returns" }
        return all.isEmpty ? nil : "Tracking"
    }

    static func group(_ t: Tracker, received: Bool, today: PyDate) -> TrackingGroup {
        if t.kind == "return" { return .returns }
        if received || t.rank >= 5 { return .delivered }
        if t.rank == 4 || t.late == true { return .arriving }
        if let d = PyDate(iso: t.eta), (0...1).contains(d.days - today.days) { return .arriving }
        return .onTheWay
    }

    static func sorted(_ cards: [TrackingCard], in group: TrackingGroup) -> [TrackingCard] {
        switch group {
        case .arriving, .onTheWay:
            // late first, then the soonest date; no date last; then newest news
            return stable(cards) { a, b in
                if a.late != b.late { return a.late }
                let ea = a.tracker.eta.isEmpty ? "9999" : a.tracker.eta, eb = b.tracker.eta.isEmpty ? "9999" : b.tracker.eta
                if ea != eb { return ea < eb }
                return a.tracker.ts > b.tracker.ts
            }
        case .delivered, .returns:
            return stable(cards) { $0.tracker.ts > $1.tracker.ts }
        }
    }

    static func stable(_ cards: [TrackingCard], _ less: (TrackingCard, TrackingCard) -> Bool) -> [TrackingCard] {
        cards.enumerated().sorted { a, b in less(a.element, b.element) || (!less(b.element, a.element) && a.offset < b.offset) }.map(\.element)
    }

    // MARK: Text

    /// "Arrives today", "Arrives tomorrow", "Fri 4 Dec", "Was due Mon"; nil when the mail stated no date or it arrived.
    public static func etaPhrase(_ card: TrackingCard, now: Date, calendar: Calendar) -> String? {
        let t = card.tracker
        guard !card.delivered, t.kind == "delivery", let eta = PyDate(iso: t.eta) else { return nil }
        let today = PyDate.from(timestamp: Timestamp(now.timeIntervalSince1970), in: calendar.timeZone)
        let diff = eta.days - today.days
        if diff < 0 || t.late == true {
            return "Was due " + format(eta, diff >= -6 ? "EEE" : "d MMM", calendar)
        }
        switch diff {
        case 0: return "Arrives today"
        case 1: return "Arrives tomorrow"
        default: return format(eta, "EEE d MMM", calendar)
        }
    }

    /// The timeline's four stages, each with its date when a mail showed it.
    public static func stages(_ card: TrackingCard, calendar: Calendar) -> [(name: String, reached: Bool, help: String)] {
        let t = card.tracker
        let names = [(2, "Ordered"), (3, "Shipped"), (4, t.status == "Ready to collect" ? "Ready to collect" : "Out for delivery"),
                     (5, card.received && !t.delivered ? "Received" : "Delivered")]
        return names.map { rank, name in
            let reached = card.stage >= rank
            var help = name
            if let ts = t.stageTimes?[rank] {
                help += " · " + format(PyDate.from(timestamp: ts, in: calendar.timeZone), "EEE d MMM", calendar)
            } else if rank == 5, card.received, let at = card.receivedAt {
                help += " · " + format(PyDate.from(timestamp: at, in: calendar.timeZone), "EEE d MMM", calendar)
            } else if !reached {
                help += " · not yet"
            }
            return (name, reached, help)
        }
    }

    /// The card's hover: the order number when the mail gave one, and what a click does.
    public static func cardHelp(_ card: TrackingCard) -> String {
        let order = card.tracker.order.isEmpty ? "" : "Order \(card.tracker.order) · "
        return order + "Opens the mail (↩)"
    }

    static func format(_ d: PyDate, _ pattern: String, _ calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = pattern
        var c = DateComponents()
        c.year = d.year; c.month = d.month; c.day = d.day; c.hour = 12
        return calendar.date(from: c).map(f.string(from:)) ?? d.iso
    }

    // MARK: Actions (local, with Undo)

    public func markReceived(_ t: Tracker) { setMark(t.key, TrackerMark.received.rawValue, label: "Marked received") }
    /// Remove: out of the panel for good (only here; the mail is not changed). Undo brings it back.
    public func hide(_ t: Tracker) { setMark(t.key, TrackerMark.hidden.rawValue, label: "Removed") }

    /// Clear delivered: every delivered card leaves the panel at once, with one Undo.
    public func clearDelivered() {
        let keys = cards.filter { $0.group == .delivered }.map(\.id)
        guard let first = keys.first else { return }
        let at = stamp
        let entries = keys.map { k in TrackingUndo.Entry(key: k, previous: marks[k]?.state, previousAt: marks[k]?.at) }
        for k in keys { write(k, TrackerMark.hidden.rawValue, at: at) }
        undo = TrackingUndo(label: keys.count == 1 ? "Cleared 1 delivered" : "Cleared \(keys.count) delivered", key: first,
                            previous: entries[0].previous, previousAt: entries[0].previousAt, others: Array(entries.dropFirst()))
        if let s = selection, !navigable.contains(where: { $0.id == s }) { selection = navigable.first?.id }
    }

    /// "Not a delivery": mail from this sender stays out of the panel from now on.
    public func notADelivery(_ t: Tracker) {
        guard let sender = t.sender, !sender.isEmpty else { hide(t); return }
        setMark(TrackerStateStore.Namespace.sender(sender), "not_delivery", label: "Not a delivery: \(sender)")
    }

    public func undoLast() {
        guard let u = undo else { return }
        undo = nil
        let all = [TrackingUndo.Entry(key: u.key, previous: u.previous, previousAt: u.previousAt)] + u.others
        for e in all {
            if let prev = e.previous { write(e.key, prev, at: e.previousAt ?? stamp) } else { erase(e.key) }
        }
    }

    public func dismissUndo() { undo = nil }

    private func setMark(_ key: String, _ state: String, label: String) {
        let old = marks[key]
        write(key, state, at: stamp)
        undo = TrackingUndo(label: label, key: key, previous: old?.state, previousAt: old?.at)
        if let s = selection, !navigable.contains(where: { $0.id == s }) { selection = navigable.first?.id }
    }

    private var stamp: Timestamp { Timestamp(now().timeIntervalSince1970) }

    private func write(_ key: String, _ state: String, at: Timestamp) {
        marks[key] = (state, at)
        try? store?.set(key, state: state, at: at)
    }

    private func erase(_ key: String) {
        marks[key] = nil
        try? store?.remove(key)
    }

    // MARK: Keyboard

    public static let keyHints: [(String, String)] = [("↑↓", "move"), ("↩", "open"), ("esc", "leave")]

    /// ⇧]: focus moves into the panel, on the first card.
    public func focusIn() {
        focused = true
        if selection == nil || !navigable.contains(where: { $0.id == selection }) { selection = navigable.first?.id }
    }

    public func leave() { focused = false }

    public func select(_ key: String?) { selection = key }

    /// ↑ ↓ ↩ Esc while the panel has focus. Other keys go back to the shell.
    public func handle(_ key: ShellKey) -> Bool {
        guard focused else { return false }
        let list = navigable
        let i = list.firstIndex { $0.id == selection }
        switch key {
        case .down: selection = list.isEmpty ? nil : list[min((i ?? -1) + 1, list.count - 1)].id
        case .up: selection = list.isEmpty ? nil : list[max((i ?? 1) - 1, 0)].id
        case .enter:
            if let i { openMail(list[i].tracker) }
        case .escape: leave()
        default: return false
        }
        return true
    }

    // MARK: The model as referee, and item names

    /// Asks the model about unsure trackers and missing item names, once per tracker key (answers cached in
    /// `tracker_state`). `mail` is the tracker mail the trackers came from. Without a referee nothing is asked.
    public func consult(_ mail: [TrackerMail]) async {
        guard let referee, !consulting else { return }
        consulting = true
        defer { consulting = false }
        let byID = Dictionary(mail.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for t in source() where t.check != nil && verdict(t.key) == nil && !asked.contains(t.key) {
            guard let m = byID[t.msgId] else { continue }
            asked.insert(t.key); asking.insert(t.key)
            let v = await referee.classify(m)
            asking.remove(t.key)
            if let v { write(TrackerStateStore.Namespace.verdict(t.key), v.rawValue, at: stamp) }
        }
        guard let name = referee.name else { return }
        for t in trackers where t.item == nil && marks[TrackerStateStore.Namespace.name(t.key)] == nil && !named.contains(t.key) {
            guard let m = byID[t.msgId] else { continue }
            named.insert(t.key)
            let proposal = await name(m)
            let text = [m.subject ?? "", m.text?.isEmpty == false ? m.text! : (m.snippet ?? "")].joined(separator: "\n")
            let checked = proposal.flatMap { Trackers.checkedItemName($0, mail: text) }
            // a refused or unchecked name is cached as empty, so it is not asked again
            if proposal != nil || checked != nil { write(TrackerStateStore.Namespace.name(t.key), checked ?? "", at: stamp) }
        }
    }
}

extension PyDate {
    /// "2026-12-04" → the date; nil for anything else (including "").
    init?(iso: String) {
        let parts = iso.split(separator: "-")
        guard parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]) else { return nil }
        self.init(y, m, d)
    }
}
