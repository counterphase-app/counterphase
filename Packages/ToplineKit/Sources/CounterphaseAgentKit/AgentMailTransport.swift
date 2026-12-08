// Remote agents send updates by email (owner, 4 December 2026; docs/specs/counterphase-mail-updates-1.md). An agent on
// another machine (Hermes on a Linux VM reached over Tailscale) cannot reach ~/.counterphase, and nothing listens on
// the Mac. Every agent can send email, and Counterphase already reads the owner's mail, so an update is an email:
//
//   Subject:  [Counterphase] <short title>
//   Body:     ```counterphase
//             {"schema_version":1,"event_id":"…","created_at":"…","status":"needs_me","title":"…","summary":"…"}
//             ```
//             counterphase-sig: ed25519:<base64 signature>
//
// Signed (agents that can keep a key, such as Hermes): the agent makes an Ed25519 key pair on its own machine and keeps
// the private half; Counterphase pins the public half (Keychain) and checks the signature over exactly the bytes
// between the fence lines, line endings as \n, never a re-encoded JSON. Nothing secret is ever sent, shown or copied.
// Trusted sender (agents that cannot keep a key, such as a ChatGPT dot): no signature; the same JSON, or just
// {"status": …, "summary": …}, from an address the owner confirmed, with the mail provider's check passing
// (AgentMailAuth). Pure and Foundation/CryptoKit only.

import Foundation
import CryptoKit

/// What an update can say. `received` is the short "got it" an agent sends in the thread of the owner's message when it
/// picks it up (set-up revision 6, 7 December 2026): a receipt on that message, never an item of its own.
public enum AgentMailStatusWord: String, Sendable, Hashable, CaseIterable {
    /// It needs a decision or an action from the owner: Needs you in Agents and the Brief. Never an approval by itself.
    case needsMe = "needs_me"
    /// Something the owner asked for is finished.
    case done
    /// For your information: a quiet update the noise filter weighs.
    case fyi
    /// It picked up the owner's message (in that message's thread): shown as a receipt on it, nothing else.
    case received
}

/// One update, as the JSON in the mail says it.
public struct AgentMailEvent: Sendable, Hashable {
    public var schemaVersion: Int?
    /// Stable across retries: an event id seen before is not shown again.
    public var eventID: String?
    public var createdAt: String?
    public var status: AgentMailStatusWord
    public var title: String?
    public var summary: String
    /// The agent's own run, for its own reference.
    public var runID: String?
    public var deadline: String?
    public var link: String?
    /// More words under the summary (Muse's longer answers, 7 December 2026).
    public var detail: String?
    /// The question itself, for a needs_me update, when it is not already the summary.
    public var question: String?
    /// Choices for a needs_me update ("Yes", "No"): the reply's pills.
    public var options: [String]?

    public init(schemaVersion: Int? = 1, eventID: String? = nil, createdAt: String? = nil, status: AgentMailStatusWord, title: String? = nil,
                summary: String, runID: String? = nil, deadline: String? = nil, link: String? = nil, detail: String? = nil,
                question: String? = nil, options: [String]? = nil) {
        self.schemaVersion = schemaVersion; self.eventID = eventID; self.createdAt = createdAt; self.status = status; self.title = title
        self.summary = summary; self.runID = runID; self.deadline = deadline; self.link = link
        self.detail = detail; self.question = question; self.options = options
    }

