// The floor: answers only what headers can settle, always present, never leaves the Mac. The category itself comes
// from `CategoryRules`; M1's `Categoriser` (the port of tools/nc/nclib/categorise.py) plugs in there.

import CounterphaseCore
import Foundation
import GRDB

/// The stored header fields the rules read, as in the `message` table.
public struct MailHeaders: Sendable, Hashable {
    public var fromName: String
    public var fromAddr: String
    public var subject: String
    public var snippet: String
    public var inReplyTo: String?
    public var listUnsubscribe: Bool
    public var listID: String?
    public var precedence: String?
    public var autoSubmitted: String?
    public var esp: Bool
    public var returnPath: String?

    public init(fromName: String = "", fromAddr: String = "", subject: String = "", snippet: String = "", inReplyTo: String? = nil,
                listUnsubscribe: Bool = false, listID: String? = nil, precedence: String? = nil, autoSubmitted: String? = nil,
                esp: Bool = false, returnPath: String? = nil) {
        self.fromName = fromName; self.fromAddr = fromAddr; self.subject = subject; self.snippet = snippet
        self.inReplyTo = inReplyTo; self.listUnsubscribe = listUnsubscribe; self.listID = listID; self.precedence = precedence
        self.autoSubmitted = autoSubmitted; self.esp = esp; self.returnPath = returnPath
    }

    /// Only what the classifier input carries: "Name <addr>", subject and the start of the text. No list headers.
    public init(_ input: ClassifierInput) {
        var name = input.from, addr = ""
        if let open = input.from.lastIndex(of: "<"), let close = input.from.lastIndex(of: ">"), open < close {
            addr = String(input.from[input.from.index(after: open)..<close])
            name = input.from[..<open].trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
        } else if input.from.contains("@") {
            addr = input.from; name = ""
        }
        self.init(fromName: name, fromAddr: addr, subject: input.subject, snippet: String(input.text.prefix(160)))
    }
}

/// What the rules decided about one mail.
public struct RuleVerdict: Sendable, Hashable {
    public var category: MailCategory
    /// Strong bulk evidence (list headers, ESP domain, no-reply, auto-submitted).
    public var bulk: Bool
    /// Looks like a person writing, not an organisation or a system.
    public var personal: Bool
    public init(category: MailCategory, bulk: Bool, personal: Bool) {
        self.category = category; self.bulk = bulk; self.personal = personal
    }
}

/// Category by code. M1's `Categoriser` conforms; `BasicCategoryRules` stands in until then.
public protocol CategoryRules: Sendable {
    func verdict(_ headers: MailHeaders) -> RuleVerdict
}

/// A deliberately small stand-in: bulk evidence from list headers and no-reply senders only. No keyword rules.
public struct BasicCategoryRules: CategoryRules {
    public init() {}

    private static let noReply = try! NSRegularExpression(
        pattern: #"^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer[-_.]?daemon|notifications?|alerts?)\b|no[-_.]?reply"#,
        options: [.caseInsensitive])

    public func verdict(_ h: MailHeaders) -> RuleVerdict {
        let local = String(h.fromAddr.split(separator: "@").first ?? "")
        let noReply = Self.noReply.firstMatch(in: local, range: NSRange(location: 0, length: (local as NSString).length)) != nil
        let auto = !["", "no"].contains((h.autoSubmitted ?? "").lowercased())
        let bulkPrecedence = ["bulk", "list", "junk"].contains((h.precedence ?? "").lowercased())
        let bulk = h.listUnsubscribe || h.listID != nil || bulkPrecedence || noReply || auto
        let category: MailCategory
        if !bulk && !h.esp { category = .other }
        else if h.listID != nil { category = .newsletter }
        else if h.listUnsubscribe { category = .promotion }
        else { category = .notification }
        return RuleVerdict(category: category, bulk: bulk, personal: !bulk && !h.esp && !h.fromAddr.isEmpty)
    }
}

/// Looks up the stored headers for a message id.
public protocol HeaderLookup: Sendable {
    func headers(for messageID: Int64) async throws -> MailHeaders?
}

/// Reads the `message` table (schema v1).
public struct StoreHeaderLookup: HeaderLookup {
    let db: any DatabaseReader
    public init(_ db: any DatabaseReader) { self.db = db }

    public func headers(for messageID: Int64) async throws -> MailHeaders? {
        try await db.read { db in
            try Row.fetchOne(db, sql: """
                SELECT from_name, from_addr, subject, snippet, in_reply_to, list_unsub, list_id, precedence, auto_submitted, esp,
                       return_path FROM message WHERE id = ?
                """, arguments: [messageID]).map { r in
                MailHeaders(fromName: r["from_name"] ?? "", fromAddr: r["from_addr"] ?? "", subject: r["subject"] ?? "",
                            snippet: r["snippet"] ?? "", inReplyTo: r["in_reply_to"], listUnsubscribe: (r["list_unsub"] as Int?) == 1,
                            listID: r["list_id"], precedence: r["precedence"], autoSubmitted: r["auto_submitted"],
                            esp: (r["esp"] as Int?) == 1, returnPath: r["return_path"])
            }
        }
    }
}

public struct RulesClassifier: Classifier {
    public let id = ClassifierID("rules/v1")
    public let isLocal = true
    let rules: any CategoryRules
    let lookup: (any HeaderLookup)?
    let revision: String

    /// `revision` names the rule set in `model_revision`; pass M1's version when its Categoriser plugs in.
    public init(rules: any CategoryRules = BasicCategoryRules(), headers: (any HeaderLookup)? = nil, revision: String = "basic-1") {
        self.rules = rules
        self.lookup = headers
        self.revision = revision
    }

    public func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        let clock = ContinuousClock(), start = clock.now
        let headers = try await lookup?.headers(for: input.id) ?? MailHeaders(input)
        let v = rules.verdict(headers)
        var answers: [String: [String: Double]] = [:]
        var abstained: [String: String] = [:]

        func answer(_ question: String, _ label: String?, otherwise reason: String) {
            guard let labels = questions.questions[question] else { return }
            if let label, labels.contains(label) {
                answers[question] = Dictionary(uniqueKeysWithValues: labels.map { ($0, $0 == label ? 1.0 : 0.0) })
            } else {
                abstained[question] = reason
            }
        }

        let category: String = switch v.category {
        case .other: v.personal ? "personal" : "other"
        default: v.category.rawValue
        }
        answer("category", category, otherwise: "no matching label")
        answer("sender", v.personal ? "person" : nil, otherwise: "headers cannot tell who sent it")
        answer("commercial", v.category == .promotion ? "yes" : v.personal ? "no" : nil, otherwise: "headers cannot tell")
        answer("needs", nil, otherwise: "rules cannot read what a mail asks for")
        for question in questions.questions.keys where answers[question] == nil && abstained[question] == nil {
            abstained[question] = "not a rules question"
        }
        return Classification(classifier: id, questionSet: questions.version, modelRevision: revision, answers: answers,
                              abstained: abstained, latencyMs: Elapsed.ms(clock.now - start))
    }
}
