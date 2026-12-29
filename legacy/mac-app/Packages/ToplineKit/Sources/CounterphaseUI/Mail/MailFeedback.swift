// R2-A quick feedback: `+` "should be higher", `-` "should not be here", then a scope (just this, this sender,
// this kind). It applies at once and ⌘Z takes it back. Everything is a local feedback event:
//   just this    → teach_imp / teach_not on the message, no sender (an override only)
//   this sender  → the same event with the sender key (override plus the per-sender nudge, as before)
//   this kind    → the override plus `teach_kind` {kind, delta}, a weight the tiering respects (KindWeights)
//   this list    → (bulk mail) the override plus a nudge on the list key: account and normalised List-Id, the sender
//                  key when there is no List-Id. "Future issues from this list" (rules revision 2).
// Undo appends `teach_undo` (and the opposite kind delta), so the history stays append-only. The reader's Matters and
// Does not pills take the same path (one teach path, with scopes and undo). With rules revision 2 a mark is symmetric:
// one thumbs-down holds the next issue at once, one thumbs-up lifts it (to Worth reading for bulk mail).

import Foundation
import CounterphaseCore
import CounterphaseStore

public enum FeedbackDirection: String, Sendable, Codable { case up, down }

public enum FeedbackScope: Int, Sendable, CaseIterable, Codable {
    case item = 1, sender, kind, list

    public var label: String {
        switch self {
        case .item: "just this"
        case .sender: "this sender"
        case .kind: "this kind"
        case .list: "future issues from this list"
        }
    }

    /// The chips offered, in key order (1, 2, 3): bulk mail offers its list in place of the sender.
    public static func choices(for item: MailItem) -> [FeedbackScope] { item.bulk ? [.item, .list, .kind] : [.item, .sender, .kind] }

    /// What a mark means before a chip is chosen: the whole list for bulk mail (a thumbs-down holds the next issue at
    /// once), this mail only otherwise.
    public static func initial(for item: MailItem) -> FeedbackScope { item.bulk ? .list : .item }
}

/// What one piece of feedback did, so it can be undone exactly.
public struct FeedbackReceipt: Sendable, Equatable {
    public var direction: FeedbackDirection
    public var scope: FeedbackScope
    public var itemID: Int64
    /// The key the nudge went to: the sender key (sender scope) or the list key (list scope).
    public var sender: String?
    /// The kind the weight went to (kind scope only): the mail's category.
    public var kind: String?

    public init(direction: FeedbackDirection, scope: FeedbackScope, itemID: Int64, sender: String? = nil, kind: String? = nil) {
        self.direction = direction; self.scope = scope; self.itemID = itemID; self.sender = sender; self.kind = kind
    }
}

public enum CategoryOverrideScope: String, Sendable, Codable { case item, sender }

/// User-facing category choices for fixing a wrong category chip on a mail or sender.
public enum MailCategoryChoice: String, CaseIterable, Sendable, Codable, Identifiable {
    case reading
    case person
    case notice
    case shopping
    case receipt
    case delivery

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .reading: "Reading / Newsletter"
        case .person: "Person"
        case .notice: "Notice / Service"
        case .shopping: "Shopping / Promotion"
        case .receipt: "Receipt"
        case .delivery: "Delivery"
        }
    }

    public var chipLabel: String {
        switch self {
        case .reading: "reading"
        case .person: "person"
        case .notice: "notice"
        case .shopping: "shopping"
        case .receipt: "shopping"
        case .delivery: "shopping"
        }
    }

    public var category: MailCategory {
        switch self {
        case .reading: .newsletter
        case .person: .other
        case .notice: .notification
        case .shopping: .promotion
        case .receipt: .receipt
        case .delivery: .delivery
        }
    }

    public var kind: ItemKind {
        switch self {
        case .reading: .content
        case .person: .people
        case .notice: .notification
        case .shopping, .receipt, .delivery: .shopping
        }
    }

    public static func current(for item: MailItem) -> MailCategoryChoice {
        switch item.category {
        case .receipt: return .receipt
        case .delivery: return .delivery
        case .newsletter: return .reading
        case .promotion: return .shopping
        case .notification: return .notice
        case .other:
            switch item.kind {
            case .content: return .reading
            case .shopping: return .shopping
            case .notification: return .notice
            case .people: return .person
            }
        }
    }
}

public protocol MailFeedbackSink: Sendable {
    func apply(_ direction: FeedbackDirection, scope: FeedbackScope, to item: MailItem) async throws -> FeedbackReceipt
    func undo(_ receipt: FeedbackReceipt) async throws
    func setCategory(_ choice: MailCategoryChoice?, scope: CategoryOverrideScope, for item: MailItem) async throws
}

public extension MailFeedbackSink {
    func setCategory(_ choice: MailCategoryChoice?, scope: CategoryOverrideScope, for item: MailItem) async throws {}
}

