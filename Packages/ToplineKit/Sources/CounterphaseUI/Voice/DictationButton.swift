// The quiet microphone in Counterphase's text fields (8 December 2026): Ask bars, search bars, the agent bar and the
// Mail composers. Idle it is a dim mic; listening it is a soft stop button with a slow pulse; finishing it shows the
// working dots. Permission is asked only on the first click, never at launch. A problem shows in a small bubble with
// the way to fix it. Hidden in snapshots and when Settings → AI & Usage → Voice dictation turns the button off.

#if os(macOS)
import AppKit
#endif
import CounterphaseCore
import SwiftUI

public struct DictationButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openURL) private var openURL
    @Environment(\.openSettingsPane) private var openSettingsPane
    @AppStorage(VoiceDictationSettings.showButtonKey) private var shown = true
    @State private var controller = VoiceDictationController()
    @State private var pulse = false

    private enum Target {
        case text(Binding<String>)
        case sink(@MainActor () -> (any DictationSink)?)
    }

    private let target: Target
    private let mode: DictationMode
    private let tint: Color?
    private let size: CGFloat
    private let polish: (@MainActor (String) async -> String?)?

    /// Dictates into a plain text binding, after what it already holds.
    public init(text: Binding<String>, mode: DictationMode, tint: Color? = nil, size: CGFloat = 13,
                polish: (@MainActor (String) async -> String?)? = nil) {
        self.target = .text(text); self.mode = mode; self.tint = tint; self.size = size; self.polish = polish
    }

    /// Dictates into a sink made at the click (the rich Mail editor inserts at the caret, keeping its formatting).
    public init(mode: DictationMode, tint: Color? = nil, size: CGFloat = 13, polish: (@MainActor (String) async -> String?)? = nil,
                sink: @escaping @MainActor () -> (any DictationSink)?) {
        self.target = .sink(sink); self.mode = mode; self.tint = tint; self.size = size; self.polish = polish
    }

    public var body: some View {
        if shown, !staticRendering {
            Button(action: click) {
                icon
                    .frame(minWidth: size + 6, minHeight: size + 6)
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help(helpText)
            .accessibilityLabel(Text(accessibilityText))
            .animation(.easeOut(duration: 0.16), value: controller.phase)
            .popover(isPresented: failureShown, arrowEdge: .bottom) { failureBubble }
            .onDisappear { controller.cancel() }
        }
    }

    private var colour: Color { tint ?? p.voice }

    private func click() {
        let target = self.target
        controller.toggle(into: {
            switch target {
            case .text(let binding): BindingDictationSink(binding)
            case .sink(let make): make()
            }
        }, mode: mode, polish: polish)
    }

    @ViewBuilder private var icon: some View {
        switch controller.phase {
        case .idle, .failed:
            Image(systemName: "mic").font(.system(size: size, weight: .medium)).foregroundStyle(p.dim)
        case .starting, .preparingModel:
            statusPill(controller.phase == .preparingModel ? "Loading…" : "Starting…") {
                Image(systemName: "mic.fill").font(.system(size: size - 1, weight: .medium)).foregroundStyle(colour.opacity(0.7))
            }
        case .listening:
            statusPill("Listening…") {
                ZStack {
                    if !reduceMotion {
                        Circle().fill(colour.opacity(0.24))
                            .frame(width: size + 6, height: size + 6)
                            .scaleEffect(pulse ? 1.25 : 0.8)
                            .opacity(pulse ? 0.15 : 0.65)
                            .animation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true), value: pulse)
                    }
                    Image(systemName: "stop.circle.fill").font(.system(size: size + 1, weight: .medium)).foregroundStyle(colour)
                }
                .onAppear { pulse = true }
                .onDisappear { pulse = false }
            }
        case .transcribing:
            statusPill("Transcribing…") {
                WorkingDots(tint: colour, size: 3.5)
            }
        case .polishing:
            statusPill("Polishing…") {
                WorkingDots(tint: colour, size: 3.5)
            }
        }
    }

    private func statusPill<Leading: View>(_ label: String, @ViewBuilder leading: () -> Leading) -> some View {
        HStack(spacing: 5) {
            leading()
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(colour)
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Capsule().fill(colour.opacity(0.12)))
        .overlay(Capsule().strokeBorder(colour.opacity(0.28), lineWidth: 1))
    }

    private var helpText: String {
        switch controller.phase {
        case .idle, .failed: "Dictate on this Mac"
        case .starting: "Getting the microphone ready… (click or Esc to cancel)"
        case .preparingModel: "Getting Apple's speech model for this language, once… (click or Esc to cancel)"
        case .listening: "Listening on this Mac. Click to put the words in; Esc cancels"
        case .transcribing: controller.engine == .apple ? "Finishing…" : "Transcribing on this Mac…"
        case .polishing: "Polishing with your assistant model…"
        }
    }

    private var accessibilityText: String {
        controller.phase == .listening ? "Stop dictating" : "Dictate"
    }

    // MARK: Failure

    private var failureShown: Binding<Bool> {
        Binding(get: { if case .failed = controller.phase { true } else { false } },
                set: { if !$0 { controller.dismissError() } })
    }

    @ViewBuilder private var failureBubble: some View {
        if case .failed(let error) = controller.phase {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "mic.slash").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                    Text(error.message).font(.system(size: 12.5)).foregroundStyle(p.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 12) {
                    if let url = error.settingsURL {
                        QuietButton(title: "Open System Settings", color: colour) { openURL(url); controller.dismissError() }
                    }
                    if error.opensCounterphaseSettings, let openSettingsPane {
                        QuietButton(title: "Voice dictation settings", color: colour) { controller.dismissError(); openSettingsPane(.models) }
                    }
                    Spacer(minLength: 0)
                    QuietButton(title: "OK") { controller.dismissError() }
                }
            }
            .padding(12)
            .frame(width: 300)
        }
    }
}