    /// Everything the owner should read, in order: the summary, then the detail and the question when they add words.
    public var readableText: String {
        var parts = [summary.trimmingCharacters(in: .whitespacesAndNewlines)]
        for extra in [detail, question] {
            guard let t = extra?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty,
                  !parts.contains(where: { $0.localizedCaseInsensitiveContains(t) }) else { continue }
            parts.append(t)
        }
        return parts.filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    public var date: Date? { createdAt.flatMap(AgentEnvelopeDates.parse) }
}

/// The fenced block of an update: its exact bytes and the signature line after it, if any.
public struct AgentMailBlock: Sendable, Hashable {
    /// The lines between the fence lines, joined with \n (no trailing newline), exactly as sent.
    public var payload: Data
    /// The Ed25519 signature from "counterphase-sig: ed25519:<base64>", when present and well formed.
    public var signature: Data?
    /// A signature line was there but could not be read.
    public var badSignatureLine = false
}

public enum AgentMailTransport {
    /// The subject every update starts with.
    public static let subjectPrefix = "[Counterphase]"
    /// The fenced block's label.
    public static let fenceLabel = "counterphase"
    public static let signaturePrefix = "counterphase-sig:"
    public static let schemaVersion = 1
    /// An update older than this when it arrives is refused (the Mac may have been asleep for a weekend, not a month).
    public static let maxAge: TimeInterval = 72 * 3600
    /// Clocks differ a little; an update from further in the future is refused.
    public static let maxAhead: TimeInterval = 15 * 60
    /// Bytes of mail text looked at.
    public static let maxText = 256 * 1024

