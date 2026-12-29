// Settings → What Counterphase learnt (was What you've taught, 3 December 2026; renamed and rows in sentences 7 December): every rule in one searchable list, grouped Mail, Feeds, Brief and
// Agents, filtered by destination, target, effect and status. A row reads "Less · Feed · Field Notes" over
// "Feeds · Active · Used 7 times"; Mail rows speak in places ("Show · From Field Notes · in Worth reading", "Hold back ·
// All notifications", "Reading list · From Field Notes"; 4 December 2026) and the Effect filter follows. It edits inline with the same chips the bar showed, pauses, resumes and deletes with
// Undo, and names the winner where two rules overlap. "Noticed" lists what Counterphase learnt from what you did,
// with Keep (make it a rule) and Forget. The bar's list button and each "why it's here" open this page at the rule.

import SwiftUI
import CounterphaseCore

/// The rule a receipt or a reason asked to show; the page scrolls to it and highlights it once.
@MainActor public enum TaughtLink {
    public static var rule: String?
}

/// Something learned from behaviour rather than said: "You open Field Notes often".
public struct NoticedSignal: Identifiable, Hashable, Sendable {
    public var id: String
    public var destination: RuleDestination
    public var target: RuleTarget
    /// More or Less: what keeping it would teach.
    public var effect: RuleEffect
    public var line: String
    /// false: Forget only (a busy source is not a rule to keep).
    public var keepable: Bool
    /// More on hover, when there is more to say.
    public var help: String?

    public init(id: String, destination: RuleDestination, target: RuleTarget, effect: RuleEffect, line: String,
                keepable: Bool = true, help: String? = nil) {
        self.id = id; self.destination = destination; self.target = target; self.effect = effect; self.line = line
        self.keepable = keepable; self.help = help
    }
}

/// Where Noticed comes from and how it is forgotten (the runtime gives the live one; tests pass closures).
@MainActor public struct TaughtNoticing {
    public var load: @MainActor () -> [NoticedSignal]
    public var forget: @MainActor (NoticedSignal) -> Void
    public var resetAll: @MainActor () -> Void

    public init(load: @escaping @MainActor () -> [NoticedSignal], forget: @escaping @MainActor (NoticedSignal) -> Void,
                resetAll: @escaping @MainActor () -> Void) {
        self.load = load; self.forget = forget; self.resetAll = resetAll
    }
}

/// The list's filters and grouping, apart from the view.
public struct TaughtFilter: Equatable, Sendable {
    public enum Status: String, CaseIterable, Sendable { case active, paused, expired
        public var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
    }

    public var search = ""
    public var destination: RuleDestination?
    public var target: RuleTarget.Kind?
    /// Show, Hold back, Reading list (Mail); More, Less, Never (Feeds, the Brief, Agents).
    public var effect: TaughtEffect?
    public var status: Status?

    public init(search: String = "", destination: RuleDestination? = nil, target: RuleTarget.Kind? = nil, effect: TaughtEffect? = nil,
                status: Status? = nil) {
        self.search = search; self.destination = destination; self.target = target; self.effect = effect; self.status = status
    }

    public var isActive: Bool { !search.isEmpty || destination != nil || target != nil || effect != nil || status != nil }

    public static func status(_ r: KnowledgeRecord, now: Timestamp) -> Status {
        r.isExpired(at: now) ? .expired : r.state == .paused ? .paused : .active
    }

    public func keeps(_ r: KnowledgeRecord, now: Timestamp) -> Bool {
        if let destination, r.destination != destination { return false }
        if let target, !r.targets.contains(where: { $0.kind == target }) { return false }
        if let effect, !effect.matches(r) { return false }
        if let status, Self.status(r, now: now) != status { return false }
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        if q.isEmpty { return true }
        let hay = (LearnedCopy.sentence(r) + " " + RuleCopy.row(r) + " " + (r.rule?.note ?? "") + " " + r.destination.title).lowercased()
        return hay.contains(q)
    }

