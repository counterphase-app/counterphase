// Shadow mode (brief §2): a second classifier labels the same mail quietly; its rows carry shadow = 1 and never reach
// the screen. Reference: tools/nc/nclib/shadow.py. The Compare view (M10) reads these rows beside behaviour.

import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB

/// Reads and writes the `classification` table (schema v1).
public struct ClassificationStore: Sendable {
    let db: any DatabaseWriter
    public init(_ db: any DatabaseWriter) { self.db = db }

    /// A primary row replaces whatever is there; a shadow row never replaces a primary row.
    public func save(_ c: Classification, messageID: Int64, shadow: Bool, now: Int = Int(Date().timeIntervalSince1970)) async throws {
        let answers = try Self.json(c.answers), abstained = try Self.json(c.abstained)
        try await db.write { db in
            try db.execute(sql: """
                INSERT INTO classification(msg_id, classifier, question_set, model_revision, answers, abstained, latency_ms, shadow, created)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(msg_id, classifier, question_set) DO UPDATE SET
                  model_revision = excluded.model_revision, answers = excluded.answers, abstained = excluded.abstained,
                  latency_ms = excluded.latency_ms, shadow = excluded.shadow, created = excluded.created
                WHERE excluded.shadow = 0 OR classification.shadow = 1
                """, arguments: [messageID, c.classifier.rawValue, c.questionSet, c.modelRevision, answers, abstained,
                                 c.latencyMs, shadow ? 1 : 0, now])
        }
    }

    public struct Row: Sendable, Hashable {
        public var messageID: Int64
        public var classification: Classification
        public var shadow: Bool
        public var created: Int
    }

    public func rows(classifier: ClassifierID? = nil, shadow: Bool? = nil) async throws -> [Row] {
        try await db.read { db in
            var sql = "SELECT * FROM classification WHERE 1"
            var args: [any DatabaseValueConvertible] = []
            if let classifier { sql += " AND classifier = ?"; args.append(classifier.rawValue) }
            if let shadow { sql += " AND shadow = ?"; args.append(shadow ? 1 : 0) }
            return try GRDB.Row.fetchAll(db, sql: sql + " ORDER BY msg_id", arguments: StatementArguments(args)).map { r in
                let answers = try JSONDecoder().decode([String: [String: Double]].self, from: Data((r["answers"] as String).utf8))
                let abstained = try JSONDecoder().decode([String: String].self, from: Data((r["abstained"] as String).utf8))
                return Row(messageID: r["msg_id"],
                           classification: Classification(classifier: ClassifierID(r["classifier"] as String), questionSet: r["question_set"],
                                                          modelRevision: r["model_revision"], answers: answers, abstained: abstained,
                                                          latencyMs: r["latency_ms"]),
                           shadow: (r["shadow"] as Int) == 1, created: r["created"])
            }
        }
    }

    static func json<T: Encodable>(_ value: T) throws -> String {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return String(decoding: try e.encode(value), as: UTF8.self)
    }
}

public struct ShadowRunSummary: Sendable, Hashable {
    public var labelled = 0
    public var failed = 0
    /// Rows with at least one abstained question.
    public var withAbstentions = 0
    public var medianLatencyMs: Int?
}

public struct ShadowRunner: Sendable {
    public let classifier: any Classifier
    public let questions: QuestionSet
    let db: any DatabaseWriter
    let store: ClassificationStore

    /// The shadow classifier must already be built; a hosted one could only be built with the user's consent.
    public init(shadow classifier: any Classifier, db: any DatabaseWriter, questions: QuestionSet = .v1) {
        self.classifier = classifier
        self.questions = questions
        self.db = db
        self.store = ClassificationStore(db)
    }

    /// Mail from the last `days` with no row from this classifier for this question set, newest first, as the
    /// shortest useful excerpt (shadow.py `pending`).
    public func pending(days: Int = 30, limit: Int = 400, now: Int = Int(Date().timeIntervalSince1970)) async throws -> [ClassifierInput] {
        let id = classifier.id.rawValue, version = questions.version
        return try await db.read { db in
            try GRDB.Row.fetchAll(db, sql: """
                SELECT m.id, m.from_name, m.subject, m.snippet, b.text, \(PromptHeaderFacts.columns) FROM message m
                LEFT JOIN body b ON b.msg_id = m.id
                WHERE m.ts > ? AND NOT \(CounterphaseStore.draftOnly)
                  AND NOT EXISTS (SELECT 1 FROM classification c WHERE c.msg_id = m.id AND c.classifier = ? AND c.question_set = ?)
                ORDER BY m.ts DESC LIMIT ?
                """, arguments: [now - days * 86_400, id, version, limit]).map { r in
                let text = ((r["text"] as String?) ?? (r["snippet"] as String?) ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
                return ClassifierInput(id: r["id"], from: "\((r["from_name"] as String?) ?? "") <\((r["from_addr"] as String?) ?? "")>",
                                       subject: SignInCodes.redact(r["subject"] ?? ""), text: SignInCodes.redact(text),
                                       headerFacts: PromptHeaderFacts.line(r))
            }
        }
    }

    /// Labels each input one at a time and stores shadow rows. A failure on one mail is counted, not thrown.
    public func run(_ inputs: [ClassifierInput]) async -> ShadowRunSummary {
        var summary = ShadowRunSummary()
        var latencies: [Int] = []
        for input in inputs {
            if Task.isCancelled { break }
            do {
                let c = try await classifier.classify(input, questions)
                try await store.save(c, messageID: input.id, shadow: true)
                summary.labelled += 1
                if !c.abstained.isEmpty { summary.withAbstentions += 1 }
                latencies.append(c.latencyMs)
            } catch {
                summary.failed += 1
            }
        }
        summary.medianLatencyMs = latencies.isEmpty ? nil : latencies.sorted()[latencies.count / 2]
        return summary
    }

    public func runPending(days: Int = 30, limit: Int = 400) async throws -> ShadowRunSummary {
        await run(try await pending(days: days, limit: limit))
    }
}
