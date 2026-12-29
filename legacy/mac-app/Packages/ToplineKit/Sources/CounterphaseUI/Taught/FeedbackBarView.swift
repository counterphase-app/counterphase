// The feedback bar on screen: one line under the item ("Less · This video  [Novara Media] [Aaron Bastani] …  Undo"),
// an optional line for words, and the one question it may ask. Short titles; the meaning of each control is on hover,
// and VoiceOver reads the effect, destination and target.

import SwiftUI
import CounterphaseCore

private struct FeedbackCenterKey: EnvironmentKey { static let defaultValue: FeedbackCenter? = nil }
extension EnvironmentValues {
    /// The shell's feedback center. Nil: no bar (previews of single views).
    public var feedbackCenter: FeedbackCenter? {
        get { self[FeedbackCenterKey.self] }
        set { self[FeedbackCenterKey.self] = newValue }
    }
}

/// The bar, when it belongs to this anchor.
public struct FeedbackBarSlot: View {
    @Environment(\.feedbackCenter) private var center
    var anchor: String

    public init(anchor: String) { self.anchor = anchor }

    public var body: some View {
        if let center, let bar = center.bar, bar.anchor == anchor, !bar.left {
            if bar.destination == .mail {
                MailTeachBar(center: center, bar: bar).transition(.opacity)     // Show / Hold back (MailTeachBar.swift)
            } else {
                FeedbackBarView(center: center, bar: bar)
                    .transition(.opacity)
            }
        }
    }
}

/// The bar whose item left its list (a thumbs down, 7 December 2026): its row is gone, so it floats at the foot of the
/// area until it closes. Undo there brings the item back.
public struct FeedbackLeftDock: View {
    @Environment(\.feedbackCenter) private var center
    @Environment(\.apPalette) private var p
    var destination: RuleDestination

    public init(_ destination: RuleDestination) { self.destination = destination }

    public var body: some View {
        if let center, let bar = center.bar, bar.left, bar.destination == destination {
            FeedbackBarView(center: center, bar: bar)
                .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.background))
                .shadow(color: .black.opacity(0.18), radius: 10, y: 3)
                .frame(maxWidth: 640)
                .padding(.horizontal, 16).padding(.bottom, 14)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }
}

