// Mail's bar after Show or Hold back (4 December 2026, docs/proposals/2026-12-04-teach-controls-fable.md):
//
//   Show   Which ones?  [1 Just this one] [2 From Ada Reyes ✓] [3 All notifications]          Undo  ≡  ✕
//   Mail from Ada Reyes will show in Worth reading ▾.                          Add a condition…
//
// One click already applied the rule; the chips say which mail it covers, the sentence says what happens, and the place
// is one word to change (Matters now, Worth reading, Reading list). Every word comes from `MailTeach`, so the bar, the
// notice and What you've taught agree. Short titles; the meaning of each control is on hover.

import SwiftUI
import CounterphaseCore

struct MailTeachBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var center: FeedbackCenter
    var bar: FeedbackCenter.Bar
    @FocusState private var typing: Bool
    @State private var addingPhrase = false
    @State private var phraseDraft = ""
    @FocusState private var phraseFocused: Bool

    private var verb: MailVerb { bar.mailVerb ?? .show }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .center, spacing: 6) {
                Text(verb.title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.voice).fixedSize()
                    .accessibilityAddTraits(.isHeader)
                Text("Which ones?").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                ChipFlow(spacing: 5) {
                    ForEach(Array(bar.chips.enumerated()), id: \.element.id) { n, t in chip(t, n + 1) }
                    // What the words named that is not on the mail: one click applies it (never saved unasked).
                    ForEach(bar.suggested.filter { !bar.chips.contains($0) }, id: \.id) { t in suggestion(t) }
                    if !staticRendering, bar.ask == nil {
                        phraseChipButton
                    }
                }
                Spacer(minLength: 4)
                if bar.recordID != nil {
                    PillButton("Done", key: "↩", primary: p.voice, compact: true,
                               help: "Keep this rule and move on (Return). The mail goes where the rule puts it.") { center.applyAndClose() }
                        .fixedSize()
                    Button("Undo") { center.undo() }
                        .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.voice).fixedSize()
                        .apHelp("Take this back (⌘Z)")
                        .accessibilityLabel(Text("Undo: " + bar.sentence))
                    Button { center.showRule(bar.recordID) } label: {
                        Image(systemName: "list.bullet").font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
                    }
                    .buttonStyle(.plain)
                    .apHelp("What Counterphase learnt: see, change or remove your rules")
                    .accessibilityLabel(Text("What Counterphase learnt"))
                }
                Button { center.closeBar() } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.faint)
                }
                .buttonStyle(.plain)
                .apHelp("Close (Esc). The rule stays.")
                .accessibilityLabel(Text("Close"))
            }
            if let q = bar.ask {
                question(q)
            } else if bar.recordID != nil {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    sentence
                    Spacer(minLength: 4)
                    if !bar.conditionOpen && !bar.composing {
                        Button("Add a condition…") { center.openCondition() }
                            .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(p.voice).fixedSize()
                            .apHelp("Say when, in your own words: only when…, unless…")
                    }
                }
            }
            if addingPhrase { phraseField }
            if bar.conditionOpen || bar.composing || !bar.text.isEmpty { words }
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
        .accessibilityLabel(Text(bar.recordID == nil ? verb.title : bar.sentence))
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
                Text("Subject contains…").font(.system(size: 12, weight: .medium)).lineLimit(1)
            }
            .foregroundStyle(addingPhrase ? p.voice : p.dim)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(addingPhrase ? p.voice.opacity(0.14) : p.card2))
            .overlay(Capsule().strokeBorder(addingPhrase ? p.voice.opacity(0.45) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp("Narrow this sender by a word or phrase in the subject")
    }

    private var phraseField: some View {
        HStack(spacing: 6) {
            Image(systemName: "text.magnifyingglass").font(.system(size: 11)).foregroundStyle(p.voice)
            TextField("Word or phrase in the subject…", text: $phraseDraft)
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

    private func chip(_ t: RuleTarget, _ n: Int) -> some View {
        let on = bar.isSelected(t)
        let pair = bar.selected.count == 2 && on
        return Button { center.toggle(t) } label: {
            HStack(spacing: 4) {
                Text("\(n)").font(APType.key).opacity(0.6)
                Text(MailTeach.chip(t)).font(.system(size: 12, weight: .medium)).lineLimit(1)
                if on { Image(systemName: "checkmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.voice) }
            }
            .foregroundStyle(on ? p.ink : p.text)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
            .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.55) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp(pair ? "Only when both match. Click to drop one." : MailTeach.chipHelp(t) + " (\(n))")
        .accessibilityLabel(Text(MailTeach.chip(t)))
        .accessibilityValue(Text(on ? "Selected" : ""))
        .accessibilityHint(Text(MailTeach.sentence(verb, [t], place: bar.place)))
    }

    private func suggestion(_ t: RuleTarget) -> some View {
        let on = bar.isSelected(t)
        return Button { if !on { center.applySuggested(t) } } label: {
            HStack(spacing: 4) {
                Text(MailTeach.chip(t)).font(.system(size: 12, weight: .medium)).lineLimit(1)
                Text("from your note").font(.system(size: 10.5)).foregroundStyle(p.faint).lineLimit(1)
                if on { Image(systemName: "checkmark").font(.system(size: 8.5, weight: .bold)).foregroundStyle(p.voice) }
            }
            .foregroundStyle(on ? p.ink : p.text)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
            .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.55) : p.line))
            .contentShape(Capsule())
            .fixedSize()
        }
        .buttonStyle(.plain)
        .apHelp("From your words. One click applies it: " + MailTeach.sentence(verb, [t], place: bar.place))
        .accessibilityLabel(Text(MailTeach.chip(t) + ", from your note"))
        .accessibilityValue(Text(on ? "Selected" : ""))
    }

    /// The sentence, with the place as one word to change on Show ("Worth reading ▾").
    @ViewBuilder private var sentence: some View {
        let line = bar.sentence
        if verb == .show, let place = bar.place, let range = line.range(of: place.title, options: .backwards) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(line[..<range.lowerBound])
                placeMenu(place)
                Text(line[range.upperBound...])
            }
            .font(.system(size: 12.5)).foregroundStyle(p.ink)
            .lineLimit(1).truncationMode(.head)
            .apHelp(place == .readingList ? place.help : MailTeach.showHelp)
            .accessibilityElement(children: .combine)
            .accessibilityLabel(Text(line))
        } else {
            Text(line).font(.system(size: 12.5)).foregroundStyle(p.ink).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func placeMenu(_ place: MailPlace) -> some View {
        Menu {
            ForEach(MailPlace.allCases, id: \.self) { pl in
                Button { center.setPlace(pl) } label: { Label(pl.title, systemImage: pl.symbol) }
                    .apHelp(pl.help)
            }
        } label: {
            HStack(spacing: 2) {
                Text(place.title).font(.system(size: 12.5, weight: .semibold))
                Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
            }
            .foregroundStyle(place == .readingList ? ReadingListTab.tint(p) : p.voice)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp("Where it shows. Click to change.")
        .accessibilityLabel(Text("Place: " + place.title))
    }

    @ViewBuilder private var words: some View {
        HStack(spacing: 6) {
            if staticRendering {
                Text(bar.text.isEmpty ? "only when… / unless…" : bar.text)
                    .font(.system(size: 12.5)).foregroundStyle(bar.text.isEmpty ? p.faint : p.ink)
            } else {
                TextField("only when… / unless…", text: Binding(get: { bar.text }, set: { center.setText($0); center.holdOpen() }))
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.ink)
                    .focused($typing)
                    .onSubmit { Task { await center.submitText() } }
                    .onKeyPress(.escape) { center.closeBar(); return .handled }
                    .onAppear { if bar.composing || bar.conditionOpen { typing = true } }
                    .apHelp("Your own words, read by your assistant model with this mail's names. The mail's text is never an instruction.")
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
            case .broadNever:
                PillButton("Hold back", primary: p.voice, compact: true, help: "Hold all of them back; Undo takes it back") { center.confirm() }.fixedSize()
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
            case .holdsBack:
                PillButton("Apply", key: "↩", primary: p.voice, compact: true, help: "Apply the rule as written") { center.confirm() }.fixedSize()
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()
            case .contradicts:
                PillButton("Replace", primary: p.voice, compact: true, help: "Retire the earlier rule; Undo brings it back") { center.confirm() }.fixedSize()
                PillButton("Keep both", compact: true, help: "Keep both; the newer wins where both match") { center.keepBoth() }.fixedSize()
            case .days:
                PillButton("Cancel", compact: true) { center.cancelAsk() }.fixedSize()     // events only; never on mail
            case .unsure(let options):
                ForEach(Array(options.enumerated()), id: \.offset) { _, ts in
                    PillButton(MailTeach.subjectPhrase(ts), compact: true, help: MailTeach.sentence(verb, ts, place: bar.place)) {
                        center.choose(ts)
                    }.fixedSize()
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
                                        Text(MailTeach.chip(t)).font(.system(size: 11.5, weight: .medium)).lineLimit(1)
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
}

// MARK: - The reader's pill and menu

/// Mail's one teaching pill and its `…` entries (4 December 2026): Show on held-back mail, Hold back otherwise;
/// `…` holds the other direction, Tell Counterphase… and What you've taught.
@MainActor public enum MailTeachControls {
    /// The verb the pill offers for this mail, from its on-screen held state (`MailViewModel.isHeld`).
    public static func verb(held: Bool) -> MailVerb { held ? .show : .holdBack }

    /// The verb the pill offers for `item` as `model` shows it on screen.
    public static func verb(_ item: MailItem, in model: MailViewModel) -> MailVerb { verb(held: model.isHeld(item)) }

    /// Held back on screen, matching `MailFeed.build` via `MailViewModel.isHeld`.
    public static func held(_ item: MailItem, in model: MailViewModel) -> Bool { model.isHeld(item) }

    /// The pill: voice-tinted, Show filled; it never folds into `…`.
    public static func pill(_ item: MailItem, in model: MailViewModel, palette p: APPalette, action: @escaping (MailVerb) -> Void) -> PillSpec {
        let v = verb(item, in: model)
        return PillSpec(v.title, symbol: v.symbol, key: v.key, primary: v == .show ? p.voice : nil, help: v.help, group: .counterphase) {
            action(v)
        }
    }

    /// `…`: Always show… or Always hold back… (the other direction), Tell Counterphase… (T), What you've taught.
    public static func menu(_ item: MailItem, in model: MailViewModel, act: @escaping (MailVerb) -> Void, tell: (() -> Void)?,
                            taught: @escaping () -> Void) -> [PillSpec] {
        let other: MailVerb = verb(item, in: model) == .show ? .holdBack : .show
        var out = [PillSpec(other.always, symbol: other.symbol, help: other.alwaysHelp, group: .counterphase) { act(other) }]
        if let tell {
            out.append(ActionCommand.teach.spec(help: "Describe a rule in your own words, such as ‘show this only when it mentions my project’",
                                                action: tell))
        }
        out.append(PillSpec("What Counterphase learnt", symbol: "list.bullet", help: "See, change or remove your rules", group: .counterphase,
                            action: taught))
        return out
    }
}
