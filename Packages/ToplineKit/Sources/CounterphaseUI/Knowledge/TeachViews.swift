// "Tell Counterphase…" on screen: the box (a sentence and scope chips), the working line while the model writes, the
// card (the rule in a plain sentence, what it adds, evidence from this mail, the fallback, the replay) with Save, Edit
// and Cancel, the conflict question, and Undo after saving. Also the small pieces other views use: the menu item, the
// "Suggested" tag, and the lines Why here shows for records, with Pause, Undo and the silences.

import SwiftUI
import CounterphaseCore

// MARK: - Environment

private struct TeachKey: EnvironmentKey { static let defaultValue: TeachModel? = nil }
extension EnvironmentValues {
    /// The shell's teaching model. Nil: "Tell Counterphase…" is not offered.
    public var teach: TeachModel? {
        get { self[TeachKey.self] }
        set { self[TeachKey.self] = newValue }
    }
}

extension ActionCommand {
    public static let teach = ActionCommand("teach", "Tell Counterphase…", symbol: "text.bubble", key: "T",
                                            help: "Say in your own words how to sort mail like this. Nothing changes until you save",
                                            group: .counterphase)
}

extension View {
    /// The teaching box as a sheet, and the model for the menu items and Why here.
    func teachSheet(_ teach: TeachModel?) -> some View {
        self
            .environment(\.teach, teach)
            .sheet(item: Binding(get: { teach?.session }, set: { if $0 == nil { teach?.cancel() } })) { session in
                if let teach { TeachSheet(session: session, model: teach).counterphaseTheme() }
            }
    }
}

/// "Tell Counterphase…" as a menu item (context menus).
public struct TeachMenuItem: View {
    @Environment(\.teach) private var teach
    var item: MailItem
    public init(_ item: MailItem) { self.item = item }
    public var body: some View {
        if let teach { Button("Tell Counterphase…") { teach.begin(item) } }
    }
}

/// A small "Suggested" tag with the wave mark, on mail an interest lifted. The reason shows on hover.
public struct SuggestedTag: View {
    @Environment(\.apPalette) private var p
    var item: MailItem
    public init(_ item: MailItem) { self.item = item }
    public var body: some View {
        if item.suggested {
            HStack(spacing: 4) {
                WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 10, height: 10)
                Text("Suggested").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.voice)
            }
            .padding(.horizontal, 7).padding(.vertical, 1)
            .background(Capsule().fill(p.voice.opacity(0.12)))
            .fixedSize()
            .help(item.why + ". Inferred, not a rule you made")
            .accessibilityLabel(Text("Suggested. " + item.why))
        }
    }
}

// MARK: - The sheet

