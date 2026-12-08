// R2-B §2: the one violet smart pill inside the callout and the `…` overflow (key `.`). An action that opens a page
// shows `↗ domain`; a tracked link is labelled "tracked". The fixed pills (Reply, Archive, Pin, Later) stay outside.

import SwiftUI
import CounterphaseCore
import CounterphaseModels
#if canImport(Translation)
import Translation
#endif

/// The smart pill and the overflow button for one mail.
struct SmartActionRow: View {
    @Environment(\.knowledgeActions) private var knowledge
    var actions: SmartActions
    var overflowShown: Binding<Bool>
    var run: (SmartAction) -> Void

    var body: some View {
        let actions = Self.offered(actions, handOver: knowledge?.canHandOver ?? false)
        HStack(spacing: 6) {
            if let primary = actions.primary {
                SmartPill(action: primary) { run(primary) }.layoutPriority(1)
            }
            if !actions.overflow.isEmpty {
                SmartOverflowButton(actions: actions.overflow, shown: overflowShown, run: run)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 2)
    }

    /// Hand to agent… only while it is offered (HandoverAvailability); never left in as a dead item.
    static func offered(_ actions: SmartActions, handOver: Bool) -> SmartActions {
        guard !handOver else { return actions }
        return SmartActions(primary: actions.primary?.kind == .handOver ? nil : actions.primary,
                            overflow: actions.overflow.filter { $0.kind != .handOver })
    }

    /// The row as the callout's accessory in Mail, or nil when there is nothing to offer.
    @MainActor static func accessory(_ item: MailItem, model: MailViewModel) -> AnyView? {
        guard let actions = model.insights[item.id]?.actions, !actions.isEmpty else { return nil }
        let shown = Binding(get: { model.overflowID == item.id }, set: { model.overflowID = $0 ? item.id : nil })
        return AnyView(SmartActionRow(actions: actions, overflowShown: shown) { model.smart($0, on: item) })
    }
}

/// "View case · enact.co.uk ↗" in Counterphase's violet.
struct SmartPill: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: SmartAction
    var run: () -> Void

    var body: some View {
        Button(action: run) {
            HStack(spacing: 5) {
                Image(systemName: SmartActionText.symbol(action)).font(.system(size: 11, weight: .semibold))
                Text(action.title).font(APType.pill).fontWeight(.medium).lineLimit(1).fixedSize()
                if let d = action.pillDomain {
                    Text("· " + d).font(APType.meta).opacity(0.8).lineLimit(1).truncationMode(.middle)
                }
                if action.callsOut { Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .bold)).opacity(0.8) }
            }
            .lineLimit(1)
            .foregroundStyle(p.voice)
            .padding(.horizontal, 11)
            .padding(.vertical, 4)
            .background(Capsule().fill(p.voice.opacity(hover ? 0.2 : 0.13)))
            .overlay(Capsule().strokeBorder(p.voice.opacity(0.45), lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(SmartActionText.help(action))
        .accessibilityLabel(Text(SmartActionText.spoken(action)))
    }
}

/// The `…` button; its popover lists the other actions. `.` opens it for the current mail.
struct SmartOverflowButton: View {
    @Environment(\.apPalette) private var p
    var actions: [SmartAction]
    var shown: Binding<Bool>
    var run: (SmartAction) -> Void

    var body: some View {
        Button { shown.wrappedValue.toggle() } label: {
            Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold))
            .frame(height: 16)
            .foregroundStyle(p.voice)
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(Capsule().fill(p.voice.opacity(0.07)))
            .overlay(Capsule().strokeBorder(p.voice.opacity(0.3), lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .help("More actions (.)")
        .accessibilityLabel(Text("More actions"))
        .accessibilityHint(Text("Key ."))
        .popover(isPresented: shown, arrowEdge: .bottom) {
            SmartOverflowList(actions: actions) { a in shown.wrappedValue = false; run(a) }
        }
    }
}

struct SmartOverflowList: View {
    @Environment(\.apPalette) private var p
    var actions: [SmartAction]
    var run: (SmartAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(actions) { a in
                Button { run(a) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: SmartActionText.symbol(a)).frame(width: 16).foregroundStyle(p.voice)
                        Text(a.title).foregroundStyle(p.ink).lineLimit(1)
                        if a.tracked { CategoryChip("tracked", hue: .amber) }
                        Spacer(minLength: 12)
                        if let d = a.pillDomain { Text(d + " ↗").foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle) }
                    }
                    .font(.system(size: 13))
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(SmartActionText.help(a))
            }
        }
        .padding(6)
        .frame(minWidth: 240)
    }
}

enum SmartActionText {
    static func symbol(_ a: SmartAction) -> String {
        switch a.kind {
        case .copyCode, .copyLink: "doc.on.doc"
        case .openLink: "arrow.up.right.square"
        case .translate: "character.bubble"
        case .read: "book"
        case .saveMarkdown: "square.and.arrow.down"
        case .listen: "speaker.wave.2"
        case .addToCalendar: "calendar.badge.plus"
        case .remindMe: "bell"
        case .summarise: "text.append"          // R4
        case .handOver: "arrow.up.forward.app"  // R4
        }
    }

    static func help(_ a: SmartAction) -> String {
        switch a.kind {
        case .openLink: a.tracked ? "Opens a click-tracking link in your browser; the sender learns you clicked." : "Opens this page in your browser"
        case .translate: "Translates on this Mac with Apple's Translation"
        case .listen: "Reads the mail aloud on this Mac"
        case .saveMarkdown: "Saves the text as a Markdown file in a folder you choose"
        case .addToCalendar: "Hands the invitation to Calendar"
        case .remindMe: "Adds a reminder in Reminders"
        default: a.title
        }
    }

    static func spoken(_ a: SmartAction) -> String {
        a.callsOut ? "\(a.title), opens \(a.destination ?? "a web page")" : a.title
    }
}

/// Apple's Translation sheet over the reader, on this Mac (R2-B "Translate"). The original stays underneath, so
/// closing the sheet is "Show original".
struct OnDeviceTranslation: ViewModifier {
    var model: MailViewModel
    var itemID: Int64

    func body(content: Content) -> some View {
        #if canImport(Translation) && os(macOS)
        let text = model.translation?.id == itemID ? model.translation?.text : nil
        let shown = Binding(get: { text != nil }, set: { if !$0 { model.endTranslation() } })
        content.translationPresentation(isPresented: shown, text: text ?? "")
        #else
        content
        #endif
    }
}
