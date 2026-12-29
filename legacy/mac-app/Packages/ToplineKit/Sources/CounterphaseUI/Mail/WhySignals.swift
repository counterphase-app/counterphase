// R2-A "Why here": at most three plain-word signals from what the rules and the pipeline already know.
// Pure; the reasons come from the stored decision (RuntimeStore.reasons), the rest from the item itself.

import Foundation
import CounterphaseCore

public enum WhySignals {
    public static let limit = 3

    /// Plain-word signals, strongest first: what the mail asks of you, your own marks, then the pipeline's reasons.
    public static func signals(for item: MailItem, reasons: [String]) -> [String] {
        var out: [String] = []
        func add(_ s: String) {
            let t = plain(s)
            guard !t.isEmpty, !out.contains(where: { $0.caseInsensitiveCompare(t) == .orderedSame }) else { return }
            out.append(t)
        }
        // What Counterphase knows: a record's line is structured (`item.knowledge`) and Why here shows it with a link to
        // its record, so the plain signals leave out the why line it wrote and its prefixes are not parsed.
        let fromRecord = !item.knowledge.isEmpty
        if item.pinned { add("you pinned it") }
        switch item.needs {
        case .reply: add("asks for your reply")
        case .action: add("asks you to do something" + (item.action.isEmpty ? "" : ": " + item.action.lowercased()))
        default: break
        }
        if !fromRecord, item.why.hasPrefix("Family") { add("about family life") }
        if !fromRecord, item.why.hasPrefix("You read this writer") || item.why.hasPrefix("Newsletter you usually open") { add(writerSignal(item.from)) }
        // Rules revision 2: the headers' bulk facts, and what made the rules unsure, before the pipeline's reasons.
        for e in item.evidence where item.confidence == .low || e.hasPrefix("Sent to a mailing list") { add(e) }
        if item.why == KindWeights.upWhy || item.why == KindWeights.downWhy { add(item.why) }
        for r in reasons { add(r) }
        if out.count < limit, !fromRecord, !item.why.isEmpty, !item.why.hasPrefix("Written to you by a person") || out.isEmpty { add(item.why) }
        if out.count < limit, !item.files.isEmpty { add("has an attachment") }
        if out.isEmpty && !fromRecord { add(item.matters ? "written to you by a person" : "nothing marks it as needing you") }
        return Array(out.prefix(limit))
    }

    /// "you read Jason Snell" when the sender has a name, else "a writer you read" (9 December 2026: name the writer).
    static func writerSignal(_ from: String) -> String {
        var name = from.trimmingCharacters(in: .whitespacesAndNewlines)
        if let lt = name.firstIndex(of: "<") { name = String(name[..<lt]).trimmingCharacters(in: .whitespacesAndNewlines) }
        name = name.trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
        guard !name.isEmpty, !name.contains("@") else { return "a writer you read" }
        return "you read " + name
    }

    static let rewrites: [String: String] = [
        "The subject asks for action or names a deadline": "mentions a deadline or asks for action",
        "The subject asks a question": "asks a question",
        "Sent by a person, not a system": "written by a person, not a system",
        "Addressed to you alone": "sent to you alone",
        "Not enough evidence either way": "not enough history to be sure",
    ]

    /// A pipeline phrase in the popover's voice: lower-case start, no trailing full stop.
    static func plain(_ s: String) -> String {
        var t = (rewrites[s] ?? s).trimmingCharacters(in: .whitespacesAndNewlines)
        if t.hasSuffix(".") { t.removeLast() }
        guard let first = t.first else { return "" }
        // Keep "I" and names as written; lower only a capital that starts an ordinary word.
        let word = t.prefix { $0.isLetter }
        if word.count > 1, word.dropFirst().allSatisfy(\.isLowercase) { t = first.lowercased() + t.dropFirst() }
        return t
    }
}
