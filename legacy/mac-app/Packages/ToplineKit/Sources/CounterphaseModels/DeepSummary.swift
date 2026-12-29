// R4 deep summary (docs/briefs/counterphase-deep-summary.md): the "Summary" panel's content for a newsletter or article.
// Schema DeepSummary v1: topics and keywords (chips), a short executive summary, key points to remember, and a
// section-by-section summary that follows the article's own headings. The one-line gist (summary v3) is separate and
// unchanged. Stored in `deep_summary`, keyed by (item, prompt version, model), like summary v3.

import CounterphaseStore
import Foundation
import GRDB

public struct DeepSummary: Sendable, Hashable, Codable {
    public struct Section: Sendable, Hashable, Codable {
        public var heading: String
        public var summary: String
        public init(heading: String, summary: String) { self.heading = heading; self.summary = summary }
    }

    /// Schema version of this value (1).
    public var schema: Int
    /// Two to five short themes.
    public var topics: [String]
    /// Up to eight specific terms, names or places.
    public var keywords: [String]
    /// Two to four sentences.
    public var executive: String
    /// Arguments, facts, numbers, things to remember.
    public var keyPoints: [String]
    public var sections: [Section]
    /// The model declined. Cached, so it is not sent again for this prompt version.
    public var refused: Bool
    /// How many parts the article was read in (1 when it fitted in one request).
    public var chunks: Int
    /// Sentences dropped by the fact check.
    public var dropped: Int

    enum CodingKeys: String, CodingKey {
        case schema, topics, keywords, executive = "executive_summary", keyPoints = "key_points", sections, refused, chunks, dropped
    }

    public init(topics: [String] = [], keywords: [String] = [], executive: String = "", keyPoints: [String] = [],
                sections: [Section] = [], refused: Bool = false, chunks: Int = 1, dropped: Int = 0) {
        schema = 1
        self.topics = topics; self.keywords = keywords; self.executive = executive; self.keyPoints = keyPoints
        self.sections = sections; self.refused = refused; self.chunks = chunks; self.dropped = dropped
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        schema = try c.decodeIfPresent(Int.self, forKey: .schema) ?? 1
        topics = try c.decodeIfPresent([String].self, forKey: .topics) ?? []
        keywords = try c.decodeIfPresent([String].self, forKey: .keywords) ?? []
        executive = try c.decodeIfPresent(String.self, forKey: .executive) ?? ""
        keyPoints = try c.decodeIfPresent([String].self, forKey: .keyPoints) ?? []
        sections = try c.decodeIfPresent([Section].self, forKey: .sections) ?? []
        refused = try c.decodeIfPresent(Bool.self, forKey: .refused) ?? false
        chunks = try c.decodeIfPresent(Int.self, forKey: .chunks) ?? 1
        dropped = try c.decodeIfPresent(Int.self, forKey: .dropped) ?? 0
    }

    /// Nothing to show: refused, or every field empty after the checks.
    public var isEmpty: Bool { executive.isEmpty && keyPoints.isEmpty && sections.isEmpty }

    static let refusal = DeepSummary(refused: true)
}

// MARK: - Parsing and validation

/// What one part of a long article yields (the map step).
struct DeepChunkNotes: Sendable, Hashable {
    var sections: [DeepSummary.Section]
    var keyPoints: [String]
    var topics: [String]
}

/// The overview of the whole article (the reduce step).
struct DeepOverview: Sendable, Hashable {
    var topics: [String]
    var keywords: [String]
    var executive: String
    var keyPoints: [String]
}

public enum DeepSummaryLimits {
    public static let topics = 5
    public static let keywords = 8
    public static let keyPoints = 12
    public static let sections = 40
    static let executiveWords = 110
    static let pointWords = 60
    static let sectionWords = 90
    static let headingChars = 90
    static let chipChars = 40
}

enum DeepSummaryOutput {
    static func object(_ text: String) throws -> [String: Any] {
        let raw = LLMClassifier.stripFences(text)
        guard let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else {
            throw ModelOutputError.malformed("not a JSON object")
        }
        return obj
    }

    /// A one-shot answer (the whole article in one request).
    static func full(_ text: String) throws -> DeepSummary {
        let obj = try object(text)
        let overview = try overview(obj)
        guard let sections = obj["sections"] as? [Any] else { throw ModelOutputError.malformed("sections") }
        return DeepSummary(topics: overview.topics, keywords: overview.keywords, executive: overview.executive,
                           keyPoints: overview.keyPoints, sections: cleanSections(sections))
    }

    static func chunk(_ text: String) throws -> DeepChunkNotes {
        let obj = try object(text)
        guard let sections = obj["sections"] as? [Any] else { throw ModelOutputError.malformed("sections") }
        guard let points = obj["key_points"] as? [Any] else { throw ModelOutputError.malformed("key_points") }
        return DeepChunkNotes(sections: cleanSections(sections), keyPoints: cleanList(points, max: DeepSummaryLimits.keyPoints, words: DeepSummaryLimits.pointWords),
                              topics: chips(obj["topics"] as? [Any] ?? [], max: DeepSummaryLimits.topics))
    }

    static func overview(_ text: String) throws -> DeepOverview { try overview(object(text)) }

