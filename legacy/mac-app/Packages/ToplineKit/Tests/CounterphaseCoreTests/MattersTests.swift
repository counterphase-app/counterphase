import Foundation
import Testing
@testable import CounterphaseCore

/// `[true, "why"]` from Python.
struct MattersVerdict: Decodable, Equatable {
    let matters: Bool, why: String
    init(from d: Decoder) throws {
        var c = try d.unkeyedContainer()
        matters = try c.decode(Bool.self); why = try c.decode(String.self)
    }
}

/// Rules revision 1 (the prototype's). Revision 2's lanes are tested in LaneTests.
@Suite struct MattersGoldenTests {
    struct File: Decodable {
        struct Body: Decodable { let kind: String; let rich: Int; let attachments: String? }
        struct Item: Decodable {
            let variant: String
            let row: MatterRow
            let loc: InboxLocation?
            let detail: MattersDetail
            let s: SummaryTags?
            let over: Override?
            let nudge: Double
            let later: Int?
            let body: Body?
            let opened: [Int64]
            let expected: MailItem
        }
        struct Kind: Decodable { let category: String; let sender_type: String?; let is_fav: Bool; let kind: ItemKind }
        struct Decide: Decodable {
            let det: MattersDetail; let category: String; let bucket: String; let s: SummaryTags?; let is_fav: Bool
            let override: Override?; let nudge: Double; let pinned: Bool; let expected: MattersVerdict
        }
        struct Fav: Decodable {
            struct M: Decodable { let from_name: String; let from_addr: String }
            struct Case: Decodable { let m: M; let skey: String; let expected: Bool }
            let list: Favourites
            let cases: [Case]
        }
        struct HR: Decodable { let x: [String: Double]; let why: String }
        struct Derive: Decodable {
            struct Counts: Decodable { let favourites: Int; let derived: Int }
            let rows: [NewsletterRow]; let nudge: [String: Double]; let old: Favourites; let expected: Favourites; let counts: Counts
        }
        let now: Int
        let items: [Item]
        let kinds: [Kind]
        let decide: [Decide]
        let favourite: Fav
        let history_reason: [HR]
        let derive: Derive
    }

    static let file = Result { try Golden.load("matters", as: File.self) }

    @Test func inboxItemsMatchPython() throws {
        let f = try Self.file.get()
        #expect(f.items.count >= 28)
        let fav = f.derive.expected
        for i in f.items {
            let files = i.body.map { b in (try? JSONDecoder().decode([String].self, from: Data((b.attachments ?? "[]").utf8))) ?? [] }
            let it = MattersRules.item(i.row, location: i.loc, detail: i.detail, tags: i.s, favourites: fav, override: i.over,
                                       nudges: [i.detail.skey ?? "": i.nudge].filter { $0.value != 0 }, attachments: files,
                                       later: i.later, now: f.now, opened: Set(i.opened), rules: .prototype)
            #expect(it == i.expected, "\(i.row.mid ?? "") \(i.variant)")
        }
    }

    @Test func rulesKindsAndFavourites() throws {
        let f = try Self.file.get()
        for k in f.kinds {
            #expect(MattersRules.kind(category: k.category, senderType: k.sender_type, isFavourite: k.is_fav) == k.kind,
                    "\(k.category) \(k.sender_type ?? "nil") \(k.is_fav)")
        }
        #expect(f.decide.count > 300)
        for d in f.decide {
            let (m, why) = MattersRules.decide(detail: d.det, category: d.category, bucket: d.bucket, tags: d.s, isFavourite: d.is_fav,
                                               override: d.override, nudge: d.nudge, pinned: d.pinned)
            #expect(m == d.expected.matters && why.pyEquals(d.expected.why), "\(d.category) \(d.bucket) \(String(describing: d.s))")
        }
        for c in f.favourite.cases {
            #expect(MattersRules.favourite(f.favourite.list, fromName: c.m.from_name, fromAddr: c.m.from_addr, skey: c.skey) == c.expected,
                    "\(c.m.from_name)")
        }
        for h in f.history_reason { #expect(MattersRules.historyReason(h.x) == h.why) }
    }

    @Test func derivedFavouritesMatchPython() throws {
        let d = try Self.file.get().derive
        let (fav, on, derived) = MattersRules.deriveFavourites(d.rows, nudges: d.nudge, old: d.old)
        #expect(fav == d.expected)
        #expect(on == d.counts.favourites && derived == d.counts.derived)
    }
}

@Suite struct FreshnessGoldenTests {
    struct File: Decodable {
        struct MailIn: Decodable { let id: Int64; let ts: Int; let unread: Bool; let matters: Bool; let pinned: Bool; let why: String; let replied: Bool }
        struct Mail: Decodable { let item: MailIn; let opened: Bool; let tier: Tier; let todo: Bool }
        struct RemIn: Decodable { let matters: Bool; let rank: Int; let due: Int? }
        struct Rem: Decodable { let item: RemIn; let tier: Tier }
        let now: Int
        let mail: [Mail]
        let reminders: [Rem]
    }

    @Test func tiersMatchPython() throws {
        let f = try Golden.load("tiers", as: File.self)
        for c in f.mail {
            let i = c.item
            let (t, todo) = Freshness.mail(id: i.id, ts: i.ts, unread: i.unread, matters: i.matters, pinned: i.pinned, why: i.why,
                                           replied: i.replied, now: f.now, opened: c.opened ? [i.id] : [])
            #expect(t == c.tier && todo == c.todo, "\(i)")
        }
        for c in f.reminders {
            #expect(Freshness.reminder(matters: c.item.matters, rank: c.item.rank, due: c.item.due, now: f.now) == c.tier, "\(c.item)")
        }
    }
}