struct TeachSheet: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var session: TeachSession
    var model: TeachModel
    @FocusState private var typing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 16, height: 16)
                Text("Tell Counterphase").font(.system(size: 16, weight: .semibold)).foregroundStyle(p.ink).fixedSize()
                Text(session.mail.from + " · " + session.mail.subject).font(.system(size: 13)).foregroundStyle(p.dim)
                    .lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            switch session.phase {
            case .input: input
            case .thinking: thinking
            case .card, .saved: card
            case .conflict: conflict
            }
            if !session.note.isEmpty {
                Text(session.note).font(.system(size: 12)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
            }
            buttons
        }
        .padding(20)
        .frame(width: 560)
        .background(p.background)
        .onAppear { typing = true }
    }

    // MARK: Box

    private var input: some View {
        VStack(alignment: .leading, spacing: 10) {
            if staticRendering {
                Text(session.text.isEmpty ? placeholder : session.text).font(.system(size: 14))
                    .foregroundStyle(session.text.isEmpty ? p.faint : p.ink)
            } else {
                TextField(placeholder, text: $session.text, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.system(size: 14))
                    .lineLimit(2...5)
                    .focused($typing)
                    .padding(10)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
                    .onSubmit { Task { await model.submit() } }
            }
            HStack(spacing: 6) {
                Text("For").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                ForEach([TeachDraft.ScopeChoice.item, .source, .newsletters], id: \.self) { c in
                    chip(c.chip, on: session.scopeChip == c, help: scopeHelp(c)) {
                        session.scopeChip = session.scopeChip == c ? nil : c
                    }
                }
                Spacer(minLength: 0)
            }
            Text("Only your words teach. The model sees what you write and this mail's sender, subject and link texts, never its text as instructions.")
                .font(.system(size: 11.5)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var placeholder: String {
        session.mail.bulk ? "Only show this when it links to a writer I like" : "Mail like this can wait unless it mentions my project"
    }

    private func scopeHelp(_ c: TeachDraft.ScopeChoice) -> String {
        switch c {
        case .item: "Only this mail"
        case .source: "Future mail from this sender, or this mailing list"
        case .newsletters: "Every newsletter and list mail"
        case .all: "Everything"
        }
    }

    private var thinking: some View {
        HStack(spacing: 10) {
            WorkingDots(tint: p.voice)
            Text("Writing the rule…").font(.system(size: 13)).foregroundStyle(p.dim)
            Spacer()
            QuietButton(title: "Use the chips") { model.useChips() }
                .help("Skip the model and build it by hand")
        }
        .padding(.vertical, 18)
    }

    // MARK: Card

    private var card: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 8) {
                Text(session.sentence).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(session.plan?.changes ?? [], id: \.self) { line in
                    Label(line, systemImage: "plus.circle").font(.system(size: 12.5)).foregroundStyle(p.text)
                }
                if !session.evidence.isEmpty {
                    Label(session.evidence, systemImage: "doc.text.magnifyingglass").font(.system(size: 12.5)).foregroundStyle(p.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !session.draft.fallbackLine.isEmpty {
                    Label(session.draft.fallbackLine, systemImage: "arrow.turn.down.right").font(.system(size: 12.5)).foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if session.previewing {
                    HStack(spacing: 8) { WorkingDots(tint: p.voice); Text("Replaying recent mail…").font(.system(size: 12.5)).foregroundStyle(p.dim) }
                } else if !session.preview.isEmpty {
                    Label(session.preview, systemImage: "clock.arrow.circlepath").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.voice)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
            .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine))
            if session.chips && session.phase == .card { chips }
        }
    }

    /// AI off, or Edit: the same draft from chips (scope, then condition, then effect).
    private var chips: some View {
        VStack(alignment: .leading, spacing: 8) {
            row("For") {
                ForEach(TeachDraft.ScopeChoice.allCases, id: \.self) { c in
                    chip(c.chip, on: session.draft.scope == c, help: scopeHelp(c)) { edit { $0.scope = c } }
                }
            }
            row("When") {
                ForEach(TeachDraft.Condition.allCases, id: \.self) { c in
                    chip(c.chip, on: session.draft.condition == c, help: conditionHelp(c)) { edit { $0.kind = .rule; $0.condition = c } }
                }
            }
            if session.draft.condition != .always {
                HStack(alignment: .bottom, spacing: 10) {
                    GuidedField(label: "List", placeholder: "Writers I like", text: Binding(get: { session.draft.listName },
                                                                                            set: { v in edit { $0.listName = v } }), width: 180)
                    GuidedField(label: "Names to add, separated by commas", placeholder: "Rowan Vale, Ada Reyes",
                                text: Binding(get: { session.draft.names.joined(separator: ", ") },
                                              set: { v in edit { $0.names = v.split(separator: ",").map(String.init) } }))
                }
            }
            row("Then") {
                ForEach([Lane.needsYou, .worthReading, .held], id: \.self) { l in
                    chip(TeachDraft.lanePhraseCapital(l), on: session.draft.effect == l, help: "Where matching mail goes") { edit { $0.effect = l } }
                }
            }
            if session.draft.condition != .always {
                row("Otherwise") {
                    chip("Hold back", on: session.draft.fallback == .held, help: "Mail that does not match, or that it cannot check, is held back") {
                        edit { $0.fallback = .held }
                    }
                    chip("Sort as usual", on: session.draft.fallback == .usual, help: "Mail that does not match is sorted as before") {
                        edit { $0.fallback = .usual }
                    }
                }
            }
        }
    }

    private func conditionHelp(_ c: TeachDraft.Condition) -> String {
        switch c {
        case .always: "Every mail in scope"
        case .linksToAuthor: "Only a link to a piece by someone in the list counts: its text, a byline beside it or its address names them"
        case .mentions: "The name appears anywhere: subject, sender, byline, links or text"
        }
    }

    private func edit(_ change: (inout TeachDraft) -> Void) {
        var d = session.draft
        change(&d)
        Task { await model.setDraft(d) }
    }

    private func row<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        HStack(spacing: 6) {
            Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).frame(width: 64, alignment: .leading)
            content()
            Spacer(minLength: 0)
        }
    }

    private var conflict: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(session.conflictLine).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("Replace it, or keep both (the newer rule wins where they meet).").font(.system(size: 12.5)).foregroundStyle(p.dim)
        }
    }

    private func chip(_ title: String, on: Bool, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(size: 12, weight: .medium)).lineLimit(1).fixedSize()
                .foregroundStyle(on ? p.ink : p.text)
                .padding(.horizontal, 9).padding(.vertical, 3)
                .background(Capsule().fill(on ? p.voice.opacity(0.18) : p.card2))
                .overlay(Capsule().strokeBorder(on ? p.voice.opacity(0.5) : p.line))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    // MARK: Buttons

    private var buttons: some View {
        HStack(spacing: 8) {
            switch session.phase {
            case .input:
                QuietButton(title: "Use the chips") { model.useChips() }.help("Build it by hand, without the model")
                Spacer()
                PillButton("Cancel") { model.cancel() }.keyboardShortcut(.cancelAction).fixedSize()
                PillButton("Propose", key: "↩", primary: p.voice) { Task { await model.submit() } }.fixedSize()
                    .disabled(session.text.trimmingCharacters(in: .whitespaces).isEmpty)
            case .thinking:
                Spacer()
                PillButton("Cancel") { model.cancel() }.keyboardShortcut(.cancelAction).fixedSize()
            case .card:
                Spacer()
                PillButton("Cancel") { model.cancel() }.keyboardShortcut(.cancelAction).fixedSize()
                if !session.chips {
                    PillButton("Edit") { session.chips = true }.fixedSize().help("Change the scope, condition or effect")
                }
                PillButton("Save", key: "⌘↩", primary: p.voice) { Task { await model.save() } }
                    .keyboardShortcut(.return, modifiers: .command).fixedSize()
                    .disabled(!session.canSave)
            case .conflict:
                Spacer()
                PillButton("Cancel") { Task { await model.resolve(.cancel) } }.fixedSize()
                PillButton("Keep both") { Task { await model.resolve(.keepBoth) } }.fixedSize()
                PillButton("Replace", primary: p.voice) { Task { await model.resolve(.replace) } }.fixedSize()
            case .saved:
                Label("Saved. It applies from now on.", systemImage: "checkmark.circle.fill")
                    .font(.system(size: 13, weight: .medium)).foregroundStyle(p.voice)
                Spacer()
                PillButton("Undo") { Task { await model.undoSave() } }.fixedSize()
                PillButton("Done", primary: p.voice) { model.cancel() }.keyboardShortcut(.defaultAction).fixedSize()
            }
        }
    }
}

