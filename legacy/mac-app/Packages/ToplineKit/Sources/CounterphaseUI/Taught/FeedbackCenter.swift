// One gesture everywhere (3 December 2026, docs/proposals/2026-12-03-feedback-*.md): More or Less on an item (Never in
// its ⋯ menu) applies at once to this item (or the named group on a group header), with no model call. A one-line bar
// then stays for 6 seconds (held while hovered): the item's real targets as chips to retarget with one more click (two
// chips: both must match), an optional sentence, and Undo. It asks first only for Never on a whole area or kind, a
// typed condition that would hold things back, a contradiction with a rule you wrote, or an unsure reading of your
// words. Every change is a rule record in the knowledge store (one batch, one Undo); the screens re-sort once the
// bar closes.
//
// This supersedes "nothing applies until Save" for simple rules (MEMORY.md, 3 December 2026).
//
// Mail speaks in places since 4 December 2026 (MailTeaching.swift): Show or Hold back applies at once to the chip the
// table picks (`MailTeach.defaultTargets`), then the bar asks "Which ones?" and says the result as one sentence, with
// the place a word you can change (Matters now, Worth reading, Reading list). In the reader the bar stays until it is
// closed. Undo takes the rule back and brings back mail a Reading list rule moved (`undone`).

import Foundation
import Observation
import CounterphaseCore
import CounterphaseStore

/// Reads the bar's optional sentence. The live one asks the assistant model; tests pass a fake.
public protocol RuleParsing: Sendable {
    func available() async -> Bool
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult
    /// The same for a repeating event: the model may also say which of `repeatDays` are kept (RuleParse.days).
    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String],
               repeatDays: [Int]) async -> RuleParseResult
}

extension RuleParsing {
    /// Parsers that know nothing of weekdays read the sentence as before.
    public func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String],
                      repeatDays: [Int]) async -> RuleParseResult {
        await parse(sentence: sentence, effect: effect, destination: destination, targets: targets, lists: lists)
    }
}

@MainActor @Observable
public final class FeedbackCenter {
    /// The bar under one item.
    public struct Bar: Identifiable, Equatable {
        public let id = UUID()
        /// Which row or card shows it ("mail:12", "feed:3:44", "brief:m:12", "agent:…", "feeds" for the toolbar).
        public var anchor: String
        public var subject: RuleSubject
        public var effect: RuleEffect
        public var selected: [RuleTarget]
        /// The rule in force from this bar; nil while it asks first or waits for words.
        public var recordID: String?
        public var batches: [String] = []
        public var ask: RuleAsk?
        public var text = ""
        public var parsing = false
        /// One plain line: a failure, or "No assistant model, so pick chips."
        public var note = ""
        /// How the bar's words ended (7 December 2026): understood and applied, unsure (chips), or kept as a note.
        public var heard: WordsHeard?
        /// The words became a rule or a kept note; closing the bar keeps unsettled words as a note.
        var wordsSettled = false
        public var hovering = false
        /// Opened for words first (T, or the Brief's F): nothing applies until they are read.
        public var composing = false
        var pending: KnowledgeRecord?
        var replacing: [String] = []
        /// Close the bar immediately after confirming a previewed rule.
        var closeAfterConfirm = false
        /// Mail, Show: where it shows (Matters now, Worth reading) or the Reading list.
        public var place: MailPlace?
        /// Mail: "Add a condition…" opened the words field.
        public var conditionOpen = false
        /// A repeating event (8 December 2026): "Only some days…" is open, with its weekday toggles.
        public var daysOpen = false
        /// The weekdays the bar's rule keeps (applied), or the ones picked while it asks which days. Nil: no days.
        public var days: [Int]?
        /// The thumbs down took the item off its list (owner, 7 December 2026): the bar shows in the area's dock, since
        /// its row is gone, and Undo brings the item back.
        public var left = false
        /// What the bar's words named that is not on the item ("royal family"), offered as one-click chips.
        public var suggested: [RuleTarget] = []
        /// The words the model last read, so Return on the same words applies the first suggestion.
        var readText = ""

        /// "Only on Wednesdays from now on": the bar's words once a weekday rule applies.
        public var daysLine: String? { recordID != nil && ask == nil ? days.map(RuleCopy.daysReceipt) : nil }

        public var destination: RuleDestination { subject.destination }
        public var chips: [RuleTarget] { subject.chips }
        /// The item left: "Also less of" offers its other targets (not the item itself) and what the words named.
        public var alsoChips: [RuleTarget] {
            var out = chips.filter { $0.kind != .item }
            for t in suggested where !out.contains(t) { out.append(t) }
            return out
        }
        /// The chip came from the bar's words, not from the item.
        public func fromNote(_ t: RuleTarget) -> Bool { suggested.contains(t) && !chips.contains(t) }
        public func isSelected(_ t: RuleTarget) -> Bool { selected.contains(t) }
        /// Mail's verb (Show or Hold back); nil elsewhere.
        public var mailVerb: MailVerb? {
            guard destination == .mail else { return nil }
            return effect == .more ? .show : .holdBack
        }
        /// "Less · This video", "More · Novara Media + UK defence spending"; Mail's sentence.
        public var line: String { mailVerb == nil ? effect.title + " · " + RuleCopy.targets(selected, in: destination) : sentence }
        public var spoken: String { RuleCopy.spoken(effect, selected, in: destination, place: place) }
        /// Mail: "Mail from Ada Reyes will show in Worth reading."
        public var sentence: String {
            let p = pending?.rule
            return MailTeach.sentence(mailVerb ?? .show, selected, place: place, condition: p?.condition ?? .always,
                                      fallback: p?.fallback ?? .usual)
        }
        /// The reader's bar stays until it is closed; a list's goes after a few seconds.
        public var stays: Bool { anchor.hasPrefix("mailreader:") }
    }

    public private(set) var bar: Bar?
    /// Every rule record that is not retired.
    public private(set) var rules: [KnowledgeRecord] = []
    /// Words kept as notes because they did not become a rule (FeedbackNotes.swift), newest first.
    public private(set) var notes: [KnowledgeRecord] = []
    /// Facts remembered from Ask (AskMemory: told, or learnt from a pick), newest first.
    public private(set) var remembered: [KnowledgeRecord] = []
    /// Per rule: items it decided (each once per revision).
    public private(set) var fired: [String: Int] = [:]
    /// Bumped on every change, for views that list rules.
    public private(set) var version = 0
    /// A model reads sentences: the bar shows its field.
    public private(set) var canType = false
    /// The last change, for ⌘Z after the bar closed.
    public private(set) var lastBatches: [String] = []
    /// The rules the last change made, so Undo can bring back mail they moved.
    @ObservationIgnored private var lastRecords: [String] = []
    /// The anchor whose item the last change took off its list, so ⌘Z after the bar closed brings it back too.
    @ObservationIgnored private var lastLeft: String?

