// Personal agents: the `counterphase.post/1` contract (docs/briefs/counterphase-personal-agents.md, docs/specs/counterphase-post-1.md).
// The agent extracts; Counterphase judges. Everything in a post is untrusted text: it is validated against fixed limits,
// sanitised (hidden and direction-changing characters, HTML), and links are kept only when they are https (or one of
// the app's own allowlisted schemes). The schema file (skills/counterphase/post.schema.json) states the same limits; a
// test keeps the two in step.

import Foundation
import CryptoKit

public enum AgentPostKind: String, Codable, Sendable, CaseIterable, Hashable {
    case brief, alert, result, question, note

    public var title: String {
        switch self {
        case .brief: "Digests"
        case .alert: "Alerts"
        case .result: "Results"
        case .question: "Questions"
        case .note: "Notes"
        }
    }

    /// One line for hover help in Settings.
    public var help: String {
        switch self {
        case .brief: "A regular digest, such as this morning's messages. One row in the Brief when something survives filtering."
        case .alert: "Something time-bound, such as a parcel delay. In the Brief only with a deadline."
        case .result: "The outcome of work you asked for. Shown on the item you handed over, else under Recent."
        case .question: "A decision only you can make, with options. Shown under Your agents."
        case .note: "For the record. Kept in Agents, never in the Brief."
        }
    }
}

public struct AgentPostRef: Codable, Sendable, Hashable {
    public var messageID: String?
    public var url: String?

    enum CodingKeys: String, CodingKey { case messageID = "message_id", url }
    public init(messageID: String? = nil, url: String? = nil) { self.messageID = messageID; self.url = url }
}

public struct AgentPostItem: Codable, Sendable, Hashable, Identifiable {
    public var key: String
    public var title: String
    public var gist: String?
    public var source: String?
    public var from: String?
    public var time: String?
    public var ref: AgentPostRef?
    public var due: String?
    public var hint: String?
    public var suggest: String?
    public var why: String?
    public var id: String { key }

    public init(key: String, title: String, gist: String? = nil, source: String? = nil, from: String? = nil, time: String? = nil,
                ref: AgentPostRef? = nil, due: String? = nil, hint: String? = nil, suggest: String? = nil, why: String? = nil) {
        self.key = key; self.title = title; self.gist = gist; self.source = source; self.from = from; self.time = time
        self.ref = ref; self.due = due; self.hint = hint; self.suggest = suggest; self.why = why
    }

    public var dueDate: Date? { due.flatMap(AgentPostDates.parse) }
    public var timeDate: Date? { time.flatMap(AgentPostDates.parse) }
}

public struct AgentPostOption: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var label: String
    public init(id: String, label: String) { self.id = id; self.label = label }
}

public struct AgentPost: Codable, Sendable, Hashable {
    public static let schemaID = "counterphase.post/1"
    /// The same format under the app's former name. Accepted on input and read as `schemaID`; never written.
    public static let legacySchemaIDs: Set<String> = ["antiphase.post/1"]
    public static func acceptsSchema(_ id: String) -> Bool { id == schemaID || legacySchemaIDs.contains(id) }

    public var schema: String
    public var agent: String
    public var id: String
    public var kind: AgentPostKind
    public var title: String
    public var ts: String
    public var series: String?
    public var replaces: String?
    public var expires: String?
    public var body: String?
    public var items: [AgentPostItem]?
    public var handoverID: String?
    public var options: [AgentPostOption]?
    public var sig: String?

    enum CodingKeys: String, CodingKey {
        case schema, agent, id, kind, title, ts, series, replaces, expires, body, items, options, sig
        case handoverID = "handover_id"
    }

    public init(agent: String, id: String, kind: AgentPostKind, title: String, ts: String, series: String? = nil, replaces: String? = nil,
                expires: String? = nil, body: String? = nil, items: [AgentPostItem]? = nil, handoverID: String? = nil,
                options: [AgentPostOption]? = nil, sig: String? = nil) {
        schema = Self.schemaID
        self.agent = agent; self.id = id; self.kind = kind; self.title = title; self.ts = ts; self.series = series; self.replaces = replaces
        self.expires = expires; self.body = body; self.items = items; self.handoverID = handoverID; self.options = options; self.sig = sig
    }

    public var date: Date? { AgentPostDates.parse(ts) }
    public var expiresDate: Date? { expires.flatMap(AgentPostDates.parse) }
    /// The series a post's items belong to: its `series`, or the post itself.
    public var seriesKey: String { series ?? "post:" + id }
}

