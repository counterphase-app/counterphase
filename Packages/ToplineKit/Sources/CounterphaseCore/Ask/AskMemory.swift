// What Ask remembers (8 December 2026): "Remember…" on an Ask card, or "remember that mum is priya@example.test" typed
// straight into Ask, saves one plain fact in the knowledge store, the same store and record kind Settings → Learning &
// You already lists (an ordinary `fact` record, marked by its example's key, like FeedbackNotes). Nothing else is
// stored and nothing hidden: Settings shows every remembered sentence and can edit or forget it.
//
// The sentence is re-read every time it is used, so an edit in Settings changes what Ask does:
//   - an alias ("Mum is priya@example.test", "Use priya@example.test for mum") resolves a name in "write an email to
//     mum" and in "what did mum say?" before Contacts or mail history are searched;
//   - a preference learnt from a pick ("Which recipient did you mean — 1 or 2?") is the same kind of sentence, kept
//     once per name, so the chosen address wins next time;
//   - a note about a person ("Write to Sam in French") reaches the answer and the email draft prompts, bounded, and a
//     language named there sets the draft's language.
// Every remembered fact stays on this Mac; only the few relevant sentences go to the assistant model with a question.

import Foundation

public enum AskMemory {
    /// The example key's prefix that marks a fact remembered from Ask: "ask:remember:…", "ask:prefer:<name>".
    public static let prefix = "ask:"
    static let rememberKey = prefix + "remember"
    static let preferKey = prefix + "prefer:"
    /// Record ids start with this, so a remembered fact never moves the knowledge revision (it sorts no mail).
    public static let idPrefix = "ask:"
    /// The longest sentence kept.
    public static let maxLength = 300
    /// At most this many remembered sentences go with one question or draft.
    public static let promptCap = 6

    // MARK: Teaching typed into Ask

