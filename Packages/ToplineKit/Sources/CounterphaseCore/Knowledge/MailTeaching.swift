// Teaching Mail in two words (4 December 2026; docs/proposals/2026-12-04-teach-controls-fable.md, owner's decisions in
// MEMORY.md). Mail sorts into places, so its teaching words name places: **Show** and **Hold back**, then "Which ones?".
// More, Less and Never stay for Feeds, the Brief and Agents, which rank.
//
//   Show       never held back: mail that would be held goes to the place in the sentence (Worth reading or Matters
//              now); mail Counterphase already places higher stays there. Stored as More with a `place`, so rules made
//              before (More without a place, one lane up) keep their meaning.
//   Hold back  always held (stored as Never, as before).
//   Reading list  a third place for Show: matching mail is saved to the Reading list, summarised, and leaves Mail. It
//              never takes a person's mail unless the rule names that mail or that person.
//
// Every word the bar, the notice, the why line and What you've taught say about a Mail rule comes from here, so they
// always agree. Pure: no store, no views.

import Foundation

/// Where Show puts mail: the names the Mail list shows.
public enum MailPlace: String, Codable, Sendable, CaseIterable, Hashable {
    case mattersNow = "matters_now", worthReading = "worth_reading", readingList = "reading_list"

    public var title: String {
        switch self {
        case .mattersNow: "Matters now"
        case .worthReading: "Worth reading"
        case .readingList: "Reading list"
        }
    }

    /// The lane it keeps mail in at least. Reading list mail sits in Worth reading until it moves.
    public var lane: Lane {
        switch self {
        case .mattersNow: .needsYou
        case .worthReading, .readingList: .worthReading
        }
    }

    /// Hover text in the place menu.
    public var help: String {
        switch self {
        case .mattersNow: "At the top of Mail, with what deserves you first"
        case .worthReading: "With the writers and lists you open; not counted as needing you"
        case .readingList: "Saved to your Reading list with a summary, and out of Mail"
        }
    }

    public var symbol: String {
        switch self {
        case .mattersNow: "sparkles"
        case .worthReading: "book"
        case .readingList: "bookmark"
        }
    }
}

/// The two Mail verbs.
public enum MailVerb: String, Sendable, CaseIterable, Hashable {
    case show, holdBack

    public var title: String { self == .show ? "Show" : "Hold back" }
    public var key: String { self == .show ? "+" : "−" }
    public var effect: RuleEffect { self == .show ? .more : .never }
    public var symbol: String { self == .show ? "eye" : "eye.slash" }

    /// The pill's hover text.
    public var help: String {
        switch self {
        case .show: "Show mail like this. Next you choose which: this one, the sender or the kind."
        case .holdBack: "Hold back mail like this. Next you choose which: this one, the sender or the kind."
        }
    }

    /// What VoiceOver reads for the pill.
    public var spoken: String { self == .show ? "Show mail like this" : "Hold back mail like this" }

    /// The `…` entry for the other direction ("Always show…" on shown mail).
    public var always: String { self == .show ? "Always show…" : "Always hold back…" }
    public var alwaysHelp: String {
        self == .show ? "Make sure mail like this is never held back" : "Make sure mail like this is always held back"
    }

    /// The verb a Mail rule reads as: Show for More, Hold back for Never and for Less on one mail. Less on a sender
    /// (made before 4 December 2026, one lane down) has no Mail verb: it reads "Lower … by one place".
    public static func of(_ r: KnowledgeRecord) -> MailVerb? {
        switch r.effect {
        case .more: .show
        case .never: .holdBack
        case .less: r.targets.contains { $0.kind == .item } ? .holdBack : nil
        }
    }
}

extension RuleSubject {
    /// The sender key every note to yourself answers to, whichever of your addresses sent it ("From you").
    public static let selfKey = "you:notes"

    /// A person's mail: not a list, not automated, not a note to yourself.
    public var fromPerson: Bool { person && !noteToSelf && (mail?.category ?? .other) == .other }