// MARK: - Limits

/// The limits of `counterphase.post/1`. post.schema.json states the same numbers (AgentPostSchemaTests).
public enum AgentPostLimits {
    public static let maxBytes = 64 * 1024
    public static let maxItems = 20
    public static let maxOptions = 6
    public static let title = 120
    public static let body = 4000
    public static let itemTitle = 200
    public static let gist = 400
    public static let why = 280
    public static let from = 120
    public static let optionLabel = 60
    public static let messageID = 998
    public static let url = 2000
    public static let handoverID = 100
    /// Agent ids: lower-case letters, digits and dashes.
    public static let agentPattern = "^[a-z0-9][a-z0-9-]{0,39}$"
    /// Post ids, series, item keys and option ids.
    public static let idPattern = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$"
    public static let sourcePattern = "^[a-z][a-z0-9_-]{0,19}$"
    /// `ts`, `expires`, `time`: a full time with a zone.
    public static let dateTimePattern = #"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$"#
    /// `due`: a full time with a zone, or a bare date (the end of that day).
    public static let duePattern = #"^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2}))?$"#
    public static let hints = ["high", "normal", "low"]
    public static let suggestions = ["reply", "read", "pay", "decide", "none"]
    public static let required = ["schema", "agent", "id", "kind", "title", "ts"]
    public static let topKeys: Set<String> = ["schema", "agent", "id", "kind", "title", "ts", "series", "replaces", "expires", "body",
                                              "items", "handover_id", "options", "sig"]
    public static let itemKeys: Set<String> = ["key", "title", "gist", "source", "from", "time", "ref", "due", "hint", "suggest", "why"]
    /// Default posts a day per agent; the rest are held and counted.
    public static let dailyBudget = 6
}

// MARK: - Validation

public struct AgentPostRejection: Error, Sendable, Hashable, CustomStringConvertible {
    public var reason: String
    public init(_ reason: String) { self.reason = reason }
    public var description: String { reason }
}

public enum AgentPostValidator {
    static func matches(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }
    /// Lengths count Unicode code points, as JSON Schema's maxLength does.
    static func len(_ s: String) -> Int { s.unicodeScalars.count }
    static func time(_ s: String, due: Bool = false) -> Bool {
        matches(s, due ? AgentPostLimits.duePattern : AgentPostLimits.dateTimePattern) && AgentPostDates.parse(s) != nil
    }

    /// Parses and checks one post file's bytes. The result is sanitised: callers never see raw agent text.
    public static func validate(_ data: Data) -> Result<AgentPost, AgentPostRejection> {
        guard data.count <= AgentPostLimits.maxBytes else { return .failure(.init("larger than 64 KB")) }
        guard let any = try? JSONSerialization.jsonObject(with: data), let obj = any as? [String: Any] else {
            return .failure(.init("not a JSON object"))
        }
        if let r = checkShape(obj) { return .failure(r) }
        var post: AgentPost
        do { post = try JSONDecoder().decode(AgentPost.self, from: data) } catch { return .failure(.init("a field has the wrong type")) }
        post.schema = AgentPost.schemaID   // a legacy id reads as the current one (the signature covers the file's own bytes)
        if let r = checkValues(post) { return .failure(r) }
        return .success(AgentPostSanitiser.clean(post))
    }

    /// Types and required keys, on the raw object (so `"kind": 3` reads as a type error, not a decoding failure).
    static func checkShape(_ obj: [String: Any]) -> AgentPostRejection? {
        for key in AgentPostLimits.required where obj[key] == nil { return .init("missing \(key)") }
        if let n = AgentPostCanonical.firstFloat(obj) { return .init("\(n) is not a whole number; numbers must be integers") }
        for key in obj.keys where !AgentPostLimits.topKeys.contains(key) { return .init("unknown field \(key)") }
        guard let schema = obj["schema"] as? String, AgentPost.acceptsSchema(schema) else { return .init("schema is not \(AgentPost.schemaID)") }
        for key in ["agent", "id", "title", "ts"] where !(obj[key] is String) { return .init("\(key) is not a string") }
        guard let kind = obj["kind"] as? String, AgentPostKind(rawValue: kind) != nil else {
            return .init("kind is not one of " + AgentPostKind.allCases.map(\.rawValue).joined(separator: ", "))
        }
        if let items = obj["items"] as? [[String: Any]] {
            for (n, item) in items.enumerated() {
                for key in item.keys where !AgentPostLimits.itemKeys.contains(key) { return .init("items[\(n)]: unknown field \(key)") }
            }
        }
        return nil
    }

