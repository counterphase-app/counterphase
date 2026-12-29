// What matters in the inbox, decided by code and explained in one line. Port of the pure part of
// tools/nc/nclib/matters.py: the ordered rules, the item family, favourite writers and the inbox item shape.
// Reading the store and the favourites file stays with the caller.

import Foundation

/// The local model's tags for one message (`summarise._clean`), whatever classifier produced them.
public struct SummaryTags: Codable, Sendable, Hashable {
    public var summary: String
    public var senderType: String
    public var relevance: String
    public var needs: String
    public var action: String
    public var topics: [String]
    public var commercial: Bool

    enum CodingKeys: String, CodingKey { case summary, relevance, needs, action, topics, commercial, senderType = "sender_type" }

    public init(summary: String = "", senderType: String = "other", relevance: String = "none", needs: String = "none", action: String = "",
                topics: [String] = [], commercial: Bool = false) {
        self.summary = summary; self.senderType = senderType; self.relevance = relevance; self.needs = needs; self.action = action
        self.topics = topics; self.commercial = commercial
    }

    /// Missing fields take `summarise._clean`'s defaults.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        senderType = try c.decodeIfPresent(String.self, forKey: .senderType) ?? "other"
        relevance = try c.decodeIfPresent(String.self, forKey: .relevance) ?? "none"
        needs = try c.decodeIfPresent(String.self, forKey: .needs) ?? "none"
        action = try c.decodeIfPresent(String.self, forKey: .action) ?? ""
        topics = try c.decodeIfPresent([String].self, forKey: .topics) ?? []
        commercial = try c.decodeIfPresent(Bool.self, forKey: .commercial) ?? false
    }
}

/// One favourite writer: matched on the sender key, the address, or a part of the display name.
public struct Creator: Codable, Sendable, Hashable {
    public var match: String
    public var name: String?
    public var source: String?
    public var on: Bool?
    public init(match: String, name: String? = nil, source: String? = nil, on: Bool? = nil) {
        self.match = match; self.name = name; self.source = source; self.on = on
    }
}

public struct Favourites: Codable, Sendable, Hashable {
    public var creators: [Creator]
    public var interests: [String]
    public init(creators: [Creator] = [], interests: [String] = []) { self.creators = creators; self.interests = interests }
}

/// The parts of a stored decision's detail the rules read.
public struct MattersDetail: Codable, Sendable, Hashable {
    public var replied: Bool?
    public var junk: Bool?
    public var skey: String?
    public var x: [String: Double]?
    public var read: Bool?
    public var kept: Bool?
    /// Revision 2: the strong bulk verdict the pipeline worked out, and the key list-wide feedback is stored under.
    public var bulkStrong: Bool?
    public var bulkFacts: [String]?
    public var listKey: String?
    public init(replied: Bool? = nil, junk: Bool? = nil, skey: String? = nil, x: [String: Double]? = nil, read: Bool? = nil, kept: Bool? = nil,
                bulkStrong: Bool? = nil, bulkFacts: [String]? = nil, listKey: String? = nil) {
        self.replied = replied; self.junk = junk; self.skey = skey; self.x = x; self.read = read; self.kept = kept
        self.bulkStrong = bulkStrong; self.bulkFacts = bulkFacts; self.listKey = listKey
    }

    public var bulk: BulkVerdict { BulkVerdict(strong: bulkStrong ?? false, facts: bulkFacts ?? []) }
}

/// A message joined with its decision, as `matters._Q` selects it.
public struct MatterRow: Codable, Sendable, Hashable {
    public var id: Int64
    public var mid: String?
    public var account: String?
    public var fromName: String?
    public var fromAddr: String?
    public var subject: String?
    public var ts: Timestamp
    public var snippet: String?
    public var category: String?
    public var bucket: String?
    enum CodingKeys: String, CodingKey {
        case id, mid, account, subject, ts, snippet, category, bucket
        case fromName = "from_name", fromAddr = "from_addr"
    }

    public init(id: Int64, mid: String?, account: String?, fromName: String?, fromAddr: String?, subject: String?, ts: Timestamp,
                snippet: String?, category: String?, bucket: String?) {
        self.id = id; self.mid = mid; self.account = account; self.fromName = fromName; self.fromAddr = fromAddr
        self.subject = subject; self.ts = ts; self.snippet = snippet; self.category = category; self.bucket = bucket
    }
}

