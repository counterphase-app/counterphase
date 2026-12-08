// Cue rules (7 December 2026, docs/proposals/2026-12-07-learning-system-fable.md §2.1, slice 5). A cue rule changes a
// cue on an item, never where it shows: "No Leave by for this" drops the travel time and the Leave by line for an event
// or its series. It is an ordinary rule record with `RuleBody.cue` set, so it lists, pauses, removes and undoes like
// any other; placement (`RuleResolver.ordered`, `sorting`) never sees it.

import Foundation

public enum RuleCue: String, Codable, Sendable, CaseIterable, Hashable {
    /// No travel time and no Leave by for the item.
    case noTravel
}

extension KnowledgeRecord {
    /// The cue the rule changes; nil for a placement rule.
    public var cue: RuleCue? { rule?.cue }

    /// A cue rule on these targets (the Brief's: an event, or its series).
    public static func cueRule(_ cue: RuleCue, targets: [RuleTarget], title: String = "", origin: KnowledgeOrigin = .chip,
                           now: Timestamp) -> KnowledgeRecord {
        var body = RuleBody.taught(.less, destination: .brief, targets: targets, now: now)
        body.cue = cue
        let examples = title.isEmpty ? [] : [KnowledgeExample(mid: targets.first?.key ?? "", subject: String(title.prefix(200)), ts: now)]
        var r = KnowledgeRecord.taught(body, origin: origin, now: now, examples: examples)
        r.says = RuleCopy.cueLine(r) ?? r.says
        return r
    }
}

extension KnowledgeRecord {
    /// A rule Counterphase only noticed and nobody stated (`inferred`, `contacts`). It ranks after every stated rule.
    /// An accepted suggestion (`behaviour`) was stated: the user said yes.
    public var isNoticedRule: Bool { origin == .inferred || origin == .contacts }
}

extension RuleResolver {
    /// The cue rule in force for this item, narrowest first (the same order as placement), or nil.
    public static func cue(_ cue: RuleCue, for s: RuleSubject, rules: [KnowledgeRecord], now: Timestamp) -> KnowledgeRecord? {
        rules.filter { $0.cue == cue && $0.inForce(at: now) && $0.destination == s.destination && !$0.targets.isEmpty }
            .sorted(by: before)
            .first { s.matches(all: $0.targets) }
    }
}

extension RuleCopy {
    /// "No Leave by for Junior judo." Nil for a placement rule.
    public static func cueLine(_ r: KnowledgeRecord) -> String? {
        guard let cue = r.cue else { return nil }
        let what = cueSubject(r)
        switch cue {
        case .noTravel: return "No Leave by for " + what + "."
        }
    }

    /// The event's name for a cue sentence: its title, else the target's label.
    static func cueSubject(_ r: KnowledgeRecord) -> String {
        let title = r.examples.first?.subject.trimmingCharacters(in: .whitespaces) ?? ""
        if let t = r.targets.first, t.kind != .item, !t.label.isEmpty { return "every " + t.label }
        if !title.isEmpty { return title }
        return r.targets.first.map { $0.label.isEmpty ? "this event" : $0.label } ?? "this event"
    }
}