    static func checkValues(_ p: AgentPost) -> AgentPostRejection? {
        let L = AgentPostLimits.self
        guard matches(p.agent, L.agentPattern) else { return .init("agent is not a valid id") }
        guard matches(p.id, L.idPattern) else { return .init("id is not a valid id") }
        let title = p.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return .init("title is empty") }
        guard len(p.title) <= L.title else { return .init("title is longer than \(L.title) characters") }
        guard time(p.ts) else { return .init("ts is not an ISO 8601 time with a zone") }
        if let s = p.series, !matches(s, L.idPattern) { return .init("series is not a valid id") }
        if let r = p.replaces, r != "series-day", !matches(r, L.idPattern) { return .init("replaces is neither series-day nor a post id") }
        if p.replaces == "series-day", p.series == nil { return .init("replaces series-day needs a series") }
        if let e = p.expires, !time(e) { return .init("expires is not an ISO 8601 time with a zone") }
        if let b = p.body, len(b) > L.body { return .init("body is longer than \(L.body) characters") }
        if let h = p.handoverID, len(h) > L.handoverID || !matches(h, L.idPattern) { return .init("handover_id is not a valid id") }
        if let items = p.items {
            guard items.count <= L.maxItems else { return .init("more than \(L.maxItems) items") }
            var keys = Set<String>()
            for (n, i) in items.enumerated() {
                let at = "items[\(n)]"
                guard matches(i.key, L.idPattern) else { return .init("\(at).key is not a valid id") }
                guard keys.insert(i.key).inserted else { return .init("\(at).key repeats \(i.key)") }
                guard !i.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .init("\(at).title is empty") }
                guard len(i.title) <= L.itemTitle else { return .init("\(at).title is longer than \(L.itemTitle) characters") }
                if let g = i.gist, len(g) > L.gist { return .init("\(at).gist is longer than \(L.gist) characters") }
                if let w = i.why, len(w) > L.why { return .init("\(at).why is longer than \(L.why) characters") }
                if let f = i.from, len(f) > L.from { return .init("\(at).from is longer than \(L.from) characters") }
                if let s = i.source, !matches(s, L.sourcePattern) { return .init("\(at).source is not a short lower-case word") }
                if let t = i.time, !time(t) { return .init("\(at).time is not an ISO 8601 time") }
                if let d = i.due, !time(d, due: true) { return .init("\(at).due is not an ISO 8601 time or date") }
                if let h = i.hint, !L.hints.contains(h) { return .init("\(at).hint is not one of " + L.hints.joined(separator: ", ")) }
                if let s = i.suggest, !L.suggestions.contains(s) { return .init("\(at).suggest is not one of " + L.suggestions.joined(separator: ", ")) }
                if let r = i.ref {
                    if r.messageID == nil && r.url == nil { return .init("\(at).ref needs message_id or url") }
                    if let m = r.messageID, m.isEmpty || len(m) > L.messageID || m.contains(where: \.isNewline) {
                        return .init("\(at).ref.message_id is not a message id")
                    }
                    if let u = r.url {
                        guard len(u) <= L.url, u.hasPrefix("https://"), let url = URL(string: u), url.scheme?.lowercased() == "https",
                              !(url.host(percentEncoded: false) ?? "").isEmpty else { return .init("\(at).ref.url is not an https link") }
                    }
                }
            }
        }
        if let options = p.options {
            guard options.count <= L.maxOptions else { return .init("more than \(L.maxOptions) options") }
            var ids = Set<String>()
            for (n, o) in options.enumerated() {
                guard matches(o.id, L.idPattern), ids.insert(o.id).inserted else { return .init("options[\(n)].id is not a unique id") }
                let label = o.label.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !label.isEmpty, len(o.label) <= L.optionLabel else { return .init("options[\(n)].label is empty or longer than \(L.optionLabel)") }
            }
        }
        if p.kind == .question, (p.options ?? []).count < 2 { return .init("a question needs at least two options") }
        return nil
    }
}

// MARK: - Dates