/// Where a message sits in an inbox now.
public struct InboxLocation: Codable, Sendable, Hashable {
    public var account: String
    public var unread: Bool
    public var pinned: Bool
    public init(account: String, unread: Bool, pinned: Bool) { self.account = account; self.unread = unread; self.pinned = pinned }
}

/// One newsletter decision, oldest first, as `derive_favourites` reads them.
public struct NewsletterRow: Codable, Sendable, Hashable {
    public var fromName: String?
    public var detail: MattersDetail
    enum CodingKeys: String, CodingKey { case detail, fromName = "from_name" }
    public init(fromName: String?, detail: MattersDetail) { self.fromName = fromName; self.detail = detail }
}

public enum MattersRules {
    public static let groups = ["newsletter", "notification", "promotion", "receipt", "delivery", "other"]
    static let noisySenders: Set<String> = ["shop", "writer", "app"]
    static let familySenders = ["school": "school", "kids_activity": "kids' activity"]
    static let familyLife: Set<String> = ["family", "kids", "school"]
    static let life = ["family": "Family", "kids": "Family", "school": "Family · school", "home": "Home", "health": "Health"]
    static let people: Set<String> = ["person", "school", "kids_activity", "home", "work", "public_or_health"]

    // MARK: favourites

    public static func favourite(_ fav: Favourites, fromName: String?, fromAddr: String?, skey: String) -> Bool {
        let name = (fromName ?? "").pyLower, addr = (fromAddr ?? "").pyLower
        for c in fav.creators where c.on != false {
            let k = c.match.pyLower.pyStrip
            if !k.isEmpty && (k == skey || k == addr || (k.pyLen >= 4 && !k.pyContains("@") && name.pyContains(k))) { return true }
        }
        return false
    }

    /// Newsletter senders he reads, from revealed preference and teaching. Entries he added ("manual") and ones
    /// he switched off are kept; derived entries are refreshed. Returns the new list and the two counts.
    public static func deriveFavourites(_ rows: [NewsletterRow], nudges: [String: Double], old: Favourites)
        -> (favourites: Favourites, on: Int, derived: Int) {
        struct Stat { var n = 0, read = 0, replied = 0, kept = 0; var name = "" }
        var order: [String] = [], stats: [String: Stat] = [:]
        for r in rows {
            let k = r.detail.skey ?? ""
            if stats[k] == nil { order.append(k); stats[k] = Stat() }
            stats[k]!.n += 1
            stats[k]!.read += r.detail.read == true ? 1 : 0
            stats[k]!.replied += r.detail.replied == true ? 1 : 0
            stats[k]!.kept += r.detail.kept == true ? 1 : 0
            if let n = r.fromName, !n.isEmpty { stats[k]!.name = n }
        }
        let total = stats.values.reduce(0) { $0 + $1.n }
        let base = total > 0 ? Double(stats.values.reduce(0) { $0 + $1.read }) / Double(total) : 0
        let bar = Swift.max(0.6, base + 0.2)   // clearly above his usual open rate; if he opens everything, opening says nothing
        var derived: [String: Creator] = [:]
        for k in order where !k.isEmpty {
            let s = stats[k]!
            if s.replied != 0 || s.kept != 0 || (s.n >= 3 && bar <= 0.95 && Double(s.read) / Double(s.n) >= bar) {
                derived[k] = Creator(match: k, name: s.name, source: "derived", on: true)
            }
        }
        for (k, v) in nudges where v > 0 {
            if let s = stats[k] { derived[k] = Creator(match: k, name: s.name, source: "taught", on: true) }
        }
        let keep = old.creators.filter { $0.source == "manual" || $0.on == false }
        let fixed = Set(keep.map(\.match.pyLower))
        let creators = keep + derived.keys.sorted(by: pyLess).filter { !fixed.contains($0.pyLower) }.map { derived[$0]! }
        return (Favourites(creators: creators, interests: old.interests), creators.filter { $0.on ?? true }.count, derived.count)
    }

    // MARK: the decision