    /// The fact in a direct teaching sentence ("remember that mum is priya@example.test" → "Mum is priya@example.test";
    /// "always use priya@example.test for mum" → "Always use priya@example.test for mum"), nil for anything else. A
    /// "remember to…" with a time in it ("remember to call Sam tomorrow") is a reminder, not a fact, and gives nil.
    public static func teaching(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 8 else { return nil }
        let lead = #"^(?:(?:please|can\s+you|could\s+you|counterphase,?)\s+)?"#
        // "remember that …", "remember: …", "remember I prefer …", "remember to write to Sam in French"
        if let r = trimmed.range(of: lead + #"(?:remember|keep\s+in\s+mind|don['’]t\s+forget)(?:\s+that\b|\s*:|\b)\s*"#,
                                 options: [.regularExpression, .caseInsensitive]) {
            var rest = String(trimmed[r.upperBound...])
            // "remember to write to Sam in French" → "Write to Sam in French".
            if let to = rest.range(of: #"^to\s+"#, options: [.regularExpression, .caseInsensitive]) { rest = String(rest[to.upperBound...]) }
            if trimmed.lowercased().range(of: #"(?:remember|forget)\s+to\b"#, options: .regularExpression) != nil, hasTime(rest) {
                return nil
            }
            // "remember this" / "remember it" alone has nothing to keep.
            let fact = clean(rest)
            guard fact.count >= 3, fact.lowercased().range(of: #"^(?:this|that|it|me)$"#, options: .regularExpression) == nil
            else { return nil }
            return fact
        }
        // "always use priya@example.test for mum", "from now on write to Sam in French"
        if trimmed.range(of: lead + #"(?:always|from\s+now\s+on,?)\s+(?:use|write|email|send|reply|address|call|sign|prefer|speak)\b"#,
                         options: [.regularExpression, .caseInsensitive]) != nil {
            let fact = clean(trimmed.replacingOccurrences(of: #"^(?:please|can\s+you|could\s+you|counterphase,?)\s+"#, with: "",
                                                         options: [.regularExpression, .caseInsensitive]))
            return fact.count >= 3 ? fact : nil
        }
        return nil
    }

    /// A time or date in the words ("tomorrow", "at 5", "on Monday", "next week"): a reminder, not a fact.
    static func hasTime(_ s: String) -> Bool {
        s.lowercased().range(of: #"\b(today|tonight|tomorrow|this (morning|afternoon|evening|week|weekend)|next (week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|on (monday|tuesday|wednesday|thursday|friday|saturday|sunday)|at \d|by \d|in \d+ (minutes?|hours?|days?|weeks?)|\d{1,2}(:\d{2})?\s?(am|pm))\b"#,
                             options: .regularExpression) != nil
    }

    /// One plain sentence: trimmed, capitalised, no trailing full stop, at most `maxLength`.
    public static func clean(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        while let last = t.last, ".!;,".contains(last) { t.removeLast() }
        t = String(t.prefix(maxLength)).trimmingCharacters(in: .whitespaces)
        guard let first = t.first else { return "" }
        return first.uppercased() + t.dropFirst()
    }

    /// "Remembered: Mum is priya@example.test"
    public static func confirmation(_ says: String) -> String { "Remembered: " + says }

    // MARK: Records

    /// A fact remembered from Ask (told), or a preference learnt from a pick (`preferenceFor`: the name it was for).
    public static func make(_ text: String, now: Timestamp, preferenceFor name: String? = nil) -> KnowledgeRecord {
        let says = clean(text)
        let tail = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(10)
        let key = name.map { preferKey + fold($0) } ?? rememberKey
        return KnowledgeRecord(id: idPrefix + tail, kind: .fact, says: says, origin: name == nil ? .told : .behaviour,
                               created: now, confidence: name == nil ? 1 : 0.9,
                               examples: [KnowledgeExample(mid: key, subject: name == nil ? "Ask" : "Ask · your pick", ts: now)])
    }

    /// A fact remembered from Ask (told or learnt from a pick).
    public static func isRemembered(_ r: KnowledgeRecord) -> Bool {
        r.kind == .fact && r.examples.first?.mid.hasPrefix(prefix) == true
    }

    /// A preference learnt from a pick, and the folded name it is for.
    public static func preferenceName(_ r: KnowledgeRecord) -> String? {
        guard r.kind == .fact, let mid = r.examples.first?.mid, mid.hasPrefix(preferKey) else { return nil }
        return String(mid.dropFirst(preferKey.count))
    }

    /// "Use priya@example.test for Priya"
    public static func preferenceSentence(name: String, address: String) -> String {
        clean("Use " + address.lowercased() + " for " + name)
    }

    /// The remembered facts in use, newest first.
    public static func active(_ records: [KnowledgeRecord]) -> [KnowledgeRecord] {
        records.filter { isRemembered($0) && $0.state == .active }
            .sorted { $0.created != $1.created ? $0.created > $1.created : $0.id > $1.id }
    }

    /// "On Ask, 8 Dec" / "From your pick in Ask, 8 Dec", for Settings.
    public static func line(_ r: KnowledgeRecord) -> String {
        (preferenceName(r) == nil ? "You told Ask" : "From your pick in Ask") + ", " + RuleCopy.day(r.created)
    }

    // MARK: Aliases

    /// A name and the address it stands for.
    public struct Alias: Sendable, Hashable {
        public var name: String
        public var address: String
        public init(name: String, address: String) { self.name = name; self.address = address }
    }

    static let addr = #"([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})"#
    static let who = #"((?:my\s+)?[\p{L}][\p{L}'’.\- ]{0,40}?)"#

    /// The name and address a sentence ties together, nil when it ties none: "Mum is priya@example.test", "Mum's email
    /// is …", "Use … for mum", "Always use … when writing to Sam", "Email Sam at …", "… is Sam".
    public static func alias(_ says: String) -> Alias? {
        let s = says.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: ".!"))
        let patterns: [(String, name: Int, address: Int)] = [
            (#"^(?:always\s+)?(?:use|prefer|pick|choose)\s+"# + addr + #"\s+(?:for|when\s+(?:emailing|writing\s+to|i\s+write\s+to|i\s+email))\s+"# + who + "$", 2, 1),
            (#"^"# + who + #"(?:['’]s)?\s+(?:(?:main|usual|preferred|personal|work|best)\s+)?(?:e-?mail(?:\s+address)?|address)?\s*(?:is|=|:)\s+"# + addr + "$", 1, 2),
            (#"^(?:always\s+)?(?:email|write\s+to|contact|reach)\s+"# + who + #"\s+(?:at|on|via)\s+"# + addr + "$", 1, 2),
            (#"^"# + addr + #"\s+is\s+"# + who + "$", 2, 1),
        ]
        for (p, n, a) in patterns {
            guard let re = try? NSRegularExpression(pattern: p, options: [.caseInsensitive]),
                  let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)),
                  let nr = Range(m.range(at: n), in: s), let ar = Range(m.range(at: a), in: s) else { continue }
            let name = stripMy(String(s[nr]))
            guard !name.isEmpty, name.count <= 40 else { continue }
            return Alias(name: name, address: String(s[ar]).lowercased())
        }
        return nil
    }

    static func stripMy(_ s: String) -> String {
        s.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: #"^(?:my|our)\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Lower-cased, accents folded, "my " dropped: "My Mum" → "mum".
    public static func fold(_ s: String) -> String {
        stripMy(s).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_GB"))
            .replacingOccurrences(of: #"[^\p{L}\p{N}@._+-]+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    /// Every alias in the remembered facts, newest first (an explicit fact before a learnt preference of the same age).
    public static func aliases(_ records: [KnowledgeRecord]) -> [Alias] {
        active(records).compactMap { alias($0.says) }
    }

    /// The remembered addresses for a name as the reader wrote it ("mum", "my mum", "Sam"), best first, no repeats.
    public static func addresses(for hint: String, in records: [KnowledgeRecord]) -> [String] {
        let h = fold(hint)
        guard !h.isEmpty else { return [] }
        var out: [String] = []
        for a in aliases(records) where fold(a.name) == h && !out.contains(a.address) { out.append(a.address) }
        return out
    }

    /// The aliases a question names as a whole word ("what did mum say?" → Mum).
    public static func named(in question: String, records: [KnowledgeRecord]) -> [Alias] {
        let t = " " + fold(question) + " "
        var seen = Set<String>()
        return aliases(records).filter { a in
            let n = fold(a.name)
            return n.count >= 2 && t.contains(" " + n + " ") && seen.insert(n).inserted
        }
    }

    // MARK: Notes for a prompt

    /// The remembered sentences worth sending with a question or draft: those naming one of `names` (a person, an
    /// alias, an address) or one of the question's content words, newest first, at most `promptCap`, each trimmed.
    public static func notes(question: String, names: [String] = [], in records: [KnowledgeRecord],
                             cap: Int = promptCap) -> [String] {
        let wanted = Set(names.map(fold).filter { $0.count >= 2 } + words(question))
        guard !wanted.isEmpty else { return [] }
        var out: [String] = []
        for r in active(records) {
            let hay = " " + fold(r.says) + " "
            let hit = wanted.contains { w in hay.contains(" " + w + " ") || (w.contains("@") && hay.contains(w)) }
                || wanted.contains { w in w.count >= 3 && (hay.contains(" " + w + "'s ") || hay.contains(" " + w + "s ")) }
            if hit, !out.contains(r.says) { out.append(String(r.says.prefix(200))) }
            if out.count >= cap { break }
        }
        return out
    }

    /// The question's content words (three letters or more, not filler).
    static func words(_ q: String) -> [String] {
        let stop: Set<String> = ["the", "and", "for", "with", "what", "did", "does", "say", "said", "about", "from", "this",
                                 "that", "write", "email", "mail", "send", "reply", "to", "an", "a", "of", "me", "my", "is",
                                 "are", "was", "were", "when", "who", "how", "why", "where", "any", "have", "has", "can",
                                 "you", "your", "please", "tell", "show", "find", "last", "latest", "new", "message",
                                 "messages", "emails", "an", "it", "be", "will", "would", "could", "should", "there"]
        return fold(q).split(separator: " ").map(String.init).filter { $0.count >= 3 && !stop.contains($0) }
    }

    /// The language a remembered note asks for with these names ("Write to Sam in French" → "French"), nil when none.
    public static func language(for names: [String], in records: [KnowledgeRecord]) -> String? {
        let wanted = names.map(fold).filter { $0.count >= 2 }
        guard !wanted.isEmpty else { return nil }
        for r in active(records) {
            let hay = " " + fold(r.says) + " "
            guard wanted.contains(where: { hay.contains(" " + $0 + " ") || hay.contains(" " + $0 + "'s ") || hay.contains($0 + "@") })
            else { continue }
            if let lang = languageNamed(in: r.says) { return lang }
        }
        return nil
    }

    /// "… in French", "… in Spanish please" → the language's English name, when it is one.
    static func languageNamed(in s: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: #"\bin\s+([A-Za-z\p{L}]+)"#, options: [.caseInsensitive]) else { return nil }
        for m in re.matches(in: s, range: NSRange(s.startIndex..., in: s)) {
            guard let r = Range(m.range(at: 1), in: s) else { continue }
            let word = s[r].lowercased()
            if let name = languages[word] { return name }
        }
        return nil
    }

    /// English language names, lower-cased → as written ("french" → "French").
    static let languages: [String: String] = {
        var out: [String: String] = [:]
        let en = Locale(identifier: "en")
        for code in Locale.LanguageCode.isoLanguageCodes {
            guard let name = en.localizedString(forLanguageCode: code.identifier), !name.contains(" ") else { continue }
            out[name.lowercased()] = name
        }
        return out
    }()

    /// The draft request with the notes it must follow, as the reader's own words (outside any fence).
    public static func withNotes(_ prompt: String, notes: [String]) -> String {
        guard !notes.isEmpty else { return prompt }
        return prompt + "\nThings the user asked Counterphase to remember (follow them):\n"
            + notes.prefix(promptCap).map { "- " + $0 }.joined(separator: "\n")
    }
}

// MARK: - What Ask is asked (local learning signals)

/// The kind of request Ask was given, recorded on this Mac for Settings → Learning & You (never the words).
public enum AskSignal: String, Codable, Sendable, CaseIterable, Hashable {
    case mailLookup, personLookup, emailDraft, reply, reminderEvent, agendaLookup, feedLookup, podcast, remembered, notQuite

    /// "mail lookups", for the Learning row.
    public var plural: String {
        switch self {
        case .mailLookup: "mail lookups"
        case .personLookup: "questions about people"
        case .emailDraft: "emails drafted"
        case .reply: "replies"
        case .reminderEvent: "reminders and events"
        case .agendaLookup: "agenda questions"
        case .feedLookup: "feed questions"
        case .podcast: "podcast questions"
        case .remembered: "things remembered"
        case .notQuite: "answers marked Not quite"
        }
    }

    /// The kind of an ordinary question by its words and where it was asked.
    public static func kind(_ question: String, scope: AskScope, person: Bool) -> AskSignal {
        let q = question.lowercased()
        if q.range(of: #"\b(podcasts?|episodes?|transcripts?)\b"#, options: .regularExpression) != nil { return .podcast }
        if person { return .personLookup }
        switch scope {
        case .mail: return .mailLookup
        case .agenda: return .agendaLookup
        case .feed: return .feedLookup
        case .brief:
            if AskMailIntent.isAboutOwnMail(q) { return .mailLookup }
            if q.range(of: #"\b(calendar|meetings?|schedule|agenda|events?|reminders?|appointments?)\b"#, options: .regularExpression) != nil {
                return .agendaLookup
            }
            if q.range(of: #"\b(feeds?|articles?|posts?|videos?|newsletters?|youtube|x|bluesky|mastodon)\b"#, options: .regularExpression) != nil {
                return .feedLookup
            }
            return .mailLookup
        }
    }
}

/// What Ask was asked in the last 30 days, by kind, for the Learning card.
public struct AskLearning: Sendable, Hashable {
    public var counts: [AskSignal: Int] = [:]
    /// Facts remembered from Ask and still in use.
    public var remembered = 0
    /// Of those, preferences learnt from a pick.
    public var preferences = 0

    public init(counts: [AskSignal: Int] = [:], remembered: Int = 0, preferences: Int = 0) {
        self.counts = counts; self.remembered = remembered; self.preferences = preferences
    }

    /// Questions and requests in all (not the remembering itself, nor Not quite).
    public var asked: Int { counts.filter { $0.key != .remembered && $0.key != .notQuite }.values.reduce(0, +) }

    /// The two kinds asked most, most first ("mail lookups", "emails drafted").
    public var top: [AskSignal] {
        counts.filter { $0.key != .remembered && $0.key != .notQuite && $0.value > 0 }
            .sorted { $0.value != $1.value ? $0.value > $1.value : $0.key.rawValue < $1.key.rawValue }
            .prefix(2).map(\.key)
    }
}
