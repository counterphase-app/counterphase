// The reply proposal (docs/briefs/counterphase-reply-drafting.md). It only returns text for the composer's grey proposal:
// this type has no mail access and nothing here can send or save a message. Saving or sending is the reader's explicit
// action, through the guarded writer.
//
// The model writes the body only; the greeting and closing are applied on this Mac (`ReplyFrame`). Every proposal goes
// through the fact check: a date, time, amount or name the email (or the reader's own words) does not contain becomes a
// gap such as [time]. Results are distinct (a proposal, unavailable, refused, failed), so the screen can say which.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

/// What the reply model sees of one message, and what the reader asked for.
public struct DraftInput: Sendable, Hashable {
    public var fromName: String
    public var fromAddr: String
    public var subject: String
    public var text: String
    /// The reader's clock: the prompt carries their local time so "tomorrow" is read right (the greeting is applied
    /// locally).
    public var now: Date?
    public var timeZone: TimeZone
    /// The answer the reader chose ("Thursday works"), as its label and stance.
    public var intent: String?
    /// What the reader typed under Other… ("say I can't make it, suggest next week").
    public var instruction: String?
    /// The reader's own notes in the body, written out in full by ⌘J.
    public var gist: String?
    /// The open question, when the mail asks several things (the summary's ask text).
    public var question: String?
    /// When the mail was sent: "tomorrow" in it is read against this.
    public var sent: Date?
    /// Who wrote the latest message (sign-off before the From name); resolved from the text when nil.
    public var writer: ReplyWriter?
    /// How the reader writes, learned from replies they sent (card, contact note, at most two past replies).
    public var style: ReplyStyleHint?
    /// The reader's written reply instructions (Settings → Mail → How you write). They win over the learned style.
    public var instructions: String

    public init(fromName: String, fromAddr: String, subject: String, text: String, now: Date? = nil,
                timeZone: TimeZone = .current, intent: String? = nil, instruction: String? = nil, gist: String? = nil,
                question: String? = nil, sent: Date? = nil, writer: ReplyWriter? = nil, style: ReplyStyleHint? = nil,
                instructions: String = "") {
        self.fromName = fromName; self.fromAddr = fromAddr; self.subject = subject; self.text = text
        self.now = now; self.timeZone = timeZone; self.intent = intent; self.instruction = instruction; self.gist = gist
        self.question = question; self.sent = sent; self.writer = writer; self.style = style; self.instructions = instructions
    }
}

/// What one drafting call gave.
public enum DraftResult: Sendable, Equatable {
    /// The body to show in grey (no greeting, no closing).
    case proposal(String)
    /// No model is set up for summaries and drafts.
    case unavailable
    /// The model declined.
    case refused
    /// The call failed; fixed text for the line under the composer.
    case failed(String)
}

public struct DraftEngine: Sendable {
    public let model: ConfiguredModel
    let ledger: UsageLedger
    let factCheck: any FactChecking

    public init(model: ConfiguredModel, database: any DatabaseWriter, pricing: PriceBook = .bundled,
                factCheck: any FactChecking = CoreFactCheck(), now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.ledger = UsageLedger(database, pricing: pricing, now: now)
        self.factCheck = factCheck
    }

    /// Part of the cache key: a new prompt or model is a new proposal.
    public var cacheVersion: String { ReplyPrompt.version + "/" + model.route.model }

    func request(for input: DraftInput) -> ModelRequest {
        let fence = UntrustedFence(name: ReplyPrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: ReplyPrompt.system(instructions: input.instructions, fence: fence),
                     messages: [ChatMessage(.user, ReplyPrompt.user(input, fence: fence))], maxTokens: model.route.isLocal ? 600 : 2000,
                     format: .jsonSchema(Data(ReplyPrompt.schemaJSON.utf8)))
    }

    /// One proposal, with the outcome spelled out. Never throws: the runtime shows each outcome differently.
    public func draft(_ input: DraftInput) async -> DraftResult {
        do {
            guard let text = try await suggestReply(to: input) else { return .refused }
            return .proposal(text)
        } catch is ModelOutputError {
            return .failed("The model's answer could not be read")
        } catch ModelError.missingAPIKey {
            return .unavailable
        } catch ModelError.unsupported {
            return .unavailable
        } catch ModelError.rateLimited {
            return .failed("The model is busy; try again in a moment")
        } catch {
            return .failed("The model could not be reached")
        }
    }