public enum AgentPostDates {
    nonisolated(unsafe) static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) static let plain = ISO8601DateFormatter()
    nonisolated(unsafe) static let day: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withFullDate]
        f.timeZone = .current
        return f
    }()
    static let lock = NSLock()

    /// ISO 8601 with a zone (Z or ±hh:mm), with or without fractional seconds; or a bare date (`2026-12-02`, read as
    /// the end of that local day for deadlines).
    public static func parse(_ s: String) -> Date? {
        let t = s.trimmingCharacters(in: .whitespaces)
        return lock.withLock {
            if t.count == 10, let d = day.date(from: t) { return d.addingTimeInterval(86_399) }
            return fractional.date(from: t) ?? plain.date(from: t)
        }
    }

    /// A bare date (no time of day).
    public static func isDateOnly(_ s: String) -> Bool { s.trimmingCharacters(in: .whitespaces).count == 10 }

    public static func iso(_ date: Date) -> String { lock.withLock { plain.string(from: date) } }
}

// MARK: - Sanitiser

/// Removes what an agent's text could hide: zero-width, variation-selector, tag and direction-changing characters,
/// control characters, HTML tags and comments via the shared `UntrustedText` scalar policy. Single-line fields lose
/// their line breaks. Links are kept only when `AgentPostLinks` allows them.
public enum AgentPostSanitiser {
    /// Zero-width, invisible, variation-selector, tag and bidirectional control characters.
    static func isHidden(_ v: UInt32) -> Bool {
        guard let scalar = Unicode.Scalar(v) else { return true }
        return UntrustedText.isHiddenScalar(scalar)
    }

    /// Hidden characters and control characters out (keeping new lines when `multiline`), HTML out, spaces tidied.
    /// - Parameter html: strip tags and comments (off for Message-IDs, whose angle brackets look like a tag).
    /// - Parameter indent: with `multiline`, keep each line's leading spaces and inner runs (code in an agent's reply).
    public static func text(_ s: String, multiline: Bool = false, html: Bool = true, indent: Bool = false) -> String {
        if multiline {
            return UntrustedText.block(s, max: nil, defuse: false, html: html, preserveIndent: indent)
        }
        return UntrustedText.line(s, max: nil, defuse: false, html: html)
    }

    /// Comments and anything that looks like a tag go; a lone "<" in prose ("a < b") stays.
    public static func stripHTML(_ s: String) -> String {
        UntrustedText.stripHTMLTags(s)
    }

    public static func clean(_ p: AgentPost) -> AgentPost {
        var c = p
        c.title = text(p.title)
        c.body = p.body.map { text($0, multiline: true) }.flatMap { $0.isEmpty ? nil : $0 }
        c.items = p.items?.map { i in
            var j = i
            j.title = text(i.title)
            j.gist = i.gist.map { text($0) }
            j.from = i.from.map { text($0) }
            j.why = i.why.map { text($0) }
            j.ref = i.ref.map { r in
                AgentPostRef(messageID: r.messageID.map { text($0, html: false) }, url: r.url.flatMap { AgentPostLinks.allowed($0)?.absoluteString })
            }
            return j
        }
        c.options = p.options?.map { AgentPostOption(id: $0.id, label: text($0.label)) }
        return c
    }
}

// MARK: - Links

public enum AgentPostLinks {
    /// https, plus the coding and notes apps' deep-link schemes; the agents allowlist is this list. Plain http is never
    /// opened, app links must match the shape allow-list (`LinkPolicy`), and every non-https link asks every time
    /// showing the full URL (`AgentLinkOpener`).
    public static let schemes: Set<String> = ["https", "t3code", "vscode", "cursor", "obsidian"]

    public static func allowed(_ text: String) -> URL? {
        LinkPolicy.allows(text, provenance: .agent)
    }

    /// The registrable-looking domain shown beside a link ("royalmail.com"), or the scheme for an app link.
    public static func domain(_ url: URL) -> String {
        guard url.scheme?.lowercased() == "https", var host = url.host(percentEncoded: false)?.lowercased() else {
            return url.scheme?.lowercased() ?? ""
        }
        if host.hasPrefix("www.") { host = String(host.dropFirst(4)) }
        let parts = host.split(separator: ".")
        guard parts.count > 2 else { return host }
        let secondLevel: Set<String> = ["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or"]
        let n = secondLevel.contains(String(parts[parts.count - 2])) && parts.last!.count == 2 ? 3 : 2
        return parts.suffix(n).joined(separator: ".")
    }
}

