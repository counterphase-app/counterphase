// The in-reader Ask panel (8 December 2026): under the summary callout, in the reader column, not a sheet or popup.
// Header (wave mark, "Ask about this mail", Clear, ✕), the quiet injection notice when the item is flagged, the turns
// (your question in violet, the answer in plain text, working dots while it writes), the starter chips not yet used,
// then the field. Titles are short; what each control does is on hover. Esc in an empty field folds the panel.

import SwiftUI
import CounterphaseCore
import CounterphaseModels

private struct ItemAskKey: EnvironmentKey {
    static let defaultValue: ItemAskCenter? = nil
}

extension EnvironmentValues {
    /// Ask about this item (the shell's `ItemAskCenter`); nil in previews without a shell, which hides the verb.
    public var itemAsk: ItemAskCenter? {
        get { self[ItemAskKey.self] }
        set { self[ItemAskKey.self] = newValue }
    }
}

extension ActionCommand {
    /// Ask (A): a chat about the open item, under its summary.
    public static let ask = ActionCommand("ask", "Ask", symbol: "bubble.left.and.text.bubble.right", key: "A",
                                          help: "Ask about this item and talk it through. Answers come only from what it says",
                                          group: .counterphase)
}

enum ItemAskCopy {
    static func title(_ kind: ItemAskKind) -> String { "Ask about this \(kind.noun)" }
    /// The line on the summary and the menu entry: "Ask about this mail…".
    static func menuTitle(_ kind: ItemAskKind) -> String { "Ask about this \(kind.noun)…" }
    /// The line once a conversation is kept: "Continue · 2 questions".
    static func continueTitle(_ questions: Int) -> String { "Continue · \(questions) \(questions == 1 ? "question" : "questions")" }
    static func help(_ kind: ItemAskKind) -> String {
        "Answers come only from this \(kind.noun). Or say what to do: \(requests(kind)). Nothing is sent or added without you. Kept until you clear it or quit"
    }
    /// What the field takes beside a question, by kind.
    static func requests(_ kind: ItemAskKind) -> String {
        kind == .mail ? "add a reminder, add to calendar, reply saying…, forward to…" : "email this to…, remind me to read this…, add to calendar"
    }
    static func pillHelp(_ kind: ItemAskKind) -> String {
        "Ask about this \(kind.noun) and talk it through. Answers come only from what it says"
    }
    static func working(_ kind: ItemAskKind) -> String { "Reading the \(kind.noun)…" }
    static let flaggedLine = "Ask still works: the model can only answer. Only your own words open a reminder, a reply or an email."
}

/// The panel for one item. Shows nothing until Ask is opened for it.
public struct ItemAskPanel: View {
    @Environment(\.itemAsk) private var center
    var subject: KnowledgeSubject
    var insets: EdgeInsets

    public init(_ subject: KnowledgeSubject, insets: EdgeInsets = EdgeInsets()) {
        self.subject = subject; self.insets = insets
    }

    public var body: some View {
        if let center, center.isOpen(subject.key) {
            ItemAskCard(center: center, subject: subject)
                .padding(insets)
                .transition(.opacity)
        }
    }
}

