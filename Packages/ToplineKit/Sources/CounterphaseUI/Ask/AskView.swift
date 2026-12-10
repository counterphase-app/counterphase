// The shared Ask UI components (5 December 2026): reused across Feeds, Mail, Agenda and the Brief — never copied.
// - `AskInputField`: one quiet field with a rotating placeholder example, working dots, send button and Esc handling.
// - `AskCitedText`: short plain answer text with clickable [n] citation links.
// - `AskSourcesList`: compact numbered source rows (with area labels for the Brief).
// - `AskBar`: the discreet single-field + single-answer view for Mail, Agenda and the Brief (no chat transcript,
//   no bubbles, no persistent conversation).

import AppKit
import SwiftUI
import CounterphaseCore

// MARK: - Shared input field

/// One quiet single-line Ask field, reused by `AskBar` (Mail, Agenda, Brief) and `FeedAskField` (Feeds).
/// Displays the scope's title alongside a subtle rotating example when empty, and renders cleanly in static snapshots.
public struct AskInputField: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var text: String
    /// Short label shown when empty ("Ask about your mail", "Ask about your agenda", "Ask anything", "Ask about your feed").
    var title: String
    /// Optional quiet rotating example shown beside `title` when empty.
    var example: String?
    var tint: Color
    var isWorking: Bool
    var helpText: String
    var onSubmit: () -> Void
    /// Called on Esc when the field is already empty. Return true if handled (e.g. dismissed an answer or closed chat).
    var onEscape: (() -> Bool)?
    /// Each change puts the keyboard in the field (Ask about this item's A key); 0 never does.
    var focusToken = 0
    /// Z in the empty field while the card offers Undo (a remembered fact). Return true if handled.
    var onUndo: (() -> Bool)? = nil
    /// Recalls the last submitted question when the field is empty (click or ↑).
    var onRecallLast: (() -> Void)? = nil
    /// The one bar at the top of a page (Ask/OmnibarView.swift): ↑ and ↓ step through the results under it, the
    /// button at the end is a titled pill ("Ask ↩", "Open ↩"), ✕ and Esc clear through `onClear`, and the page hears
    /// when the field takes or leaves the keyboard. Nil keeps the plain Ask field.
    var omni: AskInputOmni? = nil
    /// The bar keeps a one-line slot in the page and extra lines drop over what is below it (the page's one bar), so
    /// nothing under it moves while a long request is written. False grows in place (the Brief's Ask, item panels).
    var overlaysGrowth = false
    @FocusState private var focused: Bool
    @State private var sync = AskFieldSync()
    /// The bar's height with one line (the least it has measured) and now: the difference is the extra lines.
    @State private var oneLine: CGFloat?
    @State private var height: CGFloat = 0

    public init(text: Binding<String>, title: String, example: String? = nil, tint: Color, isWorking: Bool,
                helpText: String, onSubmit: @escaping () -> Void, onEscape: (() -> Bool)? = nil, focusToken: Int = 0,
                onUndo: (() -> Bool)? = nil, onRecallLast: (() -> Void)? = nil, omni: AskInputOmni? = nil,
                overlaysGrowth: Bool = false) {
        self._text = text; self.title = title; self.example = example; self.tint = tint
        self.isWorking = isWorking; self.helpText = helpText; self.onSubmit = onSubmit; self.onEscape = onEscape
        self.focusToken = focusToken; self.onUndo = onUndo; self.onRecallLast = onRecallLast; self.omni = omni
        self.overlaysGrowth = overlaysGrowth
    }

    /// One line by default, growing to five (about 104 pt with the padding); beyond that the text scrolls inside.
    static let maxLines = 5

    /// The height the extra lines add.
    private var extra: CGFloat { max(0, height - (oneLine ?? height)) }

    public var body: some View {
        if overlaysGrowth, !staticRendering {
            // A fixed one-line slot with top alignment: the taller bar draws over the page below (frames do not clip),
            // with a soft shadow so it reads as lifted. The page gives the bar's row a zIndex so it draws on top.
            bar
                .fixedSize(horizontal: false, vertical: true)
                .shadow(color: .black.opacity(extra > 1 ? 0.12 : 0), radius: 10, y: 4)
                .frame(height: oneLine, alignment: .top)
        } else {
            bar
        }
    }

    private var bar: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        // The controls sit on the last line (the pill is always where the text ends); the sparkle is overlaid at
        // top-leading so it stays on the first line without feeding `height` back into HStack layout (which loops).
        return HStack(alignment: .lastTextBaseline, spacing: 10) {
            Color.clear
                .frame(width: 15, height: 1)
                .accessibilityHidden(true)
            ZStack(alignment: .leading) {
                if text.isEmpty {
                    placeholderView
                        .allowsHitTesting(false)
                }
                if staticRendering {
                    // ImageRenderer cannot draw an AppKit text field; keep exact layout height with an invisible spacer or the text.
                    Text(text.isEmpty ? " " : text)
                        .font(APType.row)
                        .foregroundStyle(text.isEmpty ? .clear : p.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    TextField("", text: Binding(get: { text }, set: { sync.fieldWrote($0); text = $0 }), axis: .vertical)
                        .textFieldStyle(.plain)
                        .font(APType.row)
                        .foregroundStyle(p.text)
                        .lineLimit(1...Self.maxLines)
                        .focused($focused)
                        .onKeyPress(.return, phases: .down) { press in
                            // ⇧↩ and ⌥↩ make a new line (the field editor inserts it); ↩ and ⌘↩ submit.
                            if Self.returnInsertsNewline(shift: press.modifiers.contains(.shift), option: press.modifiers.contains(.option)) {
                                return .ignored
                            }
                            if !isWorking { onSubmit() }
                            return .handled
                        }
                        .onSubmit { if !isWorking { onSubmit() } }
                        .onKeyPress(.escape) {
                            if let clear = omni?.onClear, !text.isEmpty || omni?.clearsWhenEmpty == true { clear(); return .handled }
                            if !text.isEmpty { text = ""; return .handled }
                            if onEscape?() == true { return .handled }
                            focused = false
                            return .handled
                        }
                        .onKeyPress(characters: ["z", "Z"]) { _ in
                            text.isEmpty && onUndo?() == true ? .handled : .ignored
                        }
                        .onKeyPress(.upArrow) {
                            if let move = omni?.onMove { return move(-1) ? .handled : .ignored }
                            guard text.isEmpty, let recall = onRecallLast else { return .ignored }
                            recall()
                            return .handled
                        }
                        .onKeyPress(.downArrow) {
                            guard let move = omni?.onMove else { return .ignored }
                            return move(1) ? .handled : .ignored
                        }
                        .accessibilityLabel(Text(title))
                        .id(sync.generation)
                        .onChange(of: focusToken) { _, _ in focused = true }
                        .onChange(of: focused) { _, on in omni?.onFocus?(on) }
                }
            }
            if isWorking {
                WorkingDots(tint: tint)
                    .alignmentGuide(.lastTextBaseline) { d in d[VerticalAlignment.center] + 4 }
            } else {
                if !staticRendering, !text.isEmpty || omni?.clearsWhenEmpty == true {
                    Button { if let clear = omni?.onClear { clear() } else { text = "" } } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 13))
                            .foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .help("Clear (Esc)")
                    .accessibilityLabel(Text("Clear"))
                } else if !staticRendering, text.isEmpty, let recall = onRecallLast {
                    Button(action: recall) {
                        Image(systemName: "arrow.uturn.backward")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .help("Recall last question (↑)")
                    .accessibilityLabel(Text("Recall last question"))
                } else if text.isEmpty, let hint = omni?.shortcut, !focused {
                    Text(hint).font(APType.key).foregroundStyle(p.faint).accessibilityHidden(true)
                }
                DictationButton(text: $text, mode: .compact, tint: tint)
            }
            if !isWorking, !text.isEmpty, let pill = omni?.pill {
                Button(action: onSubmit) {
                    HStack(spacing: 3) {
                        Text(pill.title).font(.system(size: 11.5, weight: .semibold))
                        Text("↩").font(.system(size: 10.5, weight: .medium)).opacity(0.75)
                    }
                    .foregroundStyle(pill.strong ? Color.white : tint)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(pill.strong ? tint : tint.opacity(0.14)))
                    .contentShape(Capsule())
                    .fixedSize()
                }
                .buttonStyle(.plain)
                .help(pill.help)
                .accessibilityLabel(Text(pill.title))
            } else if !isWorking, !text.isEmpty, omni == nil {
                Button(action: onSubmit) {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 17.5))
                        .foregroundStyle(tint)
                }
                .buttonStyle(.plain)
                .help("Ask (↩)")
                .accessibilityLabel(Text("Ask"))
            }
        }
        .padding(.vertical, 8).padding(.horizontal, 12)
        .overlay(alignment: .topLeading) {
            Image(systemName: "sparkle.magnifyingglass")
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(tint)
                .padding(.leading, 12)
                .padding(.top, 9.5)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        .background(shape.fill(p.card))
        .overlay(shape.strokeBorder(focused || isWorking ? tint.opacity(0.55) : p.line, lineWidth: 1))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { h in
            if abs(h - height) > 0.5 { height = h }
            if oneLine == nil, h > 10 { oneLine = h }
        }
        .help(helpText)
        .onAppear { sync.fieldWrote(text) }
        .onChange(of: text) { _, new in
            // Sent or cleared from outside: AppKit's field editor keeps drawing the old text under the placeholder
            // (Marc's screenshot, 8 December 2026). With the keyboard in the field, the field editor is given the new
            // text in place: rebuilding the field there made a new field take the keyboard, and macOS then showed its
            // input-source badge at the caret, over the field's leading icon (Marc's screenshot, 7 December 2026).
            // Unfocused, the field is rebuilt.
            guard sync.isOutside(new) else { return }
            if focused, Self.replaceEditedText(with: new) {
                sync.fieldWrote(new)
                return
            }
            sync.textChanged(to: new)
            if focused { Task { @MainActor in focused = true } }
        }
    }

    /// ⇧↩ and ⌥↩ insert a line break (⌥↩ is what macOS text fields use); plain ↩ and ⌘↩ submit.
    static func returnInsertsNewline(shift: Bool, option: Bool) -> Bool { shift || option }

    /// Puts `new` in the field editor that has the keyboard, if it is a single-line field's.
    /// Uses `shouldChangeText` / `replaceCharacters` / `didChangeText` so ⌘Z undoes a clear or dictation cleanly.
    @MainActor static func replaceEditedText(with new: String) -> Bool {
        guard let editor = NSApp.keyWindow?.firstResponder as? NSTextView, editor.isFieldEditor else { return false }
        if editor.string != new {
            let full = NSRange(location: 0, length: (editor.string as NSString).length)
            if editor.shouldChangeText(in: full, replacementString: new) {
                editor.replaceCharacters(in: full, with: new)
                editor.didChangeText()
            } else {
                editor.string = new
            }
        }
        return true
    }

    private var placeholderView: some View {
        HStack(spacing: 6) {
            Text(title)
                .font(APType.row)
                .foregroundStyle(p.dim)
                .lineLimit(1)
                .fixedSize()
            if let example, !example.isEmpty {
                Text("·  \(example)")
                    .font(.system(size: 12.5 * APType.scale))
                    .foregroundStyle(p.faint)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .id(example)
                    .transition(reduceMotion ? .identity : .opacity)
            }
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: example)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Keeps the AppKit text field in step with its binding. The field's own edits are remembered; any other change to the
/// text (the question sent and the field cleared, Esc, a chip filling it) gives the field a new identity, so it redraws
/// from the binding instead of keeping the old text under the placeholder. Typing never rebuilds it.
struct AskFieldSync: Equatable {
    /// What the field itself last wrote.
    private(set) var typed = ""
    /// The field's identity; bumped on an outside change.
    private(set) var generation = 0

    mutating func fieldWrote(_ s: String) { typed = s }

    /// The bound text is `new` and the field did not write it.
    func isOutside(_ new: String) -> Bool { new != typed }

    /// The bound text changed to `new`. Returns true when the change came from outside and the field was rebuilt.
    @discardableResult mutating func textChanged(to new: String) -> Bool {
        guard new != typed else { return false }
        typed = new
        generation += 1
        return true
    }
}

/// What the page's one bar adds to the Ask field (Ask/OmnibarView.swift).
public struct AskInputOmni {
    /// The titled button at the end ("Ask", "Open", "Review"); `strong` fills it when the words read as a question, a
    /// request or a brain-dump.
    public struct Pill { public var title: String; public var strong: Bool; public var help: String }
    public var pill: Pill?
    /// "⌘K", shown in the empty field while the keyboard is elsewhere.
    public var shortcut: String?
    /// ↑ (−1) and ↓ (+1): steps through the results. Return whether the key was used.
    public var onMove: ((Int) -> Bool)?
    /// ✕ and Esc with text in the field.
    public var onClear: (() -> Void)?
    /// ✕ and Esc also clear while the field is empty (Mail's "Everything" list under an empty search).
    public var clearsWhenEmpty = false
    /// The field took or left the keyboard.
    public var onFocus: ((Bool) -> Void)?
}

// MARK: - Shared cited answer text

/// Plain short answer text with clickable [n] citations, reused by `AskBar` and `FeedAnswerText`.
public struct AskCitedText: View {
    @Environment(\.apPalette) private var p
    var answer: AskAnswer
    var tint: Color?
    var open: (String) -> Void
    static let scheme = "counterphase-ask"

    public init(answer: AskAnswer, tint: Color? = nil, open: @escaping (String) -> Void) {
        self.answer = answer; self.tint = tint; self.open = open
    }

    public var body: some View {
        Text(attributed)
            .font(APType.voice)
            .foregroundStyle(p.text)
            .lineSpacing(5)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
            .environment(\.openURL, OpenURLAction { url in
                guard url.scheme == Self.scheme, let n = Int(url.host() ?? ""),
                      n >= 1, n <= answer.cited.count else {
                    return SafeOpen.action(url, provenance: .untrusted)
                }
                open(answer.cited[n - 1])
                return .handled
            })
    }

    var attributed: AttributedString {
        let linkColor = tint ?? p.voice
        var out = AttributedString()
        for part in answer.parts {
            switch part {
            case .text(let s):
                out += AttributedString(s)
            case .cite(let n, _):
                var a = AttributedString("[\(n)]")
                a.link = URL(string: "\(Self.scheme)://\(n)")
                a.foregroundColor = linkColor
                a.font = .system(size: 11.5 * APType.scale, weight: .semibold)
                out += a
            }
        }
        return out
    }
}

// MARK: - Shared numbered source links

/// Compact numbered source links under an answer, reused by `AskBar` and `FeedTurnView`.
/// When `showArea` is true (Brief), each source shows a small colour-cued label naming which area it came from.
public struct AskSourcesList: View {
    @Environment(\.apPalette) private var p
    var items: [AskItem]
    var showArea: Bool
    var tint: Color?
    var helpSuffix: String
    var open: (AskItem) -> Void

    public init(items: [AskItem], showArea: Bool = false, tint: Color? = nil, helpSuffix: String = "", open: @escaping (AskItem) -> Void) {
        self.items = items; self.showArea = showArea; self.tint = tint; self.helpSuffix = helpSuffix; self.open = open
    }

    public var body: some View {
        let accent = tint ?? p.voice
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(items.enumerated()), id: \.element.id) { n, item in
                Button { open(item) } label: {
                    HStack(spacing: 6) {
                        Text("\(n + 1)")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(accent)
                            .frame(width: 15, height: 15)
                            .background(Circle().fill(accent.opacity(0.14)))
                        if showArea {
                            let areaColor = item.area.tint(p)
                            Text(item.area.label)
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(areaColor)
                                .padding(.horizontal, 6).padding(.vertical, 1)
                                .background(Capsule().fill(areaColor.opacity(0.13)))
                                .fixedSize()
                        }
                        if !item.source.isEmpty {
                            Text(item.source)
                                .font(APType.meta.weight(.semibold))
                                .foregroundStyle(p.text)
                                .lineLimit(1)
                                .fixedSize()
                        }
                        Text(item.title)
                            .font(APType.meta)
                            .foregroundStyle(p.dim)
                            .lineLimit(1)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(helpSuffix.isEmpty ? "Open \(item.title)" : "Open \(item.title) — \(helpSuffix)")
            }
        }
    }
}

extension AskArea {
    func tint(_ p: APPalette) -> Color {
        switch self {
        case .mail: p.mail
        case .agenda: p.today
        case .feeds: p.world
        case .agents: p.agents
        case .trackers: p.today
        }
    }
}

// MARK: - Single-answer Ask bar (Mail, Agenda, Brief)

/// Discreet, single-field Ask bar with one short plain answer and source links — no chat transcript or bubbles.
public struct AskBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.openSettingsPane) private var openSettingsPane
    @Bindable var model: AskModel
    var tint: Color
    /// Opens Settings → Models when the answer says a model is needed; falls back to `openSettingsPane` in the environment.
    var openSettings: (() -> Void)?
    /// False where the page's one bar is the field (Ask/OmnibarView.swift): only the answer shows here.
    var field = true

    public init(model: AskModel, tint: Color, openSettings: (() -> Void)? = nil, field: Bool = true) {
        self.model = model; self.tint = tint; self.openSettings = openSettings; self.field = field
    }

    @Environment(\.scenePhase) private var scenePhase

    private var openModelsSettings: (() -> Void)? {
        openSettings ?? openSettingsPane.map { open in { open(.models) } }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if field { AskInputField(
                text: $model.question,
                title: model.fieldTitle,
                example: model.placeholderExample,
                tint: tint,
                isWorking: model.isWorking || model.searchingX,
                helpText: model.scope.helpText,
                onSubmit: { model.submit() },
                onEscape: {
                    if model.focusOpenItem { model.focusOpenItem = false; return true }
                    guard model.hasResult else { return false }
                    model.clear()
                    return true
                },
                focusToken: model.focusRequest,
                onUndo: { model.undoLast() },
                onRecallLast: model.lastQuestion.map { q in { model.question = q } }
            ) }
            if field, let openItem = model.openReaderItem {
                openReaderChip(openItem)
            }
            resultCard
            if let hint = model.routerHint {
                HStack(spacing: 8) {
                    Text(hint)
                        .font(APType.meta)
                        .foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    if let openModelsSettings {
                        PillButton("Open Settings", compact: true, action: openModelsSettings)
                    }
                }
                .padding(.horizontal, 4)
                .transition(.opacity)
            }
            if let clarify = model.pendingClarify {
                OmnibarClarifyCard(clarify: clarify, tint: tint, onPick: { option in
                    model.submit(option)
                }, onClose: {
                    model.clear()
                })
            }
            if let plan = model.plan {
                OmnibarActionCard(plan: plan, tint: tint) { model.clear() }
            }
            if let x = model.x {
                answerFrame { GrokXResultView(state: x, openSettings: openSettingsPane.map { open in { open(.social) } }) }
                    .transition(.opacity)
            }
        }
        .task(id: field && rotatesExamples) {
            if field, rotatesExamples { await model.rotateExamples() }
        }
        // An answer about one mail never stays under another mail's chip.
        .onAppear { model.openItemChanged(to: model.openReaderItem?.id) }
        .onChange(of: model.openReaderItem?.id) { _, id in model.openItemChanged(to: id) }
    }

    private var rotatesExamples: Bool {
        !staticRendering && model.shouldRotateExamples(appActive: scenePhase == .active)
    }

    @ViewBuilder private func openReaderChip(_ item: AskItem) -> some View {
        let label = model.scope == .mail ? "This mail" : "This item"
        if model.services.askInReader != nil {
            // Command placement (7 December 2026): the reader has its own Ask line on the summary, so the list column
            // offers no second way to ask about one item. The field here asks across Mail.
            EmptyView()
        } else {
            focusChip(item, label: label)
        }
    }

    private func focusChip(_ item: AskItem, label: String) -> some View {
        let on = model.focusOpenItem
        return HStack(spacing: 6) {
            Button { model.focusOpenItem.toggle() } label: {
                HStack(spacing: 4) {
                    Image(systemName: on ? "doc.text.fill" : "doc.text")
                        .font(.system(size: 10, weight: .medium))
                    Text(on ? "\(label): \(item.title)" : "Ask about \(label.lowercased())")
                        .font(.system(size: 11.5, weight: on ? .semibold : .medium))
                        .lineLimit(1)
                }
                .foregroundStyle(on ? tint : p.dim)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Capsule().fill(on ? tint.opacity(0.14) : p.card))
                .overlay(Capsule().strokeBorder(on ? tint.opacity(0.55) : p.line))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help(on ? "Asking only about \u{201C}\(item.title)\u{201D}. Click to search all of \(model.scope.title.lowercased())."
                     : "Ask directly about \u{201C}\(item.title)\u{201D}, open in the reader.")
            Spacer(minLength: 0)
        }
        .padding(.leading, 4)
    }

    @ViewBuilder private var resultCard: some View {
        switch model.state {
        case .idle:
            EmptyView()
        case .working(let partial):
            answerFrame {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if partial.isEmpty {
                        Text(model.scope.workingText)
                            .font(APType.row.italic())
                            .foregroundStyle(p.dim)
                    } else {
                        Text(partial)
                            .font(APType.voice)
                            .foregroundStyle(p.text)
                            .lineSpacing(5)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    WorkingDots(tint: tint)
                    // Before the first words: where the model is thinking ("Putting the kettle on").
                    if partial.isEmpty { WorkingPhraseLine() }
                }
            }
            .transition(.opacity)
        case .answered(let answer):
            let byID = model.byID
            let citedItems = answer.cited.compactMap { byID[$0] }
            answerFrame {
                VStack(alignment: .leading, spacing: 8) {
                    AskCitedText(answer: answer, tint: p.voice) { id in
                        if let item = byID[id] { model.services.open?(item) }
                    }
                    if !citedItems.isEmpty {
                        AskSourcesList(items: citedItems, showArea: model.scope == .brief, tint: p.voice) { item in
                            model.services.open?(item)
                        }
                    }
                    AskActionsRow(model: model)
                    xChip
                    AskTeachRow(model: model, tint: tint)
                }
            }
            .transition(.opacity)
        case .notFound:
            answerFrame {
                VStack(alignment: .leading, spacing: 8) {
                    Text(model.notFoundText)
                        .font(APType.meta)
                        .foregroundStyle(p.dim)
                    xChip
                    AskTeachRow(model: model, tint: tint)
                }
            }
            .transition(.opacity)
        case .remembered(let line):
            answerFrame {
                AskRememberedLine(text: line, tint: tint) { Task { await model.undoRemember() } }
            }
            .transition(.opacity)
        case .blocked(let line):
            answerFrame {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        Text(line)
                            .font(APType.meta)
                            .foregroundStyle(p.dim)
                            .fixedSize(horizontal: false, vertical: true)
                        if let openSettingsPane {
                            PillButton("Open Settings", compact: true) { openSettingsPane(.social) }
                        }
                    }
                    xChip
                    AskTeachRow(model: model, tint: tint)
                }
            }
            .transition(.opacity)
        case .failed(let why):
            answerFrame {
                HStack(spacing: 10) {
                    Text(why)
                        .font(APType.meta)
                        .foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                    if let openModelsSettings, why.contains("Settings") {
                        PillButton("Open Settings", compact: true, action: openModelsSettings)
                    }
                }
            }
            .transition(.opacity)
        }
    }

    /// "Search X via Grok" under an answer, only when X via Grok is set up, it has not run for this question and the
    /// question could be about public posts (`AskModel.offersX`).
    @ViewBuilder private var xChip: some View {
        if model.offersX {
            FeedChatChip(title: "Search X via Grok", symbol: "at", help: GrokXChip.help) { model.searchX() }
        }
    }

    /// Quiet voice-tinted container for the single plain answer, with a discreet dismiss button.
    private func answerFrame<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .top, spacing: 8) {
            content()
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { model.clear() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(p.faint)
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Dismiss (Esc)")
            .accessibilityLabel(Text("Dismiss answer"))
        }
        .padding(.vertical, 9).padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine, lineWidth: 1))
    }
}