    /// The rules kept, by destination (Mail, Feeds, Brief, Agents), newest edit first within each.
    public func grouped(_ rules: [KnowledgeRecord], now: Timestamp) -> [(RuleDestination, [KnowledgeRecord])] {
        let kept = rules.filter { $0.kind == .rule && $0.state != .retired && keeps($0, now: now) }
        return RuleDestination.allCases.compactMap { d in
            let rs = kept.filter { $0.destination == d }.sorted { $0.lastEdit != $1.lastEdit ? $0.lastEdit > $1.lastEdit : $0.id > $1.id }
            return rs.isEmpty ? nil : (d, rs)
        }
    }
}

struct TaughtPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "hand.thumbsup", title: "Learning & You",
                    subtitle: "What Counterphase learnt from your feedback, plus your profile, favourite people and writers.", tint: tint).settingAnchor("pane.taught")
        if let center = model.services.taught {
            TaughtList(center: center, noticing: model.services.noticed, learning: model.services.learning, tint: tint,
                       openWriting: { model.pane = .you })
        } else {
            GuidedNote("Rules show here once Counterphase is running.")
        }
        GuidedHeading("You", tint: SettingsPane.you.tint(p)).padding(.top, 6).settingAnchor("section.you")
        YouPane(model: model, tint: SettingsPane.you.tint(p), embedded: true)
    }
}

struct TaughtList: View {
    @Environment(\.apPalette) private var p
    var center: FeedbackCenter
    var noticing: TaughtNoticing?
    /// The Learning card's Feeds, Writing and Agents counts; the rules come from `center`. Nil: rules only.
    var learning: (@MainActor () async -> LearningCounts)? = nil
    var tint: Color
    /// Writing has no group here: its row opens Settings → You, where the style card is.
    var openWriting: @MainActor () -> Void = {}
    @State private var filter = TaughtFilter()
    @State private var learnt = LearningCounts()
    @State private var editing: String?
    @State private var draftEffect: RuleEffect = .more
    @State private var draftTargets: [RuleTarget] = []
    @State private var draftDestination: RuleDestination = .mail
    /// Mail, Show: where it shows (Matters now, Worth reading, Reading list).
    @State private var draftPlace: MailPlace?
    /// A weekday rule on a repeating event: the days it stays on the Brief.
    @State private var draftDays: [Int] = []
    /// The last change here, for its Undo.
    @State private var undoBatch: String?
    @State private var undoLine = ""
    @State private var highlight: String?
    @State private var noticed: [NoticedSignal] = []
    @State private var confirmReset = false
    /// Ask's row on the Learning card: its requests by kind and the facts remembered.
    @State private var askLearnt = AskLearning()
    /// The remembered sentence being edited, and its text.
    @State private var editingFact: String?
    @State private var factText = ""
    @State private var confirmAskReset = false

    private var now: Timestamp { Timestamp(center.now().timeIntervalSince1970) }

    var body: some View {
        let _ = center.version
        let groups = filter.grouped(center.rules, now: now)
        let overlaps = RuleOverlap.find(center.rules, now: now)
        ScrollViewReader { proxy in
        VStack(alignment: .leading, spacing: 14) {
            LearningCard(counts: counts) { open($0, proxy) }
            filters
            if let undoBatch {
                HStack(spacing: 8) {
                    Text(undoLine).font(.system(size: 12.5)).foregroundStyle(p.dim)
                    Button("Undo") { center.undo(batch: undoBatch); self.undoBatch = nil }
                        .buttonStyle(.plain).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(tint)
                        .apHelp("Take back the last change")
                }
            }
            if groups.isEmpty {
                GuidedNote(filter.isActive ? "Nothing matches." : "Nothing learnt yet. Use Show or Hold back on any mail, or More or Less in Feeds, to start.")
            }
            VStack(alignment: .leading, spacing: 14) {
                ForEach(groups, id: \.0) { d, rules in
                    GuidedCard {
                        GuidedHeading(d.title, tint: tint)
                        ForEach(rules) { r in
                            row(r, overlaps: overlaps[r.id] ?? []).id(r.id)
                        }
                    }
                    .id(Self.groupID(d))
                }
            }
            .onAppear { jump(proxy) }
            .onChange(of: center.version) { _, _ in jump(proxy) }
            if !center.notes.isEmpty, !filter.isActive { notesCard }
            if !filter.isActive, !center.remembered.isEmpty || askLearnt.asked > 0 { rememberedCard.id(Self.askID) }
            if let noticing { noticedCard(noticing).id(Self.noticedID) }
        }
        }
        .onAppear { noticed = noticing?.load() ?? [] }
        .task(id: center.version) {
            askLearnt = center.askLearning()
            if let learning { learnt = await learning() }
        }
    }