    /// The proposed body, or nil when the model refused. Throws `ModelOutputError.malformed` when the answer is not the
    /// reply JSON, and the provider's error when the call failed.
    public func suggestReply(to input: DraftInput) async throws -> String? {
        let response: ModelResponse
        // "Write it out" (a gist turned into a message) is counted apart from replies in Settings → Usage.
        do {
            response = try await MLXGate.$currentPriority.withValue(.interactive) {
                try await model.complete(request(for: input), purpose: input.gist == nil ? .reply : .writeOut, ledger: ledger)
            }
        } catch ModelError.refused { return nil }
        if response.stopReason == .refusal { return nil }
        let raw = LLMClassifier.stripFences(response.text)
        guard let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any], let reply = obj["reply"] as? String else {
            throw ModelOutputError.malformed("reply")
        }
        var text = ReplyFormatter.layout(String(reply.trimmingCharacters(in: .whitespacesAndNewlines).prefix(ReplyPrompt.replyChars)))
        text = ReplyFrame.strip(text)
        guard !text.isEmpty else { throw ModelOutputError.malformed("empty reply") }
        let replySources = [input.subject, input.fromName, input.fromAddr, input.text,
                            input.intent ?? "", input.instruction ?? "", input.gist ?? "", input.instructions]
        guard !OutputURLGuard.containsForeignURLOrAddress(text, allowedIn: replySources) else {
            throw ModelOutputError.malformed("address in reply")
        }
        return checked(text, input)
    }

    /// Details the email and the reader's own words do not contain become gaps; a sentence whose detail cannot be
    /// turned into a gap is dropped. A weekday or "tomorrow" they do not support becomes a [day] gap first.
    func checked(_ text: String, _ input: DraftInput) -> String {
        let words = [input.subject, input.text, input.intent ?? "", input.instruction ?? "", input.gist ?? "", input.question ?? ""]
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = input.timeZone
        let days = ReplyDays.unsupported(in: text, sources: words, sent: input.sent, calendar: calendar)
        let text = ReplyDays.gapped(text, unsupported: days)
        let resolved = ReplyDays.resolved(sources: words, sent: input.sent, calendar: calendar).joined(separator: " ")
        let source = FactSource(texts: [input.subject, input.fromName, input.fromAddr, input.text, input.intent ?? "",
                                        input.instruction ?? "", input.gist ?? "", input.question ?? "", input.instructions, resolved],
                                year: calendar.component(.year, from: input.sent ?? input.now ?? Date()))
        let bad = factCheck.unverified(text, in: source, allowed: [])
        guard !bad.isEmpty else { return text }
        return ReplyGaps.replacing(bad, in: text) ?? factCheck.keepVerified(text, in: source, allowed: []).text
    }
}

/// Gives a suggested reply the shape of an email when the model returned it as one line: the greeting, the body and
/// the closing each on their own, separated by blank lines. A reply that already has line breaks keeps them (only
/// runs of blank lines are tidied).
public enum ReplyFormatter {
    public static func layout(_ raw: String) -> String {
        var text = raw.replacingOccurrences(of: "\r\n", with: "\n")
        if !text.contains("\n"), text.contains("\\n") {           // a model that escaped its own line breaks
            text = text.replacingOccurrences(of: "\\n", with: "\n")
        }
        if text.contains("\n") { return tidy(text) }
        var body = text.trimmingCharacters(in: .whitespaces)
        var parts: [String] = []
        if let r = body.range(of: greeting, options: [.regularExpression, .caseInsensitive]) {
            parts.append(String(body[r]).trimmingCharacters(in: .whitespaces))
            body = String(body[r.upperBound...]).trimmingCharacters(in: .whitespaces)
        }
        var close: String?
        if let r = body.range(of: closing, options: [.regularExpression, .caseInsensitive]) {
            close = String(body[r]).trimmingCharacters(in: .whitespaces)
            body = String(body[..<r.lowerBound]).trimmingCharacters(in: .whitespaces)
        }
        if !body.isEmpty { parts.append(contentsOf: paragraphs(body)) }
        if let close { parts.append(close) }
        return parts.joined(separator: "\n\n")
    }

    /// "Dear Anna," / "Good afternoon Patricia," / "Hi team!" at the very start, up to its comma or exclamation mark.
    static let greeting = #"^(?:(?:dear|hi|hello|hey|good (?:morning|afternoon|evening)|bonjour|bonsoir|hola|buenos d[ií]as|buenas tardes|hallo|guten (?:morgen|tag|abend)|ciao|buongiorno|buonasera)(?![-\w])[^,!.?\n]{0,40}[,!]|(?:morning|afternoon|evening)(?:\s+[A-Z][^,!.?\n]{0,30})?[,!])"#
    /// "Kind regards," / "Many thanks" at the very end (after the last sentence).
    static let closing = #"(?<=[.!?])\s+(kind regards|best regards|warm regards|regards|best wishes|all the best|many thanks|thanks again|thank you|thanks|best|cheers|sincerely|yours sincerely|yours faithfully|cordialement|bien [àa] vous|saludos|un saludo|atentamente|viele gr[üu](ß|ss)e|mit freundlichen gr[üu](ß|ss)en|cordiali saluti)[,.!]?\s*$"#

    /// A long body splits into paragraphs of about three sentences; a short one stays as one.
    static func paragraphs(_ body: String) -> [String] {
        var sentences: [String] = []
        body.enumerateSubstrings(in: body.startIndex..., options: .bySentences) { s, _, _, _ in
            if let s { sentences.append(s.trimmingCharacters(in: .whitespaces)) }
        }
        sentences = sentences.filter { !$0.isEmpty }
        guard sentences.count > 3 else { return [body] }
        var out: [String] = []
        var i = 0
        while i < sentences.count {
            let take = sentences.count - i == 4 ? 2 : min(3, sentences.count - i)
            out.append(sentences[i..<(i + take)].joined(separator: " "))
            i += take
        }
        return out
    }

    static func tidy(_ text: String) -> String {
        text.replacingOccurrences(of: #"\n[ \t]*\n([ \t]*\n)+"#, with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
