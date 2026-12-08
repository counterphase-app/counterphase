// Weekday rules on repeating events (8 December 2026, Marc: a class on Monday, Wednesday and Saturday that he only goes
// to on Wednesdays). A Brief rule on an event series can keep the event on some weekdays only: it applies (hides the
// occurrence, its travel and its Leave-by) on the other days, and Agenda dims those occurrences as "Not going".
//
// Weekdays are Calendar's numbers: 1 Sunday … 7 Saturday. They are shown Monday first.

import Foundation

public enum EventWeekdays {
    /// Monday first, as the reader's week runs.
    public static let order = [2, 3, 4, 5, 6, 7, 1]

    static let names = [1: "Sunday", 2: "Monday", 3: "Tuesday", 4: "Wednesday", 5: "Thursday", 6: "Friday", 7: "Saturday"]

    /// "Monday".
    public static func name(_ d: Int) -> String { names[d] ?? "" }

    /// "Mon".
    public static func short(_ d: Int) -> String { String(name(d).prefix(3)) }

    /// Sorted Monday first, without repeats or numbers that are not weekdays.
    public static func sorted<S: Sequence>(_ days: S) -> [Int] where S.Element == Int {
        let set = Set(days.filter { (1...7).contains($0) })
        return order.filter(set.contains)
    }

    /// "Wednesdays", "Wednesdays and Saturdays", "Mondays, Wednesdays and Saturdays".
    public static func plural(_ days: [Int]) -> String {
        let words = sorted(days).map { name($0) + "s" }
        switch words.count {
        case 0: return ""
        case 1: return words[0]
        default: return words.dropLast().joined(separator: ", ") + " and " + words.last!
        }
    }

    /// The weekday an instant falls on in `calendar`.
    public static func weekday(_ ts: Timestamp, calendar: Calendar) -> Int {
        calendar.component(.weekday, from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }

    /// Kept days the code accepts for a series that repeats on `repeating`: at least one, every one a day it repeats on,
    /// and not all of them (that would change nothing). Nil when they are not.
    public static func validate(_ days: [Int]?, repeating: [Int]) -> [Int]? {
        guard let days else { return nil }
        let kept = sorted(days), on = Set(repeating)
        guard !kept.isEmpty, on.count >= 2, kept.allSatisfy(on.contains), Set(kept) != on else { return nil }
        return kept
    }

    // MARK: Reading the owner's words without a model

    /// The days a sentence keeps, read without a model: "only Wednesdays", "I go on Wed and Sat", "not on Mondays",
    /// "never Saturdays or Mondays". Nil when it names no weekday. The result still goes through `validate`.
    public static func read(_ sentence: String, repeating: [Int]) -> [Int]? {
        let words = sentence.replacingOccurrences(of: "\u{2019}", with: "'").lowercased()
            .folding(options: [.diacriticInsensitive], locale: nil)
            .split(whereSeparator: { !$0.isLetter && $0 != "'" })
            .map(String.init)
        // Each weekday is kept or skipped by the words before it: a negative word ("not", "never", "don't") skips the
        // days after it until "but", "only" or "just" turns the sentence round ("I go on Wednesdays, not Mondays").
        let negative: Set<String> = ["not", "don't", "dont", "never", "except", "skip", "no", "isn't", "can't", "cant", "won't", "without"]
        let positive: Set<String> = ["but", "only", "just"]
        var kept: [Int] = [], skipped: [Int] = []
        var skipping = false
        for w in words {
            if negative.contains(w) { skipping = true; continue }
            if positive.contains(w) { skipping = false; continue }
            guard let d = day(w) else { continue }
            if skipping { if !skipped.contains(d) { skipped.append(d) } } else if !kept.contains(d) { kept.append(d) }
        }
        guard !kept.isEmpty || !skipped.isEmpty else { return nil }
        let base = kept.isEmpty ? Set(repeating) : Set(kept)
        return sorted(base.subtracting(skipped))
    }

    /// "wednesday", "wednesdays", "wed", "weds" → 4.
    static func day(_ w: String) -> Int? {
        let w = w.replacingOccurrences(of: "'", with: "")
        for (n, full) in names {
            let f = full.lowercased()
            if w == f || w == f + "s" { return n }
            let stem = String(f.prefix(3))
            if w == stem || w == stem + "s" { return n }
        }
        switch w {
        case "tues", "weds", "thur", "thurs": return w.hasPrefix("tu") ? 3 : w.hasPrefix("we") ? 4 : 5
        default: return nil
        }
    }
}