extension AgentPostSanitiser {
    static func hasHidden(_ s: String) -> Bool { s.unicodeScalars.contains { isHidden($0.value) } }
}

// MARK: - Body (a Markdown subset)

/// Paragraphs, bullet and numbered lists, headings, **bold**, `code`, fenced code blocks and [links](https://…).
/// Everything else is shown as plain text: a table stays monospaced text, an image keeps its alt text, HTML is inert.
public enum AgentPostBody {
    public enum Inline: Sendable, Hashable {
        case text(String)
        case bold(String)
        /// `inline code`, drawn monospaced.
        case code(String)
        /// A link that passed `AgentPostLinks`, with its domain shown beside it.
        case link(text: String, url: URL, domain: String)
        /// A local file or image referenced by a trusted coding agent on this Mac (only when `allowLocalFiles: true`).
        case localFile(label: String, path: String, isImage: Bool)
    }

    public enum Block: Sendable, Hashable {
        case paragraph([Inline])
        case bullets([[Inline]])
        case numbered([[Inline]])
        /// A Markdown heading (`#` to `######`), drawn as a semibold line.
        case heading([Inline])
        /// A fenced code block (or a Markdown table), kept line for line and drawn monospaced.
        case code(String)
        /// A standalone local image or document referenced by a coding agent on this Mac.
        case localFile(label: String, path: String, isImage: Bool)
    }

    public static func parse(_ body: String, allowLocalFiles: Bool = false) -> [Block] {
        var blocks: [Block] = []
        var para: [String] = [], bullets: [String] = [], numbers: [String] = [], table: [String] = []
        var fence: [String]?
        func flush() {
            if !para.isEmpty { blocks.append(.paragraph(inline(para.joined(separator: " "), allowLocalFiles: allowLocalFiles))); para = [] }
            if !bullets.isEmpty { blocks.append(.bullets(bullets.map { inline($0, allowLocalFiles: allowLocalFiles) })); bullets = [] }
            if !numbers.isEmpty { blocks.append(.numbered(numbers.map { inline($0, allowLocalFiles: allowLocalFiles) })); numbers = [] }
            if !table.isEmpty { blocks.append(.code(table.joined(separator: "\n"))); table = [] }
        }
        for raw in body.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") {
                if let f = fence { blocks.append(.code(f.joined(separator: "\n"))); fence = nil } else { flush(); fence = [] }
                continue
            }
            if fence != nil { fence?.append(String(raw).replacingOccurrences(of: "\t", with: "    ")); continue }
            if line.isEmpty { flush(); continue }
            // A Markdown table stays as it was written, monospaced.
            if line.hasPrefix("|") {
                if table.isEmpty { flush() }
                table.append(line)
                continue
            }
            if !table.isEmpty { flush() }
            if allowLocalFiles, let standalone = standaloneLocalImage(line) {
                flush()
                blocks.append(.localFile(label: standalone.label, path: standalone.path, isImage: true))
                continue
            }
            if let r = line.range(of: #"^#{1,6}\s+"#, options: .regularExpression) {
                flush()
                let text = String(line[r.upperBound...]).replacingOccurrences(of: #"\s+#+$"#, with: "", options: .regularExpression)
                if !text.isEmpty { blocks.append(.heading(inline(text, allowLocalFiles: allowLocalFiles))) }
            } else if let r = line.range(of: #"^[-*•]\s+"#, options: .regularExpression) {
                if !para.isEmpty || !numbers.isEmpty { let b = bullets; bullets = []; flush(); bullets = b }
                bullets.append(String(line[r.upperBound...]))
            } else if let r = line.range(of: #"^\d{1,3}[.)]\s+"#, options: .regularExpression) {
                if !para.isEmpty || !bullets.isEmpty { let n = numbers; numbers = []; flush(); numbers = n }
                numbers.append(String(line[r.upperBound...]))
            } else {
                if !bullets.isEmpty || !numbers.isEmpty { flush() }
                // Quotes read as plain paragraphs.
                para.append(line.replacingOccurrences(of: #"^>\s*"#, with: "", options: .regularExpression))
            }
        }
        if let f = fence { blocks.append(.code(f.joined(separator: "\n"))) }      // an unclosed fence keeps its lines
        flush()
        return blocks.filter { if case .code(let c) = $0 { !c.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } else { true } }
    }

    /// **bold**, `code` and [text](url). An image's `!` is dropped (its alt text stays); a link that is not allowed keeps
    /// its text. When `allowLocalFiles` is true (local coding agent transcripts only), absolute local file/image paths are preserved.
    public static func inline(_ s: String, allowLocalFiles: Bool = false) -> [Inline] {
        var out: [Inline] = []
        var rest = Substring(s)
        let pattern = #"\*\*([^*]+)\*\*|!?\[([^\]]*)\]\(([^)\s]*)\)|`([^`]+)`"#
        let re = try! NSRegularExpression(pattern: pattern)
        while !rest.isEmpty {
            let str = String(rest)
            guard let m = re.firstMatch(in: str, range: NSRange(str.startIndex..., in: str)), let whole = Range(m.range, in: str) else {
                out.append(.text(str)); break
            }
            if whole.lowerBound > str.startIndex { out.append(.text(String(str[..<whole.lowerBound]))) }
            if let b = Range(m.range(at: 1), in: str) {
                out.append(.bold(String(str[b])))
            } else if let c = Range(m.range(at: 4), in: str) {
                out.append(.code(String(str[c])))
            } else if let t = Range(m.range(at: 2), in: str), let u = Range(m.range(at: 3), in: str) {
                let text = String(str[t])
                let rawTarget = String(str[u])
                let isImage = str[whole].hasPrefix("!")
                if !isImage, let url = AgentPostLinks.allowed(rawTarget) {
                    out.append(.link(text: text.isEmpty ? AgentPostLinks.domain(url) : text, url: url, domain: AgentPostLinks.domain(url)))
                } else if allowLocalFiles, let path = localFilePath(from: rawTarget) {
                    let filename = (path as NSString).lastPathComponent
                    let label = text.isEmpty ? filename : text
                    out.append(.localFile(label: label, path: path, isImage: isImage || isImagePath(path)))
                } else if !text.isEmpty {
                    out.append(.text(text))
                }
            }
            rest = Substring(str[whole.upperBound...])
        }
        return out
    }

    private static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "webp", "gif", "heic", "tiff"]

