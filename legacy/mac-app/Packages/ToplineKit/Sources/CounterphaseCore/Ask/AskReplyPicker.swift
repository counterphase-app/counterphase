// "Reply to Priya" in Ask (8 December 2026). When two or more recent emails from that person match (by sender name,
// address, a remembered alias, or a name signed in the preview), Ask lists the top few, Matters now first and then
// newest, and the reader picks one by number or by a word from its subject; Reply then opens on that exact email.
// One match opens Reply at once. Archived mail is still found, after the inbox's.

import Foundation

public enum AskReplyPicker {
    /// How many emails the question lists at most.
    public static let shown = 4

    /// One email that may be the one to reply to.
    public struct Candidate: Sendable, Hashable, Identifiable {
        public var id: Int64
        public var subject: String
        public var from: String
        public var address: String
        public var ts: Timestamp
        /// In the inbox's Matters now (For you).
        public var matters: Bool
        /// No longer in the inbox (archived or filed), found in the store.
        public var archived: Bool

        public init(id: Int64, subject: String, from: String, address: String, ts: Timestamp, matters: Bool = false,
                    archived: Bool = false) {
            self.id = id; self.subject = subject; self.from = from; self.address = address.lowercased(); self.ts = ts
            self.matters = matters; self.archived = archived
        }

        /// Matters now first, then the rest of the inbox, then archived mail.
        public var tier: Int { archived ? 2 : matters ? 0 : 1 }
    }

    /// The person in "reply to Priya", "reply to mum's email", "answer Sam", "respond to the email from Alex"; nil for
    /// anything else and for a pronoun ("reply to her" follows the previous answer).
    public static func intent(_ text: String) -> String? {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let pattern = #"^(?:(?:please|can\s+you|could\s+you|help\s+me)\s+)?(?:reply|respond|answer|write\s+back)\s+(?:to\s+)?(?:the\s+|an?\s+)?(?:(?:last|latest|recent)\s+)?(?:(?:e-?mail|mail|message)\b)?\s*(?:from\s+)?(.+?)\s*(?:['’]s\s+(?:last\s+|latest\s+)?(?:e-?mail|mail|message))?[\s?.!]*$"#
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let m = re.firstMatch(in: q, range: NSRange(q.startIndex..., in: q)),
              let r = Range(m.range(at: 1), in: q) else { return nil }
        var who = String(q[r]).trimmingCharacters(in: .whitespacesAndNewlines)
        // "reply to Priya saying yes" / "reply to Sam about dinner": the name is what comes before.
        if let cut = who.range(of: #"\s+(?:saying|say|that|about|and|with|to\s+say|politely|to\s+tell)\b.*$"#,
                               options: [.regularExpression, .caseInsensitive]) {
            who = String(who[..<cut.lowerBound])
        }
        who = who.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
        let folded = who.lowercased()
        let pronouns: Set<String> = ["him", "her", "them", "it", "this", "that", "these", "those", "me", "all", "everyone",
                                     "this email", "this one", "that one", "it all"]
        guard !who.isEmpty, who.count <= 60, !pronouns.contains(folded),
              folded.split(separator: " ").count <= 4 else { return nil }
        return who
    }

    /// Whether a mail is from `hint`: their name or address, a remembered address for them, or (when `snippet` is
    /// given) their name signed in the preview.
    public static func matches(_ hint: String, name: String, address: String, remembered: [String] = [],
                               snippet: String? = nil) -> Bool {
        let h = AskMemory.fold(hint)
        guard !h.isEmpty else { return false }
        let a = address.lowercased()
        if remembered.contains(a) { return true }
        if h.contains("@") { return a == h }
        let n = " " + AskMemory.fold(name) + " "
        if n.contains(" " + h + " ") { return true }
        if h.count >= 3, a.split(separator: "@").first.map({ $0.contains(h.replacingOccurrences(of: " ", with: ".")) || $0.contains(h.replacingOccurrences(of: " ", with: "")) }) == true {
            return true
        }
        if let snippet, h.count >= 3 {
            return (" " + AskMemory.fold(snippet) + " ").contains(" " + h + " ")
        }
        return false
    }

    /// Matters now first, then the inbox, then archived; newest first within each; no repeats.
    public static func ordered(_ c: [Candidate]) -> [Candidate] {
        var seen = Set<Int64>()
        return c.filter { seen.insert($0.id).inserted }
            .sorted { a, b in a.tier != b.tier ? a.tier < b.tier : (a.ts, a.id) > (b.ts, b.id) }
    }

    /// "Which email from Priya do you want to reply to? 1. ‘Dinner Sunday’ (3 Dec) · 2. ‘Trip dates’ (28 Nov)"
    public static func question(person: String, _ c: [Candidate], calendar: Calendar = .current) -> String {
        "Which email from " + person + " do you want to reply to? " + listing(c, calendar: calendar)
    }

    /// "1. ‘Dinner Sunday’ (3 Dec) · 2. ‘Trip dates’ (28 Nov, archived)": the numbered list a pick answers.
    public static func listing(_ c: [Candidate], calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM"
        return c.prefix(shown).enumerated().map { i, m in
            let subject = m.subject.isEmpty ? "(no subject)" : String(m.subject.prefix(60))
            var line = "\(i + 1). ‘" + subject + "’ (" + f.string(from: Date(timeIntervalSince1970: TimeInterval(m.ts)))
            if m.archived { line += ", archived" }
            return line + ")"
        }.joined(separator: " · ")
    }

    /// The email the reader picked: "1", "2nd", "the first one", "the latest", or a word from one subject only.
    public static func pick(_ reply: String, among c: [Candidate]) -> Candidate? {
        let shown = Array(c.prefix(Self.shown))
        let lower = reply.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !lower.isEmpty, !shown.isEmpty else { return nil }
        let ordinals: [(String, Int)] = [("1", 0), ("first", 0), ("1st", 0), ("one", 0), ("2", 1), ("second", 1), ("2nd", 1),
                                         ("two", 1), ("3", 2), ("third", 2), ("3rd", 2), ("three", 2), ("4", 3),
                                         ("fourth", 3), ("4th", 3), ("four", 3)]
        let words = lower.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
        for (w, i) in ordinals where i < shown.count && words.contains(w) {
            // "one" only alone or as "the one about…" would be ambiguous; take it only as the whole reply.
            if w == "one", words.count > 1 { continue }
            return shown[i]
        }
        if words.contains(where: { ["latest", "newest", "recent", "last"].contains($0) }) {
            return shown.max { ($0.ts, $0.id) < ($1.ts, $1.id) }
        }
        let filler: Set<String> = ["the", "one", "about", "email", "mail", "message", "that", "this", "reply", "with", "from"]
        for w in words where w.count >= 3 && !filler.contains(w) {
            let hits = shown.filter { (" " + AskMemory.fold($0.subject) + " ").contains(" " + w) }
            if hits.count == 1 { return hits[0] }
        }
        return nil
    }
}
