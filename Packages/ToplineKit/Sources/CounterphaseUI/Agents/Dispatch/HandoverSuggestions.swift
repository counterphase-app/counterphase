// Suggested requests in the hand-over composer (docs/proposals/2026-12-06-hand-to-agent-inline.md, "Suggested
// requests"). A fixed catalogue in code; rules on facts the app already has choose and order up to four. The chip is
// the short label; a tap fills the field with the full sentence, which the reader can edit, and never sends.
//
// Safety: a suggestion's words are never written from the item. The rules pick from the catalogue; the reader's own
// recent requests are their own words; and a model, when one is asked, may only return catalogue ids to reorder
// (`reordered` ignores anything else). So a mail cannot plant a request.

import Foundation

/// One chip.
public struct HandoverSuggestion: Sendable, Hashable, Identifiable {
    /// A catalogue id ("mail.reply"), or "recent:<n>" for one of the reader's own.
    public var id: String
    /// The chip: "Draft a reply".
    public var label: String
    /// What fills the field.
    public var text: String
    /// The agent must be able to fetch the mail's attachment itself (a personal agent with mail access); a coding
    /// agent and a ChatGPT dot get only the attachment's name, so the chip is left out for them.
    public var needsAttachment = false

    public init(id: String, label: String, text: String, needsAttachment: Bool = false) {
        self.id = id; self.label = label; self.text = text; self.needsAttachment = needsAttachment
    }

    public var isRecent: Bool { id.hasPrefix("recent:") }

    public func offered(to target: SendTarget) -> Bool {
        guard needsAttachment else { return true }
        if case .agent = target { return true }
        return false
    }
}

/// What the rules look at. All of it is already on this Mac; none of it is shown.
public struct HandoverFacts: Sendable, Hashable {
    public var kind: KnowledgeSubject.Kind?
    public var asksQuestion = false
    public var hasDates = false
    public var earlierMessages = 0
    public var hasAttachments = false
    /// A newsletter, a promotion or another mail nobody expects an answer to.
    public var bulk = false
    public var isVideo = false
    public var hasText = false
    public var long = false
    public var hasLocation = false
    public var hasLink = false
    public var hasNotes = false
    public var hasDue = false
    /// An agent thread that is waiting on a question.
    public var hasQuestion = false

    public init(kind: KnowledgeSubject.Kind? = nil) { self.kind = kind }

    static let bulkCategories: Set<String> = ["newsletter", "newsletters", "promotion", "promotions", "shopping", "social", "notification",
                                              "notifications", "update", "updates", "receipt", "receipts", "order", "orders"]
    static let videoHosts = ["youtube.com", "youtu.be", "vimeo.com"]

    public static func of(_ item: HandoverItem?) -> HandoverFacts {
        guard let item else { return HandoverFacts() }
        let s = item.subject
        var f = HandoverFacts(kind: s.kind)
        func detail(_ label: String) -> String { s.details.first { $0.label == label }?.value ?? "" }
        let body = item.body ?? ""
        let text = body.isEmpty ? s.gist : String(body.prefix(6_000))
        f.hasText = !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        f.long = body.count > 6_000
        f.asksQuestion = text.contains("?") || s.title.contains("?")
        f.hasDates = Self.mentionsDate(text) || Self.mentionsDate(s.title)
        f.earlierMessages = item.thread.count + item.threadOlder
        f.hasAttachments = !detail("Attachments").isEmpty
        f.bulk = Self.bulkCategories.contains(detail("Category").lowercased())
        let host = s.url?.host()?.lowercased() ?? ""
        f.isVideo = s.kind == .feed && Self.videoHosts.contains { host == $0 || host.hasSuffix("." + $0) }
        f.hasLocation = !detail("Where").isEmpty
        f.hasLink = s.url != nil
        f.hasNotes = s.kind == .reminder && f.hasText
        f.hasDue = !detail("Due").isEmpty
        f.hasQuestion = !detail("Its question").isEmpty
        return f
    }