    static let askID = "learning:ask"
    static let noticedID = "learning:noticed"
    static func groupID(_ d: RuleDestination) -> String { "learning:group:" + d.rawValue }

    /// The card's counts: the loaded Feeds, Writing and Agents parts, with the rules as the center holds them now.
    private var counts: LearningCounts {
        var c = learnt
        c.setRules(center.rules, fired: center.fired, now: now)
        c.ask = askLearnt
        c.ask.remembered = center.remembered.count
        c.ask.preferences = center.remembered.filter { AskMemory.preferenceName($0) != nil }.count
        return c
    }

    /// A row on the Learning card: its group lower on the page (all filters cleared), Noticed for Feeds or Agents with
    /// no rules, Settings → You for Writing.
    private func open(_ area: LearningArea, _ proxy: ScrollViewProxy) {
        if area == .ask {
            filter = TaughtFilter()
            withAnimation(.easeInOut(duration: 0.25)) { proxy.scrollTo(Self.askID, anchor: .top) }
            return
        }
        guard let d = area.destination else { openWriting(); return }
        filter = TaughtFilter()
        let hasGroup = filter.grouped(center.rules, now: now).contains { $0.0 == d }
        let target = hasGroup ? Self.groupID(d) : (noticing != nil && (d == .feeds || d == .agents)) ? Self.noticedID : nil
        guard let target else { return }
        withAnimation(.easeInOut(duration: 0.25)) { proxy.scrollTo(target, anchor: .top) }
    }