    public static func historyReason(_ x: [String: Double]) -> String {
        if (x["thread_mine"] ?? 0) != 0 { return "A conversation you took part in" }
        if (x["reply_rate"] ?? 0) >= 0.25 { return "You usually reply to this sender" }
        if (x["wrote_before"] ?? 0) != 0 { return "You write to this sender" }
        if (x["sender_kept"] ?? 0) != 0 { return "You kept mail from this sender before" }
        if (x["personal"] ?? 0) != 0 { return "Written to you by a person" }
        return "Looks like mail you act on"
    }

    /// The broad family a mail belongs to, for the quiet tint.
    public static func kind(category: String, senderType st: String?, isFavourite: Bool) -> ItemKind {
        if let st, people.contains(st) { return .people }
        if st == "shop" || ["promotion", "receipt", "delivery"].contains(category) { return .shopping }
        if st == "writer" || isFavourite || category == "newsletter" { return .content }
        if st == "app" || st == "money" || category == "notification" { return .notification }
        return .people
    }

    /// Smarter revision-2 family resolution: lets the AI summary's `sender_type` and `commercial` judgement
    /// overrule heuristic regex guesses so writers, newsletters and non-commercial people mail aren't stamped "shopping".
    public static func resolvedKind(category: String, tags s: SummaryTags?, isFavourite: Bool, bulk: Bool) -> ItemKind {
        let st = s?.senderType
        if let s {
            if st == "person", !s.commercial { return .people }
            if let st, st != "person", people.contains(st) { return .people }
            if ["receipt", "delivery"].contains(category) {
                if st == "writer" || isFavourite { return .content }
                return .shopping
            }
            if st == "shop" || (s.commercial && s.needs == "none") { return .shopping }
            if st == "writer" || isFavourite { return .content }
            if st == "app" || st == "money" || st == "service" { return .notification }
            // AI read the mail and said it is NOT commercial and NOT a shop: ignore a stale regex "promotion" guess.
            if category == "promotion", !s.commercial {
                return bulk ? .content : .people
            }
        }
        if ["receipt", "delivery"].contains(category) { return .shopping }
        if isFavourite { return .content }
        return kind(category: category, senderType: st, isFavourite: isFavourite)
    }

    /// (matters, why). `tags` is the classifier's answer for the message, or nil.
    public static func decide(detail: MattersDetail, category: String, bucket: String?, tags s: SummaryTags?, isFavourite: Bool,
                              override: Override? = nil, nudge: Double = 0, pinned: Bool = false) -> (Bool, String) {
        if pinned { return (true, "Pinned") }
        if override == .important { return (true, "You marked this as mattering") }
        if override == .notImportant { return (false, "You marked this as not mattering") }
        if detail.junk == true { return (false, "In Junk") }
        if nudge <= -2.9 { return (false, "You said this sender does not matter") }
        if nudge > 0 { return (true, "You said this sender matters") }
        let bulkKind = category == "newsletter" || category == "promotion"
        let topics = (s?.topics ?? []).prefix(3).joined(separator: ", ")
        if let s {
            let st = s.senderType, rel = s.relevance
            if s.needs != "none" && !noisySenders.contains(st) && !bulkKind && !s.commercial {
                let lead = s.needs == "reply" ? "Waiting for your reply" : "Asks you to act"
                return (true, lead + (s.action.isEmpty ? "" : " · " + s.action))
            }
            if let who = familySenders[st], familyLife.contains(rel) { return (true, "Family · " + who) }   // who writes, and what about
            if isFavourite { return (true, "You read this writer" + (topics.isEmpty ? "" : " · " + topics)) }
            if let l = life[rel], !noisySenders.contains(st), !s.commercial, category != "promotion" { return (true, l) }
            if s.commercial && st == "shop" && bucket != "important" { return (false, "Promotion") }
        } else if isFavourite {
            return (true, "You read this writer")
        }
        if bucket == "important" { return (true, historyReason(detail.x ?? [:])) }
        if bucket == "unsorted" && ((s?.senderType == "person") || (s == nil && (detail.x?["personal"] ?? 0) != 0)) {
            return (true, "Written to you by a person")
        }
        return (false, "")
    }