    static func overview(_ obj: [String: Any]) throws -> DeepOverview {
        guard let exec = obj["executive_summary"] as? String else { throw ModelOutputError.malformed("executive_summary") }
        guard let points = obj["key_points"] as? [Any] else { throw ModelOutputError.malformed("key_points") }
        guard let topics = obj["topics"] as? [Any] else { throw ModelOutputError.malformed("topics") }
        return DeepOverview(topics: chips(topics, max: DeepSummaryLimits.topics),
                            keywords: chips(obj["keywords"] as? [Any] ?? [], max: DeepSummaryLimits.keywords),
                            executive: words(collapse(exec), max: DeepSummaryLimits.executiveWords),
                            keyPoints: cleanList(points, max: DeepSummaryLimits.keyPoints, words: DeepSummaryLimits.pointWords))
    }

    static func collapse(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    static func words(_ s: String, max: Int) -> String {
        let w = s.split(separator: " ")
        return w.count <= max ? s : w.prefix(max).joined(separator: " ") + "…"
    }

    /// Bullets: strings only, trimmed of list markers, de-duplicated, capped.
    static func cleanList(_ items: [Any], max: Int, words limit: Int) -> [String] {
        var out: [String] = []
        for case let s as String in items {
            var t = collapse(s)
            while let f = t.first, "-•*·".contains(f) { t = String(t.dropFirst()).trimmingCharacters(in: .whitespaces) }
            t = words(t, max: limit)
            guard !t.isEmpty, !out.contains(where: { $0.caseInsensitiveCompare(t) == .orderedSame }) else { continue }
            out.append(t)
            if out.count == max { break }
        }
        return out
    }

    /// Chips: short, one line, no URLs, de-duplicated without regard to case.
    static func chips(_ items: [Any], max: Int) -> [String] {
        var out: [String] = []
        for case let s as String in items {
            var t = collapse(s).trimmingCharacters(in: CharacterSet(charactersIn: "#.,;: "))
            if t.contains("://") || t.isEmpty { continue }
            if t.count > DeepSummaryLimits.chipChars { t = String(t.prefix(DeepSummaryLimits.chipChars)).trimmingCharacters(in: .whitespaces) }
            guard !out.contains(where: { $0.caseInsensitiveCompare(t) == .orderedSame }) else { continue }
            out.append(t)
            if out.count == max { break }
        }
        return out
    }

    static func cleanSections(_ items: [Any]) -> [DeepSummary.Section] {
        var out: [DeepSummary.Section] = []
        for case let d as [String: Any] in items {
            let summary = words(collapse(d["summary"] as? String ?? ""), max: DeepSummaryLimits.sectionWords)
            guard !summary.isEmpty else { continue }
            var heading = collapse(d["heading"] as? String ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "#: "))
            if heading.count > DeepSummaryLimits.headingChars { heading = String(heading.prefix(DeepSummaryLimits.headingChars)) + "…" }
            out.append(DeepSummary.Section(heading: heading.isEmpty ? "Part \(out.count + 1)" : heading, summary: summary))
            if out.count == DeepSummaryLimits.sections { break }
        }
        return out
    }
}

// MARK: - Store

/// The `deep_summary` table. Reads prefer this model's row for the current prompt version, then any model's (newest).
public struct DeepSummaryStore: Sendable {
    let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    public struct Row: Sendable, Hashable {
        public var summary: DeepSummary
        public var model: String
        public var created: Int
        public var ms: Int?
    }

    public func row(item: String, model: String? = nil, version: String = DeepSummaryPrompt.version) throws -> Row? {
        try db.read { db in
            let r: GRDB.Row?
            if let model {
                r = try GRDB.Row.fetchOne(db, sql: "SELECT * FROM deep_summary WHERE item = ? AND version = ? AND model = ?",
                                          arguments: [item, version, model])
            } else {
                r = try GRDB.Row.fetchOne(db, sql: "SELECT * FROM deep_summary WHERE item = ? AND version = ? ORDER BY created DESC LIMIT 1",
                                          arguments: [item, version])
            }
            return try r.map {
                Row(summary: try JSONDecoder().decode(DeepSummary.self, from: Data(($0["data"] as String).utf8)), model: $0["model"],
                    created: $0["created"], ms: $0["ms"])
            }
        }
    }

    /// This model's row, else the newest of any model, for the prompt revision `version`. Without one, the newest
    /// written under any guidance of the same prompt version ("deep-v1", "deep-v1+u…"): a summary written before the
    /// guidance changed still shows until Regenerate writes one with the new guidance.
    public func best(item: String, model: String?, version: String = DeepSummaryPrompt.version) throws -> Row? {
        if let model, let r = try row(item: item, model: model, version: version) { return r }
        if let r = try row(item: item, version: version) { return r }
        let family = DeepSummaryPrompt.version
        return try db.read { db in
            try GRDB.Row.fetchOne(db, sql: "SELECT * FROM deep_summary WHERE item = ? AND (version = ? OR version LIKE ?) ORDER BY created DESC LIMIT 1",
                                  arguments: [item, family, family + "+%"])
        }.map {
            Row(summary: try JSONDecoder().decode(DeepSummary.self, from: Data(($0["data"] as String).utf8)), model: $0["model"],
                created: $0["created"], ms: $0["ms"])
        }
    }

    public func save(_ s: DeepSummary, item: String, model: String, ms: Int, now: Int, version: String = DeepSummaryPrompt.version) throws {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        let data = String(decoding: try e.encode(s), as: UTF8.self)
        try db.write {
            try $0.execute(sql: "INSERT OR REPLACE INTO deep_summary(item, version, model, data, ms, created) VALUES (?, ?, ?, ?, ?, ?)",
                           arguments: [item, version, model, data, ms, now])
        }
    }
}