    /// "[Counterphase] Flight moved", any case, leading spaces and "Re:"/"Fwd:" ignored.
    public static func isUpdateSubject(_ subject: String) -> Bool {
        var s = Substring(subject.trimmingCharacters(in: .whitespaces))
        while let r = s.range(of: #"^(re|fwd?|aw|wg)\s*:\s*"#, options: [.regularExpression, .caseInsensitive]) { s = s[r.upperBound...] }
        return s.lowercased().hasPrefix(subjectPrefix.lowercased())
    }

    /// Strips leading "Re:"/"Fwd:" and "[Counterphase]" from a subject, for display.
    public static func cleanSubject(_ subject: String) -> String {
        var s = Substring(subject.trimmingCharacters(in: .whitespacesAndNewlines))
        while true {
            if let r = s.range(of: #"^(re|fwd?|aw|wg)\s*:\s*"#, options: [.regularExpression, .caseInsensitive]) {
                s = s[r.upperBound...]
                continue
            }
            if s.lowercased().hasPrefix(subjectPrefix.lowercased()) {
                s = s.dropFirst(subjectPrefix.count).drop { $0.isWhitespace || $0 == ":" || $0 == "-" || $0 == "–" }
                continue
            }
            break
        }
        return String(s).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func capped(_ text: String) -> String {
        let t = text.utf8.count > maxText ? String(decoding: text.utf8.prefix(maxText), as: UTF8.self) : text
        return t.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
    }

    // MARK: The block

    /// The first block fenced with ``` or ~~~ and labelled `counterphase`, and the signature line that follows it
    /// (blank lines between are allowed). Nil when there is none, it is never closed, or it is larger than 64 KB.
    public static func block(in text: String) -> AgentMailBlock? {
        let lines = capped(text).split(separator: "\n", omittingEmptySubsequences: false)
        var i = 0
        while i < lines.count {
            let line = lines[i].trimmingCharacters(in: .whitespaces)
            if let marker = ["```", "~~~"].first(where: { line.hasPrefix($0) }),
               line.dropFirst(marker.count).trimmingCharacters(in: .whitespaces) == fenceLabel {
                var body: [Substring] = []
                var j = i + 1
                while j < lines.count, lines[j].trimmingCharacters(in: .whitespaces) != marker { body.append(lines[j]); j += 1 }
                guard j < lines.count else { return nil }                                  // never closed
                let payload = Data(body.joined(separator: "\n").utf8)
                guard !payload.isEmpty, payload.count <= AgentEnvelopeLimits.maxBytes else { return nil }
                var out = AgentMailBlock(payload: payload)
                var k = j + 1
                while k < lines.count, lines[k].trimmingCharacters(in: .whitespaces).isEmpty { k += 1 }
                if k < lines.count {
                    let sigLine = lines[k].trimmingCharacters(in: .whitespaces)
                    if sigLine.lowercased().hasPrefix(signaturePrefix) {
                        let value = sigLine.dropFirst(signaturePrefix.count).trimmingCharacters(in: .whitespaces)
                        if value.lowercased().hasPrefix("ed25519:"), let sig = Data(base64Encoded: String(value.dropFirst(8))), sig.count == 64 {
                            out.signature = sig
                        } else {
                            out.badSignatureLine = true
                        }
                    }
                }
                return out
            }
            i += 1
        }
        return nil
    }

    // MARK: Keys and signatures

    /// Checks an Ed25519 signature over exactly `payload` with a pinned 32-byte public key.
    public static func verify(_ payload: Data, signature: Data, publicKey: Data) -> Bool {
        guard let key = try? Curve25519.Signing.PublicKey(rawRepresentation: publicKey) else { return false }
        return key.isValidSignature(signature, for: payload)
    }

    /// A public key from its base64 form; nil unless it is a valid 32-byte Ed25519 key.
    public static func publicKey(base64: String) -> Data? {
        guard let d = Data(base64Encoded: base64.trimmingCharacters(in: .whitespacesAndNewlines)), d.count == 32,
              (try? Curve25519.Signing.PublicKey(rawRepresentation: d)) != nil else { return nil }
        return d
    }

    /// The first 16 hex characters of SHA-256 over the raw public key, in groups of four ("65b6 0673 d6ed 884b"). The
    /// agent prints the same with `hashlib.sha256(raw).hexdigest()[:16]`.
    public static func fingerprint(_ publicKey: Data) -> String {
        let hex = SHA256.hash(data: publicKey).map { String(format: "%02x", $0) }.joined().prefix(16)
        return stride(from: 0, to: hex.count, by: 4).map { i in
            String(hex[hex.index(hex.startIndex, offsetBy: i)..<hex.index(hex.startIndex, offsetBy: min(i + 4, hex.count))])
        }.joined(separator: " ")
    }

    /// The agent's reply to the set-up request: "counterphase-public-key: ed25519:<base64>" (or any "ed25519:<base64>"
    /// in the text, or the bare base64 key pasted alone), and the fingerprint it printed, if any.
    public static func publicKey(fromReply text: String) -> (key: Data, fingerprint: String?)? {
        let t = capped(text)
        var key: Data?
        if let r = t.range(of: #"ed25519:\s*([A-Za-z0-9+/]{43}=)"#, options: [.regularExpression, .caseInsensitive]) {
            key = publicKey(base64: String(t[r].split(separator: ":").last ?? "").trimmingCharacters(in: .whitespaces))
        } else {
            key = publicKey(base64: t)
        }
        guard let key else { return nil }
        var printed: String?
        if let r = t.range(of: #"fingerprint:\s*([0-9a-fA-F ]{16,19})"#, options: [.regularExpression, .caseInsensitive]) {
            let hex = t[r].dropFirst("fingerprint:".count).filter(\.isHexDigit).lowercased()
            if hex.count >= 16 { printed = String(hex.prefix(16)) }
        }
        return (key, printed)
    }

    /// The fingerprint a reply printed agrees with the key (or none was printed).
    public static func fingerprintAgrees(_ printed: String?, key: Data) -> Bool {
        guard let printed else { return true }
        return fingerprint(key).replacingOccurrences(of: " ", with: "") == printed
    }

    // MARK: The JSON

    /// A signed update's JSON, strictly: every required field, no unknown field, whole numbers only. Signed bytes must say
    /// exactly what they mean.
    public static func signedEvent(_ payload: Data) -> Result<AgentMailEvent, AgentEnvelopeError> {
        guard let obj = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else { return .failure(.init("not a JSON object")) }
        let known: Set<String> = ["schema_version", "event_id", "created_at", "status", "title", "summary", "run_id", "deadline", "link",
                                  "detail", "question", "options"]
        for key in obj.keys where !known.contains(key) { return .failure(.init("unknown field \(key)")) }
        if let n = AgentCanonical.firstFloat(obj) { return .failure(.init("\(n) is not a whole number")) }
        guard let v = obj["schema_version"] as? NSNumber, !AgentCanonical.isBool(v), v.intValue == schemaVersion else {
            return .failure(.init("schema_version is not \(schemaVersion)"))
        }
        func string(_ k: String) -> String? { obj[k] as? String }
        guard let id = string("event_id"), AgentEnvelopeCheck.isID(id) else { return .failure(.init("event_id is not a valid id")) }
        guard let created = string("created_at"), AgentEnvelopeCheck.matches(created, AgentEnvelopeLimits.dateTimePattern),
              AgentEnvelopeDates.parse(created) != nil else { return .failure(.init("created_at is not an ISO 8601 time with a zone")) }
        guard let raw = string("status"), let status = AgentMailStatusWord(rawValue: raw) else {
            return .failure(.init("status is not needs_me, done, fyi or received"))
        }
        guard let title = string("title"), !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              AgentEnvelopeCheck.len(title) <= AgentEnvelopeLimits.title else { return .failure(.init("title is empty or longer than \(AgentEnvelopeLimits.title)")) }
        guard let summary = string("summary"), !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              AgentEnvelopeCheck.len(summary) <= AgentEnvelopeLimits.body else { return .failure(.init("summary is empty or longer than \(AgentEnvelopeLimits.body)")) }
        for k in ["run_id", "deadline", "link", "detail", "question"] where obj[k] != nil && !(obj[k] is String) { return .failure(.init("\(k) is not text")) }
        if let d = string("detail"), AgentEnvelopeCheck.len(d) > AgentEnvelopeLimits.body { return .failure(.init("detail is longer than \(AgentEnvelopeLimits.body)")) }
        if let q = string("question"), AgentEnvelopeCheck.len(q) > AgentEnvelopeLimits.body { return .failure(.init("question is longer than \(AgentEnvelopeLimits.body)")) }
        var options: [String]?
        if let raw = obj["options"] {
            guard let list = raw as? [String], list.count <= maxOptions,
                  list.allSatisfy({ !$0.trimmingCharacters(in: .whitespaces).isEmpty && AgentEnvelopeCheck.len($0) <= maxOptionLength }) else {
                return .failure(.init("options is not a list of up to \(maxOptions) short texts"))
            }
            options = list
        }
        if let r = string("run_id"), r.isEmpty || AgentEnvelopeCheck.len(r) > 100 { return .failure(.init("run_id is empty or longer than 100")) }
        if let d = string("deadline"), AgentEnvelopeDates.parse(d) == nil { return .failure(.init("deadline is not an ISO 8601 time with a zone")) }
        if let l = string("link"), !isHTTPS(l) { return .failure(.init("link is not an https link")) }
        return .success(AgentMailEvent(schemaVersion: schemaVersion, eventID: id, createdAt: created, status: status, title: title, summary: summary,
                                       runID: string("run_id"), deadline: string("deadline"), link: string("link"),
                                       detail: string("detail"), question: string("question"), options: options))
    }

    /// At most this many choices, each this long.
    public static let maxOptions = 6
    public static let maxOptionLength = 80

    /// An unsigned update's JSON, leniently: `status` and `summary` are enough; other known fields are used when well
    /// formed, unknown ones ignored, long text cut to the limits.
    public static func lenientEvent(_ payload: Data) -> AgentMailEvent? {
        guard payload.count <= AgentEnvelopeLimits.maxBytes, var obj = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any] else { return nil }
        // Some agents wrap the update ({"update": {…}} or {"counterphase": {…}}).
        for wrapper in ["update", "counterphase", "event"] where obj["status"] == nil {
            if let inner = obj[wrapper] as? [String: Any] { obj = inner }
        }
        guard let raw = (obj["status"] as? String)?.trimmingCharacters(in: .whitespaces).lowercased()
                .replacingOccurrences(of: "-", with: "_").replacingOccurrences(of: " ", with: "_"),
              let status = AgentMailStatusWord(rawValue: raw) ?? Self.statusAliases[raw] else { return nil }
        func text(_ key: String, _ limit: Int) -> String? {
            guard let s = (obj[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
            return String(String.UnicodeScalarView(s.unicodeScalars.prefix(limit)))
        }
        // `summary` is the field; an agent that wrote `message`, `text` or `answer` instead is read the same way.
        guard let summary = ["summary", "message", "text", "answer", "body"].lazy.compactMap({ text($0, AgentEnvelopeLimits.body) }).first else { return nil }
        // A mail client may wrap a long id across lines; ids have no spaces, so the pieces are joined again.
        let id = (text("event_id", 100) ?? text("id", 100)).map { $0.filter { !$0.isWhitespace } }
        let options: [String]? = (obj["options"] as? [Any]).map { list in
            list.compactMap { o -> String? in
                let label = (o as? String) ?? ((o as? [String: Any]).flatMap { ($0["label"] ?? $0["title"] ?? $0["text"]) as? String })
                return label.map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxOptionLength)) }.flatMap { $0.isEmpty ? nil : $0 }
            }
        }.map { Array($0.prefix(maxOptions)) }.flatMap { $0.isEmpty ? nil : $0 }
        return AgentMailEvent(schemaVersion: nil, eventID: id.flatMap { AgentEnvelopeCheck.isID($0) ? $0 : nil },
                              createdAt: text("created_at", 40).flatMap { AgentEnvelopeDates.parse($0) != nil ? $0 : nil }, status: status,
                              title: text("title", AgentEnvelopeLimits.title),
                              summary: summary,
                              runID: text("run_id", 100), deadline: text("deadline", 40).flatMap { AgentEnvelopeDates.parse($0) != nil ? $0 : nil },
                              link: text("link", AgentEnvelopeLimits.link).flatMap { isHTTPS($0) ? $0 : nil },
                              detail: text("detail", AgentEnvelopeLimits.body) ?? text("details", AgentEnvelopeLimits.body),
                              question: text("question", AgentEnvelopeLimits.body), options: options)
    }