    /// The sender or list chip.
    public var sourceChip: RuleTarget? { targets.first { $0.kind == .sender || $0.kind == .source } }
}

public enum MailTeach {
    // MARK: Defaults

    /// The chip selected first. Show: the sender or list. Hold back: the sender or list for lists and automated mail,
    /// just this one for a person's mail or a note to yourself (show, don't over-hide).
    public static func defaultTargets(_ verb: MailVerb, _ s: RuleSubject) -> [RuleTarget] {
        let item = s.item.map { [$0] } ?? []
        switch verb {
        case .show: return s.sourceChip.map { [$0] } ?? item
        case .holdBack: return s.fromPerson || s.noteToSelf ? item : (s.sourceChip.map { [$0] } ?? item)
        }
    }

    /// The place Show names first: Matters now for a person's mail; Worth reading for lists, automated mail and notes.
    public static func defaultPlace(_ s: RuleSubject) -> MailPlace { s.fromPerson ? .mattersNow : .worthReading }

    // MARK: Chips

    /// "Just this one", "From Ada Reyes", "From you", "By Rowan Vale", "All notifications".
    public static func chip(_ t: RuleTarget) -> String {
        switch t.kind {
        case .item: "Just this one"
        case .sender: t.key == RuleSubject.selfKey ? "From you" : "From " + t.label
        case .source: "From " + t.label
        case .author: "By " + t.label
        case .area, .kind, .topic: "All " + t.label.lowercased()
        case .phrase: "Subject: \"\(t.label)\""
        }
    }

    public static func chipHelp(_ t: RuleTarget) -> String {
        switch t.kind {
        case .item: "Only this mail"
        case .sender: t.key == RuleSubject.selfKey ? "Every note you send yourself" : "All mail from this sender"
        case .source: "Every issue of this list"
        case .author: "Anything they wrote, from any sender"
        case .area, .kind, .topic: "Every mail Counterphase sorts as " + kindSingular(t)
        case .phrase: "Only mail whose subject contains \"\(t.label)\""
        }
    }

    static func kindSingular(_ t: RuleTarget) -> String {
        switch t.key {
        case MailCategory.receipt.rawValue: "a receipt"
        case MailCategory.delivery.rawValue: "a delivery"
        case MailCategory.notification.rawValue: "a notification"
        case MailCategory.newsletter.rawValue, RuleSubject.newslettersKey: "a newsletter"
        case MailCategory.promotion.rawValue: "a promotion"
        default: t.label.lowercased()
        }
    }

    // MARK: Sentences

    /// What the rule is about, as the start of a sentence: "Mail from Ada Reyes", "Field Notes", "Notes to yourself",
    /// "All notifications", "Notifications from Ada Reyes", "This mail".
    public static func subjectPhrase(_ ts: [RuleTarget]) -> String {
        if ts.isEmpty { return "All mail" }
        if ts.contains(where: { $0.kind == .item }) { return "This mail" }
        if ts.count == 1 { return single(ts[0]) }
        let kind = ts.first { [.area, .kind, .topic].contains($0.kind) }
        let rest = ts.filter { $0 != kind }
        if let kind, let other = rest.first {
            return kind.label.prefix(1).uppercased() + kind.label.dropFirst().lowercased() + " " + from(other)
        }
        if let author = ts.first(where: { $0.kind == .author }), let other = ts.first(where: { $0.kind != .author }) {
            return "Anything by " + author.label + " " + from(other)
        }
        if let phrase = ts.first(where: { $0.kind == .phrase }), let other = ts.first(where: { $0.kind != .phrase }) {
            return single(other) + " with \"\(phrase.label)\" in the subject"
        }
        return ts.map(single).joined(separator: " and ")
    }

    static func single(_ t: RuleTarget) -> String {
        switch t.kind {
        case .item: "This mail"
        case .sender: t.key == RuleSubject.selfKey ? "Notes to yourself" : "Mail from " + t.label
        case .source: t.label
        case .author: "Anything by " + t.label
        case .area, .kind, .topic: "All " + t.label.lowercased()
        case .phrase: "Mail with \"\(t.label)\" in the subject"
        }
    }