struct ItemAskCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.openSettingsPane) private var openSettingsPane
    @Bindable var center: ItemAskCenter
    var subject: KnowledgeSubject
    /// Its own violet card; false inside the summary callout, which is the card (Ask/ItemAskLine.swift).
    var framed = true
    /// How tall the turns may grow before they scroll inside the card.
    var turnsHeight: CGFloat = 340
    @State private var turnsContent: CGFloat = 0
    @State private var focusToken = 0

    private var kind: ItemAskKind { ItemAskCenter.kind(subject) }
    private var convo: ItemAskCenter.Conversation? { center.conversation(subject.key) }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            header
            if let a = convo?.assessment, a.isFlagged {
                InjectionWarningBanner(assessment: a, line: ItemAskCopy.flaggedLine)
            }
            if let turns = convo?.turns, !turns.isEmpty { turnsView(turns) }
            starters
            field
        }
        .padding(.vertical, framed ? 11 : 2).padding(.horizontal, framed ? 13 : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(shape.fill(framed ? p.voiceBackground : .clear))
        .overlay(shape.strokeBorder(framed ? p.voiceLine : .clear, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(ItemAskCopy.title(kind)))
    }

    private var header: some View {
        HStack(spacing: 6) {
            WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 12, height: 12)
            Text(ItemAskCopy.title(kind))
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(p.voice)
                .lineLimit(1)
                .apHelp(ItemAskCopy.help(kind))
            Spacer(minLength: 4)
            if !(convo?.turns.isEmpty ?? true) {
                FeedChatChip(title: "Clear", symbol: "arrow.counterclockwise",
                             help: "Forget this conversation and start again") { center.clear(subject.key) }
            }
            Button { center.close(subject.key) } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(p.faint)
                    .frame(width: 18, height: 18)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Fold away (Esc). The conversation is kept until you clear it")
            .accessibilityLabel(Text("Close Ask"))
        }
    }

    @ViewBuilder private func turnsView(_ turns: [ItemAskCenter.Turn]) -> some View {
        let list = VStack(alignment: .leading, spacing: 12) {
            ForEach(turns) { turn in
                ItemAskTurnView(turn: turn, kind: kind, openSettings: openSettingsPane.map { open in { open(.models) } })
                    .id(turn.id)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if staticRendering {
            list
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    list.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { turnsContent = $0 }
                }
                .frame(height: min(max(turnsContent, 1), turnsHeight))
                .scrollBounceBehavior(.basedOnSize)
                .onChange(of: turns.last?.state) { _, _ in
                    if let last = turns.last?.id { proxy.scrollTo(last, anchor: .bottom) }
                }
                .onChange(of: turns.count) { _, _ in
                    if let last = turns.last?.id { withAnimation(.snappy(duration: 0.2)) { proxy.scrollTo(last, anchor: .bottom) } }
                }
            }
        }
    }

    @ViewBuilder private var starters: some View {
        let asked = convo?.asked ?? []
        let chips = ItemAskStarter.offered(for: kind).filter { !asked.contains($0) }
        if !chips.isEmpty {
            HStack(spacing: 6) {
                ForEach(chips) { starter in
                    FeedChatChip(title: starter.title, symbol: Self.symbol(starter), help: starter.help) {
                        center.ask(subject, starter: starter)
                    }
                    .disabled(center.isWorking(subject.key))
                }
                Spacer(minLength: 0)
            }
        }
    }

    static func symbol(_ s: ItemAskStarter) -> String {
        switch s {
        case .keyPoints: "list.bullet"
        case .whatsNew: "sparkles"
        case .whatToDo: "checklist"
        case .explainSimply: "lightbulb"
        }
    }

    private var field: some View {
        let draft = Binding(get: { center.drafts[subject.key] ?? "" }, set: { center.drafts[subject.key] = $0 })
        let followUp = !(convo?.turns.isEmpty ?? true)
        let card = Binding(get: { center.quickAddKey == subject.key }, set: { if !$0, center.quickAddKey == subject.key { center.quickAddKey = nil } })
        return AskInputField(text: draft, title: center.awaitingAction.contains(subject.key) ? "Answer to finish…"
                                                 : followUp ? "Ask a follow-up…" : "Ask, or say what to do with it…",
                             tint: p.voice, isWorking: center.isWorking(subject.key),
                             helpText: ItemAskCopy.help(kind),
                             onSubmit: { center.ask(subject) },
                             onEscape: { center.close(subject.key); return true },
                             focusToken: focusToken)
            // "add a reminder for 18 Feb": Agenda's quick-add card, on the field. Closing it adds nothing.
            .quickAddCard(center.quickAdd?(), isPresented: card)
            .task(id: center.pendingFocus) {
                guard !staticRendering, center.pendingFocus == subject.key else { return }
                center.pendingFocus = nil
                focusToken += 1
            }
    }
}

/// One exchange: the question in violet, then the answer (or the working line, or why it failed).
struct ItemAskTurnView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.podcastPlayer) private var podcast
    var turn: ItemAskCenter.Turn
    var kind: ItemAskKind
    var openSettings: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(turn.label)
                .font(.system(size: 12.5 * APType.scale, weight: .semibold))
                .foregroundStyle(p.voice)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            switch turn.state {
            case .working(let partial):
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if partial.isEmpty {
                        Text(ItemAskCopy.working(kind)).font(APType.row.italic()).foregroundStyle(p.dim)
                    } else {
                        Text(verbatim: partial)
                            .font(APType.voice).foregroundStyle(p.text).lineSpacing(5)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    WorkingDots(tint: p.voice)
                }
            case .answered(let text):
                Text(ItemAskAnswerText.attributed(text, link: p.voice, linkTimestamps: podcast != nil))
                    .font(APType.voice).foregroundStyle(p.text).lineSpacing(5)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .environment(\.openURL, OpenURLAction { url in
                        if url.scheme == "counterphase-seek", let sec = url.host.flatMap(Double.init), let podcast {
                            podcast.seek(to: sec)
                            return .handled
                        }
                        return SafeOpen.action(url, provenance: .untrusted)
                    })
            case .failed(let why):
                HStack(spacing: 10) {
                    Text(why).font(APType.meta).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                    if let openSettings, why == ItemAskCenter.noModelText {
                        PillButton("Open Settings", compact: true, action: openSettings)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// An answer as text with its web links (and podcast timestamps like `[14:20]`) clickable. Only links the item holds
/// survive `ItemAskOutput`; a click on a web link still goes through LinkPolicy (`SafeOpen`, untrusted provenance).
enum ItemAskAnswerText {
    static func attributed(_ text: String, link: Color, linkTimestamps: Bool = false) -> AttributedString {
        var out = AttributedString(text)
        if text.contains("http"), let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) {
            let ns = text as NSString
            for m in detector.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
                guard let url = m.url, url.scheme == "https" || url.scheme == "http",
                      let r = Range(m.range, in: text), let ar = Range(r, in: out) else { continue }
                out[ar].link = url
                out[ar].foregroundColor = link
            }
        }
        if linkTimestamps {
            for m in PodcastTranscriptPrompt.timestampMatches(in: text) {
                guard let ar = Range(m.range, in: out),
                      let url = URL(string: "counterphase-seek://\(Int(m.seconds.rounded()))") else { continue }
                out[ar].link = url
                out[ar].foregroundColor = link
            }
        }
        return out
    }
}