// MARK: - Remember… and Not quite (8 December 2026)

/// Under an Ask answer (a not-found line included): a quiet "Remember…" and a "Not quite" thumb. Either opens one calm
/// line, "What should Counterphase remember for next time?", with Save (↩) and Cancel (Esc); once saved, the card says
/// what was remembered, with Undo (Z). What is saved shows in Settings → Learning & You.
struct AskTeachRow: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: AskModel
    var tint: Color
    @FocusState private var focused: Bool

    var body: some View {
        if model.canTeach {
            switch model.teach {
            case .closed:
                if model.offersTeach { cues }
            case .editing(let notQuite):
                field(notQuite: notQuite)
            case .saving:
                WorkingDots(tint: tint)
            case .saved(let r):
                AskRememberedLine(text: r.line, tint: tint) { Task { await model.undoRemember() } }
            case .failed(let why):
                HStack(spacing: 8) {
                    Text(why).font(APType.meta).foregroundStyle(p.dim)
                    Button("Close") { model.cancelTeach() }.buttonStyle(.plain).font(APType.meta).foregroundStyle(p.faint)
                }
            }
        }
    }

    private var cues: some View {
        HStack(spacing: 14) {
            Button { model.beginTeach() } label: {
                Label("Remember…", systemImage: "lightbulb")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(p.faint)
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(.plain)
            .apHelp("Teach Counterphase something for next time, such as who “Mum” is or the language to write to someone in. You can see and forget it in Settings → Learning & You.")
            .accessibilityLabel(Text("Remember something for next time"))
            Button { model.beginTeach(notQuite: true) } label: {
                Label("Not quite", systemImage: "hand.thumbsdown")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(p.faint)
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(.plain)
            .apHelp("Not what you meant? Say what Counterphase should know, and it remembers for next time.")
            .accessibilityLabel(Text("Not quite: tell Counterphase what to remember"))
            Spacer(minLength: 0)
        }
    }

    private func field(notQuite: Bool) -> some View {
        HStack(spacing: 8) {
            Image(systemName: notQuite ? "hand.thumbsdown" : "lightbulb")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            TextField(notQuite ? AskModel.notQuitePlaceholder : AskModel.teachPlaceholder, text: $model.teachText)
                .textFieldStyle(.plain)
                .font(APType.meta)
                .foregroundStyle(p.text)
                .focused($focused)
                .onSubmit { Task { await model.saveTeach() } }
                .onKeyPress(.escape) { model.cancelTeach(); return .handled }
                .accessibilityLabel(Text("What should Counterphase remember for next time?"))
                .onAppear { focused = true }
                .onChange(of: model.teachFocus) { _, _ in focused = true }
            Button("Save") { Task { await model.saveTeach() } }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(model.teachText.trimmingCharacters(in: .whitespaces).isEmpty ? p.faint : tint)
                .disabled(model.teachText.trimmingCharacters(in: .whitespaces).isEmpty)
                .apHelp("Remember it (↩)")
            Button("Cancel") { model.cancelTeach() }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(p.faint)
                .apHelp("Close without saving (Esc)")
        }
        .padding(.vertical, 5).padding(.horizontal, 9)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(tint.opacity(0.45), lineWidth: 1))
    }
}

/// "Remembered: Mum is priya@example.test · Undo"
struct AskRememberedLine: View {
    @Environment(\.apPalette) private var p
    var text: String
    var tint: Color
    var undo: () -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "checkmark.circle")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            Text(text)
                .font(APType.meta)
                .foregroundStyle(p.text)
                .fixedSize(horizontal: false, vertical: true)
            Button("Undo", action: undo)
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(tint)
                .apHelp("Forget it again (Z)")
            Spacer(minLength: 0)
        }
        .apHelp("Kept on this Mac. See, edit or forget it in Settings → Learning & You.")
        .accessibilityElement(children: .combine)
    }
}
