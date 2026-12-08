// Natural phrasing on the share sheet's To line (3 December 2026): "share to laura", "send this to Laura and Sam",
// "sam@example.test, Alex", "to Sam and tell him it's the bit about tides". A plain parser runs first; the assistant
// model is asked only when the parser finds no one (`ShareSheet` then shows what it found before anything is sent).

import Foundation

public enum SharePhrase {
    public struct Parsed: Sendable, Hashable {
        /// Names or addresses in the order written.
        public var names: [String]
        /// What the reader wants the note to say ("tell him it's the bit about tides"), or nil.
        public var instruction: String?
        public init(names: [String], instruction: String? = nil) { self.names = names; self.instruction = instruction }
    }

    /// Leading verbs dropped before the names.
    static let lead = #"^(please\s+)?((share|send|forward|email|mail|pass)(\s+(this|it|that))?(\s+(on|over|along))?\s+)?((to|with|for)\s+)?"#
    /// Where the names end and an instruction for the note begins.
    static let instructionMarks = [#"\s+and\s+(say|tell|mention|add|note)\b"#, #"\s+saying\b"#, #"\s+(—|–|-)\s+"#, #":\s*"#,
                                   #"\s+(say|tell|mention)\s+(him|her|them)\b"#]
    /// Words that cannot be a name on their own.
    static let filler: Set<String> = ["this", "it", "that", "please", "me", "to", "with", "and", "the", "a", "an", "send", "share"]

    public static func parse(_ text: String) -> Parsed {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty else { return Parsed(names: []) }
        // Text before the first instruction mark is the names part. A colon right after an address is never one.
        var instruction: String?
        var cut: Range<String.Index>?
        for mark in instructionMarks {
            if let r = s.range(of: mark, options: [.regularExpression, .caseInsensitive]), cut.map({ r.lowerBound < $0.lowerBound }) ?? true {
                cut = r
            }
        }
        if let cut {
            let rest = String(s[cut.lowerBound...]).trimmingCharacters(in: CharacterSet(charactersIn: " :—–-"))
            let said = rest.replacingOccurrences(of: #"^(and\s+)?"#, with: "", options: [.regularExpression, .caseInsensitive])
            instruction = said.isEmpty ? nil : said
            s = String(s[..<cut.lowerBound])
        }
        if let r = s.range(of: lead, options: [.regularExpression, .caseInsensitive]) { s.removeSubrange(r) }
        let parts = s.replacingOccurrences(of: #"\s+(and|&|\+)\s+"#, with: ",", options: [.regularExpression, .caseInsensitive])
            .split(whereSeparator: { $0 == "," || $0 == ";" || $0 == "\n" })
        var seen = Set<String>()
        var names: [String] = []
        for p in parts {
            var name = p.trimmingCharacters(in: CharacterSet(charactersIn: " \t.!?\"'<>()"))
            name = name.replacingOccurrences(of: #"^(to|with|and)\s+"#, with: "", options: [.regularExpression, .caseInsensitive])
            guard !name.isEmpty, !filler.contains(name.lowercased()), name.split(separator: " ").count <= 4,
                  seen.insert(NameMatch.fold(name)).inserted else { continue }
            names.append(name)
        }
        return Parsed(names: names, instruction: instruction)
    }

    /// Whether the line reads as a sentence the parser may have misread, so the model is worth asking.
    public static func looksLikeSentence(_ text: String) -> Bool {
        text.split(whereSeparator: { $0.isWhitespace }).count >= 4 && !text.contains("@")
    }
}