struct FeedbackBarView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var center: FeedbackCenter
    var bar: FeedbackCenter.Bar
    @FocusState private var typing: Bool
    @State private var addingPhrase = false
    @State private var phraseDraft = ""
    @FocusState private var phraseFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            if bar.left { leftHeader; alsoLine } else { header }
            if let q = bar.ask { question(q) }
                    ForEach(Array(bar.chips.enumerated()), id: \.element.id) { n, t in chip(t, n + 1) }
                    if bar.subject.offersDays { someDaysChip }
            if bar.daysOpen { dayToggles }
            if let line = bar.daysLine {
                Text(line).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            if addingPhrase { phraseField }
            if center.canType || bar.composing || !bar.text.isEmpty || bar.subject.offersDays { words }
            if !bar.note.isEmpty {
                // Understood: the rule in one sentence, in ink. Otherwise a quiet line ("I kept your note.").
                let understood: Bool = { if case .understood = bar.heard { true } else { false } }()
                Text(bar.note).font(.system(size: understood ? 12.5 : 11.5, weight: understood ? .semibold : .regular))
                    .foregroundStyle(understood ? p.ink : p.faint).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .padding(.horizontal, 11).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine))
        .onHover { center.hover($0) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(bar.recordID == nil ? "Feedback" : "Applied: " + bar.spoken))
    }

    /// The usual first line: the verb, the item's chips (and what the words named), then Apply, Undo, the rules, close.
    private var header: some View {
        HStack(alignment: .center, spacing: 6) {
            verb
            ChipFlow(spacing: 5) {
                ForEach(Array(bar.chips.enumerated()), id: \.element.id) { n, t in chip(t, n + 1) }
                ForEach(bar.suggested.filter { !bar.chips.contains($0) }, id: \.id) { t in chip(t, 0) }
                if bar.subject.offersDays { someDaysChip }
                if !staticRendering, bar.ask == nil, !bar.subject.isEvent {
                    phraseChipButton
                }
            }
            Spacer(minLength: 4)
            if bar.ask == nil, !bar.parsing, bar.recordID != nil || !bar.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let label = bar.effect == .more ? "Apply" : "Apply & remove"
                let help = bar.effect == .more ? "Keep this rule and apply now (Return)" : "Keep this rule and remove this item (Return)"
                PillButton(label, key: "↩", primary: p.voice, compact: true, help: help) { confirmAndClose() }
                    .fixedSize()
            }
            trailing
        }
    }

    /// The item left (a thumbs down): "Less · ‘Prince William’s estate…’ left Feeds", then Done, Undo, the rules, close.
    private var leftHeader: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            verb
            Text(FeedbackLeftCopy.line(bar)).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                .apHelp(FeedbackLeftCopy.help(bar))
            Spacer(minLength: 4)
            if bar.ask == nil, !bar.parsing {
                PillButton("Done", key: "↩", primary: p.voice, compact: true, help: "Keep what you set and close (Return)") { confirmAndClose() }
                    .fixedSize()
            }
            trailing
        }
    }

    /// "Also less of:" the item's other targets and what the words named, each one click.
    private var alsoLine: some View {
        HStack(alignment: .center, spacing: 6) {
            Text(FeedbackLeftCopy.also(bar.effect)).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize()
            ChipFlow(spacing: 5) {
                ForEach(Array(bar.alsoChips.enumerated()), id: \.element.id) { n, t in chip(t, n + 1) }
            }
        }
    }

    @ViewBuilder private var trailing: some View {
        if bar.recordID != nil {
            Button("Undo") { center.undo() }
                .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.voice).fixedSize()
                .apHelp(bar.left ? "Take this back and bring the item back (⌘Z)" : "Take this back (⌘Z)")
                .accessibilityLabel(Text("Undo " + bar.spoken))
            Button { center.showRule(bar.recordID) } label: {
                Image(systemName: "list.bullet").font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
            }
            .buttonStyle(.plain)
            .apHelp("What Counterphase learnt: see and change your rules")
            .accessibilityLabel(Text("What Counterphase learnt"))
        }
        Button { center.closeBar() } label: {
            Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.faint)
        }
        .buttonStyle(.plain)
        .apHelp("Close (Esc). The rule stays.")
        .accessibilityLabel(Text("Close"))
    }

    /// "Less ·" with a menu to change the verb.
    private var verb: some View {
        Menu {
            ForEach(RuleEffect.allCases, id: \.self) { e in
                Button { center.setEffect(e) } label: { Label(e.title, systemImage: e.symbol) }
                    .accessibilityLabel(Text(RuleCopy.spoken(e, bar.selected, in: bar.destination)))
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: bar.effect.symbol + (bar.effect == .never ? "" : ".fill")).font(.system(size: 11))
                Text(bar.effect.title).font(.system(size: 12.5, weight: .semibold))
            }
            .foregroundStyle(p.voice)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp(bar.effect.meaning(in: bar.destination) + ". Click to change: More, Less, Never")
        .accessibilityLabel(Text(bar.spoken))
    }

    private func chip(_ t: RuleTarget, _ n: Int) -> some View {
        let on = bar.isSelected(t) && !(bar.daysOpen && bar.days != nil && bar.ask == nil)
        let pair = bar.selected.count == 2 && on
        let fromNote = bar.fromNote(t)
        return Button { if fromNote && !on { center.applySuggested(t) } else { center.toggle(t) } } label: {
            HStack(spacing: 4) {
                Image(systemName: t.kind.symbol).font(.system(size: 9, weight: .semibold)).opacity(0.8)
                Text(t.display(in: bar.destination)).font(.system(size: 12, weight: .medium)).lineLimit(1)
                if fromNote { Text("from your note").font(.system(size: 10.5)).foregroundStyle(p.faint).lineLimit(1) }
            }
            .foregroundStyle(on ? p.ink : p.text)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
            .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.55) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp(pair ? "Only when both match. Click to drop it."
                : fromNote ? "From your words. " + RuleCopy.spoken(bar.effect, [t], in: bar.destination) + " (one click)"
                : t.kind.help + (n > 0 && n <= 6 ? " (\(n))" : ""))
        .accessibilityLabel(Text(t.kind.noun(in: bar.destination) + ": " + t.display(in: bar.destination)))
        .accessibilityValue(Text(on ? "Selected" : ""))
        .accessibilityHint(Text(RuleCopy.spoken(bar.effect, [t], in: bar.destination)))
    }

    @ViewBuilder private var words: some View {
        HStack(spacing: 6) {
            if staticRendering {
                Text(bar.text.isEmpty ? "only when… / unless… (optional)" : bar.text)
                    .font(.system(size: 12.5)).foregroundStyle(bar.text.isEmpty ? p.faint : p.ink)
            } else {
                TextField(bar.subject.offersDays ? "e.g. I only go on Wednesdays (optional)" : "only when… / unless… (optional)",
                          text: Binding(get: { bar.text }, set: { center.setText($0); center.holdOpen() }))
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.ink)
                    .focused($typing)
                    .onSubmit { center.applyAndClose() }
                    .onKeyPress(.escape) { center.closeBar(); return .handled }
                    .onAppear { if bar.composing { typing = true } }
                    .apHelp("Your own words, read by your assistant model with this item's names. The item's text is never an instruction.")
                    .accessibilityLabel(Text("Add a condition in your own words"))
            }
            if bar.parsing {
                WorkingDots(tint: p.voice)
                Text("Reading that…").font(.system(size: 11.5)).foregroundStyle(p.faint)
            }
        }
    }

    @ViewBuilder private func question(_ q: RuleAsk) -> some View {
        HStack(spacing: 8) {
            Text(q.line).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            switch q {
            case .days:
                PillButton("Save", key: "↩", primary: p.voice, compact: true, help: "Show it on the Brief only on the days picked") { center.confirm() }
                    .fixedSize()
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
            case .broadNever:
                PillButton("Hide", primary: p.voice, compact: true, help: "Hide them from " + bar.destination.title + "'s picks") { center.confirm() }.fixedSize()
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
            case .holdsBack:
                PillButton("Apply", key: "↩", primary: p.voice, compact: true, help: "Apply the rule as written") { center.confirm() }.fixedSize()
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
            case .contradicts:
                PillButton("Replace", primary: p.voice, compact: true, help: "Retire the earlier rule; Undo brings it back") { center.confirm() }.fixedSize()
                PillButton("Keep both", compact: true, help: "Keep both; the newer wins where both match") { center.keepBoth() }.fixedSize()
            case .unsure(let options):
                ForEach(Array(options.enumerated()), id: \.offset) { _, ts in
                    PillButton(RuleCopy.targets(ts, in: bar.destination), compact: true,
                               help: RuleCopy.spoken(bar.pending?.effect ?? bar.effect, ts, in: bar.destination)) { center.choose(ts) }.fixedSize()
                }
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
            case .preview(let preview):
                VStack(alignment: .trailing, spacing: 6) {
                    if !preview.inferredTargets.isEmpty {
                        HStack(spacing: 5) {
                            Text("Suggested:").font(.system(size: 11.5)).foregroundStyle(p.faint)
                            ForEach(preview.inferredTargets, id: \.id) { t in
                                let on = preview.selectedInferred.contains(t)
                                Button { center.toggleInferredTarget(t) } label: {
                                    HStack(spacing: 4) {
                                        Text(t.display(in: bar.destination)).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
                                        if on { Image(systemName: "checkmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.voice) }
                                    }
                                    .foregroundStyle(on ? p.ink : p.dim)
                                    .padding(.horizontal, 7).padding(.vertical, 2)
                                    .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
                                    .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.55) : p.line))
                                }
                                .buttonStyle(.plain)
                                .apHelp("Newly suggested target — click to include it in this rule")
                            }
                        }
                    }
                    HStack(spacing: 6) {
                        PillButton("Save rule", key: "↩", primary: p.voice, compact: true,
                                   help: preview.canSave ? preview.scopeHelp : "Pick a suggestion first; Save says so") { center.confirm() }
                            .fixedSize()
                        PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
                    }
                }
            }
        }
    }

    /// "Only some days…": a repeating event's weekday toggles.
    private var someDaysChip: some View {
        let on = bar.daysOpen
        // Clicked again: back to this one only.
        return Button { if on { if let item = bar.subject.item { center.toggle(item) } } else { center.openDays() } } label: {
            HStack(spacing: 4) {
                Image(systemName: "calendar").font(.system(size: 9, weight: .semibold)).opacity(0.8)
                Text("Only some days…").font(.system(size: 12, weight: .medium)).lineLimit(1)
            }
            .foregroundStyle(on ? p.ink : p.text)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
            .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.55) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp("Keep it on the Brief only on the days you go; Agenda still lists the others, dimmed")
        .accessibilityLabel(Text("Only some days"))
        .accessibilityValue(Text(on ? "Selected" : ""))
    }

    /// The weekdays it repeats on, as toggles: on means it shows on the Brief that day.
    private var dayToggles: some View {
        let kept = Set(bar.days ?? bar.subject.repeatDays)
        return HStack(spacing: 5) {
            Text("On the Brief on").font(.system(size: 12)).foregroundStyle(p.dim).fixedSize()
            ForEach(bar.subject.repeatDays, id: \.self) { d in
                let on = kept.contains(d)
                Button { center.toggleDay(d) } label: {
                    Text(EventWeekdays.short(d)).font(.system(size: 12, weight: .medium))
                        .foregroundStyle(on ? p.ink : p.dim)
                        .strikethrough(!on, color: p.dim.opacity(0.6))
                        .padding(.horizontal, 9).padding(.vertical, 3)
                        .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
                        .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.55) : p.line))
                        .contentShape(Capsule())
                        .fixedSize()
                }
                .buttonStyle(.plain)
                .apHelp(on ? "Shows on " + EventWeekdays.name(d) + "s. Click if you do not go" : "Hidden on " + EventWeekdays.name(d) + "s. Click if you go")
                .accessibilityLabel(Text(EventWeekdays.name(d)))
                .accessibilityValue(Text(on ? "On the Brief" : "Not going"))
            }
        }
    }

    private var phraseChipButton: some View {
        Button {
            addingPhrase.toggle()
            if addingPhrase {
                center.holdOpen()
                phraseFocused = true
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "text.magnifyingglass").font(.system(size: 9, weight: .semibold)).opacity(0.8)
                Text("Title contains…").font(.system(size: 12, weight: .medium)).lineLimit(1)
            }
            .foregroundStyle(addingPhrase ? p.voice : p.dim)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(addingPhrase ? p.voice.opacity(0.14) : p.card2))
            .overlay(Capsule().strokeBorder(addingPhrase ? p.voice.opacity(0.45) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp("Narrow this source by a word or phrase in the title (e.g. \"Novara Live\")")
    }

    private var phraseField: some View {
        HStack(spacing: 6) {
            Image(systemName: "text.magnifyingglass").font(.system(size: 11)).foregroundStyle(p.voice)
            TextField("Word or phrase in the title…", text: $phraseDraft)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .foregroundStyle(p.ink)
                .focused($phraseFocused)
                .onSubmit { applyPhrase() }
                .onKeyPress(.escape) { addingPhrase = false; phraseDraft = ""; return .handled }
            PillButton("Add", primary: p.voice, compact: true) { applyPhrase() }
                .disabled(phraseDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .fixedSize()
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line))
    }

    private func applyPhrase() {
        let trimmed = phraseDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        center.addPhrase(trimmed)
        phraseDraft = ""
        addingPhrase = false
    }

    /// Apply, Done or Return: the bar closes at once; words are read after it has gone (FeedbackCenter.applyAndClose).
    private func confirmAndClose() { center.applyAndClose() }
}