    @ObservationIgnored private var storage: KnowledgeStore?
    @ObservationIgnored public var parser: (any RuleParsing)? { didSet { checkParser() } }
    @ObservationIgnored public var now: () -> Date = Date.init
    /// The screens of these destinations re-sort (once the bar closes, so nothing moves under the pointer).
    @ObservationIgnored public var changed: @MainActor (Set<RuleDestination>) -> Void = { _ in }
    /// The area's status line ("Less of Novara Media · Undo").
    @ObservationIgnored public var notice: @MainActor (RuleDestination, String) -> Void = { _, _ in }
    /// Opens Settings → What you've taught at a rule (nil: the top).
    @ObservationIgnored public var showRule: @MainActor (String?) -> Void = { _ in }
    /// Done (↩): the bar is finished with; the area moves on (Mail closes the reader on that mail).
    @ObservationIgnored public var finished: (@MainActor (String) -> Void)? = nil
    /// Done (↩) with the final effect, so Brief can dismiss the item on Less/Never even when a custom reason targets future items.
    @ObservationIgnored public var finishedEffect: (@MainActor (String, RuleEffect) -> Void)? = nil
    /// Undo took these rules back: mail a Reading list rule moved comes back (the runtime's).
    @ObservationIgnored public var undone: @MainActor ([String]) -> Void = { _ in }
    /// Undo took these batch ids back: screens can revert optimistic drag-sort overlays at once.
    @ObservationIgnored public var onUndoBatches: @MainActor ([String]) -> Void = { _ in }
    /// The full subject of a mail (its list, byline and area from the store); the row's own when nil.
    @ObservationIgnored public var mailSubject: (@MainActor (MailItem, RuleDestination) -> RuleSubject)?
    /// Mail and Brief rules taught on a mail, handed over when the screens re-sort (the bar closed), so Mail moves the
    /// mail in the same tick as the Brief (Marc, 8 December 2026: teaching applies everywhere, at once). Undo takes
    /// the moves back through `onUndoBatches`.
    @ObservationIgnored public var mailTaught: @MainActor ([TaughtMailMove]) -> Void = { _ in }
    /// A thumbs down (Less or Never) on an item: the area takes it off its list at once and moves on (owner, 7 December
    /// 2026: "the article is still there"). True when it did; the bar then shows in the area's dock. Nil, or false for
    /// an anchor that is not one item (a group row, the toolbar, Mail, which moves the mail to Held back instead).
    @ObservationIgnored public var itemLeaves: (@MainActor (String) -> Bool)? = nil
    /// Undo (or More instead of Less) on a bar whose item left: the area puts it back.
    @ObservationIgnored public var itemReturns: (@MainActor (String) -> Void)? = nil
    @ObservationIgnored public var barSeconds: Double = 6
    /// After words became a weekday rule, the bar shows its confirmation this long, then closes (the screens re-sort).
    @ObservationIgnored public var confirmSeconds: Double = 2.5
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var firedKeys = Set<String>()
    @ObservationIgnored private var dirty = Set<RuleDestination>()
    /// Per bar: the latest rule it saved on a mail, until the screens re-sort.
    @ObservationIgnored private var moves: [UUID: TaughtMailMove] = [:]

    public init(store: KnowledgeStore? = nil) {
        storage = store
        reload()
    }

    /// The store (an in-memory one in fixtures, made on first use).
    var store: KnowledgeStore {
        if let s = storage { return s }
        let s = KnowledgeStore((try? CounterphaseStore.inMemory())?.db ?? (try! CounterphaseStore.inMemory()).db)
        storage = s
        return s
    }

    public func attach(_ store: KnowledgeStore) {
        storage = store
        reload()
    }

    var stamp: Timestamp { Timestamp(now().timeIntervalSince1970) }

    public func reload() {
        guard let s = storage else { return }
        let all = (try? s.records()) ?? []
        rules = all.filter { $0.kind == .rule && $0.state != .retired }
        notes = all.filter { FeedbackNote.isNote($0) && $0.state == .active }.sorted { $0.created > $1.created }
        remembered = AskMemory.active(all)
        fired = ((try? s.fired()) ?? [:]).mapValues(\.count)
        version += 1
    }

    /// Fired counts again (after the runtime recorded mail fires).
    public func refreshFired() {
        guard let s = storage, let f = try? s.fired() else { return }
        let next = f.mapValues(\.count)
        if next != fired { fired = next }
    }

    /// The rules in force for a destination, best first.
    public func inForce(_ d: RuleDestination) -> [KnowledgeRecord] { RuleResolver.ordered(rules, destination: d, now: stamp) }

    private func checkParser() {
        guard let parser else { canType = false; return }
        Task { [weak self] in
            let ok = await parser.available()
            self?.canType = ok
        }
    }

    public func subject(for mail: MailItem, in d: RuleDestination = .mail) -> RuleSubject {
        mailSubject?(mail, d) ?? mail.ruleSubject(d)
    }

    // MARK: The gesture

    /// More, Less or Never on an item: applies now to this item (or `group`), then shows the bar.
    public func give(_ effect: RuleEffect, on subject: RuleSubject, anchor: String, group: [RuleTarget]? = nil) {
        if subject.destination == .mail {
            teach(effect == .more ? .show : .holdBack, on: subject, anchor: anchor, targets: group)
            return
        }
        let targets = group ?? subject.item.map { [$0] } ?? Array(subject.targets.prefix(1))
        if var b = bar, b.anchor == anchor, b.ask == nil, let id = b.recordID {
            if b.effect == effect && group == nil { say(b.destination, "Already set."); arm(); return }
            b.effect = effect
            if let group { b.selected = group }
            bar = b
            change(id, effect: effect, targets: b.selected)
            settleItem()
            return
        }
        closeBar()
        var b = Bar(anchor: anchor, subject: subject, effect: effect, selected: targets)
        bar = b
        apply(&b, effect: effect, targets: targets, condition: .always, fallback: .usual, note: nil)
        settleItem()
    }

    /// Less or Never in force on the bar: its item leaves the list now (whatever the rule's target); More brings it back.
    /// Mail moves the mail to Held back at once instead, and the bar stays with it.
    private func settleItem() {
        guard var b = bar, b.recordID != nil, b.ask == nil else { return }
        if b.destination == .mail || b.subject.mail != nil {
            if b.effect != .more { sendMoves() }
            if b.destination == .mail { return }
        }
        if b.effect != .more, !b.left {
            guard itemLeaves?(b.anchor) == true else { return }
            b.left = true
            bar = b
            lastLeft = b.anchor
        } else if b.effect == .more, b.left {
            itemReturns?(b.anchor)
            b.left = false
            bar = b
            lastLeft = nil
        }
    }

    /// Mail: Show or Hold back, applied at once to the chip the table picks (or `targets`), then "Which ones?". The other
    /// verb on the same bar changes its rule; the same one again says "Already set."
    public func teach(_ verb: MailVerb, on subject: RuleSubject, anchor: String, targets: [RuleTarget]? = nil) {
        if var b = bar, b.anchor == anchor, b.ask == nil, b.recordID != nil {
            if b.mailVerb == verb && targets == nil { say(.mail, "Already set."); arm(); return }
            b.place = verb == .show ? (b.place ?? MailTeach.defaultPlace(b.subject)) : nil
            apply(&b, effect: verb.effect, targets: targets ?? b.selected, condition: .always, fallback: .usual, note: nil)
            settleItem()
            return
        }
        closeBar()
        let chosen = targets ?? MailTeach.defaultTargets(verb, subject)
        var b = Bar(anchor: anchor, subject: subject, effect: verb.effect, selected: chosen)
        b.place = verb == .show ? MailTeach.defaultPlace(subject) : nil
        bar = b
        apply(&b, effect: verb.effect, targets: chosen, condition: .always, fallback: .usual, note: nil)
        settleItem()
    }

    /// Mail, Show: the place word ("Worth reading ▾") changed. A new revision of the same rule.
    public func setPlace(_ place: MailPlace) {
        guard var b = bar, b.mailVerb == .show, b.place != place else { return }
        b.place = place
        b.ask = nil
        b.pending = nil
        apply(&b, effect: .more, targets: b.selected, condition: .always, fallback: .usual, note: nil)
    }

    /// Mail: "Add a condition…" opens the words field (Tell Counterphase's own-words route).
    public func openCondition() {
        guard var b = bar else { return }
        b.conditionOpen = true
        if !canType { b.note = "No assistant model, so choose with the chips." }
        bar = b
        timer?.cancel()
    }

    /// T or F: the bar opens on the field; nothing applies until the words are read (or a chip is clicked).
    public func compose(on subject: RuleSubject, anchor: String, effect: RuleEffect = .more, text: String = "") {
        closeBar()
        var b = Bar(anchor: anchor, subject: subject, effect: effect, selected: subject.item.map { [$0] } ?? [])
        b.composing = true
        b.text = text
        if !canType { b.note = "No assistant model, so pick chips." }
        bar = b
    }

