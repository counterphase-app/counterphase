// Matching names in code, on every mail, fast. Interests and list members compile into one alias index (first word →
// the aliases that start with it), cached under the context revision. Text is split into folded words (lower case, no
// diacritics), so "Rowan Vale", "ROWAN VALE" and "Rówan Vale" match and "Valencia" does not: matches are on whole
// words only. One pass over the words of a mail, one dictionary look-up per word.

import Foundation

public enum KnowledgeText {
    /// Folded words: letters and digits, lower case, diacritics removed. Everything else separates words. Works on the
    /// UTF-8 bytes: ASCII words are lower-cased in place; a word with other letters is folded once, as a whole.
    public static func words(_ s: String) -> [String] {
        var text = s
        return text.withUTF8 { buf -> [String] in
            var t = Tokens()
            t.out.reserveCapacity(buf.count / 6)
            let n = buf.count
            var i = 0
            while i < n {
                let b = buf[i]
                if b < 0x80 {
                    if (b >= 97 && b <= 122) || (b >= 48 && b <= 57) { t.tok.append(b) }
                    else if b >= 65 && b <= 90 { t.tok.append(b + 32) }
                    else if !t.tok.isEmpty { t.flush() }
                    i += 1
                    continue
                }
                // A multi-byte scalar: its length from the lead byte.
                let len = b >= 0xF0 ? 4 : b >= 0xE0 ? 3 : b >= 0xC0 ? 2 : 1
                guard i + len <= n, len > 1 else { if !t.tok.isEmpty { t.flush() }; i += 1; continue }
                var v = UInt32(b & (len == 2 ? 0x1F : len == 3 ? 0x0F : 0x07))
                for k in 1..<len { v = (v << 6) | UInt32(buf[i + k] & 0x3F) }
                if let u = Unicode.Scalar(v), u.properties.isAlphabetic || u.properties.numericType != nil {
                    for k in 0..<len { t.tok.append(buf[i + k]) }
                    t.folded = true
                } else if !t.tok.isEmpty {
                    t.flush()
                }
                i += len
            }
            if !t.tok.isEmpty { t.flush() }
            return t.out
        }
    }

    private struct Tokens {
        var out: [String] = []
        var tok: [UInt8] = []
        var folded = false

        mutating func flush() {
            let w = String(decoding: tok, as: UTF8.self)
            out.append(folded ? w.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) : w)
            tok.removeAll(keepingCapacity: true)
            folded = false
        }
    }

    /// One folded phrase ("rowan vale").
    public static func fold(_ s: String) -> String { words(s).joined(separator: " ") }

    /// "Rowan Vale" → "rowan-vale".
    public static func slug(_ s: String) -> String { words(s).joined(separator: "-") }

    /// Whether `phrase` (folded words) occurs as whole words in `text` (folded words).
    public static func contains(_ text: [String], _ phrase: [String]) -> Bool {
        guard !phrase.isEmpty, text.count >= phrase.count else { return false }
        let first = phrase[0]
        var i = 0
        let last = text.count - phrase.count
        while i <= last {
            if text[i] == first {
                var j = 1
                while j < phrase.count && text[i + j] == phrase[j] { j += 1 }
                if j == phrase.count { return true }
            }
            i += 1
        }
        return false
    }
}

/// Where in a mail a name was found. The order is the strength of the evidence, strongest first.
public enum MatchPlace: String, Codable, Sendable, CaseIterable, Comparable {
    case sender, author, subject, link, body

    public static func < (a: Self, b: Self) -> Bool { allCases.firstIndex(of: a)! < allCases.firstIndex(of: b)! }

    var weight: Int {
        switch self {
        case .sender: 6
        case .author: 5
        case .subject: 4
        case .link: 3
        case .body: 1
        }
    }

    /// "Mentions", "From", "By"…, for the reason line.
    var verb: String {
        switch self {
        case .sender: "From"
        case .author: "By"
        case .subject: "About"
        case .link: "Links to"
        case .body: "Mentions"
        }
    }
}

/// One interest or list member found in a mail.
public struct MentionHit: Codable, Sendable, Hashable {
    /// The interest or list record.
    public var record: String
    /// The member's folded name within a list; nil for an interest.
    public var member: String?
    /// How the reason names it ("Rowan Vale").
    public var name: String
    public var category: InterestCategory
    public var places: [MatchPlace]

    public init(record: String, member: String? = nil, name: String, category: InterestCategory, places: [MatchPlace]) {
        self.record = record; self.member = member; self.name = name; self.category = category; self.places = places
    }

    /// Strength of the evidence: the best place, plus a little for each other place.
    public var score: Int {
        let w = places.map(\.weight).sorted(by: >)
        return (w.first ?? 0) * 10 + w.dropFirst().reduce(0, +) + (category == .topic ? 0 : 1)
    }

    public var bestPlace: MatchPlace { places.min() ?? .body }
}

/// Aliases of every active interest and list member, by first folded word.
public struct AliasIndex: Sendable {
    struct Entry: Sendable {
        var words: [String]
        var record: String
        var member: String?
        var name: String
        var category: InterestCategory
    }

    private var byFirst: [String: [Int]] = [:]
    private var entries: [Entry] = []
    /// Aliases shorter than this (one word of 1–2 letters) are too noisy to match.
    static let minimumLetters = 3

    public var count: Int { entries.count }
    public var isEmpty: Bool { entries.isEmpty }

    public init() {}