    private static func isImagePath(_ path: String) -> Bool {
        imageExtensions.contains((path as NSString).pathExtension.lowercased())
    }

    private static func localFilePath(from raw: String) -> String? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("file://"), let url = URL(string: s), url.isFileURL {
            s = url.path
        }
        guard s.hasPrefix("/"), !s.contains("..") else { return nil }
        // Strip optional :line or #L10-L20 anchor suffixes.
        if let hash = s.firstIndex(of: "#") { s = String(s[..<hash]) }
        if let r = s.range(of: #":\d+(?:-\d+)?$"#, options: .regularExpression) { s = String(s[..<r.lowerBound]) }
        return s.count > 1 ? s : nil
    }

    private static func standaloneLocalImage(_ line: String) -> (label: String, path: String)? {
        guard line.hasPrefix("!["), line.hasSuffix(")"),
              let mid = line.range(of: "](") else { return nil }
        let label = String(line[line.index(line.startIndex, offsetBy: 2)..<mid.lowerBound])
        let target = String(line[mid.upperBound..<line.index(before: line.endIndex)])
        guard !target.contains(" "), let path = localFilePath(from: target) else { return nil }
        let name = label.isEmpty ? (path as NSString).lastPathComponent : label
        return (name, path)
    }

    /// Plain text of a body, for search and accessibility.
    public static func plain(_ blocks: [Block]) -> String {
        func run(_ i: [Inline]) -> String {
            i.map {
                switch $0 {
                case .text(let t), .bold(let t), .code(let t): t
                case .link(let t, _, let d): "\(t) (\(d))"
                case .localFile(let l, _, _): l
                }
            }.joined()
        }
        return blocks.map {
            switch $0 {
            case .paragraph(let i), .heading(let i): run(i)
            case .code(let c): c
            case .localFile(let l, _, _): l
            case .bullets(let l): l.map { "• " + run($0) }.joined(separator: "\n")
            case .numbered(let l): l.enumerated().map { "\($0.offset + 1). " + run($0.element) }.joined(separator: "\n")
            }
        }.joined(separator: "\n\n")
    }
}

// MARK: - Canonical bytes and signatures