    /// A weekday, a month, "tomorrow", or a numeric date or time. Cheap, and wrong only towards offering one more chip.
    static func mentionsDate(_ text: String) -> Bool {
        text.range(of: #"\b(mon|tues?|wed(nes)?|thur?s?|fri|sat(ur)?|sun)(day)?\b|\b(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)\s+\d{1,2}\b|\b\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\btomorrow\b|\bnext week\b|\b\d{1,2}[./]\d{1,2}([./]\d{2,4})?\b|\b\d{1,2}[:.]\d{2}\s?(am|pm)?\b"#,
                   options: [.regularExpression, .caseInsensitive]) != nil
    }
}

/// What a model is asked, when one reorders the chips: the kind, the ids on offer and the facts. It answers with ids.
public struct HandoverSuggestionQuery: Sendable, Hashable {
    public var kind: KnowledgeSubject.Kind
    public var ids: [String]
    public var facts: HandoverFacts
}

public enum HandoverSuggestions {
    public static let max = 4
    /// A model's order is used only if it arrives this soon after the composer opened: chips never move under the pointer.
    public static let reorderWindow: TimeInterval = 0.6

    // MARK: Catalogue

    static func chip(_ id: String, _ label: String, _ text: String, attachment: Bool = false) -> HandoverSuggestion {
        HandoverSuggestion(id: id, label: label, text: text, needsAttachment: attachment)
    }

    public static let catalogue: [HandoverSuggestion] = [
        chip("mail.reply", "Draft a reply", "Draft a reply in my voice. Show me the draft; do not send anything."),
        chip("mail.dates", "Check the dates", "Check these dates against my calendar and tell me what clashes."),
        chip("mail.thread", "Summarise the thread", "Summarise this thread: who asked for what, and what is still open."),
        chip("mail.attachment", "Read the attachment", "Read the attachment and tell me what I need to decide.", attachment: true),
        chip("mail.summary", "Summarise", "Summarise this for me: what it says, what is new, and whether I need to do anything."),
        chip("notes", "Add to my notes", "Add the key facts to my notes, with the link."),
        chip("article.summary", "Summarise", "Summarise this for me: the main argument, the evidence and what is new."),
        chip("research", "Research this", "Research this further: what do other good sources say, and what is disputed?"),
        chip("article.counter", "Find the counter-arguments", "Find the strongest counter-arguments to this and say how well they hold."),
        chip("video.summary", "Summarise the video", "Summarise this video: what it covers and what is worth my time."),
        chip("video.moments", "Key moments", "List the key moments with timestamps."),
        chip("event.prepare", "Prepare me", "Prepare me for this: what it is about, who is coming, what I should read first."),
        chip("event.documents", "Find the documents", "Find the documents and mails I need for this and list them."),
        chip("event.travel", "Plan the travel", "Plan how I get there and when I should leave."),
        chip("reminder.do", "Do this", "Do this for me as far as you can, and tell me what is left."),
        chip("reminder.steps", "Break it down", "Break this down into steps I can do one at a time."),
        chip("agent.status", "Summarise where it stands", "Summarise where this stands and what is left to do."),
        chip("agent.answer", "Answer its question", "Draft an answer to its question for me to review."),
    ]

    static let byID = Dictionary(uniqueKeysWithValues: catalogue.map { ($0.id, $0) })

    /// The catalogue ids for these facts, best first. Pure and stable: the same facts give the same order.
    public static func ids(_ f: HandoverFacts) -> [String] {
        switch f.kind {
        case .mail?:
            if f.bulk { return ["mail.summary", "notes", "research"] + (f.hasDates ? ["mail.dates"] : []) }
            var out: [String] = []
            if f.asksQuestion { out.append("mail.reply") }
            if f.hasDates { out.append("mail.dates") }
            if f.earlierMessages >= 2 { out.append("mail.thread") }
            if f.hasAttachments { out.append("mail.attachment") }
            if !f.asksQuestion { out.append("mail.reply") }
            if f.long, f.earlierMessages < 2 { out.append("mail.summary") }
            out.append("notes")
            return out
        case .feed?:
            if f.isVideo { return ["video.summary"] + (f.hasText ? ["video.moments"] : []) + ["notes", "research"] }
            return ["article.summary", "research", "notes", "article.counter"]
        case .event?:
            return ["event.prepare", "event.documents"] + (f.hasLocation ? ["event.travel"] : [])
        case .reminder?:
            return ["reminder.do", "reminder.steps", "research"]
        case .agent?:
            return (f.hasQuestion ? ["agent.answer", "agent.status"] : ["agent.status"])
        case nil:
            return []
        }
    }