    /// Active interests and lists. `extra` adds interests the screens hold elsewhere (the You pane's names and
    /// interests, favourite writers), already as records.
    public init(records: [KnowledgeRecord]) {
        for r in records where r.isActive {
            if let i = r.interest {
                // The owner is found by their handles only, never by the word "you".
                let names = r.id == KnowledgeRecord.ownerID ? i.aliases.filter { KnowledgeText.words($0).count >= 2 } : [i.name] + i.aliases
                for alias in names { add(alias, record: r.id, member: nil, name: i.name, category: i.category) }
            } else if let l = r.list {
                for m in l.members {
                    let key = KnowledgeText.fold(m.name)
                    for alias in [m.name] + m.aliases { add(alias, record: r.id, member: key, name: m.name, category: l.category) }
                }
            }
        }
    }

    private mutating func add(_ alias: String, record: String, member: String?, name: String, category: InterestCategory) {
        let w = KnowledgeText.words(alias)
        guard let first = w.first, w.joined().count >= Self.minimumLetters else { return }
        let e = Entry(words: w, record: record, member: member, name: name, category: category)
        if byFirst[first]?.contains(where: { entries[$0].words == w && entries[$0].record == record && entries[$0].member == member }) == true {
            return
        }
        byFirst[first, default: []].append(entries.count)
        entries.append(e)
    }

    /// Every alias found in the fields, one hit per interest or member, with each place it was found.
    public func match(_ fields: [(MatchPlace, String)]) -> [MentionHit] {
        guard !entries.isEmpty else { return [] }
        var found: [String: (Int, Set<MatchPlace>)] = [:]
        var order: [String] = []
        for (place, text) in fields where !text.isEmpty {
            let w = KnowledgeText.words(text)
            scan(w) { idx in
                let e = entries[idx]
                let key = e.record + "|" + (e.member ?? "")
                if found[key] == nil { found[key] = (idx, []); order.append(key) }
                found[key]!.1.insert(place)
            }
        }
        return order.map { key in
            let (idx, places) = found[key]!
            let e = entries[idx]
            return MentionHit(record: e.record, member: e.member, name: e.name, category: e.category, places: places.sorted())
        }
    }

    /// Calls `hit` with each entry found in the words (an entry may be reported more than once).
    func scan(_ w: [String], hit: (Int) -> Void) {
        let n = w.count
        var i = 0
        while i < n {
            if let cands = byFirst[w[i]] {
                for c in cands {
                    let words = entries[c].words
                    if words.count == 1 { hit(c); continue }
                    guard i + words.count <= n else { continue }
                    var j = 1
                    while j < words.count && w[i + j] == words[j] { j += 1 }
                    if j == words.count { hit(c) }
                }
            }
            i += 1
        }
    }
}

/// The records in force and their index, built once per context revision.
public struct KnowledgeContext: Sendable {
    public var revision: Int
    public var records: [KnowledgeRecord]
    public var index: AliasIndex

    public init(revision: Int, records: [KnowledgeRecord]) {
        self.revision = revision
        self.records = records
        self.index = AliasIndex(records: records)
    }

    public static let empty = KnowledgeContext(revision: 0, records: [])

    public var rules: [KnowledgeRecord] { records.filter { $0.isActive && $0.kind == .rule && $0.rule != nil } }
    public var silences: [KnowledgeRecord] { records.filter { $0.isActive && $0.kind == .silence } }
    public var hasAnything: Bool { records.contains { $0.isActive } }

    public func record(_ id: String) -> KnowledgeRecord? { records.first { $0.id == id } }

    /// A list by id or by name (folded), so a rule can name its list either way.
    public func list(_ ref: String) -> KnowledgeRecord? {
        records.first { $0.kind == .list && $0.id == ref }
            ?? records.first { $0.kind == .list && $0.state != .retired && KnowledgeText.fold($0.list?.name ?? "") == KnowledgeText.fold(ref) }
    }

    /// The interest by id or name, for a "mentions" condition that names one interest.
    public func interest(_ ref: String) -> KnowledgeRecord? {
        records.first { $0.kind == .interest && $0.id == ref }
            ?? records.first { $0.kind == .interest && $0.state != .retired && KnowledgeText.fold($0.interest?.name ?? "") == KnowledgeText.fold(ref) }
    }
}

/// The context per revision, shared by every reload until a record changes. Thread-safe.
public final class KnowledgeContextCache: @unchecked Sendable {
    private struct Entry { weak var owner: AnyObject?; var revision: Int; var extra: Int; var context: KnowledgeContext }
    private let lock = NSLock()
    private var cached: Entry?

    public init() {}

    public static let shared = KnowledgeContextCache()

    /// The cached context when it belongs to the same live store (`owner`) at the same revision, else one built
    /// from `load` and kept. The owner is held weakly, so a new store never inherits a freed one's context.
    public func context(owner: AnyObject, revision: Int, extraKey: Int = 0,
                        load: () throws -> [KnowledgeRecord]) rethrows -> KnowledgeContext {
        lock.lock()
        if let c = cached, c.owner === owner, c.revision == revision, c.extra == extraKey { lock.unlock(); return c.context }
        lock.unlock()
        let built = KnowledgeContext(revision: revision &* 31 &+ extraKey, records: try load())
        lock.lock()
        cached = Entry(owner: owner, revision: revision, extra: extraKey, context: built)
        lock.unlock()
        return built
    }

    public func clear() {
        lock.lock(); cached = nil; lock.unlock()
    }
}
