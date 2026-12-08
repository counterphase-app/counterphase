// Summaries (brief §2 and §7 decision 4): only for mail that matters or is opened, one request at a time, cached by
// message and prompt version, every summary through the fact check. Port of tools/nc/nclib/summarise.py.
//
// Order: opened mail first, then New, then Recent; first come first served within a level. A message asked for again
// while waiting moves up to the higher level; one asked for while its request is running waits for that answer.
//
// Note: ToplineAI also has a `SummaryEngine` (Topline's item summaries). Code that imports both modules names this
// one `CounterphaseModels.SummaryEngine`.

import CounterphaseCore
import Foundation
import GRDB
import ToplineAI
import ToplineCore

/// What the summary model sees of one message.
public struct SummaryInput: Sendable, Hashable {
    public var messageID: Int64
    public var fromName: String
    public var fromAddr: String
    public var subject: String
    /// Seconds since 1970.
    public var ts: Int
    /// The readable body text, or the snippet when there is no body.
    public var text: String
    /// Attachment file names (R2-B: lets the model say the content is in an attachment).
    public var attachments: [String]
    /// The link candidates built in code (`LinkExtractor`); the model answers with an index into this list.
    public var links: [LinkCandidate]
    /// Reply drafting: mail from a person (`ReplyEligibility.wantsCandidates`) asks for up to two reply candidates in
    /// the same call. Everything else gets none, whatever the model returns.
    public var wantsReplies: Bool
    /// Rules revision 2: "Bulk: yes (mailing list) · …" from the headers, or "" (`BulkVerdict.promptLine`).
    public var headerFacts: String
    /// Who wrote the latest message, resolved by the caller with the owner's names and addresses (so the prompt can say
    /// the writer is the reader). Resolved from the text alone when nil.
    public var writer: ReplyWriter?

    public init(messageID: Int64, fromName: String, fromAddr: String, subject: String, ts: Int, text: String,
                attachments: [String] = [], links: [LinkCandidate] = [], wantsReplies: Bool = false, headerFacts: String = "",
                writer: ReplyWriter? = nil) {
        self.messageID = messageID; self.fromName = fromName; self.fromAddr = fromAddr; self.subject = subject; self.ts = ts
        self.text = text; self.attachments = attachments; self.links = links; self.wantsReplies = wantsReplies
        self.headerFacts = headerFacts; self.writer = writer
    }
}

/// Which mail is summarised, most urgent first. Earlier and held-back mail is summarised only when opened.
public enum SummaryPriority: Int, Sendable, Hashable, Comparable, CaseIterable {
    case opened = 0, new, recent

    public init?(tier: Tier) {
        switch tier {
        case .new: self = .new
        case .recent: self = .recent
        case .earlier, .held, .heldOld: return nil
        }
    }

    public static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }
}

public enum ModelOutputError: Error, Equatable, Sendable {
    /// The answer was not the JSON the schema asks for. Nothing is cached.
    case malformed(String)
}

