// Settings → What Counterphase learnt (7 December 2026, docs/proposals/2026-12-07-learning-system-fable.md §5.2 and
// §4.6): every rule as one plain sentence written by code from the saved rule, never by a model, and a second line that
// says where it came from and when ("You wrote this on 7 Dec · used 3 times"). The same sentence answers "why is this
// hidden?" on an Agenda row.

import Foundation

public enum LearnedCopy {
    /// "Field Notes ranks lower in Feeds.", "‘Junior judo’ is left out of the Brief.", "No Leave by for Climbing."
    public static func sentence(_ r: KnowledgeRecord) -> String {
        if let cue = RuleCopy.cueLine(r) { return cue }
        let d = r.destination
        if d == .mail { return MailTeach.sentence(r) }
        // A weekday rule: "Swimming class shows on the Brief only on Wednesdays."
        if r.keptDays != nil { return RuleCopy.line(r) }
        let what = subject(r)
        let verb: String
        switch (d, r.effect) {
        case (.brief, .more): verb = what + (plural(r) ? " are" : " is") + " preferred on the Brief"
        case (.brief, .less): verb = what + (plural(r) ? " are" : " is") + " left out of the Brief"
        case (.brief, .never): verb = what + " never " + (plural(r) ? "show" : "shows") + " on the Brief"
        case (.feeds, .more): verb = what + (plural(r) ? " rank" : " ranks") + " higher in Feeds"
        case (.feeds, .less): verb = what + (plural(r) ? " rank" : " ranks") + " lower in Feeds"
        // A feed hidden in Feeds leaves the Brief too (Marc, 7 December 2026).
        case (.feeds, .never): verb = what + (plural(r) ? " are" : " is") + " hidden in Feeds and on the Brief"
        case (.agents, .more): verb = "Updates from " + what + " show"
        case (.agents, .less): verb = "Updates from " + what + " stay quiet"
        case (.agents, .never): verb = "Updates from " + what + " are muted"
        default: verb = RuleCopy.line(r).trimmingCharacters(in: CharacterSet(charactersIn: "."))
        }
        let cond = RuleCopy.condition(r)
        let tail = cond.isEmpty ? "" : ", " + cond.dropFirst(3).replacingOccurrences(of: " · ", with: ", ")
        return capitalised(verb + tail) + "."
    }

    /// Where the rule came from, when, and how often it was used: "You wrote this on 7 Dec · used 3 times".
    public static func source(_ r: KnowledgeRecord, fired: Int, now: Timestamp) -> String {
        let day = RuleCopy.day(r.created)
        var from: String
        switch r.rule?.legacy {
        case "star": from = "From a star"
        case "mute": from = "From a mute"
        case "thumb": from = "From a thumb"
        case "noticed": from = "You kept this from Noticed"
        default:
            switch r.origin {
            case .told: from = "You wrote this on " + day
            case .behaviour: from = "You accepted this on " + day
            case .inferred, .contacts: from = "Noticed on " + day
            default: from = r.cue != nil ? "You chose this on " + day : "You clicked " + r.effect.title + " on " + day
            }
        }
        if let edited = r.rule?.updated, edited > r.created + 60, (r.rule?.rev ?? 1) > 1 { from += ", changed " + RuleCopy.day(edited) }
        var parts = [from]
        if r.isExpired(at: now) { parts.append("expired") } else if r.state == .paused { parts.append("paused") }
        if r.cue == nil { parts.append(fired == 0 ? "not used yet" : fired == 1 ? "used once" : "used \(fired) times") }
        return parts.joined(separator: " · ")
    }

    /// "Why is this hidden?" on an Agenda row: the rule's sentence, where it came from and when.
    public static func why(_ r: KnowledgeRecord) -> String {
        let day = RuleCopy.day(r.created)
        let how = r.origin == .told ? "You wrote this on " + day : "You chose this on " + day
        return "Hidden from the Brief: " + sentence(r) + " " + how + "."
    }

    /// The rule's subject in words: an item by its title, else its targets ("Field Notes + Heat pumps", "everything").
    static func subject(_ r: KnowledgeRecord) -> String {
        let ts = r.targets
        let title = r.examples.first?.subject.trimmingCharacters(in: .whitespaces) ?? ""
        if ts.count == 1, ts[0].kind == .item, !title.isEmpty { return "‘" + String(title.prefix(60)) + "’" }
        if ts.isEmpty { return "Everything" }
        return ts.map { t in
            switch t.kind {
            case .item: { let s = t.display(in: r.destination); return s.prefix(1).lowercased() + s.dropFirst() }()
            case .topic: "posts about " + t.label
            case .area, .kind: t.label
            case .phrase: "titles with ‘" + t.key + "’"
            default: t.display(in: r.destination)
            }
        }.joined(separator: " with ")
    }

    static func plural(_ r: KnowledgeRecord) -> Bool {
        r.targets.contains { [.topic, .area, .kind, .phrase].contains($0.kind) }
    }

    static func capitalised(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }
}