    /// Status words agents wrote instead of the four (read leniently, unsigned only).
    static let statusAliases: [String: AgentMailStatusWord] = [
        "needs_input": .needsMe, "needsme": .needsMe, "question": .needsMe, "needs_you": .needsMe,
        "complete": .done, "completed": .done, "answered": .done, "answer": .done, "reply": .done, "result": .done,
        "info": .fyi, "update": .fyi, "note": .fyi, "got_it": .received, "ack": .received,
    ]

    /// The unsigned update in an email's text: the `counterphase` block first, then any fenced block, then the first JSON
    /// object in the text.
    public static func unsignedEvent(in text: String) -> AgentMailEvent? {
        if let b = block(in: text), let e = lenientEvent(b.payload) { return e }
        for candidate in jsonCandidates(capped(text)) {
            if let e = lenientEvent(Data(candidate.utf8)) { return e }
        }
        // The same JSON as a mail client may have turned it (7 December 2026): inside a quoted reply ("> {…}"), as HTML
        // (tags, &quot;), or with curly quotes. Read once more from a cleaned copy.
        let cleaned = loosened(capped(text))
        guard cleaned != capped(text) else { return nil }
        if let b = block(in: cleaned), let e = lenientEvent(b.payload) { return e }
        for candidate in jsonCandidates(cleaned) {
            if let e = lenientEvent(Data(candidate.utf8)) { return e }
        }
        return nil
    }