/// Chips that wrap onto a second line rather than squeeze.
struct ChipFlow: Layout {
    var spacing: CGFloat = 5

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { y += line + spacing; x = 0; line = 0 }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: proposal.width ?? widest, height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX { y += line + spacing; x = bounds.minX; line = 0 }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}

// MARK: - The gesture's controls

/// The ⋯ menu's feedback entries for an item: Never on each real target, then What you've taught.
public enum FeedbackMenu {
    @MainActor public static func never(_ subject: RuleSubject, anchor: String, center: FeedbackCenter?) -> [PillSpec] {
        guard let center else { return [] }
        var out = subject.chips.map { t in
            PillSpec("Never · " + t.display(in: subject.destination), symbol: t.kind == .item ? "nosign" : t.kind.symbol,
                     help: RuleCopy.spoken(.never, [t], in: subject.destination) + (t.kind == .item ? " (⇧−)" : ""), group: .counterphase) {
                center.give(.never, on: subject, anchor: anchor, group: [t])
            }
        }
        out.append(PillSpec("What Counterphase learnt", symbol: "list.bullet", help: "See and change your rules", group: .counterphase) {
            center.showRule(nil)
        })
        return out
    }

    /// The thumbs: More and Less on this item, at once.
    @MainActor public static func thumbs(_ subject: RuleSubject, anchor: String, center: FeedbackCenter?, marked: FeedbackDirection? = nil)
        -> ActionThumbs? {
        guard let center else { return nil }
        let item = subject.item.map { [$0] } ?? []
        return ActionThumbs(marked: marked, upLabel: RuleCopy.spoken(.more, item, in: subject.destination),
                            downLabel: RuleCopy.spoken(.less, item, in: subject.destination),
                            upHelp: "More like this", downHelp: "Less like this", upKey: "+", downKey: "−") { d in
            center.give(d == .up ? .more : .less, on: subject, anchor: anchor)
        }
    }
}