    /// A chip: the item alone, or a target added (two at most, both must match) or taken away.
    public func toggle(_ t: RuleTarget) {
        guard var b = bar else { return }
        if b.daysOpen || b.days != nil {
            // A chip names the rule whole again: every occurrence, this one or the calendar.
            b.daysOpen = false
            b.days = nil
            bar = b
        }
        var sel = b.selected
        if t.kind == .item {
            sel = [t]
        } else if let i = sel.firstIndex(of: t) {
            sel.remove(at: i)
            if sel.isEmpty, let item = b.subject.item { sel = [item] }
        } else {
            sel.removeAll { $0.kind == .item }
            sel.append(t)
            if sel.count > 2 { sel.removeFirst() }
        }
        retarget(sel)
    }

    /// Adds a custom title/subject phrase chip and pairs it with the item's source/sender (or current chip) so users
    /// can narrow a source by content without an AI model (e.g. Novara Media + Title: "Novara Live").
    public func addPhrase(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, var b = bar else { return }
        let label = b.destination == .mail ? trimmed : "Title: \(trimmed)"
        let target = RuleTarget(.phrase, key: trimmed, label: label)
        if !b.subject.targets.contains(target) {
            // Insert before the 6-chip cutoff so the new phrase chip is always visible.
            let pos = min(b.subject.targets.count, 5)
            b.subject.targets.insert(target, at: pos)
        }
        var sel = b.selected.filter { $0.kind != .item && $0.kind != .phrase }
        if sel.isEmpty, let primary = b.subject.targets.first(where: { $0.kind == .source || $0.kind == .sender }) {
            sel = [primary]
        }
        sel.append(target)
        if sel.count > 2 { sel = Array(sel.suffix(2)) }
        bar = b
        retarget(sel)
    }

    // MARK: Some days (repeating events)

    /// "Only some days…" on a repeating event: the weekday toggles open on its series, with this occurrence's day off
    /// (you said less of this one), and the rule applies at once: "Only on Wednesdays and Saturdays from now on".
    public func openDays() {
        guard var b = bar, b.subject.offersDays else { return }
        b.daysOpen = true
        bar = b
        let all = b.subject.repeatDays
        let kept = all.filter { $0 != b.subject.weekday }
        setDays(kept.isEmpty ? all : kept)
    }

    /// One weekday toggle. While the bar asks which days, it only picks; otherwise the rule changes at once (a new
    /// revision, one Undo with the rest of the bar).
    public func toggleDay(_ d: Int) {
        guard var b = bar, b.subject.offersDays, b.subject.repeatDays.contains(d) else { return }
        var kept = Set(b.days ?? b.subject.repeatDays)
        if kept.contains(d) { kept.remove(d) } else { kept.insert(d) }
        let next = EventWeekdays.sorted(kept)
        if case .days = b.ask {
            b.days = next
            b.note = ""
            bar = b
            return
        }
        guard EventWeekdays.validate(next, repeating: b.subject.repeatDays) != nil else {
            b.note = next.isEmpty ? "Keep at least one day, or choose " + (b.subject.series?.display(in: .brief) ?? "the whole series") + "."
                : "That is every day it repeats. Turn off the days you skip."
            bar = b
            holdOpen()
            return
        }
        b.note = ""
        bar = b
        setDays(next)
    }

    /// The series rule keeping these weekdays (validated: days the series repeats on, not all of them). Less on the
    /// other days. Returns false when the days were not accepted.
    @discardableResult
    public func setDays(_ days: [Int], note: String? = nil) -> Bool {
        guard var b = bar, let series = b.subject.series,
              let kept = EventWeekdays.validate(days, repeating: b.subject.repeatDays) else { return false }
        b.daysOpen = true
        b.ask = nil
        b.pending = nil
        b.note = ""
        apply(&b, effect: b.effect == .never ? .never : .less, targets: [series], condition: .always, fallback: .usual, note: note,
              days: kept)
        return bar?.recordID != nil && bar?.days == kept
    }

    /// The comment could not be read as days: the toggles ask which days, nothing changes until Save.
    private func askDays(_ b: inout Bar) {
        let all = b.subject.repeatDays
        let kept = all.filter { $0 != b.subject.weekday }
        b.daysOpen = true
        b.days = kept.isEmpty ? all : kept
        b.ask = .days("Which days do you go? It repeats on " + EventWeekdays.plural(all) + ".")
        b.pending = nil
        timer?.cancel()
        bar = b
    }

    /// Changes the targets of the bar's rule (a new revision), asking first when that needs it.
    public func retarget(_ sel: [RuleTarget]) {
        guard var b = bar else { return }
        b.ask = nil
        b.pending = nil
        apply(&b, effect: b.effect, targets: sel, condition: .always, fallback: .usual, note: nil)
    }

    /// More, Less or Never from the bar's own verb.
    public func setEffect(_ e: RuleEffect) {
        guard let b = bar else { return }
        if b.destination == .mail {
            if b.recordID == nil { var x = b; x.effect = e; x.place = e == .more ? MailTeach.defaultPlace(b.subject) : nil; bar = x; return }
            teach(e == .more ? .show : .holdBack, on: b.subject, anchor: b.anchor, targets: b.selected)
            return
        }
        if b.recordID == nil { var x = b; x.effect = e; bar = x; return }
        give(e, on: b.subject, anchor: b.anchor, group: b.selected)
    }

    private func ask(_ b: Bar, effect: RuleEffect, targets: [RuleTarget], condition: RuleCondition, fallback: RuleFallback,
                     ignoring: Set<String>) -> RuleAsk? {
        RuleAsk.check(effect, targets: targets, destination: b.destination, condition: condition, fallback: fallback,
                      existing: rules, ignoring: ignoring, now: stamp)
    }

    /// What saving a bar's rule came to.
    enum Persisted { case asked, same, failed, saved(KnowledgeRecord) }

    /// Saves the bar's rule, or asks first. Same targets with the other direction replace an earlier click quietly.
    private func apply(_ b: inout Bar, effect: RuleEffect, targets: [RuleTarget], condition: RuleCondition, fallback: RuleFallback,
                       note: String?, days: [Int]? = nil) {
        switch persist(&b, effect: effect, targets: targets, condition: condition, fallback: fallback, note: note, days: days) {
        case .asked:
            timer?.cancel()
            bar = b
        case .same:
            bar = b
            say(b.destination, "Already set.")
            arm()
        case .failed:
            bar = b
        case .saved(let record):
            bar = b
            lastBatches = b.batches
            lastRecords = [record.id]
            lastLeft = b.left ? b.anchor : nil
            saved(b, record: record)
            say(b.destination, receipt(b, record: record) + " · Undo")
            arm()
        }
    }

    /// The saving alone, on a bar value (shown or already closed): never touches `bar`, the timer or the notice.
    private func persist(_ b: inout Bar, effect: RuleEffect, targets: [RuleTarget], condition: RuleCondition, fallback: RuleFallback,
                         note: String?, days: [Int]? = nil) -> Persisted {
        let ignoring = Set([b.recordID].compactMap { $0 })
        var record = makeRecord(b, effect: effect, targets: targets, condition: condition, fallback: fallback, note: note, days: days)
        if let q = ask(b, effect: effect, targets: targets, condition: condition, fallback: fallback, ignoring: ignoring) {
            b.ask = q
            b.pending = record
            b.effect = effect
            b.selected = targets
            if case .contradicts(let old, _) = q { b.replacing = [old.id] }
            return .asked
        }
        // The same rule already stands: nothing new.
        if b.recordID == nil, let same = existing(b.destination, effect: effect, targets: targets, condition: condition, place: place(b, effect),
                                                  days: days) {
            b.recordID = same.id
            b.effect = effect
            b.selected = targets
            b.days = days
            return .same
        }
        // An earlier click on the same targets the other way is replaced (Undo brings it back).
        let newPlace = place(b, effect)
        let quiet = rules.filter { r in
            r.id != b.recordID && r.inForce(at: stamp) && r.destination == b.destination && Set(r.targets.map(\.id)) == Set(targets.map(\.id))
                && (r.effect != effect || (b.destination == .mail && r.rule?.place != newPlace) || r.keptDays != days) && r.origin != .told
                && r.cue == nil
        }
        var batchRecords = quiet.map { r -> KnowledgeRecord in var x = r; x.state = .retired; return x }
        if let id = b.recordID, let current = rules.first(where: { $0.id == id }) {
            record = current.revised(now: stamp) { body in
                body.verb = effect; body.targets = targets; body.condition = condition; body.fallback = fallback
                body.exact = condition != .always ? true : nil
                body.place = newPlace
                body.effect = newPlace?.lane ?? (effect == .more ? .worthReading : .held)
                if let note { body.note = note }
                body.days = days
                body.seriesDays = days == nil ? nil : b.subject.repeatDays
            }
            // Words make it a rule you wrote: a later click the other way asks before replacing it.
            if note != nil { record.origin = .told }
        }
        batchRecords.append(record)
        guard let batch = try? store.save(batchRecords, now: stamp) else {
            b.note = "That was not saved. Try again."
            return .failed
        }
        b.recordID = record.id
        b.batches.append(batch)
        if note != nil { b.wordsSettled = true }
        b.effect = effect
        b.selected = targets
        b.days = days
        b.place = newPlace
        b.ask = nil
        b.pending = nil
        b.replacing = []
        b.composing = false
        reload()
        return .saved(record)
    }