#if os(macOS)
// MARK: - The rich Mail editor

/// Inserts at the caret of an AppKit text view, in the typing style there, so bold or a list around the caret is
/// kept. Live words are not undoable; the final words are one undo step.
@MainActor final class TextViewDictationSink: DictationSink {
    private weak var textView: NSTextView?
    private var start = 0
    private var length = 0
    private var prefix = ""
    private var attributes: [NSAttributedString.Key: Any] = [:]

    init(textView: NSTextView) { self.textView = textView }

    @discardableResult func begin() -> String {
        guard let tv = textView else { return "" }
        let ns = tv.string as NSString
        let selection = tv.selectedRange()
        start = selection.location == NSNotFound ? ns.length : min(ns.length, NSMaxRange(selection))
        length = 0
        attributes = tv.typingAttributes
        if start > 0, let scalar = UnicodeScalar(ns.character(at: start - 1)), !CharacterSet.whitespacesAndNewlines.contains(scalar) {
            prefix = " "
        } else {
            prefix = ""
        }
        let from = max(0, start - 200)
        return ns.substring(with: NSRange(location: from, length: start - from))
    }

    func show(_ text: String) { replace(with: text.isEmpty ? "" : prefix + text, undoable: false) }

    func commit(_ text: String) {
        replace(with: "", undoable: false)
        replace(with: text.isEmpty ? "" : prefix + text, undoable: true)
    }

    func revert() { replace(with: "", undoable: false) }

    private func replace(with s: String, undoable: Bool) {
        guard let tv = textView, let storage = tv.textStorage else { return }
        let location = min(start, storage.length)
        let range = NSRange(location: location, length: min(length, storage.length - location))
        guard range.length > 0 || !s.isEmpty else { return }
        let undo = tv.undoManager
        if !undoable { undo?.disableUndoRegistration() }
        defer { if !undoable { undo?.enableUndoRegistration() } }
        guard tv.shouldChangeText(in: range, replacementString: s) else { return }
        storage.replaceCharacters(in: range, with: NSAttributedString(string: s, attributes: attributes))
        tv.didChangeText()
        length = (s as NSString).length
        let caret = NSRange(location: location + length, length: 0)
        tv.setSelectedRange(caret)
        tv.scrollRangeToVisible(caret)
    }
}

extension ComposeEditorController {
    /// Where the microphone puts words in this editor; nil before the editor is on screen.
    @MainActor func dictationSink() -> (any DictationSink)? {
        textView.map { TextViewDictationSink(textView: $0) }
    }
}
#endif
