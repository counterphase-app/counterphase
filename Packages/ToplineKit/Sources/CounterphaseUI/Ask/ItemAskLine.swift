// Ask about this item, at the foot of the summary callout (command placement, Marc, 7 December 2026). One quiet line,
// "Ask about this mail…", with the same magnifier and violet as "Ask about your mail" and "Ask anything", so every Ask
// in the app looks like one thing at three scopes. A click or A grows it in place into the panel (starters, turns, the
// field); Esc folds it back to the line and gives the keyboard back to the line. With a conversation kept it reads
// "Continue · 2 questions". No model call until a question is sent. Hidden with AI off; greyed, with the reason on
// hover, for a source whose terms restrict AI use. Where there is no callout (the Feeds web view, an item with no
// summary) it stands alone under the bar, on its own violet surface.

import SwiftUI
import CounterphaseCore
import CounterphaseModels

public struct ItemAskLine: View {
    @Environment(\.itemAsk) private var center
    var subject: KnowledgeSubject
    /// Outside a callout: its own violet surface.
    var standalone: Bool

    public init(_ subject: KnowledgeSubject, standalone: Bool = false) {
        self.subject = subject; self.standalone = standalone
    }

    /// Whether the line shows at all: a shell with Ask, and AI on.
    static func shows(_ center: ItemAskCenter?) -> Bool { center.map { !$0.aiOff } ?? false }

    public var body: some View {
        if let center, Self.shows(center) {
            ItemAskLineBody(center: center, subject: subject, standalone: standalone)
        }
    }

    /// The callout's footer for `subject`, or nil without Ask.
    @MainActor static func footer(_ subject: KnowledgeSubject, center: ItemAskCenter?) -> AnyView? {
        shows(center) ? AnyView(ItemAskLine(subject)) : nil
    }
}

struct ItemAskLineBody: View {
    @Environment(\.apPalette) private var p
    @Bindable var center: ItemAskCenter
    var subject: KnowledgeSubject
    var standalone: Bool
    @State private var hover = false
    @FocusState private var lineFocused: Bool

    private var kind: ItemAskKind { ItemAskCenter.kind(subject) }
    private var open: Bool { center.isOpen(subject.key) }

    var body: some View {
        Group {
            if open {
                ItemAskCard(center: center, subject: subject, framed: standalone)
            } else {
                line
            }
        }
        .onChange(of: open) { was, now in
            // Esc in the field folds the panel: the keyboard goes back to the line that opened it.
            if was, !now, TypingGuard.textHasKeyboard() { lineFocused = true }
        }
    }

    static func title(_ kind: ItemAskKind, questions: Int) -> String {
        questions > 0 ? ItemAskCopy.continueTitle(questions) : ItemAskCopy.menuTitle(kind)
    }

    private var line: some View {
        let blocked = subject.aiBlocked
        let questions = center.conversation(subject.key)?.turns.count ?? 0
        let title = Self.title(kind, questions: questions)
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        return Button { center.open(subject) } label: {
            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(blocked == nil ? p.voice : p.faint)
                Text(title)
                    .font(.system(size: 12.5 * APType.scale, weight: questions > 0 ? .medium : .regular))
                    .foregroundStyle(blocked != nil ? p.faint : hover ? p.ink : p.dim)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if blocked == nil { KeyCap("A") }
            }
            .padding(.vertical, standalone ? 7 : 4)
            .padding(.horizontal, standalone ? 11 : 0)
            .background(shape.fill(standalone ? p.voiceBackground : .clear))
            .overlay(shape.strokeBorder(standalone ? p.voiceLine : .clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(blocked != nil)
        .focusable(blocked == nil)
        .focused($lineFocused)
        .onHover { hover = $0 }
        .apHelp(blocked ?? (questions > 0 ? "Open the conversation about this \(kind.noun) again (A)"
                                          : ItemAskCopy.pillHelp(kind) + " (A)"))
        .accessibilityLabel(Text(title))
        .accessibilityHint(Text(blocked ?? "Key A. Opens a conversation about this \(kind.noun), under its summary"))
    }
}