    /// A saved rule: its screens re-sort when the bar closes. The Brief's rules on mail sort mail too, so Mail re-sorts
    /// with them; a rule taught on a mail moves that mail (and mail it matches) at once when the screens re-sort.
    private func saved(_ b: Bar, record: KnowledgeRecord) {
        dirty.insert(b.destination)
        if let mail = b.subject.mail, b.destination == .mail || b.destination == .brief {
            dirty.insert(.mail)
            moves[b.id] = TaughtMailMove(record: record, mail: mail.id, batches: b.batches)
        }
    }

    /// The screens a rule of this destination sorts: a Brief rule sorts mail too (RuleResolver.sorting).
    static func affected(_ d: RuleDestination) -> Set<RuleDestination> { d == .brief ? [.brief, .mail] : [d] }

    /// Mail, Show: the bar's place; nothing elsewhere.
    private func place(_ b: Bar, _ effect: RuleEffect) -> MailPlace? {
        b.destination == .mail && effect == .more ? (b.place ?? MailTeach.defaultPlace(b.subject)) : nil
    }

    /// The notice: Mail's sentence (with the rule's condition), "Only on Wednesdays from now on", or "Less of Novara Media".
    private func receipt(_ b: Bar, record: KnowledgeRecord) -> String {
        if let days = record.keptDays { return RuleCopy.daysReceipt(days) }
        return b.destination == .mail ? MailTeach.sentence(record) : RuleCopy.receipt(record.effect, record.targets, in: b.destination)
    }

    private func change(_ id: String, effect: RuleEffect, targets: [RuleTarget]) {
        guard var b = bar else { return }
        apply(&b, effect: effect, targets: targets, condition: .always, fallback: .usual, note: nil)
    }

    private func makeRecord(_ b: Bar, effect: RuleEffect, targets: [RuleTarget], condition: RuleCondition, fallback: RuleFallback,
                            note: String?, days: [Int]? = nil) -> KnowledgeRecord {
        var body = RuleBody.taught(effect, destination: b.destination, targets: targets, condition: condition, fallback: fallback,
                                   note: note, now: stamp, place: place(b, effect))
        body.choices = b.chips
        body.days = days
        body.seriesDays = days == nil ? nil : b.subject.repeatDays
        // The item's title, so Settings names "This video · ‘…’" (kept for rules on this item only).
        var example = b.subject.mail.map { [KnowledgeExample(mid: $0.itemKey, subject: $0.subject, ts: $0.ts)] } ?? []
        if example.isEmpty, let item = b.subject.item, !b.subject.title.isEmpty, targets.contains(item) {
            example = [KnowledgeExample(mid: item.key, subject: String(b.subject.title.prefix(200)), ts: stamp)]
        }
        return KnowledgeRecord.taught(body, origin: note == nil ? .chip : .told, now: stamp, examples: example)
    }

    private func existing(_ d: RuleDestination, effect: RuleEffect, targets: [RuleTarget], condition: RuleCondition,
                          place: MailPlace? = nil, days: [Int]? = nil) -> KnowledgeRecord? {
        let ids = Set(targets.map(\.id))
        return rules.first { r in
            r.inForce(at: stamp) && r.cue == nil && r.destination == d && r.effect == effect && Set(r.targets.map(\.id)) == ids
                && (r.rule?.condition ?? .always) == condition && (d != .mail || r.rule?.place == place) && r.keptDays == days
        }
    }

    // MARK: Asking first

    /// Hide, Apply, Replace, Save rule: the asked-for rule applies.
    public func confirm() {
        if let b = bar, case .days = b.ask {
            // "Which days do you go?": Save applies the days picked.
            let picked = b.days ?? []
            var x = b
            x.ask = nil
            bar = x
            if !setDays(picked, note: b.text.isEmpty ? nil : b.text) {
                var y = bar ?? x
                y.ask = b.ask
                y.days = picked
                y.note = "Pick the days you go: at least one, not all of them."
                bar = y
            }
            return
        }
        guard var b = bar, var pending = b.pending else { return }
        if case .preview(let preview) = b.ask {
            guard preview.canSave else {
                b.note = "Pick one of the suggestions first: nothing was saved."
                bar = b
                return
            }
            let finalTargets = preview.effectiveTargets
            pending.rule?.targets = finalTargets
            pending.says = RuleCopy.line(pending)
            b.pending = pending
        }
        let shouldClose = b.closeAfterConfirm
        b.closeAfterConfirm = false
        if b.recordID != nil, let current = rules.first(where: { $0.id == b.recordID }) {
            // Retargeting a rule already in force: a new revision of it.
            let p = pending
            var revised = current.revised(now: stamp) { body in
                body.verb = p.effect; body.targets = p.targets; body.condition = p.rule?.condition ?? .always
                body.fallback = p.rule?.fallback ?? .usual; body.exact = p.rule?.exact; body.effect = p.rule?.effect ?? body.effect
                body.note = p.rule?.note ?? body.note; body.place = p.rule?.place
            }
            revised.origin = p.origin
            commit(&b, [revised] + retired(b.replacing))
        } else {
            commit(&b, [pending] + retired(b.replacing))
        }
        if shouldClose, let current = bar, current.id == b.id, current.ask == nil, current.note.isEmpty, current.recordID != nil {
            done()
        }
    }

    /// Toggles explicit selection of a newly inferred target in a model-derived rule preview (Slice F).
    public func toggleInferredTarget(_ target: RuleTarget) {
        guard var b = bar, case .preview(var preview) = b.ask, preview.inferredTargets.contains(target) else { return }
        if let idx = preview.selectedInferred.firstIndex(of: target) {
            preview.selectedInferred.remove(at: idx)
        } else {
            preview.selectedInferred.append(target)
        }
        if var p = b.pending {
            p.rule?.targets = preview.effectiveTargets
            p.says = RuleCopy.line(p)
            b.pending = p
        }
        b.note = ""
        b.ask = .preview(preview)
        bar = b
    }

    /// A chip the bar's words suggested ("royal family"), clicked: it applies in one click, as the bar's rule, with the
    /// words kept on it (a rule you wrote), and the sentence says what was saved.
    public func applySuggested(_ t: RuleTarget) {
        guard var b = bar else { return }
        if !b.suggested.contains(t) { b.suggested.append(t) }
        let words = b.readText.isEmpty ? b.text.trimmingCharacters(in: .whitespacesAndNewlines) : b.readText
        b.ask = nil
        b.pending = nil
        b.note = ""
        let id = b.id
        apply(&b, effect: b.effect, targets: [t], condition: .always, fallback: .usual, note: words.isEmpty ? nil : words)
        guard var after = bar, after.id == id, after.ask == nil, let rid = after.recordID,
              let r = rules.first(where: { $0.id == rid }) else { return }
        let sentence = LearnedCopy.sentence(r)
        if !words.isEmpty { after.heard = .understood(sentence) }
        after.note = sentence
        bar = after
        settleItem()
    }