    static func from(_ t: RuleTarget) -> String {
        switch t.kind {
        case .sender: t.key == RuleSubject.selfKey ? "from you" : "from " + t.label
        case .source: "from " + t.label
        case .author: "by " + t.label
        default: "in " + t.label
        }
    }

    /// The bar's sentence, the notice and what VoiceOver reads: "Mail from Ada Reyes will show in Worth reading.",
    /// "Field Notes will go to your Reading list, summarised.", "This mail is held back."
    public static func sentence(_ verb: MailVerb, _ ts: [RuleTarget], place: MailPlace? = nil,
                                condition: RuleCondition = .always, fallback: RuleFallback = .usual) -> String {
        let what = subjectPhrase(ts)
        let item = ts.contains { $0.kind == .item }
        var line: String
        switch verb {
        case .show:
            let p = place ?? .worthReading
            if p == .readingList {
                line = what + (item ? " goes" : " will go") + " to your Reading list, summarised"
            } else {
                line = what + (item ? " now shows in " : " will show in ") + p.title
            }
        case .holdBack:
            line = what + (item ? " is held back" : " will be held back")
        }
        guard condition != .always else { return line + "." }
        line += " " + conditionWords(condition)
        return line + (fallback == .held && verb == .show ? ". Otherwise it is held back." : ".")
    }

    /// "only when it mentions ‘My project’".
    static func conditionWords(_ c: RuleCondition) -> String {
        switch c {
        case .always: ""
        case .linksToAuthorIn(let l): "only when it links to a writer in ‘" + RuleCopy.listName(l) + "’"
        case .mentions(let l): "only when it mentions ‘" + RuleCopy.listName(l) + "’"
        }
    }

    /// The question before holding back a whole kind: "Hold back all notifications?"
    public static func askKind(_ t: RuleTarget) -> String { "Hold back " + single(t).lowercased() + "?" }

    /// Hover on a Show sentence.
    public static let showHelp = "Never held back. Counterphase still moves it to Matters now when it asks something of you."

    // MARK: Rules

    /// A Mail rule's sentence, from the record.
    public static func sentence(_ r: KnowledgeRecord) -> String {
        guard let verb = MailVerb.of(r) else { return lowerSentence(r.targets) }
        return sentence(verb, r.targets, place: r.rule?.place, condition: r.ruleCondition, fallback: r.rule?.fallback ?? .usual)
    }

    /// The why line on mail the rule placed: "You said: show mail from Ada Reyes", "You said: hold back notifications".
    public static func why(_ r: KnowledgeRecord) -> String {
        let ts = r.targets
        let what = ts.isEmpty ? "all mail" : ts.count == 1 ? whyPhrase(ts[0]) : lowerFirst(subjectPhrase(ts))
        switch MailVerb.of(r) {
        case .show:
            if r.rule?.place == .readingList { return "You said: send " + what + " to your Reading list" }
            return "You said: show " + what
        case .holdBack: return "You said: hold back " + what
        case nil: return "You said: lower " + what + " by one place"
        }
    }

    // MARK: Rules made before Show and Hold back

    /// Less on a sender, list or kind (before 4 December 2026) moves mail one place down; it keeps that meaning and
    /// says so: "Lower mail from Ada Reyes by one place".
    public static func lowerTitle(_ ts: [RuleTarget]) -> String {
        "Lower " + (ts.isEmpty ? "all mail" : lowerFirst(subjectPhrase(ts))) + " by one place"
    }

    /// "Mail from Ada Reyes will show one place lower."
    public static func lowerSentence(_ ts: [RuleTarget]) -> String {
        subjectPhrase(ts) + (ts.contains { $0.kind == .item } ? " shows one place lower." : " will show one place lower.")
    }