    /// Text with quote marks ("> "), HTML tags and entities, curly quotes and non-breaking spaces undone: only for
    /// finding the update's JSON, never shown.
    public static func loosened(_ text: String) -> String {
        var t = text
        if t.contains("<") && t.range(of: #"</?[a-zA-Z][^>]*>"#, options: .regularExpression) != nil {
            t = t.replacingOccurrences(of: #"(?i)<br\s*/?>|</p>|</div>"#, with: "\n", options: .regularExpression)
            t = t.replacingOccurrences(of: #"<[^>]+>"#, with: "", options: .regularExpression)
        }
        for (entity, char) in [("&quot;", "\""), ("&#34;", "\""), ("&#x22;", "\""), ("&apos;", "'"), ("&#39;", "'"), ("&#x27;", "'"), ("&lt;", "<"),
                               ("&gt;", ">"), ("&nbsp;", " "), ("&#160;", " "), ("&amp;", "&")] {
            t = t.replacingOccurrences(of: entity, with: char, options: .caseInsensitive)
        }
        t = t.replacingOccurrences(of: "\u{201C}", with: "\"").replacingOccurrences(of: "\u{201D}", with: "\"")
            .replacingOccurrences(of: "\u{00A0}", with: " ")
        let lines = t.split(separator: "\n", omittingEmptySubsequences: false).map { line -> Substring in
            var l = line.drop { $0 == " " }
            while l.first == ">" { l = l.dropFirst().drop { $0 == " " } }
            return l
        }
        return lines.joined(separator: "\n")
    }

    static func isHTTPS(_ s: String) -> Bool {
        guard let url = AgentEnvelopeCheck.link(s) else { return false }
        return url.scheme?.lowercased() == "https"
    }

    /// Why an update's time is refused on arrival, or nil when it is within the window.
    public static func timeProblem(_ date: Date?, now: Date) -> String? {
        guard let d = date else { return "it has no time" }
        if d < now.addingTimeInterval(-maxAge) { return "it is more than \(Int(maxAge / 3600)) hours old" }
        if d > now.addingTimeInterval(maxAhead) { return "its time is in the future" }
        return nil
    }

    // MARK: Writing (tests, and any Swift agent)

    /// The mail body for a payload signed with `key`: the block, then the signature line.
    public static func signedBody(_ payload: String, key: Curve25519.Signing.PrivateKey) throws -> String {
        let sig = try key.signature(for: Data(payload.utf8)).base64EncodedString()
        return "```\(fenceLabel)\n\(payload)\n```\n\(signaturePrefix) ed25519:\(sig)\n"
    }

    /// Fenced blocks first (line breaks dropped), then each balanced {…} outside strings.
    static func jsonCandidates(_ text: String) -> [String] {
        var out: [String] = []
        var fence: String?
        var body = ""
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if let f = fence {
                if line == f { out.append(body); fence = nil; body = ""; continue }
                body += raw
                continue
            }
            for marker in ["```", "~~~"] where line.hasPrefix(marker) { fence = marker }
        }
        let flat = text.replacingOccurrences(of: "\n", with: " ")
        var depth = 0, inString = false, escaped = false
        var start: String.Index?
        for i in flat.indices {
            let c = flat[i]
            if inString {
                if escaped { escaped = false } else if c == "\\" { escaped = true } else if c == "\"" { inString = false }
                continue
            }
            switch c {
            case "\"" where depth > 0: inString = true
            case "{":
                if depth == 0 { start = i }
                depth += 1
            case "}" where depth > 0:
                depth -= 1
                if depth == 0, let s = start { out.append(String(flat[s...i])); start = nil }
            default: break
            }
            if out.count >= 8 { break }
        }
        return out
    }
}

// MARK: - Trusted by its address

/// Whether an unsigned update really came from the address it shows. The receiving provider records its checks in the
/// Authentication-Results headers it stamps on top (one or several); their authserv-id must match the receiving account's provider (when known),
/// and DMARC (with explicit aligned `header.from`), DKIM (aligned `header.d`/`header.i`), or SPF (aligned
/// `smtp.mailfrom`/`smtp.helo`, without a DMARC failure) must pass. Bare `dmarc=pass` is refused.
/// Mail without a passing provider check is refused and stays ordinary inbox mail.
public enum AgentMailAuth {
    /// Stored on `EmailPairing.problem` and shown on hover when an unsigned mail has no Authentication-Results header.
    public static let noProviderCheckMessage = "Its email had no sender check from your mail provider."
    public static let untrustedAuthservMessage = "Its sender check did not come from your mail provider."