    static let printable = PyRegex(#"^[\x{21}-\x{7e}]+$"#)
    static let unsafe = PyRegex(#"["\\<>]"#)

    /// A Message-ID safe to put in a server search (`imapw._mid_ok`).
    public static func midOK(_ mid: String) -> Bool {
        !mid.isEmpty && !mid.pyStartsWith("nomid:") && printable.match(mid) != nil && !unsafe.matches(mid)
    }

    /// One inbox mail as every screen sees it (`matters._item` followed by `tiers.mail`).
    public static func item(_ r: MatterRow, location loc: InboxLocation?, detail: MattersDetail, tags s: SummaryTags?, favourites: Favourites,
                            override: Override?, nudges: [String: Double], attachments: [String]?, later: Timestamp?,
                            now: Timestamp, opened: Set<Int64> = [], windows: FreshnessWindows = .standard,
                            rules: RulesRevision = .current) -> MailItem {
        let skey = detail.skey ?? ""
        let isFav = favourite(favourites, fromName: r.fromName, fromAddr: r.fromAddr, skey: skey.pyLower)
        let pinned = loc?.pinned ?? false
        let cat = r.category ?? ""
        let lane: LaneDecision
        switch rules {
        case .prototype:
            let (yes, why) = decide(detail: detail, category: cat, bucket: r.bucket, tags: s, isFavourite: isFav, override: override,
                                    nudge: nudges[skey] ?? 0, pinned: pinned)
            lane = LaneDecision(yes ? .needsYou : .held, why, .medium)
        case .lanes:
            lane = decideLane(detail: detail, category: cat, bucket: r.bucket, tags: s, isFavourite: isFav, override: override,
                              nudge: nudges[skey] ?? 0, listNudge: detail.listKey.flatMap { nudges[$0] } ?? 0, pinned: pinned,
                              bulk: detail.bulk)
        }
        let (yes, why) = (lane.matters, lane.why)
        let mid = r.mid ?? ""
        let laterSet = (later ?? 0) != 0
        let effectiveCat: String = {
            guard rules == .lanes, let s else { return cat }
            if s.commercial && s.needs == "none" && !["receipt", "delivery"].contains(cat) {
                return "promotion"
            }
            if (cat == "promotion" || cat == "notification"), s.senderType != "shop" {
                if (s.senderType == "writer" || isFav), !s.commercial { return "newsletter" }
                if cat == "promotion", !s.commercial { return detail.bulkStrong == true ? "newsletter" : "other" }
            }
            if ["receipt", "delivery"].contains(cat), s.senderType == "person", !s.commercial {
                return "other"
            }
            return cat
        }()
        let itemKind: ItemKind = rules == .lanes
            ? resolvedKind(category: effectiveCat, tags: s, isFavourite: isFav, bulk: detail.bulkStrong == true)
            : kind(category: cat, senderType: s?.senderType, isFavourite: isFav)
        var it = MailItem(
            id: r.id, mid: midOK(mid) ? mid : "", account: loc?.account ?? r.account ?? "",
            from: [r.fromName, r.fromAddr].compactMap { $0 }.first { !$0.isEmpty } ?? "Unknown sender",
            addr: r.fromAddr ?? "", subject: (r.subject ?? "").isEmpty ? "(no subject)" : r.subject!, ts: r.ts,
            unread: loc?.unread ?? false, pinned: pinned, replied: detail.replied ?? false, inbox: loc != nil,
            category: groups.contains(effectiveCat) ? MailCategory(rawValue: effectiveCat)! : .other,
            kind: itemKind,
            matters: yes && !laterSet, why: why, needs: Needs(rawValue: s?.needs ?? "none") ?? .none,
            action: s?.action ?? "", summary: s?.summary ?? "", summarised: s != nil, snippet: r.snippet ?? "",
            files: attachments ?? [], later: later)
        it.lane = laterSet && lane.lane == .needsYou && rules == .prototype ? .held : lane.lane
        it.confidence = lane.confidence
        it.evidence = lane.evidence
        it.bulk = rules == .lanes && detail.bulkStrong == true
        it.noteToSelf = rules == .lanes && (detail.x?["note_self"] ?? 0) != 0
        (it.tier, it.todo) = Freshness.mail(it, now: now, opened: opened, windows: windows)
        return it
    }
}