    /// Up to four chips for an item: the catalogue's first two, then the reader's two most recent distinct requests for
    /// this kind, then the rest of the catalogue. A chip the agent cannot do is left out.
    public static func pick(item: HandoverItem?, target: SendTarget, recent: [String]) -> [HandoverSuggestion] {
        pick(facts: .of(item), target: target, recent: recent)
    }

    public static func pick(facts: HandoverFacts, target: SendTarget, recent: [String]) -> [HandoverSuggestion] {
        let chosen = ids(facts).compactMap { byID[$0] }.filter { $0.offered(to: target) }
        let known = Set(catalogue.map { $0.text.lowercased() })
        var seen = Set<String>()
        let own = recent.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && !known.contains($0.lowercased()) && seen.insert($0.lowercased()).inserted }
            .prefix(2).enumerated().map { n, text in
                HandoverSuggestion(id: "recent:\(n)", label: shortLabel(text), text: text)
            }
        return Array((Array(chosen.prefix(2)) + own + Array(chosen.dropFirst(2))).prefix(max))
    }

    /// A recent request as a chip: its first words, at most 26 characters.
    static func shortLabel(_ text: String) -> String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count > 26 else { return t }
        let head = t.prefix(25)
        let cut = head.lastIndex(of: " ").map { head[..<$0] } ?? head
        return cut.trimmingCharacters(in: .punctuationCharacters.union(.whitespaces)) + "…"
    }

    /// The same chips in a model's order. The answer must name exactly the catalogue chips on offer, each once; anything
    /// else (an unknown id, a missing one, words) is ignored and the order stays. The reader's own chips keep their place.
    public static func reordered(_ chips: [HandoverSuggestion], by ids: [String]) -> [HandoverSuggestion] {
        let fixed = chips.filter { !$0.isRecent }
        guard ids.count == fixed.count, Set(ids) == Set(fixed.map(\.id)), Set(ids).count == ids.count else { return chips }
        var next = ids.compactMap { id in fixed.first { $0.id == id } }.makeIterator()
        return chips.map { $0.isRecent ? $0 : (next.next() ?? $0) }
    }
}

/// What a model is told when it reorders the chips, and how its answer is read. Nothing from the item goes: only its
/// kind, the chips on offer and yes/no facts. The answer is a list of ids; `HandoverSuggestions.reordered` drops it
/// unless it names exactly the chips on offer.
public enum HandoverSuggestionPrompt {
    public static let system = """
        You order suggested requests for an item a person is about to hand to an assistant. Put the request they most \
        likely want first. Answer with JSON only: {"order": ["id", ...]}, using every id given, each once, and no others.
        """

    public static let schemaJSON = """
        {"type":"object","properties":{"order":{"type":"array","items":{"type":"string"}}},"required":["order"],"additionalProperties":false}
        """

    public static func user(_ q: HandoverSuggestionQuery) -> String {
        let f = q.facts
        var facts: [String] = []
        if f.asksQuestion { facts.append("asks a question") }
        if f.hasDates { facts.append("mentions dates") }
        if f.earlierMessages > 0 { facts.append("\(f.earlierMessages) earlier messages") }
        if f.hasAttachments { facts.append("has attachments") }
        if f.bulk { facts.append("a newsletter or notification") }
        if f.isVideo { facts.append("a video") }
        if f.long { facts.append("long") }
        if f.hasLocation { facts.append("has a place") }
        if f.hasDue { facts.append("has a due date") }
        if f.hasQuestion { facts.append("the agent asked a question") }
        let chips = q.ids.compactMap { id in HandoverSuggestions.byID[id].map { "\(id): \($0.label)" } }
        return "Kind: \(q.kind.rawValue)\nFacts: \(facts.isEmpty ? "none" : facts.joined(separator: ", "))\nRequests:\n"
            + chips.joined(separator: "\n")
    }

    /// The ids in the answer; nil when it is not the JSON asked for.
    public static func parse(_ text: String) -> [String]? {
        guard let start = text.firstIndex(of: "{"), let end = text.lastIndex(of: "}"), start < end,
              let object = try? JSONSerialization.jsonObject(with: Data(text[start...end].utf8)) as? [String: Any],
              let order = object["order"] as? [String] else { return nil }
        return order
    }
}