    public enum Verdict: Sendable, Hashable {
        /// "dmarc=pass", "dkim=pass" or "spf=pass" aligned with the sender's domain.
        case pass(String)
        case fail(String)

        public var trusted: Bool { if case .pass = self { true } else { false } }
    }

    /// Trusted RFC 8601 authserv-id host suffixes for a receiving mail account's host (e.g. `imap.mail.me.com` → iCloud).
    public static func expectedAuthservSuffixes(forAccountHost host: String?) -> [String]? {
        guard let raw = host?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !raw.isEmpty else { return nil }
        let h = raw.split(separator: ":").first.map(String.init) ?? raw
        if h == "icloud.com" || h.hasSuffix(".icloud.com") || h == "me.com" || h.hasSuffix(".me.com")
            || h == "mac.com" || h.hasSuffix(".mac.com") || h.hasSuffix(".apple.com") {
            return ["icloud.com", "me.com", "apple.com"]
        }
        if h == "gmail.com" || h.hasSuffix(".gmail.com") || h == "googlemail.com" || h.hasSuffix(".googlemail.com")
            || h == "google.com" || h.hasSuffix(".google.com") {
            return ["mx.google.com", "google.com"]
        }
        if h == "outlook.com" || h.hasSuffix(".outlook.com") || h == "office365.com" || h.hasSuffix(".office365.com")
            || h == "hotmail.com" || h.hasSuffix(".hotmail.com") || h == "live.com" || h.hasSuffix(".live.com")
            || h.hasSuffix(".microsoft.com") {
            return ["outlook.com", "protection.outlook.com", "hotmail.com", "live.com", "microsoft.com"]
        }
        if h == "fastmail.com" || h.hasSuffix(".fastmail.com") || h == "messagingengine.com" || h.hasSuffix(".messagingengine.com") {
            return ["fastmail.com", "messagingengine.com"]
        }
        let parts = h.split(separator: ".")
        if parts.count >= 2 {
            let reg = parts.suffix(2).joined(separator: ".")
            return [h, reg]
        }
        return [h]
    }