    /// A contradiction: keep the earlier rule too (the newer wins where both match).
    public func keepBoth() {
        guard var b = bar else { return }
        b.replacing = []
        bar = b
        confirm()
    }

    /// Cancel on a question: the bar goes when nothing was applied yet.
    public func cancelAsk() {
        guard var b = bar else { return }
        if case .days = b.ask {
            b.daysOpen = false
            b.days = nil
        }
        b.ask = nil
        b.pending = nil
        b.replacing = []
        if b.recordID == nil && !b.composing { bar = b; closeBar(); return }     // words typed are kept as a note
        bar = b
        arm()
    }

    /// "Which did you mean?": one of the model's candidates.
    public func choose(_ targets: [RuleTarget]) {
        guard var b = bar, var p = b.pending else { return }
        p.rule?.targets = targets
        p.says = RuleCopy.line(p)
        b.pending = p
        b.ask = nil
        b.selected = targets
        bar = b
        confirm()
    }

    private func retired(_ ids: [String]) -> [KnowledgeRecord] {
        rules.filter { ids.contains($0.id) }.map { var x = $0; x.state = .retired; return x }
    }

    private func commit(_ b: inout Bar, _ records: [KnowledgeRecord]) {
        guard let main = records.first, let batch = try? store.save(records.reversed(), now: stamp) else {
            b.note = "That was not saved. Try again."
            bar = b
            return
        }
        b.recordID = main.id
        b.batches.append(batch)
        if main.rule?.note != nil {
            b.wordsSettled = true
            b.heard = .understood(LearnedCopy.sentence(main))
        }
        b.effect = main.effect
        b.selected = main.targets
        b.place = main.rule?.place
        b.ask = nil
        b.pending = nil
        b.replacing = []
        b.composing = false
        bar = b
        lastBatches = b.batches
        lastRecords = [main.id]
        lastLeft = b.left ? b.anchor : nil
        reload()
        saved(b, record: main)
        say(b.destination, receipt(b, record: main) + " · Undo")
        arm()
        settleItem()
    }

    // MARK: Words

    public func setText(_ s: String) {
        guard var b = bar else { return }
        b.text = s
        bar = b
    }