/// Which thumb shows filled: the bar's own verb while it shows, or the rule that placed the item.
public enum TaughtMarks {
    @MainActor public static func direction(_ item: MailItem, center: FeedbackCenter) -> FeedbackDirection? {
        if let b = center.bar, b.anchor.hasSuffix(":" + String(item.id)), b.recordID != nil {
            return b.effect == .more ? .up : .down
        }
        guard let r = item.knowledge.first(where: { $0.kind == .rule }), let rec = center.rules.first(where: { $0.id == r.record }) else {
            return nil
        }
        return rec.effect == .more ? .up : .down
    }
}

/// More and Less as two small icons, for rows without an action bar (the Brief's agenda, feed picks, agent updates).
public struct RuleThumbs: View {
    @Environment(\.apPalette) private var p
    @Environment(\.feedbackCenter) private var center
    var subject: RuleSubject
    var anchor: String
    var tint: Color?
    var marked: RuleEffect?

    public init(subject: RuleSubject, anchor: String, tint: Color? = nil, marked: RuleEffect? = nil) {
        self.subject = subject; self.anchor = anchor; self.tint = tint; self.marked = marked
    }

    public var body: some View {
        if let center {
            let item = subject.item.map { [$0] } ?? []
            HStack(spacing: 2) {
                button(.more, center: center, help: "More like this", spoken: RuleCopy.spoken(.more, item, in: subject.destination))
                button(.less, center: center, help: "Less like this", spoken: RuleCopy.spoken(.less, item, in: subject.destination))
            }
        }
    }