    /// `headers`: the raw header section (or the whole raw message; it stops at the first blank line).
    public static func check(headers: String, sender: String, accountHost: String? = nil, ownAddress: Bool = false) -> Verdict {
        _ = ownAddress
        let from = sender.lowercased()
        guard let at = from.lastIndex(of: "@") else { return .fail("the sender has no address") }
        let domain = String(from[from.index(after: at)...])
        // Providers such as iCloud write one Authentication-Results header per check (bimi, arc, dmarc, dkim, spf), so the
        // whole run the receiving provider stamped on top is read, not only the topmost header.
        let known = expectedAuthservSuffixes(forAccountHost: accountHost)
        let stamped = providerHeaders(in: headers, provider: known)
        guard let topmost = stamped.first else { return .fail(Self.noProviderCheckMessage) }
        func authservID(_ value: String) -> String? {
            // RFC 8601: the first segment before ';' is the authserv-id (optionally followed by a version integer).
            guard let first = stripComments(value).split(separator: ";").first,
                  let id = first.split(whereSeparator: \.isWhitespace).first?.lowercased(),
                  !id.isEmpty, !id.contains("="), id != "none" else { return nil }
            return id
        }
        guard let authserv = authservID(topmost) else { return .fail(Self.untrustedAuthservMessage) }
        let expected: [String]
        if let known {
            expected = known
            if !Self.matches(authserv, expected) { return .fail(Self.untrustedAuthservMessage) }
        } else {
            // Unknown provider: later headers must come from the same domain as the topmost one.
            expected = [authserv.split(separator: ".").suffix(2).joined(separator: ".")]
        }
        // The provider's run ends at the first header stamped by anyone else.
        var clauses: [Substring] = []
        for value in stamped {
            guard let id = authservID(value), Self.matches(id, expected) else { break }
            clauses += stripComments(value).split(separator: ";").dropFirst()
        }

        var dmarcFailed = false
        var bestPass: String?
        for clause in clauses {
            let words = clause.split(whereSeparator: \.isWhitespace).map { $0.lowercased() }
            guard let method = words.first else { continue }
            func value(_ key: String) -> String? {
                words.first { $0.hasPrefix(key + "=") }.map {
                    String($0.dropFirst(key.count + 1)).trimmingCharacters(in: CharacterSet(charactersIn: "\"<>"))
                }
            }
            func addressDomain(_ raw: String) -> String {
                let trimmed = raw.trimmingCharacters(in: CharacterSet(charactersIn: "\"<>"))
                if let at = trimmed.lastIndex(of: "@") { return String(trimmed[trimmed.index(after: at)...]) }
                return trimmed
            }
            if method == "dmarc=fail" || method == "dmarc=permerror" {
                dmarcFailed = true
                continue
            }
            // Bare `dmarc=pass` without an aligned `header.from` is never accepted (Slice E).
            if method == "dmarc=pass", let d = value("header.from"), aligned(d, domain) {
                bestPass = bestPass ?? "dmarc=pass"
            } else if method == "dkim=pass",
                      let d = value("header.d") ?? value("header.i").map(addressDomain),
                      aligned(d, domain) {
                bestPass = bestPass ?? "dkim=pass"
            } else if method == "spf=pass",
                      let d = (value("smtp.mailfrom") ?? value("smtp.helo")).map(addressDomain),
                      aligned(d, domain) {
                bestPass = bestPass ?? "spf=pass"
            }
        }
        if dmarcFailed { return .fail("the provider's DMARC check failed for \(domain)") }
        if let pass = bestPass { return .pass(pass) }
        return .fail("the provider's check did not pass for \(domain)")
    }