    /// Return in the field (or OK with typed text): the model reads the sentence; the clicked rule stands meanwhile and
    /// is refined. It always ends in one of three visible results (Marc, 7 December 2026): understood (applied at once,
    /// with a sentence written by code from the saved rule, and Undo), unsure (chips to pick from), or "I kept your
    /// note" (no model, a failure). With `closeOnSuccess`, the bar closes shortly after an understood reading.
    public func submitText(closeOnSuccess: Bool = false) async {
        guard var b = bar else { return }
        let text = b.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            if closeOnSuccess, b.recordID != nil, b.ask == nil { done() }
            return
        }
        if b.subject.offersDays {
            await readDays(text, closeOnSuccess: closeOnSuccess)
            return
        }
        if text == b.readText, b.heard == .unsure, let first = b.suggested.first(where: { !b.selected.contains($0) }) {
            // Return again on words already read: the first suggestion applies (the chips said so).
            applySuggested(first)
            return
        }
        guard let parser, canType else {
            keptWords(&b, lead: "No assistant model, so pick chips. ")
            bar = b
            arm()
            return
        }
        b.parsing = true
        b.note = ""
        bar = b
        timer?.cancel()
        let lists = rules.isEmpty ? [] : ((try? store.records()) ?? []).compactMap { $0.list?.name }
        let result = await parser.parse(sentence: text, effect: b.effect, destination: b.destination, targets: b.chips, lists: lists)
        guard var now = bar, now.id == b.id else { return }
        now.parsing = false
        preview(result, text: text, bar: &now, closeOnSuccess: closeOnSuccess)
    }

    /// Apply, Done or Return with words on the bar (7 December 2026: "the rule panel stays open 5–10 seconds"): the
    /// bar closes the moment it is pressed. The rule the click made already stands; the words are read by the model
    /// after the bar has gone, and refine that rule in place ("<rule> · Undo"), or are kept as a note when the reading
    /// is unsure or would need a question. Nothing waits on the model, the store or the re-sort. Words for a repeating
    /// event's days, and a bar already asking something, keep the bar (they need its toggles or buttons).
    public func applyAndClose() {
        guard let b = bar else { return }
        let text = b.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { done(); return }
        if b.subject.offersDays || b.ask != nil {
            Task { await submitText(closeOnSuccess: true) }
            return
        }
        if text == b.readText, b.heard == .unsure, let first = b.suggested.first(where: { !b.selected.contains($0) }) {
            // Return again on words already read: the first suggestion applies (the chips said so), then the bar goes.
            applySuggested(first)
            done()
            return
        }
        // No model: closing keeps the words as a note and says so.
        guard let parser, canType, !b.wordsSettled else { done(); return }
        var closing = b
        closing.wordsSettled = true         // being read: closing must not also keep them as a note
        bar = closing
        done()
        say(b.destination, b.recordID != nil ? Self.savedLine : "Saving your rule…")
        let lists = rules.isEmpty ? [] : ((try? store.records()) ?? []).compactMap { $0.list?.name }
        wordsTask?.cancel()
        wordsTask = Task { [weak self] in
            let result = await parser.parse(sentence: text, effect: b.effect, destination: b.destination, targets: b.chips, lists: lists)
            guard !Task.isCancelled else { return }
            self?.settleWords(result, text: text, bar: b)
        }
    }

    /// The notice the moment Apply closes a bar whose click already saved a rule.
    public static let savedLine = "Rule saved · Undo"

    /// The model's reading of words on a bar that has closed (`applyAndClose`), applied without the bar.
    private func settleWords(_ result: RuleParseResult, text: String, bar b: Bar) {
        wordsTask = nil
        let d = b.destination
        // Undo (or a change in Settings) took the clicked rule back meanwhile: the words are only kept.
        if let id = b.recordID, !rules.contains(where: { $0.id == id }) { keepWordsAfterClose(b); return }
        guard case .rule(let p) = result else {
            if case .unavailable = result { canType = false }
            keepWordsAfterClose(b)
            return
        }
        if !p.sure, p.alternatives.count > 1 { keepWordsAfterClose(b); return }
        var targets = p.targets.isEmpty && p.inferredTargets.isEmpty ? b.selected : p.targets
        if p.targets.isEmpty, !p.inferredTargets.isEmpty {
            // A topic read clearly is the reader's own word; anything else named only in words is never saved unasked.
            guard d != .mail, let topic = p.inferredTargets.first(where: { $0.kind == .topic }) else { keepWordsAfterClose(b); return }
            targets = [topic]
        }
        guard !targets.isEmpty else { keepWordsAfterClose(b); return }
        var x = b
        x.text = text
        switch persist(&x, effect: p.effect, targets: targets, condition: p.condition, fallback: p.fallback, note: text) {
        case .asked:
            keepWordsAfterClose(b)
        case .same:
            say(d, "Already set.")
        case .failed:
            if keepNote(b) { say(d, "That rule was not saved, so I kept your note. Try again from the item.") }
            else { say(d, "That rule was not saved. Try again.") }
        case .saved(let record):
            // ⌘Z takes back the click and the words together, unless another bar has opened since.
            if bar == nil {
                lastBatches = x.batches
                lastRecords = [record.id]
                lastLeft = x.left ? x.anchor : nil
            }
            saved(x, record: record)
            say(d, LearnedCopy.sentence(record) + " · Undo")
            if bar == nil { flush() }
        }
    }

    /// Words that did not become a rule after the bar closed: kept as a note, and the area says so.
    private func keepWordsAfterClose(_ b: Bar) {
        say(b.destination, keepNote(b) ? "I kept your note." : "That was not saved. Try again.")
    }

    /// The model reading words after Apply closed the bar (tests await it).
    @ObservationIgnored public private(set) var wordsTask: Task<Void, Never>?

    /// A repeating event's words ("I only go on Wednesdays", 8 December 2026). The model writes the rule through the
    /// usual path, with the days it repeats on; the code checks the days (EventWeekdays.validate). Without a model, or
    /// when its days do not hold, the code reads weekday words itself. Words about something else go to the usual
    /// preview. Anything else asks with the weekday toggles: it never silently does nothing.
    private func readDays(_ text: String, closeOnSuccess: Bool) async {
        guard var b = bar else { return }
        let repeating = b.subject.repeatDays
        var result = RuleParseResult.unavailable
        if let parser, canType {
            b.parsing = true
            b.note = ""
            bar = b
            timer?.cancel()
            let lists = rules.isEmpty ? [] : ((try? store.records()) ?? []).compactMap { $0.list?.name }
            result = await parser.parse(sentence: text, effect: b.effect, destination: b.destination, targets: b.chips, lists: lists,
                                        repeatDays: repeating)
        }
        guard var now = bar, now.id == b.id else { return }
        now.parsing = false
        bar = now
        var kept: [Int]?
        if case .rule(let p) = result { kept = EventWeekdays.validate(p.days, repeating: repeating) }
        let read = EventWeekdays.read(text, repeating: repeating)
        if kept == nil { kept = EventWeekdays.validate(read, repeating: repeating) }
        if let kept {
            if setDays(kept, note: text) {
                if var x = bar { x.heard = .understood(x.daysLine ?? ""); bar = x }
                if closeOnSuccess { closeSoon() }
                return
            }
            if var x = bar, x.ask != nil { x.heard = .unsure; bar = x; return }     // it asks first (a rule you wrote says the opposite)
        }
        if case .rule(let p) = result, p.days == nil, read == nil {
            // Not about days ("not this calendar"): the usual preview of what the model read.
            preview(result, text: text, bar: &now, closeOnSuccess: closeOnSuccess)
            return
        }
        askDays(&now)
        now.heard = .unsure
        bar = now
    }

    /// The bar shows its confirmation ("Only on Wednesdays from now on · Undo") for a moment, then closes and the
    /// screens re-sort together.
    private func closeSoon() {
        timer?.cancel()
        guard let id = bar?.id else { return }
        let seconds = confirmSeconds
        timer = Task { [weak self] in
            if seconds > 0 { try? await Task.sleep(for: .seconds(seconds)) }
            guard !Task.isCancelled, self?.bar?.id == id else { return }
            self?.done()
        }
    }

    /// What the model read. A clear reading applies at once with Undo (Marc, 7 December 2026, reversing 4 December's
    /// "always preview model-derived rules"); the usual questions still come first (Never on a whole area, a condition
    /// that holds back, a rule you wrote that says the opposite). An unsure reading, or one naming something not on the
    /// item, offers chips. No model, or a failure: the words are kept as a note.
    private func preview(_ result: RuleParseResult, text: String, bar now: inout Bar, closeOnSuccess: Bool) {
        switch result {
        case .rule(let p):
            let knownTargets = p.targets.isEmpty && p.inferredTargets.isEmpty ? now.selected : p.targets
            now.heard = .unsure
            now.note = ""
            if !p.sure, p.alternatives.count > 1 {
                now.pending = makeRecord(now, effect: p.effect, targets: knownTargets, condition: p.condition, fallback: p.fallback, note: text)
                now.ask = .unsure(p.alternatives)
                now.closeAfterConfirm = closeOnSuccess
                bar = now
                return
            }
            var targets = knownTargets
            if !p.inferredTargets.isEmpty {
                // It names something not on the item's chips (owner, 7 December 2026). A topic, read clearly, is the
                // reader's own word ("not interested in royal family that much"): it applies at once, with Undo. A
                // writer, source or anything else named only in words is offered as a one-click chip and never saved
                // unasked (an item's text cannot slip a sender into a rule). Nothing waits behind a disabled Save.
                for t in p.inferredTargets where !now.suggested.contains(t) { now.suggested.append(t) }
                now.readText = text
                // Mail has no topics to match, so there a topic is a chip too.
                if p.targets.isEmpty, now.destination != .mail, let topic = p.inferredTargets.first(where: { $0.kind == .topic }) {
                    targets = [topic]
                } else if p.targets.isEmpty {
                    // Unsure: the clicked rule stands, the chips wait; closing the bar keeps the words as a note.
                    now.note = "Pick " + now.suggested.map { $0.display(in: now.destination) }.joined(separator: " or ")
                        + " below to apply it (Return applies the first)."
                    now.closeAfterConfirm = false
                    bar = now
                    timer?.cancel()
                    return
                }
            }
            now.closeAfterConfirm = closeOnSuccess
            let id = now.id
            apply(&now, effect: p.effect, targets: targets, condition: p.condition, fallback: p.fallback, note: text)
            guard var after = bar, after.id == id else { return }
            if after.ask != nil { after.heard = .unsure; bar = after; return }
            guard after.wordsSettled, let rid = after.recordID, let r = rules.first(where: { $0.id == rid }) else {
                keptWords(&after)
                bar = after
                return
            }
            let sentence = LearnedCopy.sentence(r)
            after.heard = .understood(sentence)
            after.note = sentence
            after.closeAfterConfirm = false
            bar = after
            if closeOnSuccess { closeSoon() } else { arm() }
        case .unavailable:
            canType = false
            keptWords(&now, lead: "No assistant model, so pick chips. ")
            bar = now
            arm()
        case .failed(let why):
            let lead = why.trimmingCharacters(in: .whitespaces)
            keptWords(&now, lead: lead.isEmpty ? "" : lead + (lead.hasSuffix(".") ? " " : ". "))
            bar = now
            arm()
        }
    }

    // MARK: Cues

    /// The cue rule in force for an item (the Brief's "No Leave by"), or nil.
    public func cue(_ cue: RuleCue, for s: RuleSubject) -> KnowledgeRecord? { RuleResolver.cue(cue, for: s, rules: rules, now: stamp) }

    /// Sets or lifts a cue on `targets` (one batch; Undo and ⌘Z take it back). Lifting retires every cue rule of that
    /// kind covering the item, so the cue comes back whichever target it was set on.
    public func setCue(_ cue: RuleCue, on: Bool, subject s: RuleSubject, targets: [RuleTarget], title: String = "") {
        let d = s.destination
        let records: [KnowledgeRecord]
        if on {
            guard self.cue(cue, for: s) == nil, !targets.isEmpty else { return }
            records = [KnowledgeRecord.cueRule(cue, targets: targets, title: title.isEmpty ? s.title : title, now: stamp)]
        } else {
            records = rules.filter { $0.cue == cue && $0.inForce(at: stamp) && $0.destination == d && s.matches(all: $0.targets) }
                .map { var x = $0; x.state = .retired; return x }
            guard !records.isEmpty else { return }
        }
        guard let batch = try? store.save(records, now: stamp) else { say(d, "That was not saved. Try again."); return }
        closeBar()
        lastBatches = [batch]
        lastRecords = []
        lastLeft = nil
        reload()
        dirty.insert(d)
        let line = on ? (RuleCopy.cueLine(records[0]).map { String($0.dropLast()) } ?? "Done") : "Leave by is back"
        say(d, line + " · Undo")
        flush()
    }

    // MARK: Undo, close, hover

    /// Undo on the bar (or ⌘Z): every change the bar made, at once.
    public func undo() {
        wordsTask?.cancel()
        wordsTask = nil
        let batches = bar?.batches ?? lastBatches
        let d = bar?.destination
        let records = bar.map { [$0.recordID].compactMap { $0 } } ?? lastRecords
        let leftAnchor: String? = if let b = bar { b.left ? b.anchor : nil } else { lastLeft }
        guard !batches.isEmpty else { return }
        for batch in batches.reversed() { _ = try? store.undo(batch: batch, now: stamp) }
        timer?.cancel()
        if let id = bar?.id { moves[id] = nil }
        bar = nil
        lastBatches = []
        lastRecords = []
        lastLeft = nil
        if let leftAnchor { itemReturns?(leftAnchor) }
        if !records.isEmpty { undone(records) }
        onUndoBatches(batches)
        reload()
        if let d { dirty.formUnion(Self.affected(d)); say(d, "Undone.") } else { dirty.formUnion(RuleDestination.allCases) }
        flush()
    }

    /// Undoes specific batches (for example from a drag-sort toast's Undo button) without leaving stale lastBatches.
    public func undo(batches: [String], destination: RuleDestination? = nil) {
        guard !batches.isEmpty else { return }
        let matchedLast = Set(batches) == Set(lastBatches)
        let records = matchedLast ? lastRecords : []
        for batch in batches.reversed() { _ = try? store.undo(batch: batch, now: stamp) }
        moves = moves.filter { Set($0.value.batches).isDisjoint(with: batches) }
        if matchedLast {
            timer?.cancel()
            bar = nil
            lastBatches = []
            lastRecords = []
            if let anchor = lastLeft { lastLeft = nil; itemReturns?(anchor) }
        }
        if !records.isEmpty { undone(records) }
        onUndoBatches(batches)
        reload()
        if let d = destination { dirty.formUnion(Self.affected(d)); say(d, "Undone.") } else { dirty.formUnion(RuleDestination.allCases) }
        flush()
    }

    public var canUndo: Bool { !(bar?.batches ?? lastBatches).isEmpty }

    /// Done (↩, owner 4 December 2026: "I should be able to press Enter or click OK and the item is removed"): the bar
    /// goes, the screens re-sort, and the area moves past the item the rule was taught on.
    public func done() {
        guard let b = bar else { return }
        let anchor = b.anchor
        let effect = b.effect
        closeBar()
        finished?(anchor)
        finishedEffect?(anchor, effect)
    }

    /// Esc, the time running out, or another item's gesture: the bar goes and the screens re-sort. Words that did not
    /// become a rule (still being read, or a question left open) are kept as a note, and the area says so.
    public func closeBar() {
        timer?.cancel()
        guard let b = bar else { flush(); return }
        bar = nil
        if !b.wordsSettled, keepNote(b) { say(b.destination, "I kept your note.") }
        flush()
    }

    // MARK: Notes

    /// Saves the bar's words as a note (nothing when there are none). True when saved.
    @discardableResult
    private func keepNote(_ b: Bar) -> Bool {
        let text = b.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return false }
        let item = b.subject.item?.key ?? b.anchor
        let title = b.subject.title.isEmpty ? (b.subject.item?.label ?? "") : b.subject.title
        let note = FeedbackNote.make(text, destination: b.destination, item: item, title: title, now: stamp)
        guard (try? store.save([note], now: stamp)) != nil else { return false }
        reload()
        return true
    }

    /// The bar's words did not become a rule: keep them and say so on the bar ("I kept your note."). The clicked rule,
    /// if any, stands; the chips stay to pick from.
    private func keptWords(_ b: inout Bar, lead: String = "") {
        if b.wordsSettled || keepNote(b) {
            b.wordsSettled = true
            b.heard = .kept
            b.note = lead + "I kept your note."
        } else {
            b.note = lead + "That was not saved. Try again."
        }
    }

    /// Removes a kept note (Settings). Returns the batch for Undo.
    @discardableResult
    public func deleteNote(_ id: String) -> String? {
        guard var r = notes.first(where: { $0.id == id }) else { return nil }
        r.state = .retired
        let batch = try? store.save([r], now: stamp, action: "delete")
        reload()
        return batch
    }

    public func hover(_ on: Bool) {
        guard var b = bar, b.hovering != on else { return }
        b.hovering = on
        bar = b
        if on { timer?.cancel() } else { arm() }
    }

    /// Typing holds the bar open.
    public func holdOpen() { timer?.cancel() }

    private func arm() {
        timer?.cancel()
        guard let b = bar, !b.hovering, b.ask == nil, !b.parsing, !b.composing, !b.conditionOpen, !b.stays else { return }
        let seconds = barSeconds
        let id = b.id
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, self?.bar?.id == id else { return }
            self?.closeBar()
        }
    }

    private func flush() {
        sendMoves()
        guard !dirty.isEmpty else { return }
        let d = dirty
        dirty = []
        changed(d)
    }

    /// Mail the bars' rules move, handed over now. Only rules still in force move mail (Undo or a retarget may have
    /// replaced them meanwhile). Moving the same mail again is a no-op (MailTaughtMoves.swift).
    private func sendMoves() {
        guard !moves.isEmpty else { return }
        let live = Set(rules.filter { $0.inForce(at: stamp) }.map(\.id))
        let ready = moves.values.filter { live.contains($0.record.id) }.sorted { $0.record.lastEdit < $1.record.lastEdit }
        moves = [:]
        if !ready.isEmpty { mailTaught(ready) }
    }

    private func say(_ d: RuleDestination, _ s: String) { notice(d, s) }

    /// The keys while the bar shows: 1–6 pick a chip, Esc closes. Returns true when used.
    public func handle(_ key: ShellKey) -> Bool {
        guard let b = bar else { return false }
        switch key {
        case .escape:
            if b.ask != nil { cancelAsk() } else { closeBar() }
            return true
        case .enter:
            if b.ask != nil { confirm() } else { applyAndClose() }
            return true
        case .char("z"), .char("Z"):
            // Z undoes what the bar did while it shows (⌘Z too, through the menu).
            guard b.recordID != nil else { return false }
            undo()
            return true
        case .char(let c):
            let list = b.left ? b.alsoChips : b.chips
            guard b.ask == nil, let n = Int(String(c)), list.indices.contains(n - 1) else { return false }
            let t = list[n - 1]
            if b.fromNote(t), !b.isSelected(t) { applySuggested(t) } else { toggle(t) }
            return true
        default:
            return false
        }
    }

    // MARK: Stars, and changes from Settings

    /// Feeds' star: More · this feed (or writer), stored as the same rule. Off removes it.
    @discardableResult
    public func star(_ target: RuleTarget, on: Bool, destination: RuleDestination = .feeds) -> String? {
        if on {
            if existing(destination, effect: .more, targets: [target], condition: .always) != nil { return nil }
            let body = RuleBody.taught(.more, destination: destination, targets: [target], now: stamp, legacy: "star")
            let r = KnowledgeRecord.taught(body, origin: .chip, now: stamp)
            guard let batch = try? store.save([r], now: stamp) else { return nil }
            lastBatches = [batch]
            lastRecords = []
        } else {
            let ids = rules.filter { r in
                r.destination == destination && r.effect == .more && r.targets == [target] && r.state != .retired
            }.map(\.id)
            guard !ids.isEmpty, let batch = try? store.delete(ids, now: stamp) else { return nil }
            lastBatches = [batch]
            lastRecords = []
        }
        reload()
        dirty.formUnion(Self.affected(destination))
        flush()
        return lastBatches.first
    }

    /// Pause or resume.
    @discardableResult
    public func setPaused(_ id: String, _ paused: Bool) -> String? {
        let batch = (try? store.setState(id, paused ? .paused : .active, now: stamp)) ?? nil
        afterEdit(id, batch)
        return batch
    }

    @discardableResult
    public func delete(_ id: String) -> String? {
        let d = rules.first { $0.id == id }?.destination
        let batch = try? store.delete([id], now: stamp)
        if let batch { lastBatches = [batch]; lastRecords = [] }
        reload()
        if let d { dirty.formUnion(Self.affected(d)) }
        flush()
        return batch
    }

    /// An edit from Settings (the same chips): a new revision.
    @discardableResult
    /// `place`: Mail, Show only (Matters now, Worth reading, Reading list); nil keeps the rule's own.
    /// `days`: a weekday rule's new days (checked against the days the series repeats on); a rule that no longer names
    /// the series drops its days.
    public func edit(_ id: String, effect: RuleEffect, targets: [RuleTarget], destination: RuleDestination? = nil,
                     place: MailPlace? = nil, days: [Int]? = nil) -> String? {
        guard let r = rules.first(where: { $0.id == id }) else { return nil }
        let x = r.revised(now: stamp) { body in
            body.verb = effect
            body.targets = targets
            if !targets.contains(where: \.isSeries) {
                body.days = nil
                body.seriesDays = nil
            } else if let days, let kept = EventWeekdays.validate(days, repeating: body.seriesDays ?? []) {
                body.days = kept
            }
            if let destination { body.destination = destination }
            let mail = (body.destination ?? .mail) == .mail
            if let place, effect == .more, mail { body.place = place }
            if effect != .more || !mail { body.place = nil }
            if body.condition == .always { body.exact = nil; body.effect = body.place?.lane ?? (effect == .more ? .worthReading : .held) }
        }
        let batch = try? store.save([x], now: stamp)
        dirty.formUnion(Self.affected(r.destination))
        if let destination { dirty.formUnion(Self.affected(destination)) }
        afterEdit(id, batch)
        return batch
    }

    var stampNow: Timestamp { stamp }

    /// Saves records made elsewhere (Noticed, the migration's follow-ups) as one change with Undo.
    func save(_ records: [KnowledgeRecord], destination: RuleDestination) -> String? {
        guard let batch = try? store.save(records, now: stamp) else { return nil }
        lastBatches = [batch]
        lastRecords = []
        reload()
        dirty.formUnion(Self.affected(destination))
        flush()
        return batch
    }

    public func undo(batch: String) {
        _ = try? store.undo(batch: batch, now: stamp)
        onUndoBatches([batch])
        reload()
        dirty.formUnion(RuleDestination.allCases)
        flush()
    }

    // MARK: Direct drag-sort teaching

    /// Result of a direct drag-sort rule save, so the caller can show an undoable confirmation and roll back atomically.
    public struct DirectRuleReceipt: Equatable, Sendable {
        public var batch: String
        public var records: [KnowledgeRecord]
        public var sentence: String

        public init(batch: String, records: [KnowledgeRecord], sentence: String) {
            self.batch = batch; self.records = records; self.sentence = sentence
        }
    }

    /// Direct Mail teaching from drag-and-drop (or "Move to…"): saves rule(s) in one undoable batch reusing MailTeach's
    /// default targets and sentences, retires contradicting rules on the same targets, and flushes immediately so the
    /// screens re-sort at once.
    @discardableResult
    public func teachMailMove(subjects: [RuleSubject], verb: MailVerb, place: MailPlace?, exact: Bool = false) -> DirectRuleReceipt? {
        guard !subjects.isEmpty else { return nil }
        closeBar()
        let now = stamp
        let effectivePlace = verb == .show ? (place ?? MailTeach.defaultPlace(subjects[0])) : nil
        var seenTargetSets: Set<Set<String>> = []
        var batchRecords: [KnowledgeRecord] = []
        var created: [KnowledgeRecord] = []
        var retiredIDs: Set<String> = []

        for subject in subjects {
            let targets = MailTeach.defaultTargets(verb, subject)
            guard !targets.isEmpty else { continue }
            let targetIDs = Set(targets.map(\.id))
            guard seenTargetSets.insert(targetIDs).inserted else { continue }

            // Retire any active Mail rule on the exact same targets so the new drag decision wins cleanly and Undo
            // restores the earlier rule.
            for r in rules where !retiredIDs.contains(r.id) && r.inForce(at: now) && r.destination == .mail
                && Set(r.targets.map(\.id)) == targetIDs {
                retiredIDs.insert(r.id)
                var retired = r
                retired.state = .retired
                batchRecords.append(retired)
            }

            var body = RuleBody.taught(verb.effect, destination: .mail, targets: targets,
                                       lane: exact ? effectivePlace?.lane : nil, now: now, place: effectivePlace)
            body.choices = subject.chips
            let example = subject.mail.map { [KnowledgeExample(mid: $0.itemKey, subject: $0.subject, ts: $0.ts)] } ?? []
            let record = KnowledgeRecord.taught(body, origin: .chip, now: now, examples: example)
            created.append(record)
            batchRecords.append(record)
        }

        guard !created.isEmpty, let batch = try? store.save(batchRecords, now: now) else { return nil }
        lastBatches = [batch]
        lastRecords = created.map(\.id)
        reload()
        dirty.insert(.mail)
        flush()

        let sentence: String
        if created.count == 1 {
            sentence = MailTeach.sentence(created[0])
        } else {
            let destinationName = effectivePlace?.title ?? "Held back"
            sentence = "Moved \(subjects.count) mails to \(destinationName)."
        }
        return DirectRuleReceipt(batch: batch, records: created, sentence: sentence)
    }

    /// Direct Feeds teaching from drag-and-drop (or "Move to…"): retires conflicting Feeds rules on the item/source
    /// (for example a Favourite star when moving down, or a Never/Less rule when moving up) and saves the new rule(s)
    /// in one undoable batch, flushing immediately so Feeds re-ranks at once.
    @discardableResult
    public func teachFeedMove(effect: RuleEffect, targets: [RuleTarget], retiring ruleIDs: [String],
                              subject: RuleSubject, legacy: String? = nil, sentence: String) -> DirectRuleReceipt? {
        guard !targets.isEmpty else { return nil }
        closeBar()
        let now = stamp
        let targetIDs = Set(targets.map(\.id))
        var retireSet = Set(ruleIDs)
        for r in rules where r.inForce(at: now) && r.destination == .feeds && Set(r.targets.map(\.id)) == targetIDs {
            retireSet.insert(r.id)
        }
        var batchRecords: [KnowledgeRecord] = rules.filter { retireSet.contains($0.id) }.map { r in
            var x = r; x.state = .retired; return x
        }
        var body = RuleBody.taught(effect, destination: .feeds, targets: targets, now: now, legacy: legacy)
        body.choices = subject.chips
        var examples: [KnowledgeExample] = []
        if let item = subject.item, !subject.title.isEmpty, targets.contains(item) {
            examples = [KnowledgeExample(mid: item.key, subject: String(subject.title.prefix(200)), ts: now)]
        }
        let record = KnowledgeRecord.taught(body, origin: .chip, now: now, examples: examples)
        batchRecords.append(record)
        guard let batch = try? store.save(batchRecords, now: now) else { return nil }
        lastBatches = [batch]
        lastRecords = [record.id]
        reload()
        dirty.insert(.feeds)
        flush()
        return DirectRuleReceipt(batch: batch, records: [record], sentence: sentence)
    }

    private func afterEdit(_ id: String, _ batch: String?) {
        if let batch { lastBatches = [batch]; lastRecords = [] }
        if let d = rules.first(where: { $0.id == id })?.destination { dirty.formUnion(Self.affected(d)) }
        reload()
        flush()
    }

    // MARK: Fired

    /// Notes rules that decided items on screen: each item once per revision, so redraws add nothing.
    public func fire(_ fires: [RuleFire]) {
        let new = fires.filter { firedKeys.insert($0.record + "|\($0.rev)|" + $0.destination.rawValue + "|" + $0.item).inserted }
        guard !new.isEmpty else { return }
        let store = store, stamp = stamp
        let added = (try? store.fire(new, now: stamp)) ?? 0
        guard added > 0 else { return }
        fired = ((try? store.fired()) ?? [:]).mapValues(\.count)
    }
}

/// A rule taught on one mail (in Mail or on the Brief), for Mail to move it at once.
public struct TaughtMailMove: Sendable, Equatable {
    public var record: KnowledgeRecord
    /// The mail it was taught on.
    public var mail: Int64
    /// The bar's batches, so Undo can find the move.
    public var batches: [String]

    public init(record: KnowledgeRecord, mail: Int64, batches: [String]) {
        self.record = record; self.mail = mail; self.batches = batches
    }
}