    /// Words that did not become a rule (no model, a failure, or the bar closed while reading), kept so nothing you
    /// wrote is lost. Nothing reads them into a prompt; Delete removes one, with Undo.
    private var notesCard: some View {
        GuidedCard {
            GuidedHeading("Notes I couldn't use yet", tint: tint)
            ForEach(center.notes) { n in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: "text.quote").font(.system(size: 12)).foregroundStyle(p.faint).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("“" + n.says + "”").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(FeedbackNote.line(n)).font(.system(size: 12)).foregroundStyle(p.faint)
                    }
                    Spacer(minLength: 6)
                    QuietButton(title: "Delete") { remember(center.deleteNote(n.id), "Deleted the note.") }
                        .apHelp("Remove this note. Undo brings it back.")
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .combine)
            }
        }
        .apHelp("Your words Counterphase could not turn into a rule. They are kept here, never sent anywhere.")
    }

    /// What Ask remembers (AskMemory): what you told it and the addresses you picked, each to edit or forget, with
    /// Undo; Reset forgets the request counts and the picked addresses.
    private var rememberedCard: some View {
        GuidedCard {
            HStack {
                GuidedHeading("Remembered from Ask", tint: tint).settingAnchor("taught.remembered")
                Spacer()
                QuietButton(title: confirmAskReset ? "Reset? Yes" : "Reset", color: confirmAskReset ? p.overdue : nil) {
                    if confirmAskReset {
                        let batch = center.resetAskLearning()
                        askLearnt = center.askLearning()
                        confirmAskReset = false
                        if let batch { remember(batch, "Reset what Ask learnt from your picks.") }
                    } else { confirmAskReset = true }
                }
                .apHelp("Forget the counts of what you asked and the addresses learnt from your picks. What you told Ask stays until you forget it.")
            }
            GuidedNote("Ask reads these when a question or an email is about that person. Type “remember that…” in Ask, or use Remember… on an answer.")
            if center.remembered.isEmpty { GuidedNote("Nothing remembered yet.") }
            ForEach(center.remembered) { r in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: AskMemory.preferenceName(r) == nil ? "text.bubble" : "hand.point.up.left")
                        .font(.system(size: 12)).foregroundStyle(p.faint).accessibilityHidden(true)
                    if editingFact == r.id {
                        TextField("What should Counterphase remember?", text: $factText)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { saveFact(r.id) }
                            .onKeyPress(.escape) { editingFact = nil; return .handled }
                            .accessibilityLabel(Text("Edit what Ask remembers"))
                        QuietButton(title: "Save", color: tint) { saveFact(r.id) }.apHelp("Keep the new words (↩)")
                        QuietButton(title: "Cancel") { editingFact = nil }.apHelp("Leave it as it was (Esc)")
                    } else {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(r.says).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(AskMemory.line(r)).font(.system(size: 12)).foregroundStyle(p.faint)
                        }
                        Spacer(minLength: 6)
                        QuietButton(title: "Edit", color: tint) { factText = r.says; editingFact = r.id }
                            .apHelp("Change the words. Ask reads them as they are now.")
                        QuietButton(title: "Forget") { remember(center.forgetRemembered(r.id), "Forgot it.") }
                            .apHelp("Ask stops using this. Undo brings it back.")
                    }
                }
                .padding(.vertical, 4)
                .accessibilityElement(children: .contain)
            }
        }
        .apHelp("What you told Ask to remember, and addresses you picked. Kept on this Mac; only the few that bear on a question go to your assistant model with it.")
    }

    private func saveFact(_ id: String) {
        remember(center.editRemembered(id, says: factText), "Changed what Ask remembers.")
        editingFact = nil
    }

    private func jump(_ proxy: ScrollViewProxy) {
        guard let id = TaughtLink.rule else { return }
        TaughtLink.rule = nil
        filter = TaughtFilter()
        highlight = id
        proxy.scrollTo(id, anchor: .center)
    }

    // MARK: Filters

    private var filters: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("Search rules", text: $filter.search)
                .textFieldStyle(.roundedBorder)
                .apHelp("Search by name, topic, area or your own words")
                .accessibilityLabel(Text("Search rules"))
            HStack(spacing: 8) {
                picker("Where", value: $filter.destination, options: RuleDestination.allCases, title: \.title,
                       help: "Only rules for one area")
                    .onChange(of: filter.destination) { _, d in
                        if let e = filter.effect, !TaughtEffect.options(for: d).contains(e) { filter.effect = nil }
                    }
                picker("About", value: $filter.target, options: RuleTarget.Kind.allCases, title: { $0.noun(in: filter.destination ?? .feeds) },
                       help: "Only rules about one kind of target")
                picker("Effect", value: $filter.effect, options: TaughtEffect.options(for: filter.destination), title: \.title,
                       help: Self.effectHelp(filter.destination))
                picker("Status", value: $filter.status, options: TaughtFilter.Status.allCases, title: \.title,
                       help: "Active, paused or expired")
                Spacer(minLength: 0)
                if filter.isActive {
                    QuietButton(title: "Clear", color: tint) { filter = TaughtFilter() }
                        .apHelp("Show every rule")
                }
            }
        }
    }

    /// The Effect filter's hover: Mail's words for Mail, ranking words elsewhere.
    static func effectHelp(_ d: RuleDestination?) -> String {
        switch d {
        case .mail?: "Only Show, Hold back or Reading list"
        case nil: "Only Show, Hold back or Reading list in Mail; More, Less or Never in Feeds, the Brief and Agents"
        default: "Only More, Less or Never"
        }
    }

    private func picker<T: Hashable>(_ label: String, value: Binding<T?>, options: [T], title: @escaping (T) -> String,
                                     help: String) -> some View {
        Menu {
            Button("Any") { value.wrappedValue = nil }
            ForEach(options, id: \.self) { o in Button(title(o)) { value.wrappedValue = o } }
        } label: {
            Text(label + ": " + (value.wrappedValue.map(title) ?? "Any")).font(.system(size: 12.5))
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .apHelp(help)
        .accessibilityLabel(Text(label))
        .accessibilityValue(Text(value.wrappedValue.map(title) ?? "Any"))
    }

    // MARK: A rule

    @ViewBuilder private func row(_ r: KnowledgeRecord, overlaps: [RuleOverlap]) -> some View {
        let status = TaughtFilter.status(r, now: now)
        let lit = highlight == r.id
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: r.destination == .mail ? MailTeach.symbol(r) : r.effect.symbol).font(.system(size: 12)).foregroundStyle(status == .active ? tint : p.faint)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    // A plain sentence written by code from the saved rule (7 December 2026); the short form on hover.
                    Text(LearnedCopy.sentence(r)).font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(status == .active ? p.ink : p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                        .apHelp(RuleCopy.row(r))
                    Text(LearnedCopy.source(r, fired: center.fired[r.id] ?? 0, now: now))
                        .font(.system(size: 12)).foregroundStyle(p.faint)
                    if let note = r.rule?.note, !note.isEmpty {
                        Text("“" + note + "”").font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
                    }
                    ForEach(overlaps, id: \.other.id) { o in
                        Text("Overlaps " + RuleCopy.short(o.other) + " · " + (o.winner == r.id ? "this one wins" : "that one wins"))
                            .font(.system(size: 11.5)).foregroundStyle(p.dim)
                            .apHelp("Both can match one item. The narrower rule wins, then the latest edit.")
                    }
                }
                Spacer(minLength: 6)
                if editing != r.id {
                    if r.cue == nil {
                        QuietButton(title: "Edit", color: tint) { startEdit(r) }
                            .apHelp("Change the effect, the area or the targets")
                            .accessibilityLabel(Text("Edit " + RuleCopy.spoken(r.effect, r.targets, in: r.destination, place: r.rule?.place)))
                    }
                    QuietButton(title: status == .paused ? "Resume" : "Pause") {
                        let batch = center.setPaused(r.id, status != .paused)
                        remember(batch, status == .paused ? "Resumed." : "Paused.")
                    }
                    .apHelp(status == .paused ? "Apply it again" : "Stop it applying for now; it stays here")
                    QuietButton(title: "Delete") {
                        remember(center.delete(r.id), "Deleted " + RuleCopy.short(r) + ".")
                    }
                    .apHelp("Remove the rule. Undo brings it back.")
                }
            }
            if editing == r.id { editor(r) }
        }
        .padding(.vertical, 4).padding(.horizontal, lit ? 6 : 0)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(lit ? tint.opacity(0.10) : .clear))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(LearnedCopy.sentence(r) + " " + status.title))
    }

    private func startEdit(_ r: KnowledgeRecord) {
        editing = r.id
        draftEffect = r.effect
        draftTargets = r.targets
        draftDestination = r.destination
        draftPlace = r.rule?.place
        draftDays = r.keptDays ?? []
    }

    /// The chips the bar showed when the rule was made (or its own targets for an older rule).
    private func choices(_ r: KnowledgeRecord) -> [RuleTarget] {
        var out = r.rule?.choices ?? []
        for t in r.targets where !out.contains(t) { out.append(t) }
        return out
    }

    @ViewBuilder private func editor(_ r: KnowledgeRecord) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                if draftDestination == .mail {
                    mailEffects
                } else {
                    ForEach(RuleEffect.allCases, id: \.self) { e in
                        chip(e.title, symbol: e.symbol, on: draftEffect == e, help: e.meaning(in: draftDestination)) { draftEffect = e }
                    }
                }
                Menu {
                    ForEach(RuleDestination.allCases, id: \.self) { d in Button(d.title) { draftDestination = d } }
                } label: { Text("In " + draftDestination.title).font(.system(size: 12.5)) }
                    .menuStyle(.borderlessButton).fixedSize()
                    .apHelp("Where the rule applies")
                    .accessibilityLabel(Text("Where it applies"))
                    .accessibilityValue(Text(draftDestination.title))
            }
            ChipFlow(spacing: 5) {
                ForEach(choices(r)) { t in
                    chip(t.display(in: draftDestination), symbol: t.kind.symbol, on: draftTargets.contains(t),
                         help: t.kind.help) { toggle(t) }
                        .accessibilityLabel(Text(t.kind.noun(in: draftDestination) + ": " + t.display(in: draftDestination)))
                }
            }
            let series = r.rule?.seriesDays ?? []
            let weekdays = r.keptDays != nil && series.count >= 2 && draftTargets.contains(where: \.isSeries)
            if weekdays {
                // The days it stays on the Brief; the others are hidden there and "Not going" on Agenda.
                HStack(spacing: 5) {
                    Text("On the Brief on").font(.system(size: 12)).foregroundStyle(p.dim)
                    ForEach(series, id: \.self) { d in
                        chip(EventWeekdays.short(d), symbol: "calendar", on: draftDays.contains(d),
                             help: draftDays.contains(d) ? "Shows on " + EventWeekdays.name(d) + "s" : "Hidden on " + EventWeekdays.name(d) + "s") {
                            draftDays = EventWeekdays.sorted(Set(draftDays).symmetricDifference([d]))
                        }
                        .accessibilityLabel(Text(EventWeekdays.name(d)))
                    }
                }
            }
            let daysOK = !weekdays || EventWeekdays.validate(draftDays, repeating: series) != nil
            HStack(spacing: 8) {
                PillButton("Save", primary: tint, compact: true, help: "Apply the change now") {
                    let mail = draftDestination == .mail
                    let place = mail && draftEffect == .more ? draftPlace ?? .worthReading : nil
                    let batch = center.edit(r.id, effect: draftEffect, targets: draftTargets, destination: draftDestination, place: place,
                                            days: weekdays ? draftDays : nil)
                    editing = nil
                    remember(batch, mail ? RuleCopy.receipt(draftEffect, draftTargets, in: .mail, place: place)
                             : weekdays ? RuleCopy.daysReceipt(draftDays) + "."
                             : "Changed to " + draftEffect.title + " · " + RuleCopy.targets(draftTargets, in: draftDestination) + ".")
                }
                .fixedSize()
                .disabled(draftTargets.isEmpty || !daysOK)
                if !daysOK {
                    Text("Keep at least one day, and not all of them.").font(.system(size: 11.5)).foregroundStyle(p.faint)
                }
                PillButton("Cancel", compact: true) { editing = nil }.fixedSize()
                if draftTargets.count == 2 {
                    Text("Both must match.").font(.system(size: 11.5)).foregroundStyle(p.faint)
                }
            }
        }
        .padding(.leading, 22)
    }

    /// Mail's own words in the editor: Show (with its place), Hold back, Reading list. An old lowering rule (Less on a
    /// sender) shows none selected and keeps its meaning until one is chosen.
    @ViewBuilder private var mailEffects: some View {
        let reading = draftEffect == .more && draftPlace == .readingList
        let show = draftEffect == .more && !reading
        chip(MailVerb.show.title, symbol: MailVerb.show.symbol, on: show, help: "Never held back") {
            draftEffect = .more
            if draftPlace == nil || draftPlace == .readingList { draftPlace = .worthReading }
        }
        if show {
            Menu {
                ForEach([MailPlace.mattersNow, .worthReading], id: \.self) { pl in
                    Button(pl.title) { draftPlace = pl }.help(pl.help)
                }
            } label: { Text("in " + (draftPlace ?? .worthReading).title).font(.system(size: 12.5)) }
                .menuStyle(.borderlessButton).fixedSize()
                .apHelp("Where it shows. Click to change.")
                .accessibilityLabel(Text("Where it shows"))
                .accessibilityValue(Text((draftPlace ?? .worthReading).title))
        }
        chip(MailVerb.holdBack.title, symbol: MailVerb.holdBack.symbol, on: draftEffect == .never || (draftEffect == .less && draftTargets.contains { $0.kind == .item }),
             help: "Always held back") {
            draftEffect = .never
        }
        chip(MailPlace.readingList.title, symbol: MailPlace.readingList.symbol, on: reading, help: MailPlace.readingList.help) {
            draftEffect = .more
            draftPlace = .readingList
        }
    }

    /// The bar's rule: the item alone, or up to two others that must both match.
    private func toggle(_ t: RuleTarget) {
        if t.kind == .item { draftTargets = [t]; return }
        if let i = draftTargets.firstIndex(of: t) { draftTargets.remove(at: i); return }
        draftTargets.removeAll { $0.kind == .item }
        draftTargets.append(t)
        if draftTargets.count > 2 { draftTargets.removeFirst() }
    }

    private func chip(_ title: String, symbol: String, on: Bool, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 9, weight: .semibold)).opacity(0.8)
                Text(title).font(.system(size: 12, weight: .medium)).lineLimit(1)
            }
            .foregroundStyle(on ? p.ink : p.text)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(on ? tint.opacity(0.18) : p.card2))
            .overlay(Capsule().strokeBorder(on ? tint.opacity(0.55) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp(help)
        .accessibilityValue(Text(on ? "Selected" : ""))
    }

    private func remember(_ batch: String?, _ line: String) {
        guard let batch else { return }
        undoBatch = batch
        undoLine = line
    }

    // MARK: Noticed

    @ViewBuilder private func noticedCard(_ n: TaughtNoticing) -> some View {
        GuidedCard {
            HStack {
                GuidedHeading("Noticed", tint: tint).settingAnchor("taught.noticed")
                Spacer()
                if !noticed.isEmpty {
                    QuietButton(title: confirmReset ? "Reset all? Yes" : "Reset all", color: confirmReset ? p.overdue : nil) {
                        if confirmReset { n.resetAll(); noticed = n.load(); confirmReset = false } else { confirmReset = true }
                    }
                    .apHelp("Forget everything learnt from what you opened, saved and skipped. Your rules stay.")
                }
            }
            GuidedNote("Learnt from what you open, save and skip, not from what you said. Keep one to make it a rule.")
            if noticed.isEmpty { GuidedNote("Nothing noticed yet.") }
            ForEach(noticed) { s in
                HStack(spacing: 10) {
                    Image(systemName: s.keepable ? s.effect.symbol : "square.stack.3d.up").font(.system(size: 12)).foregroundStyle(p.dim).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(s.line).font(.system(size: 13.5)).foregroundStyle(p.ink).apHelp(s.help ?? "")
                        Text(s.destination.title + " · " + s.target.kind.noun(in: s.destination)).font(.system(size: 12)).foregroundStyle(p.faint)
                    }
                    Spacer()
                    if s.keepable {
                        QuietButton(title: "Keep", color: tint) {
                            remember(center.keep(s), "Kept " + s.effect.title + " · " + s.target.label + ".")
                            n.forget(s)
                            noticed = n.load()
                        }
                        .apHelp("Make it a rule: " + RuleCopy.spoken(s.effect, [s.target], in: s.destination))
                    }
                    QuietButton(title: "Forget") { n.forget(s); noticed = n.load() }
                        .apHelp("Stop counting this")
                }
                .accessibilityElement(children: .contain)
            }
        }
    }
}

extension FeedbackCenter {
    /// Noticed → Keep: the learned signal as a rule.
    @discardableResult
    public func keep(_ s: NoticedSignal) -> String? {
        let body = RuleBody.taught(s.effect, destination: s.destination, targets: [s.target], now: stampNow, legacy: "noticed")
        let r = KnowledgeRecord.taught(body, origin: .behaviour, now: stampNow)
        return save([r], destination: s.destination)
    }
}