public enum FeedbackCopy {
    /// `+` in Held back reads "Should have shown".
    public static func title(_ d: FeedbackDirection, held: Bool) -> String {
        switch d {
        case .up: held ? "Should have shown" : "Should be higher"
        case .down: "Should not be here"
        }
    }

    public static func isHeld(_ item: MailItem) -> Bool { item.later == nil && (item.tier == .held || item.tier == .heldOld) }

    /// The status line after feedback: "Noted: should be higher · this sender · ⌘Z to undo".
    public static func noted(_ d: FeedbackDirection, held: Bool, scope: FeedbackScope) -> String {
        "Noted: " + title(d, held: held).lowercased() + " · " + scope.label + " · ⌘Z to undo"
    }
}

/// Records calls; changes nothing. Fixtures, previews and tests.
public actor PreviewMailFeedback: MailFeedbackSink {
    public private(set) var applied: [FeedbackReceipt] = []
    public private(set) var undone: [FeedbackReceipt] = []
    public private(set) var categoryOverrides: [(Int64, MailCategoryChoice?, CategoryOverrideScope)] = []
    public init() {}

    public func apply(_ direction: FeedbackDirection, scope: FeedbackScope, to item: MailItem) async throws -> FeedbackReceipt {
        let r = FeedbackReceipt(direction: direction, scope: scope, itemID: item.id,
                                sender: scope == .sender || scope == .list ? MailThreads.senderKey(item) : nil,
                                kind: scope == .kind ? item.category.rawValue : nil)
        applied.append(r)
        return r
    }

    public func undo(_ receipt: FeedbackReceipt) async throws { undone.append(receipt) }

    public func setCategory(_ choice: MailCategoryChoice?, scope: CategoryOverrideScope, for item: MailItem) async throws {
        categoryOverrides.append((item.id, choice, scope))
    }
}

/// Feedback on the store's teaching path.
public struct StoreMailFeedback: MailFeedbackSink {
    let store: CounterphaseStore
    let clock: @Sendable () -> Date

    public init(store: CounterphaseStore, clock: @escaping @Sendable () -> Date = Date.init) {
        self.store = store
        self.clock = clock
    }

    public static let kindEvent = "teach_kind"
    public static let categoryEvent = "teach_category"

    struct ScopePayload: Codable, Sendable { var scope: String }
    struct KindPayload: Codable, Sendable { var kind: String; var delta: Int }
    struct CategoryPayload: Codable, Sendable { var choice: String?; var scope: String }

    public func setCategory(_ choice: MailCategoryChoice?, scope: CategoryOverrideScope, for item: MailItem) async throws {
        let now = Int(clock().timeIntervalSince1970)
        let sender: String? = scope == .sender ? Self.normalisedSender(item) : nil
        _ = try store.appendFeedback(kind: Self.categoryEvent,
                                     msgID: scope == .item ? item.id : nil,
                                     sender: sender,
                                     payload: CategoryPayload(choice: choice?.rawValue, scope: scope.rawValue),
                                     now: now)
    }

    public static func normalisedSender(_ item: MailItem) -> String {
        let addr = item.addr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return addr.isEmpty ? item.from.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() : addr
    }

    public func apply(_ direction: FeedbackDirection, scope: FeedbackScope, to item: MailItem) async throws -> FeedbackReceipt {
        let now = Int(clock().timeIntervalSince1970)
        let kind = direction == .up ? "teach_imp" : "teach_not"
        var receipt = FeedbackReceipt(direction: direction, scope: scope, itemID: item.id)
        switch scope {
        case .item:
            _ = try store.appendFeedback(kind: kind, msgID: item.id, payload: ScopePayload(scope: "item"), now: now)
        case .sender:
            let sender = try store.senderKey(msgID: item.id) ?? (item.addr.isEmpty ? nil : item.addr)
            receipt.sender = sender
            _ = try store.appendFeedback(kind: kind, msgID: item.id, sender: sender, payload: ScopePayload(scope: "sender"), now: now)
        case .kind:
            receipt.kind = item.category.rawValue
            _ = try store.appendFeedback(kind: kind, msgID: item.id, payload: ScopePayload(scope: "item"), now: now)
            _ = try store.appendFeedback(kind: Self.kindEvent, msgID: item.id,
                                         payload: KindPayload(kind: item.category.rawValue, delta: direction == .up ? 1 : -1), now: now)
        case .list:
            // The list's key, or the sender's when the mail names no list.
            let list = try listKey(msgID: item.id)
            let key = try list ?? store.senderKey(msgID: item.id) ?? (item.addr.isEmpty ? nil : item.addr)
            receipt.sender = key
            _ = try store.appendFeedback(kind: kind, msgID: item.id, sender: key, payload: ScopePayload(scope: list == nil ? "sender" : "list"),
                                         now: now)
        }
        return receipt
    }