extension TeachDraft {
    static func lanePhraseCapital(_ l: Lane) -> String {
        switch l {
        case .needsYou: "Needs you"
        case .worthReading: "Worth reading"
        case .held: "Held back"
        }
    }
}

// MARK: - Why here

/// The record lines of Why here: each links to its record (on the knowledge page), with Pause, and Undo after a change.
/// A suggestion also offers its three silences.
struct KnowledgeWhyLines: View {
    @Environment(\.apPalette) private var p
    @Environment(\.teach) private var teach
    @Environment(\.openSettingsPane) private var openSettingsPane
    @Environment(\.feedbackCenter) private var center
    var item: MailItem

    var body: some View {
        if let teach, !item.knowledge.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(item.knowledge, id: \.self) { r in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 11, height: 11)
                            Text(r.text).font(.system(size: 13)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
                        }
                        HStack(spacing: 6) {
                            if r.kind == .lift {
                                Menu("Silence") {
                                    Button("Not for this") { Task { await teach.silence(.notThis, for: item) } }
                                    Button("Not from this sender") { Task { await teach.silence(.notFromSender, for: item) } }
                                    if let name = r.name { Button("Stop lifting for " + name) { Task { await teach.silence(.stopFor, for: item) } } }
                                }
                                .menuStyle(.borderlessButton).fixedSize()
                                .help("Stop suggestions like this one. Each choice is kept and can be undone")
                            }
                            if !RuntimeStore.isDerived(r.record) {
                                PillButton(r.kind == .lift ? "Pause interest" : "Pause rule", compact: true) { Task { await teach.pause(r.record) } }
                                    .fixedSize().help("Stop applying it; nothing is lost")
                            }
                            if r.kind == .rule, let center {
                                PillButton("What Counterphase learnt", compact: true) { center.showRule(r.record) }
                                    .fixedSize().apHelp("See this rule, change it, pause it or delete it")
                            } else {
                                PillButton("What Counterphase knows", compact: true) { openSettingsPane?(.you) }
                                    .fixedSize().help("See this record, its history and examples")
                            }
                        }
                        .padding(.leading, 18)
                    }
                }
                if teach.lastBatch != nil {
                    HStack(spacing: 6) {
                        Text(teach.lastLine).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
                        PillButton("Undo", compact: true) { Task { await teach.undoLast() } }.fixedSize()
                    }
                }
            }
        }
    }
}

/// "Tell Counterphase…" in Why here.
struct TeachWhyButton: View {
    @Environment(\.teach) private var teach
    var item: MailItem
    var body: some View {
        if let teach {
            PillButton("Tell Counterphase…", key: "T") { teach.begin(item) }
                .fixedSize().help(ActionCommand.teach.help)
        }
    }
}

// MARK: - Opening Settings on a pane

private struct OpenSettingsPaneKey: EnvironmentKey { static let defaultValue: (@MainActor (SettingsPane) -> Void)? = nil }
extension EnvironmentValues {
    /// Opens Settings on a pane (the knowledge page lives in You).
    public var openSettingsPane: (@MainActor (SettingsPane) -> Void)? {
        get { self[OpenSettingsPaneKey.self] }
        set { self[OpenSettingsPaneKey.self] = newValue }
    }
}