    /// The row's icon: the verb’s own (eye, eye.slash), the bookmark for the Reading list, an arrow for an old lowering rule.
    public static func symbol(_ r: KnowledgeRecord) -> String {
        guard let verb = MailVerb.of(r) else { return "arrow.down" }
        return verb == .show && r.rule?.place == .readingList ? MailPlace.readingList.symbol : verb.symbol
    }

    static func whyPhrase(_ t: RuleTarget) -> String {
        switch t.kind {
        case .area, .kind, .topic: t.label.lowercased()
        case .source: t.label
        default: lowerFirst(single(t))
        }
    }

    static func lowerFirst(_ s: String) -> String { s.prefix(1).lowercased() + s.dropFirst() }

    /// A row in What you've taught: "Show · From Ada Reyes · in Worth reading", "Hold back · All notifications",
    /// "Reading list · From Field Notes", "Show · This mail · ‘Quarterly plan’ · in Matters now".
    public static func row(_ r: KnowledgeRecord) -> String {
        let title = r.examples.first?.subject.trimmingCharacters(in: .whitespaces) ?? ""
        let what = r.targets.isEmpty ? "All mail" : r.targets.map { t in
            t.kind == .item ? "This mail" + (title.isEmpty ? "" : " · ‘" + String(title.prefix(60)) + "’") : chip(t)
        }.joined(separator: " + ")
        guard let verb = MailVerb.of(r) else { return lowerTitle(r.targets) + RuleCopy.condition(r) }
        if verb == .show, r.rule?.place == .readingList { return "Reading list · " + what + RuleCopy.condition(r) }
        let place = verb == .show ? r.rule?.place.map { " · in " + $0.title } ?? "" : ""
        return verb.title + " · " + what + place + RuleCopy.condition(r)
    }

    /// "Show · Ada Reyes", "Lower one place · Ada Reyes".
    public static func short(_ r: KnowledgeRecord) -> String {
        let verb = MailVerb.of(r)
        let lead = verb == .show && r.rule?.place == .readingList ? "Reading list" : verb?.title ?? "Lower one place"
        return lead + " · " + RuleCopy.targets(r.targets, in: .mail)
    }

    // MARK: The Reading list place

    /// Whether a Reading list rule may move this mail: never a person's mail unless the rule names this mail or this
    /// person (show, don't over-hide).
    public static func readingListTakes(_ r: KnowledgeRecord, _ s: RuleSubject) -> Bool {
        guard r.destination == .mail, r.effect == .more, r.rule?.place == .readingList else { return false }
        guard s.fromPerson else { return true }
        return r.targets.contains { t in t.kind == .item || (t.kind == .sender && s.targets.contains(t)) }
    }
}


/// What you've taught's Effect filter: Show, Hold back and Reading list for Mail; More, Less and Never for Feeds, the
/// Brief and Agents, which rank. An old lowering Mail rule (Less on a sender) matches none of the Mail words; Any finds it.
public enum TaughtEffect: String, Sendable, CaseIterable, Hashable {
    case show, holdBack, readingList, more, less, never

    public var title: String {
        switch self {
        case .show: "Show"
        case .holdBack: "Hold back"
        case .readingList: "Reading list"
        case .more: "More"
        case .less: "Less"
        case .never: "Never"
        }
    }

    public var forMail: Bool { [.show, .holdBack, .readingList].contains(self) }

    /// The choices for a destination: Mail's three, the others' three, or all six when the page shows every area.
    public static func options(for d: RuleDestination?) -> [TaughtEffect] {
        switch d {
        case .mail?: [.show, .holdBack, .readingList]
        case nil: allCases
        default: [.more, .less, .never]
        }
    }

    public func matches(_ r: KnowledgeRecord) -> Bool {
        guard r.destination == .mail else {
            return !forMail && r.effect == (self == .more ? .more : self == .less ? .less : .never)
        }
        let reading = r.rule?.place == .readingList
        switch self {
        case .show: return MailVerb.of(r) == .show && !reading
        case .holdBack: return MailVerb.of(r) == .holdBack
        case .readingList: return MailVerb.of(r) == .show && reading
        case .more, .less, .never: return false
        }
    }
}