    /// The list key the pipeline stored with the message's decision (rules revision 2), if it names a list.
    func listKey(msgID: Int64) throws -> String? {
        try store.db.read { db in
            try String.fetchOne(db, sql: "SELECT json_extract(detail, '$.listKey') FROM decision WHERE msg_id = ?", arguments: [msgID])
        }.flatMap { $0.isEmpty ? nil : $0 }
    }

    public func undo(_ r: FeedbackReceipt) async throws {
        let now = Int(clock().timeIntervalSince1970)
        let scope = r.scope == .list ? (r.sender?.hasPrefix("list:") == true ? "list" : "sender") : r.scope == .sender ? "sender" : "item"
        _ = try store.appendFeedback(kind: "teach_undo", msgID: r.itemID, sender: scope == "item" ? nil : r.sender,
                                     payload: ScopePayload(scope: scope), now: now)
        if r.scope == .kind, let kind = r.kind {
            _ = try store.appendFeedback(kind: Self.kindEvent, msgID: r.itemID,
                                         payload: KindPayload(kind: kind, delta: r.direction == .up ? -1 : 1), now: now)
        }
    }

    /// True when a teaching event was given for this message only: its sender must not be filled in from the message.
    public static func isItemScoped(_ e: FeedbackEvent) -> Bool { scope(e) == "item" }

    /// "item", "sender" or "list", or nil for events written without a scope (the reader's pills before revision 2).
    public static func scope(_ e: FeedbackEvent) -> String? {
        (try? JSONDecoder().decode(ScopePayload.self, from: Data(e.payload.utf8)))?.scope
    }
}

/// The kind-level weight: the sum of `teach_kind` deltas per mail category, capped at ±3. A positive weight lifts held
/// mail of that kind into the feed; a negative one holds it back. Explicit choices (pins, a per-message mark, Junk)
/// stand.
public enum KindWeights {
    public static let cap = 3

    public static func weights(_ events: [FeedbackEvent]) -> [String: Int] {
        var out: [String: Int] = [:]
        for e in events where e.kind == StoreMailFeedback.kindEvent {
            guard let p = try? JSONDecoder().decode(StoreMailFeedback.KindPayload.self, from: Data(e.payload.utf8)) else { continue }
            out[p.kind, default: 0] += p.delta
        }
        return out.filter { $0.value != 0 }.mapValues { max(-cap, min(cap, $0)) }
    }

    static let explicit = ["Pinned", "You marked this", "In Junk"]
    public static let upWhy = "You said mail like this matters"
    public static let downWhy = "You said mail like this can wait"

    /// The item after its kind's weight, with its tier worked out again. Bulk mail lifted by its kind goes to Worth
    /// reading, never Needs you (rules revision 2).
    public static func apply(_ weight: Int, to item: MailItem, now: Timestamp, opened: Set<Int64> = []) -> MailItem {
        guard weight != 0, item.later == nil, !explicit.contains(where: { item.why.hasPrefix($0) }) else { return item }
        var it = item
        if weight > 0, it.lane == .held {
            it.lane = item.bulk ? .worthReading : .needsYou
            it.matters = it.lane == .needsYou
            it.why = upWhy
            it.confidence = .high
        } else if weight < 0, it.lane != .held {
            it.lane = .held
            it.matters = false
            it.why = downWhy
            it.confidence = .high
        } else {
            return item
        }
        (it.tier, it.todo) = Freshness.mail(it, now: now, opened: opened)
        return it
    }
}

/// Persisted user category overrides (`teach_category` events), per-message or per-sender.
public struct CategoryOverrides: Sendable, Equatable {
    public var byItem: [Int64: MailCategoryChoice] = [:]
    public var bySender: [String: MailCategoryChoice] = [:]

    public init(byItem: [Int64: MailCategoryChoice] = [:], bySender: [String: MailCategoryChoice] = [:]) {
        self.byItem = byItem
        self.bySender = bySender
    }

    public static func load(_ events: [FeedbackEvent]) -> CategoryOverrides {
        var out = CategoryOverrides()
        for e in events where e.kind == StoreMailFeedback.categoryEvent {
            guard let p = try? JSONDecoder().decode(StoreMailFeedback.CategoryPayload.self, from: Data(e.payload.utf8)) else { continue }
            let choice = p.choice.flatMap(MailCategoryChoice.init(rawValue:))
            if p.scope == CategoryOverrideScope.sender.rawValue, let sender = e.sender?.lowercased(), !sender.isEmpty {
                out.bySender[sender] = choice
            } else if let id = e.msgID {
                out.byItem[id] = choice
            }
        }
        return out
    }

    public func choice(for item: MailItem) -> MailCategoryChoice? {
        if let c = byItem[item.id] { return c }
        let key = StoreMailFeedback.normalisedSender(item)
        return key.isEmpty ? nil : bySender[key]
    }

    public func apply(to item: inout MailItem) {
        guard let c = choice(for: item) else { return }
        item.category = c.category
        item.kind = c.kind
    }
}