/// The bytes a signature covers (docs/specs/counterphase-post-1.md §Signatures): the post as JSON with `sig` removed,
/// object keys sorted by Unicode code point, no whitespace, UTF-8, strings escaped as Python's
/// `json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)` does: `\"`, `\\`, `\b \f \n \r \t`,
/// other characters below U+0020 as `\u00xx`, everything else literal. Numbers must be integers.
public enum AgentPostCanonical {
    public static func bytes(_ data: Data) throws -> Data {
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw AgentPostRejection("not a JSON object") }
        var o = obj
        o.removeValue(forKey: "sig")
        var out = ""
        try write(o, into: &out)
        return Data(out.utf8)
    }

    static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }

    static func write(_ v: Any, into out: inout String) throws {
        switch v {
        case let s as String: string(s, into: &out)
        case let n as NSNumber:
            if isBool(n) { out += n.boolValue ? "true" : "false" }
            else if CFNumberIsFloatType(n) { throw AgentPostRejection("numbers must be integers") }
            else { out += n.stringValue }
        case let a as [Any]:
            out += "["
            for (i, e) in a.enumerated() { if i > 0 { out += "," }; try write(e, into: &out) }
            out += "]"
        case let d as [String: Any]:
            out += "{"
            let keys = d.keys.sorted { Array($0.unicodeScalars.map(\.value)).lexicographicallyPrecedes($1.unicodeScalars.map(\.value)) }
            for (i, k) in keys.enumerated() {
                if i > 0 { out += "," }
                string(k, into: &out)
                out += ":"
                try write(d[k]!, into: &out)
            }
            out += "}"
        case is NSNull: out += "null"
        default: throw AgentPostRejection("unsupported JSON value")
        }
    }

    static func string(_ s: String, into out: inout String) {
        out += "\""
        for u in s.unicodeScalars {
            switch u.value {
            case 0x22: out += "\\\""
            case 0x5C: out += "\\\\"
            case 0x08: out += "\\b"
            case 0x0C: out += "\\f"
            case 0x0A: out += "\\n"
            case 0x0D: out += "\\r"
            case 0x09: out += "\\t"
            case 0..<0x20: out += String(format: "\\u%04x", u.value)
            default: out.unicodeScalars.append(u)
            }
        }
        out += "\""
    }

    /// The first non-integer number anywhere in the object, if any.
    static func firstFloat(_ v: Any) -> String? {
        switch v {
        case let n as NSNumber: return !isBool(n) && CFNumberIsFloatType(n) ? n.stringValue : nil
        case let a as [Any]: return a.lazy.compactMap(firstFloat).first
        case let d as [String: Any]: return d.values.lazy.compactMap(firstFloat).first
        default: return nil
        }
    }

    /// SHA-256 of the canonical bytes, hex. Two files with the same post (whitespace or key order aside) share it.
    public static func digest(_ data: Data) -> String? {
        guard let b = try? bytes(data) else { return nil }
        return SHA256.hash(data: b).map { String(format: "%02x", $0) }.joined()
    }
}

public enum AgentPostSignature {
    /// A new pairing key: 32 random bytes as 64 lower-case hex characters (what `COUNTERPHASE_AGENT_KEY` holds).
    public static func newKey() -> String {
        SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }.map { String(format: "%02x", $0) }.joined()
    }

    public static func keyBytes(_ hex: String) -> Data? {
        let h = hex.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard h.count == 64, h.allSatisfy(\.isHexDigit) else { return nil }
        var out = Data(capacity: 32)
        var i = h.startIndex
        while i < h.endIndex {
            let j = h.index(i, offsetBy: 2)
            out.append(UInt8(h[i..<j], radix: 16)!)
            i = j
        }
        return out
    }

    /// Base64 (standard, padded) of HMAC-SHA256(key, canonical bytes).
    public static func sign(_ data: Data, keyHex: String) throws -> String {
        guard let key = keyBytes(keyHex) else { throw AgentPostRejection("the key is not 64 hex characters") }
        let mac = HMAC<SHA256>.authenticationCode(for: try AgentPostCanonical.bytes(data), using: SymmetricKey(data: key))
        return Data(mac).base64EncodedString()
    }

    /// Checks `sig` in the file against the key, in constant time.
    public static func verify(_ data: Data, sig: String, keyHex: String) -> Bool {
        guard let key = keyBytes(keyHex), let mac = Data(base64Encoded: sig), let canonical = try? AgentPostCanonical.bytes(data) else {
            return false
        }
        return HMAC<SHA256>.isValidAuthenticationCode(mac, authenticating: canonical, using: SymmetricKey(data: key))
    }
}