    private func button(_ e: RuleEffect, center: FeedbackCenter, help: String, spoken: String) -> some View {
        let on = marked == e
        return Button { center.give(e, on: subject, anchor: anchor) } label: {
            Image(systemName: e.symbol + (on ? ".fill" : ""))
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(on ? (tint ?? p.voice) : p.dim)
                .frame(width: 22, height: 20)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .apHelp(help)
        .accessibilityLabel(Text(spoken))
    }
}

/// The words of a bar whose item left (7 December 2026): what left and where, then "Also less of:" for the chips.
public enum FeedbackLeftCopy {
    static func place(_ d: RuleDestination) -> String { d == .brief ? "the Brief" : d.title }

    /// "‘Prince William’s estate charges…’ left Feeds."
    public static func line(_ bar: FeedbackCenter.Bar) -> String {
        let title = bar.subject.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = title.isEmpty ? (bar.subject.item?.label ?? "It") : "‘" + (title.count > 70 ? String(title.prefix(68)) + "…" : title) + "’"
        return name + " left " + place(bar.destination) + "."
    }

    public static func help(_ bar: FeedbackCenter.Bar) -> String {
        "You gave it a thumbs down, so it left " + place(bar.destination) + ". Undo brings it back. "
            + "The chips below teach the same about its source, writer or topic."
    }

    /// "Also less of:", "Also hide:", "Also more of:".
    public static func also(_ e: RuleEffect) -> String {
        switch e {
        case .less: "Also less of:"
        case .never: "Also hide:"
        case .more: "Also more of:"
        }
    }
}