    /// The sender's domain is the signing domain or under it.
    static func aligned(_ signer: String, _ domain: String) -> Bool {
        let s = signer.trimmingCharacters(in: CharacterSet(charactersIn: "@.")).lowercased()
        return !s.isEmpty && (domain == s || domain.hasSuffix("." + s))
    }

    static func matches(_ authserv: String, _ suffixes: [String]) -> Bool {
        suffixes.contains { authserv == $0 || authserv.hasSuffix("." + $0) }
    }

    /// The Authentication-Results headers (unfolded, top first) the receiving side stamped above the sender's own
    /// headers: reading stops at the first DKIM or ARC signature, which the sending side adds on top of what it sends.
    /// `provider`: the receiving provider's domains, when known. Gmail and Microsoft seal every message they receive
    /// with their own ARC set (`d=google.com`, `d=microsoft.com`) above their Authentication-Results, so an ARC
    /// signature by the provider itself does not stop the reading; one by anyone else does.
    static func providerHeaders(in raw: String, provider: [String]? = nil) -> [String] {
        var out: [String] = []
        var current: (name: String, value: String)?
        func flush() -> Bool {
            guard let c = current else { return true }
            if c.name == "dkim-signature" { return false }
            if c.name == "arc-seal" || c.name == "arc-message-signature" {
                guard let provider, let d = signingDomain(c.value), matches(d, provider) else { return false }
            }
            if c.name == "authentication-results" { out.append(c.value) }
            return true
        }
        for line in raw.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            if line.trimmingCharacters(in: .whitespaces).isEmpty { break }
            if let first = line.first, first == " " || first == "\t" {
                current?.value += " " + line.trimmingCharacters(in: .whitespaces)
                continue
            }
            if !flush() { return out }
            guard let colon = line.firstIndex(of: ":") else { current = nil; continue }
            current = (line[..<colon].trimmingCharacters(in: .whitespaces).lowercased(), String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces))
        }
        _ = flush()
        return out
    }

    /// The `d=` tag of a DKIM-style signature header, lowercased.
    static func signingDomain(_ value: String) -> String? {
        for tag in value.split(separator: ";") {
            let t = tag.trimmingCharacters(in: .whitespaces)
            guard t.lowercased().hasPrefix("d=") else { continue }
            let d = t.dropFirst(2).trimmingCharacters(in: .whitespaces).lowercased()
            return d.isEmpty ? nil : d
        }
        return nil
    }

    static func stripComments(_ s: String) -> String {
        var out = "", depth = 0
        for c in s {
            if c == "(" { depth += 1; continue }
            if c == ")" { depth = max(0, depth - 1); continue }
            if depth == 0 { out.append(c) }
        }
        return out
    }
}