public actor SummaryEngine {
    public let model: ConfiguredModel
    let store: SummaryStore
    let ledger: UsageLedger
    let factCheck: any FactChecking
    let context: ReaderContext
    let timeZone: TimeZone
    let now: @Sendable () -> Date
    /// Consecutive failed requests after which the rest of the queue is failed too (the server is down).
    let failureLimit = 3

    private struct Job {
        var input: SummaryInput
        var priority: SummaryPriority
        var seq: Int
        var force: Bool
        var waiters: [CheckedContinuation<MailSummary?, any Error>]
    }

    private var pending: [Int64: Job] = [:]
    private var running: [Int64: [CheckedContinuation<MailSummary?, any Error>]] = [:]
    private var idleWaiters: [CheckedContinuation<Void, Never>] = []
    private var draining = false
    private var seq = 0
    /// Messages whose answer only said the email had no text (`NonSummary`), with the text the model saw. The same text
    /// is not sent again; new text (the body arrived) is tried once more.
    private var rejected: [Int64: Int] = [:]
    /// Model calls answered with a non-summary (tests).
    public private(set) var rejections = 0

    public init(model: ConfiguredModel, database: any DatabaseWriter, factCheck: any FactChecking = CoreFactCheck(),
                context: ReaderContext = .empty, pricing: PriceBook = .bundled, timeZone: TimeZone = .current,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.model = model
        self.store = SummaryStore(database)
        self.ledger = UsageLedger(database, pricing: pricing, now: now)
        self.factCheck = factCheck
        self.context = context
        self.timeZone = timeZone
        self.now = now
    }

    // MARK: Asking

    /// Summaries are cached per model: switching back to a model shows its summaries again without asking.
    public var cacheKey: String { model.route.model }

    /// The cached summary for the current prompt version and this model, without asking the model.
    public func cached(_ messageID: Int64) throws -> MailSummary? { try store.summary(messageID: messageID, model: cacheKey) }

    /// The summary for `input`: from the cache, or after its turn in the queue. Nil when there is no text to work from,
    /// or the model only said there was none (`NonSummary`; asked again once the text changes).
    /// A refusal returns a summary with `refused` set and no text.
    public func summarise(_ input: SummaryInput, priority: SummaryPriority, force: Bool = false) async throws -> MailSummary? {
        if !force, let have = try store.summary(messageID: input.messageID, model: cacheKey) { return have }
        return try await withCheckedThrowingContinuation { continuation in
            add(input, priority: priority, force: force, waiter: continuation)
        }
    }

    /// Queue `input` without waiting for it. A message already cached is not queued.
    public func enqueue(_ input: SummaryInput, priority: SummaryPriority) {
        if (try? store.summary(messageID: input.messageID, model: cacheKey)) != nil { return }
        add(input, priority: priority, force: false, waiter: nil)
    }

    /// Returns once the queue is empty and no request is running.
    public func waitUntilIdle() async {
        if !draining { return }
        await withCheckedContinuation { idleWaiters.append($0) }
    }

    public var queued: Int { pending.count }

    private func add(_ input: SummaryInput, priority: SummaryPriority, force: Bool,
                     waiter: CheckedContinuation<MailSummary?, any Error>?) {
        let id = input.messageID
        if running[id] != nil {
            if let waiter { running[id]?.append(waiter) }
        } else if var job = pending[id] {
            job.priority = min(job.priority, priority)
            job.force = job.force || force
            if let waiter { job.waiters.append(waiter) }
            pending[id] = job
        } else {
            seq += 1
            pending[id] = Job(input: input, priority: priority, seq: seq, force: force, waiters: waiter.map { [$0] } ?? [])
        }
        if !draining {
            draining = true
            Task { await self.drain() }
        }
    }

    private func next() -> Job? {
        guard let job = pending.values.min(by: { ($0.priority, $0.seq) < ($1.priority, $1.seq) }) else { return nil }
        pending[job.input.messageID] = nil
        return job
    }

    private func drain() async {
        var failures = 0
        while let job = next() {
            let id = job.input.messageID
            running[id] = job.waiters
            let gatePriority: MLXGate.Priority = job.priority == .opened ? .opened : .background
            let result: Result<MailSummary?, any Error>
            do {
                result = .success(try await MLXGate.$currentPriority.withValue(gatePriority) {
                    try await process(job.input, force: job.force)
                })
            } catch { result = .failure(error) }
            for waiter in running.removeValue(forKey: id) ?? [] { waiter.resume(with: result) }
            if case .failure(let error) = result, !(error is ModelOutputError) {
                failures += 1
                if failures >= failureLimit {
                    let stopped = pending.values.flatMap(\.waiters)
                    pending.removeAll()
                    for waiter in stopped { waiter.resume(throwing: error) }
                }
            } else {
                failures = 0
            }
        }
        draining = false
        let waiters = idleWaiters
        idleWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    // MARK: One message

    private func process(_ input: SummaryInput, force: Bool) async throws -> MailSummary? {
        if !force, let have = try store.summary(messageID: input.messageID, model: cacheKey) { return have }
        guard !(input.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && input.subject.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) else { return nil }
        let seen = Self.signature(input)
        if !force, rejected[input.messageID] == seen { return nil }      // waits for different text
        let clock = ContinuousClock(), start = clock.now
        let (summary, _) = try await make(input)
        // "The email contains no text about …" is not a summary: nothing is stored or shown.
        if summary.isNonSummary {
            rejected[input.messageID] = seen
            rejections += 1
            return nil
        }
        rejected[input.messageID] = nil
        let ms = Elapsed.ms(clock.now - start)
        try store.save(summary, messageID: input.messageID, model: cacheKey, ms: ms, now: Int(now().timeIntervalSince1970))
        return summary
    }

    static func signature(_ input: SummaryInput) -> Int {
        var h = Hasher()
        h.combine(input.subject)
        h.combine(input.text)
        return h.finalize()
    }

    func request(for input: SummaryInput) -> ModelRequest {
        let fence = UntrustedFence(name: SummaryPrompt.fenceName)
        return ModelRequest(tier: .fast, model: model.route.model, system: SummaryPrompt.system(context, fence: fence),
                     messages: [ChatMessage(.user, SummaryPrompt.user(input, timeZone: timeZone, fence: fence))],
                     // Hosted models may reason before answering, which counts against the limit.
                     maxTokens: model.route.isLocal ? 420 : 2000,
                     format: .jsonSchema(SummaryPrompt.schema(dropMaxItems: model.route.kind == .anthropic)))
    }

    /// Ask, fact-check, ask once more when details are unverified, then keep only verified text: the gist sentence by
    /// sentence, the topic and ask_text whole, the deadline only when the mail supports it, the link index only when
    /// it points into the candidate list.
    private func make(_ input: SummaryInput) async throws -> (MailSummary, String) {
        let request = request(for: input)
        let first: ModelResponse
        do { first = try await model.complete(request, purpose: .summary, ledger: ledger) }
        catch ModelError.refused { return (.refusal, model.route.model) }
        let modelName = first.model.isEmpty ? model.route.model : first.model
        if first.stopReason == .refusal { return (.refusal, modelName) }
        var (out, raw) = try SummaryOutput.parse(first.text)

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let redactedText = SignInCodes.redact(input.text), redactedSubject = SignInCodes.redact(input.subject)
        let source = FactSource(texts: [redactedSubject, input.fromName, input.fromAddr,
                                        SummaryPrompt.dateLine(input.ts, timeZone: timeZone), redactedText],
                                year: calendar.component(.year, from: Date(timeIntervalSince1970: TimeInterval(input.ts))))
        let allowed = context.names
        func unverified(_ s: MailSummary) -> [String] {
            var seen: Set<String> = []
            return (factCheck.unverified(s.gist, in: source, allowed: allowed) + factCheck.unverified(s.topic, in: source, allowed: allowed)
                    + factCheck.unverified(s.askText, in: source, allowed: allowed)).filter { seen.insert($0).inserted }
        }
        let bad = unverified(out)
        if !bad.isEmpty {
            out.retried = true
            var retry = request
            retry.messages += [ChatMessage(.assistant, raw), ChatMessage(.user, SummaryPrompt.correction(bad))]
            if let second = try? await model.complete(retry, purpose: .summary, ledger: ledger), second.stopReason != .refusal,
               case let (out2, _)? = try? SummaryOutput.parse(second.text), unverified(out2).count < bad.count {
                out = out2
                out.retried = true
            }
        }
        let (kept, droppedDetails) = factCheck.keepVerified(out.gist, in: source, allowed: allowed)
        var dropped = droppedDetails.count
        let urlSources: [String] = [redactedSubject, input.fromName, input.fromAddr, redactedText] + input.links.map(\.url.absoluteString)
        let safeGist = OutputURLGuard.stripForeignURLsAndAddresses(kept, allowedIn: urlSources)
        if safeGist != kept { dropped += 1 }
        out.gist = safeGist
        out.summary = safeGist
        if !out.topic.isEmpty {
            if !factCheck.unverified(out.topic, in: source, allowed: allowed).isEmpty
                || OutputURLGuard.containsForeignURLOrAddress(out.topic, allowedIn: urlSources) {
                out.topic = ""; dropped += 1
            }
        }
        if !out.askText.isEmpty {
            if !factCheck.unverified(out.askText, in: source, allowed: allowed).isEmpty
                || OutputURLGuard.containsForeignURLOrAddress(out.askText, allowedIn: urlSources) {
                out.askText = ""
                dropped += 1
            }
        }
        out.replies = out.replies.filter {
            !OutputURLGuard.containsForeignURLOrAddress($0.body, allowedIn: urlSources)
                && !OutputURLGuard.containsForeignURLOrAddress($0.label, allowedIn: urlSources)
        }
        out.action = out.needs == "none" ? "" : out.askText
        if let d = out.deadline, !SummaryOutput.deadlineSupported(d, text: redactedSubject + "\n" + redactedText, sent: input.ts,
                                                                    timeZone: timeZone) {
            out.deadline = nil
            dropped += 1
        }
        if let i = out.linkIndex, !input.links.indices.contains(i) { out.linkIndex = nil }
        if out.contentLocation == "behind_link", input.links.isEmpty { out.contentLocation = "in_mail" }
        if out.contentLocation == "attachment", input.attachments.isEmpty { out.contentLocation = "in_mail" }
        out.replies = Self.checkedReplies(out, input: input, source: source, allowed: allowed, factCheck: factCheck,
                                          text: redactedSubject + "\n" + redactedText, calendar: calendar)
        // The writer only when the latest message or the From header names them. Whether it is the reader is decided
        // where the greeting is made (`ReplyWriter.resolve` with the owner's names).
        out.writer = WriterName.validated(out.writer, text: input.text, displayName: input.fromName, address: input.fromAddr) ?? ""
        out.dropped = dropped
        out.fallback = out.gist.isEmpty
        return (out, modelName)
    }
}

extension SummaryEngine {
    /// Reply candidates that may be shown: only when asked for and the person is waiting for an answer; each label and
    /// body fact-checked (an unsupported date, time, amount or name in the body becomes a gap; in the label, the candidate
    /// is dropped); no speculative acceptance on money, legal or health mail; at most two.
    static func checkedReplies(_ s: MailSummary, input: SummaryInput, source: FactSource, allowed: [String],
                               factCheck: any FactChecking, text: String, calendar: Calendar = Calendar(identifier: .gregorian))
        -> [ReplyCandidate] {
        guard input.wantsReplies, s.ask == "reply" || ReplyEligibility.asksQuestion(input.text), !s.commercial else { return [] }
        // Days are checked against what the email says, not the Sent line the prompt adds (that names the day it was
        // sent, not a day anyone proposed); "tomorrow" in the email is read against the sent date.
        let sent = Date(timeIntervalSince1970: TimeInterval(input.ts))
        let words = [SignInCodes.redact(input.subject), SignInCodes.redact(input.text)]
        // The weekday "tomorrow" falls on may be said by name ("Thursday works").
        var source = source
        source.texts.append(ReplyDays.resolved(sources: words, sent: sent, calendar: calendar).joined(separator: " "))
        var kept: [ReplyCandidate] = []
        for c in s.replies {
            guard ReplyDays.unsupported(in: c.label, sources: words, sent: sent, calendar: calendar).isEmpty,
                  factCheck.unverified(c.label, in: source, allowed: allowed).isEmpty else { continue }
            let dayless = ReplyDays.gapped(c.body, unsupported: ReplyDays.unsupported(in: c.body, sources: words, sent: sent,
                                                                                      calendar: calendar))
            let bad = factCheck.unverified(dayless, in: source, allowed: allowed)
            guard let body = bad.isEmpty ? dayless : ReplyGaps.replacing(bad, in: dayless) else { continue }
            kept.append(ReplyCandidate(label: c.label, stance: c.stance, body: body))
        }
        kept = ReplyAnswering.preferringAnswers(kept, text: input.text)
        let sensitive = ReplyEligibility.sensitive(senderType: s.senderType, relevance: s.relevance, text: text)
        return ReplyCandidates.capped(ReplyCandidates.withoutSpeculativeAcceptance(kept, sensitive: sensitive))
    }
}

/// Validates and cleans the model's answer as the prototype's `_clean`: the required fields must be there with the
/// right types; labels outside the schema fall back to their neutral value; text is trimmed to length.
enum SummaryOutput {
    /// Reads a v3–v5 answer. Labels outside the schema fall back to their neutral value; text is trimmed to length.
    static func parse(_ text: String) throws -> (MailSummary, raw: String) {
        let raw = LLMClassifier.stripFences(text)
        guard let data = raw.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ModelOutputError.malformed("not a JSON object")
        }
        guard let gist = obj["gist"] as? String else { throw ModelOutputError.malformed("gist") }
        guard let senderType = obj["sender_type"] as? String else { throw ModelOutputError.malformed("sender_type") }
        guard let relevance = obj["relevance"] as? String else { throw ModelOutputError.malformed("relevance") }
        guard let ask = obj["ask"] as? String else { throw ModelOutputError.malformed("ask") }
        guard let topics = obj["topics"] as? [Any] else { throw ModelOutputError.malformed("topics") }
        guard let commercialValue = obj["commercial"] as? NSNumber, CFGetTypeID(commercialValue) == CFBooleanGetTypeID()
        else { throw ModelOutputError.malformed("commercial") }
        let topic = obj["topic"] as? String ?? ""
        // v5: the writer is optional in what is read (a v4 answer gives none).
        let writer = WriterName.cleanName(obj["writer"] as? String ?? "") ?? ""
        let askText = obj["ask_text"] as? String ?? ""
        let location = obj["content_location"] as? String ?? "in_mail"
        let index = (obj["link_index"] as? NSNumber).map(\.intValue) ?? -1
        let deadline = (obj["deadline"] as? String).map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        // v4: candidates are optional in what is read (a model that leaves them out, or a v3 answer, gives none).
        var replies: [ReplyCandidate] = []
        for case let r as [String: Any] in (obj["replies"] as? [Any]) ?? [] {
            guard let label = r["label"] as? String, let body = r["body"] as? String else { continue }
            if let c = ReplyCandidates.clean(label: label, stance: r["stance"] as? String ?? "neutral", body: body) { replies.append(c) }
        }

        var cleanTopics: [String] = []
        for case let t as String in topics {
            let topic = String(collapse(t.lowercased()).prefix(30))
            if !topic.isEmpty, !topic.contains(where: \.isNumber), !cleanTopics.contains(topic) { cleanTopics.append(topic) }
        }
        let cleanAsk = SummaryPrompt.asks.contains(ask) ? ask : "none"
        let cleanGist = words(collapse(gist), max: 24)
        let needs = MailSummary.needs(fromAsk: cleanAsk)
        let cleanAskText = cleanAsk == "none" ? "" : words(collapse(askText), max: 8)
        var out = MailSummary(
            summary: cleanGist,
            senderType: SummaryPrompt.senderTypes.contains(senderType) ? senderType : "other",
            relevance: SummaryPrompt.relevance.contains(relevance) ? relevance : "none",
            needs: needs,
            action: needs == "none" ? "" : cleanAskText,
            topics: Array(cleanTopics.prefix(4)),
            commercial: commercialValue.boolValue,
            schema: 3, gist: cleanGist,
            topic: words(collapse(topic).trimmingCharacters(in: CharacterSet(charactersIn: ".")), max: 5),
            ask: cleanAsk, askText: cleanAskText,
            contentLocation: SummaryPrompt.locations.contains(location) ? location : "in_mail",
            linkIndex: index >= 0 ? index : nil,
            deadline: SummaryDeadline.parse(deadline, timeZone: TimeZone(identifier: "UTC")!) == nil ? nil : String(deadline.prefix(10)))
        out.replies = ReplyCandidates.capped(replies)
        out.writer = writer
        return (out, raw)
    }

    static func collapse(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }

    /// At most `max` words.
    static func words(_ s: String, max: Int) -> String {
        let w = s.split(separator: " ")
        return w.count <= max ? s : w.prefix(max).joined(separator: " ")
    }

    /// Folded weekday names in EN/FR/DE/ES/IT, indexed by Calendar weekday - 1 (0 = Sunday … 6 = Saturday).
    static let weekdays: [[String]] = [
        ["sunday", "sun", "dimanche", "dim", "domingo", "dom", "sonntag", "domenica"],
        ["monday", "mon", "lundi", "lun", "lunes", "montag", "lunedi"],
        ["tuesday", "tue", "tues", "mardi", "martes", "dienstag", "martedi"],
        ["wednesday", "wed", "mercredi", "mer", "miercoles", "mittwoch", "mercoledi"],
        ["thursday", "thu", "thur", "thurs", "jeudi", "jeu", "jueves", "donnerstag", "giovedi"],
        ["friday", "fri", "vendredi", "ven", "viernes", "vie", "freitag", "venerdi"],
        ["saturday", "sat", "samedi", "sam", "sabado", "samstag", "sabato"],
    ]

    /// Folded relative deadline phrases in EN/FR/DE/ES/IT.
    static let relativeDeadlines: [String] = [
        "today", "tomorrow", "tonight", "end of the day", "end of day", "eod",
        "next week", "this week", "this weekend", "end of the week", "end of week",
        "next month", "end of the month", "end of month",
        "aujourd'hui", "demain", "apres-demain", "ce soir", "fin de journee",
        "la semaine prochaine", "semaine prochaine", "cette semaine", "ce week-end", "fin de semaine",
        "le mois prochain", "mois prochain", "fin du mois",
        "heute", "morgen", "ubermorgen", "uebermorgen", "heute abend",
        "nachste woche", "naechste woche", "diese woche", "dieses wochenende", "ende der woche",
        "nachsten monat", "naechsten monat", "ende des monats",
        "hoy", "manana", "pasado manana", "esta noche",
        "la proxima semana", "proxima semana", "la semana que viene", "esta semana", "este fin de semana", "fin de semana",
        "el proximo mes", "proximo mes", "fin de mes",
        "oggi", "domani", "dopodomani", "stasera",
        "la prossima settimana", "prossima settimana", "questa settimana", "questo fine settimana", "fine settimana",
        "il prossimo mese", "prossimo mese", "fine mese",
    ]

    /// A deadline the mail supports: within a day before and 400 days after the mail was sent, and the mail names that
    /// day (its day of the month, its weekday, or a relative date phrase in EN/FR/DE/ES/IT).
    static func deadlineSupported(_ iso: String, text: String, sent: Int, timeZone: TimeZone) -> Bool {
        guard let date = SummaryDeadline.parse(iso, timeZone: timeZone) else { return false }
        let t = date.timeIntervalSince1970
        guard t >= Double(sent - 86_400 * 2), t <= Double(sent + 86_400 * 400) else { return false }
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let folded = FactCheck.fold(text)
        let day = cal.component(.day, from: date), weekday = cal.component(.weekday, from: date)
        if folded.range(of: #"(?<!\d)0?\#(day)(st|nd|rd|th|er|e|eme|te|ten|ter|o|a)?(?!\d)"#, options: .regularExpression) != nil { return true }
        for name in weekdays[weekday - 1] {
            if folded.range(of: "\\b" + NSRegularExpression.escapedPattern(for: name) + "\\b", options: .regularExpression) != nil { return true }
        }
        return relativeDeadlines.contains {
            folded.range(of: "\\b" + NSRegularExpression.escapedPattern(for: $0) + "\\b", options: .regularExpression) != nil
        }
    }
}
