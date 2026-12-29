// The Brief's agent cards, quick reply (AgentQuickReply.swift): a one-line field with Send (⌘↩, or ↩ in the field) that
// appears on hover or focus, the request's options as pills when it has them, and afterwards one line: "Sending to
// Muse…  Undo", then "Replied · 14:05". Calm by design: no thread, no history; the conversation is in Agents.

import SwiftUI
import CounterphaseCore

struct BriefQuickReply: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var status: AgentStatus
    /// The card is hovered or has the keyboard.
    var active: Bool
    /// On the Brief (the card leaves after a reply); false on the Agents page.
    var inBrief = true
    @FocusState private var typing: Bool
    @State private var problem: String?

    private var text: Binding<String> {
        Binding(get: { model.page.quickText[status.id] ?? "" }, set: { model.page.quickText[status.id] = $0.isEmpty ? nil : $0 })
    }

    var body: some View {
        if let route = model.quickReplyRoute(status) {
            let state = model.quickReplyState(status)
            VStack(alignment: .leading, spacing: 6) {
                switch state {
                case .waiting?, .sending?:
                    sendingLine(route, canUndo: state == .waiting)
                case .replied(let at)?:
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.agents)
                        Text(repliedLine(route, at: at))
                            .font(APType.chip.monospacedDigit()).foregroundStyle(p.agents)
                    }
                    .apHelp(repliedHelp(route))
                    .accessibilityElement(children: .combine)
                case .failed(let why)?:
                    field(route)
                    Text(why).font(.system(size: 12)).foregroundStyle(p.overdue).lineLimit(2)
                case nil:
                    if active || typing || !text.wrappedValue.isEmpty || model.quickChoice(status) != nil { field(route) }
                }
                if let problem, state == nil {
                    Text(problem).font(.system(size: 12)).foregroundStyle(p.overdue).lineLimit(2)
                }
            }
        }
    }

    private func sendingLine(_ route: QuickReplyRoute, canUndo: Bool) -> some View {
        HStack(spacing: 8) {
            WorkingDots(tint: p.agents, size: 3.5)
            Text("Sending to \(route.app)…").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
            Spacer(minLength: 6)
            if canUndo {
                PillButton("Undo", primary: p.agents, compact: true, help: "Nothing has gone yet. Undo puts your words back.") {
                    model.undoQuickReply(status)
                }
            }
        }
    }

    @ViewBuilder private func field(_ route: QuickReplyRoute) -> some View {
        let options = model.quickOptions(status)
        if !options.isEmpty {
            FlowRow(spacing: 5) {
                ForEach(Array(options.enumerated()), id: \.offset) { _, o in
                    let chosen = model.quickChoice(status) == o.label
                    Button { model.quickChoose(o.label, on: status) } label: {
                        Text(o.label).font(.system(size: 12, weight: chosen ? .semibold : .medium)).foregroundStyle(p.ink).lineLimit(1)
                            .padding(.horizontal, 9).padding(.vertical, 4)
                            .background(Capsule().fill(chosen ? p.agents.opacity(0.16) : p.agents.opacity(0.06)))
                            .overlay(Capsule().strokeBorder(chosen ? p.agents : p.line, lineWidth: chosen ? 1.5 : 1))
                    }
                    .buttonStyle(.plain)
                    .apHelp(o.description.map { "\(o.label): \($0). Choosing doesn't send; Send does." } ?? "Choosing doesn't send; Send does.")
                    .accessibilityAddTraits(chosen ? .isSelected : [])
                }
            }
        }
        HStack(spacing: 8) {
            Group {
                if staticRendering {
                    Text(text.wrappedValue.isEmpty ? placeholder(route) : text.wrappedValue)
                        .foregroundStyle(text.wrappedValue.isEmpty ? p.faint : p.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    TextField(placeholder(route), text: text)
                        .textFieldStyle(.plain)
                        .focused($typing)
                        .onSubmit(send)
                        .onKeyPress(.return, phases: .down) { press in
                            guard press.modifiers.contains(.command) else { return .ignored }
                            send()
                            return .handled
                        }
                        .onExitCommand { typing = false }
                }
            }
            .font(.system(size: 13))
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.agents.opacity(0.06)))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(typing ? p.agents.opacity(0.6) : p.line))
            .accessibilityLabel(Text("Quick reply to \(route.app)"))
            PillButton(route.isPaste ? "Copy and open" : "Send", key: "⌘↩", primary: model.canQuickReply(status) ? p.agents : nil, compact: true, help: sendHelp(route)) { send() }
                .disabled(!model.canQuickReply(status))
                .opacity(model.canQuickReply(status) ? 1 : 0.55)
        }
    }

    private func repliedLine(_ route: QuickReplyRoute, at: Date) -> String {
        let clock = AgentsModel.clock(at, now: model.now(), calendar: model.calendar)
        if case .paste(let app) = route { return "Copied · paste it in \(app)" }
        return "Replied · " + clock
    }

    private func repliedHelp(_ route: QuickReplyRoute) -> String {
        let leaves = inBrief ? " This card leaves on the next refresh." : ""
        if case .paste(let app) = route { return "Your words are on the clipboard and \(app) is open: paste them there." + leaves }
        return "Your reply went to \(route.app)." + leaves
    }

    private func placeholder(_ route: QuickReplyRoute) -> String {
        switch route {
        case .paste(let app): "Type your answer, then paste it in \(app)…"
        case .email: "Reply to \(route.app) by email…"
        case .answer(_, let r): r.questions.first?.options.isEmpty == false ? "Or say something else…" : "Reply to \(route.app)…"
        }
    }

    private func sendHelp(_ route: QuickReplyRoute) -> String {
        switch route {
        case .email(let r, let thread):
            "Emails \(r.name) at \(r.address)\(thread == nil ? "" : ", in the thread of this update"). You have a few seconds to undo."
        case .answer(let reply, _):
            "Sends your answer to \(reply.app). You have 5 seconds to undo."
        case .paste(let app):
            "\(app) can't take a message from Counterphase: this copies your words and opens \(app) to paste them."
        }
    }

    private func send() {
        problem = model.quickReply(status)
        if problem == nil { typing = false }
    }
}

/// A Brief agent card: a click anywhere outside its controls, or ↩ while it has the keyboard, opens it in Agents.
struct BriefCardOpen: ViewModifier {
    var enabled: Bool
    var focused: FocusState<Bool>.Binding
    @Binding var hover: Bool
    /// E while the card has the keyboard (and no field does): Dismiss, with Undo.
    var dismiss: (() -> Void)? = nil
    var open: () -> Void

    func body(content: Content) -> some View {
        if enabled {
            content
                .contentShape(Rectangle())
                .onTapGesture(perform: open)
                .onHover { hover = $0 }
                .focusable()
                .focused(focused)
                .focusEffectDisabled()
                .onKeyPress(.return, phases: .down) { press in
                    guard focused.wrappedValue, press.modifiers.isEmpty else { return .ignored }
                    open()
                    return .handled
                }
                .onKeyPress(characters: CharacterSet(charactersIn: "eE"), phases: .down) { press in
                    guard focused.wrappedValue, let dismiss, press.modifiers.isEmpty || press.modifiers == .shift else { return .ignored }
                    dismiss()
                    return .handled
                }
                .accessibilityAction(named: Text("Open in Agents"), open)
                .apHelp("Click or press Return to open it in Agents")
        } else {
            content
        }
    }
}
