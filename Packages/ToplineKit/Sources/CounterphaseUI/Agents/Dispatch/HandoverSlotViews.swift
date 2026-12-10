// Hand to agent, inline (docs/proposals/2026-12-06-hand-to-agent-inline.md). Every item has one hand-over slot, in the
// place where the item already is: under the action bar in a reader, inside a Brief card, under a row. The slot shows
// one thing at a time: the composer, then a one-line strip (sending, working, answered, what a coding hand-over did),
// then the answer, read in place. Nothing floats and nothing covers the item. While idle the slot draws nothing.
//
// Colour: composing and working are the agents' indigo; an answer is the app's violet (owner, 6 December 2026).

import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseDispatch
import CounterphaseStore

public enum HandoverDensity: Sendable, Hashable {
    /// Readers and Brief cards.
    case regular
    /// Under a Brief row, in the Agenda popover, under a Reminders row: one line of field to start, tighter paddings.
    case compact
}

// MARK: - Strip content

/// What the strip says and offers. Pure, so every state's words are tested without a view.
public struct HandoverStripContent: Hashable, Sendable {
    public enum Tone: Hashable, Sendable { case working, answered, quiet, problem }
    public enum Action: Hashable, Sendable {
        case read, openInAgents, viewInAgents, retry(String), editRequest, askAgain, openAgain, showFile, fixFolder(String), undo

        public var title: String {
            switch self {
            case .read: "Read"
            case .openInAgents: "Open in Agents"
            case .viewInAgents: "View in Agents"
            case .retry(let label): label
            case .editRequest: "Edit request"
            case .askAgain: "Ask again"
            case .openAgain: "Open again"
            case .showFile: "Show file"
            case .fixFolder(let label): label
            case .undo: "Undo"
            }
        }
    }

    public var text: String
    public var tone: Tone
    public var symbol: String
    public var dots = false
    /// "Sent 11:51".
    public var time: String?
    /// An answer not read yet.
    public var new = false
    /// At most two.
    public var actions: [Action] = []

    public static func sending(_ agent: String) -> HandoverStripContent {
        HandoverStripContent(text: "Sending to \(agent)…", tone: .working, symbol: "paperplane", dots: true)
    }

    /// A personal agent's request. `retryLabel` is the outbox's own word for what a click does (Retry, Send again,
    /// Send anyway), nil when nothing can be resent.
    public static func request(_ cue: AgentRequestCue, viewed: Bool, retryLabel: String?, now: Date, calendar: Calendar = .current) -> HandoverStripContent {
        let time = "Sent " + AgentRequestText.time(cue.sent, now: now, calendar: calendar)
        switch cue.phase {
        case .sending:
            return HandoverStripContent(text: cue.stripText, tone: cue.retrying ? .quiet : .working, symbol: cue.retrying ? "clock" : "paperplane",
                                        dots: !cue.retrying, actions: cue.retrying ? [.retry("Retry now")] : [])
        case .working:
            return HandoverStripContent(text: cue.stripText, tone: .working, symbol: "paperplane", dots: true, time: time, actions: [.viewInAgents])
        case .answered:
            return HandoverStripContent(text: cue.stripText, tone: .answered, symbol: "text.bubble", time: nil, new: !viewed,
                                        actions: [.read, .openInAgents])
        case .couldNotFinish:
            return HandoverStripContent(text: cue.stripText, tone: .problem, symbol: "exclamationmark.bubble", actions: [.askAgain, .viewInAgents])
        case .notSent:
            return HandoverStripContent(text: cue.stripText, tone: .problem, symbol: "exclamationmark.circle",
                                        actions: (retryLabel.map { [.retry($0)] } ?? []) + [.editRequest])
        case .check:
            return HandoverStripContent(text: cue.stripText, tone: .problem, symbol: "questionmark.circle",
                                        actions: (retryLabel.map { [.retry($0)] } ?? []) + [.viewInAgents])
        }
    }

    /// A coding hand-over: exactly what happened. A fallback (something copied for the reader to paste) is never "done".
    public static func receipt(_ r: HandoverSlotReceipt) -> HandoverStripContent {
        let name = r.target == .other ? "the agent folder" : r.target.label
        switch r.receipt.status {
        case .opened:
            let place = r.receipt.via?.place ?? name
            // T3 Code says whether it landed in the project or the reader chooses it there.
            let t3 = r.receipt.via == .t3Code ? r.receipt.lines.first { if case .opened = $0 { true } else { false } }?.text : nil
            let opened = t3 ?? ((r.receipt.file == nil ? "Opened " : "Saved the hand-over and opened ") + place)
            return HandoverStripContent(text: opened + ". " + HandoverReceipt.nothingRuns + ".",
                                        tone: .working, symbol: "arrow.up.forward.app",
                                        actions: [.openAgain] + (r.receipt.file == nil ? [] : [.showFile]))
        case .saved:
            return HandoverStripContent(text: "Saved the hand-over. An agent watching the folder picks it up.", tone: .working,
                                        symbol: "doc.badge.plus", actions: [.showFile])
        case .failed:
            return HandoverStripContent(text: r.receipt.summary.isEmpty ? "Nothing was handed over." : r.receipt.summary, tone: .problem,
                                        symbol: "exclamationmark.circle", actions: r.receipt.failure.map { [.fixFolder($0.action)] } ?? [])
        default:
            // Copied: the command, the request or the item is on the clipboard for the reader to paste.
            let again: [Action] = r.receipt.link != nil || r.receipt.app != nil ? [.openAgain] : []
            let plain = r.target == .clipboard ? "Copied. Paste it where you want it." : "Copied for \(name). Paste it there."
            return HandoverStripContent(text: r.receipt.summary.isEmpty ? plain : r.receipt.summary,
                                        tone: .quiet, symbol: "doc.on.clipboard", actions: again + (r.receipt.file == nil ? [] : [.showFile]))
        }
    }

    /// A hand-over to an email agent: the undo pause, then sent (it answers when it checks its mail), or not sent.
    public static func email(_ send: AgentEmailSend, problem: String? = nil) -> HandoverStripContent {
        switch send.state {
        case .waiting:
            return HandoverStripContent(text: "Emailing \(send.name) in a moment", tone: .working, symbol: "envelope", dots: true,
                                        actions: [.undo])
        case .sending:
            return HandoverStripContent(text: "Emailing \(send.name)…", tone: .working, symbol: "envelope", dots: true)
        case .sent:
            return HandoverStripContent(text: "Emailed \(send.name). It answers when it checks its mail.", tone: .working, symbol: "envelope")
        case .failed:
            return HandoverStripContent(text: problem ?? send.stateLine, tone: .problem, symbol: "exclamationmark.circle",
                                        actions: [.retry("Retry"), .editRequest])
        case .uncertain:
            return HandoverStripContent(text: send.stateLine, tone: .problem, symbol: "questionmark.circle")
        }
    }

    /// The strip for a slot's state; nil while idle or composing.
    @MainActor public static func of(_ state: HandoverSlotState, model: AgentSendModel) -> HandoverStripContent? {
        switch state {
        case .idle, .composing: return nil
        case .sending(let agent): return sending(agent)
        case .receipt(let r): return receipt(r)
        case .email(let send): return email(send, problem: model.actionProblems[send.id])
        case .request(let cue):
            let row = model.log.first { $0.id == cue.sendID }
            var content = request(cue, viewed: model.isViewed(cue.sendID),
                                  retryLabel: row?.action(now: model.now(), connection: row.flatMap { model.connection($0.agent) }), now: model.now())
            if let problem = model.actionProblems[cue.sendID] { content.text = problem; content.tone = .problem }
            return content
        }
    }
}

// MARK: - The slot

/// One item's hand-over slot. Put it where the item is; it draws nothing until there is something to show.
public struct HandoverSlot: View {
    @Environment(\.agentRequests) private var model
    @Environment(\.knowledgeCenter) private var center
    var subject: KnowledgeSubject?
    var slot: String
    var density: HandoverDensity
    /// Space around the slot, used only while it shows something.
    var insets: EdgeInsets

    /// An item's slot.
    public init(_ subject: KnowledgeSubject, density: HandoverDensity = .regular, insets: EdgeInsets = EdgeInsets()) {
        self.subject = subject; slot = subject.key; self.density = density; self.insets = insets
    }

    /// A slot without an item (the Brief's "Ask an agent" line).
    public init(prompt slot: String, density: HandoverDensity = .compact, insets: EdgeInsets = EdgeInsets()) {
        subject = nil; self.slot = slot; self.density = density; self.insets = insets
    }

    public var body: some View {
        if let model {
            let state = model.slotState(slot)
            Group {
                // A click inside the slot is the slot's own: the row or card under it does not open.
                if state != .idle { shown(state, model).contentShape(Rectangle()).onTapGesture {}.padding(insets) }
            }
            .transition(.opacity)
            .animation(.snappy(duration: 0.22), value: state)
            // The reader moved on: a coding receipt leaves the slot; the item keeps its "Handed to …" chip.
            .onDisappear { model.dismissReceipt(slot: slot) }
        }
    }

    @ViewBuilder private func shown(_ state: HandoverSlotState, _ model: AgentSendModel) -> some View {
        switch state {
                case .idle: EmptyView()
                case .composing:
                    if let session = model.session { HandoverComposerView(model: model, session: session, density: density) }
                case .sending, .receipt, .email:
                    if let content = HandoverStripContent.of(state, model: model) { strip(content, model) }
                case .request(let cue):
                    if cue.phase == .answered, model.answersOpen.contains(slot) {
                        HandoverAnswerView(model: model, sendID: cue.sendID, slot: slot, density: density, isMail: subject?.kind == .mail,
                                           followUp: { act(.askAgain, model, followUp: true) })
                    } else if let content = HandoverStripContent.of(state, model: model) {
                        strip(content, model)
                    }
                }
    }

    private func strip(_ content: HandoverStripContent, _ model: AgentSendModel) -> some View {
        HandoverStrip(content: content, density: density) { act($0, model) }
    }

    /// The item as a hand-over carries it, for the actions that open the composer again.
    private func item() -> HandoverItem? {
        guard let subject else { return nil }
        return center?.handoverItem(center?.services.enrich(subject) ?? subject) ?? HandoverItem(subject: subject)
    }

    private func act(_ action: HandoverStripContent.Action, _ model: AgentSendModel, followUp: Bool = false) {
        if case .email(let send) = model.slotState(slot) {
            switch action {
            case .undo: model.undoEmail(slot: slot, item: item())
            case .retry: model.retryEmail(slot: slot)
            case .editRequest: model.compose(item(), slot: slot, target: .email(send.agent))
            default: break
            }
            return
        }
        let sendID: String? = if case .request(let cue) = model.slotState(slot) { cue.sendID } else { nil }
        switch action {
        case .read: model.setAnswerOpen(true, slot: slot)
        case .openInAgents, .viewInAgents: if let sendID { model.view(sendID) }
        case .retry: if let sendID { model.act(sendID) }
        case .openAgain: model.openAgain(slot: slot)
        case .showFile: model.revealFile(slot: slot)
        case .fixFolder: Task { await model.fixFolder(slot: slot, item: item()) }
        case .undo: break
        case .editRequest, .askAgain:
            let row = sendID.flatMap { id in model.log.first { $0.id == id } }
            if followUp, let row {
                let cue = model.cue(row)
                model.compose(item(), slot: slot, target: .agent(row.agent),
                              placeholder: "Follow up on " + AgentRequestText.quoted(cue.line ?? cue.title, max: 44))
            } else {
                // The same request, ready to change and send again.
                let session = model.compose(item(), slot: slot, target: row.map { .agent($0.agent) })
                if session.prompt.isEmpty, let row {
                    let stored = ((try? model.store.dispatchBody(row.id)) ?? nil) ?? Data()
                    session.prompt = DispatchPacket.read(stored).prompt ?? row.title
                }
            }
        }
    }
}

// MARK: - Strip

/// One line in the slot: a glyph, where the request stands, dots while something runs, the time, at most two actions.
struct HandoverStrip: View {
    @Environment(\.apPalette) private var p
    var content: HandoverStripContent
    var density: HandoverDensity
    var act: (HandoverStripContent.Action) -> Void

    private var tint: Color {
        switch content.tone {
        case .working: p.agents
        case .answered: p.voice
        case .quiet: p.dim
        case .problem: p.overdue
        }
    }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: content.symbol).font(.system(size: 12, weight: .medium)).foregroundStyle(tint).frame(width: 16)
            Text(content.text).font(.system(size: density == .compact ? 12.5 : 13)).foregroundStyle(content.tone == .problem ? p.text : p.ink)
                .lineLimit(1).truncationMode(.tail)
                .apHelp(content.text)
            if content.dots { WorkingDots(tint: tint, size: 4) }
            if content.new {
                Text("New").font(APType.chip.weight(.semibold)).foregroundStyle(p.voice)
                    .padding(.horizontal, 6).padding(.vertical, 1).background(Capsule().fill(p.voice.opacity(0.14))).fixedSize()
                    .apHelp("You haven't read this answer yet.")
            }
            Spacer(minLength: 4)
            if let time = content.time, density == .regular {
                Text(time).font(APType.chip.monospacedDigit()).foregroundStyle(p.faint).fixedSize()
            }
            ForEach(Array(content.actions.prefix(2).enumerated()), id: \.offset) { n, action in
                PillButton(action.title, primary: n == 0 && content.tone != .quiet ? tint : nil, compact: true) { act(action) }
                    .fixedSize()
                    .apHelp(Self.help(action))
            }
        }
        .padding(.horizontal, 10)
        .frame(height: density == .compact ? 30 : 34)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(tint.opacity(content.tone == .problem ? 0.07 : 0.09)))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(tint.opacity(0.22)))
        .accessibilityElement(children: .contain)
    }

    static func help(_ a: HandoverStripContent.Action) -> String {
        switch a {
        case .read: "Read the answer here (↩)"
        case .openInAgents: "The answer on the Agents page, with the earlier ones"
        case .viewInAgents: "This request on the Agents page"
        case .retry(let label): label == DispatchSend.sendAnywayLabel ? "The agent's address changed. Send it to the new address" : "Send the same request again"
        case .editRequest: "Open the request to change it"
        case .askAgain: "Open the same request, ready to send again"
        case .openAgain: "Opens the agent again with the same request. Nothing runs until you press Return there"
        case .showFile: "Shows the hand-over file in Finder"
        case .fixFolder: "Choose the folder again, then hand over"
        case .undo: "Takes it back. Nothing has been sent yet"
        }
    }
}

/// One row that scrolls sideways rather than wrapping (chips, switches, an answer's buttons). An image render draws no
/// scroll view: the row itself, clipped at the edge.
struct SidewaysRow<Content: View>: View {
    @Environment(\.apStaticRendering) private var staticRendering
    @ViewBuilder var content: Content

    var body: some View {
        if staticRendering {
            content.fixedSize().frame(minWidth: 0, maxWidth: .infinity, alignment: .leading).clipped()
        } else {
            ScrollView(.horizontal, showsIndicators: false) { content }
        }
    }
}

// MARK: - Composer

struct HandoverComposerView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: AgentSendModel
    @Bindable var session: HandoverSession
    var density: HandoverDensity

    enum Field: Hashable { case field, agent, chip(Int), line, send }
    @FocusState private var focus: Field?

    private var compact: Bool { density == .compact }
    private var chips: [HandoverSuggestion] { session.suggestions.filter { $0.offered(to: session.target) } }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 6 : 8) {
            header
            if session.flagged, let a = session.safety?.assessment {
                InjectionWarningBanner(assessment: a, line: session.awaitingConfirm ? HandoverGate.blockedLine : nil)
            }
            field
            if !chips.isEmpty { suggestions }
            if let problem = session.problem {
                Text(problem).font(.system(size: 12)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
            }
            foot
            if session.item != nil, let fit = session.fitLine { fitRow(fit) }
            if session.drawerOpen, session.item != nil { WhatGoesDrawer(session: session) }
        }
        .padding(compact ? 10 : 12)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.agents.opacity(0.45)))
        .task(id: session.slot) { await model.loadDestinations() }
        .onAppear { focus = .field }
        .onChange(of: session.focusRequest) { _, _ in focus = .field }
        .onExitCommand { model.closeComposer() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("Hand to agent"))
    }

    // The agent, one pill; for a coding agent, where it opens.
    private var header: some View {
        HStack(spacing: 6) {
            Image(systemName: ActionCommand.handOver.symbol).font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents)
            Text(session.item == nil ? "Ask" : "Hand to").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim).fixedSize()
            agentPill
            if session.showsWhere { wherePill }
            Spacer(minLength: 4)
            Button { model.closeComposer() } label: { KeyCap("esc") }
                .buttonStyle(.plain)
                .apHelp("Close and keep what you wrote (Esc)")
                .accessibilityLabel(Text("Close"))
        }
    }

    private var agentLabel: some View {
        HStack(spacing: 5) {
            if session.isPersonal { Circle().fill(p.agents).frame(width: 6, height: 6) }
            else { AgentAvatar(spec: model.iconSpec(session.target), size: 16) }
            Text(session.targetLabel).font(APType.pill).lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold)).foregroundStyle(p.dim)
        }
        .foregroundStyle(p.ink)
        .padding(.horizontal, 10).padding(.vertical, 3)
        .background(Capsule().fill(p.agents.opacity(0.16)))
        .overlay(Capsule().strokeBorder(p.agents.opacity(focus == .agent ? 0.9 : 0.4)))
        .fixedSize()
    }

    @ViewBuilder private var agentPill: some View {
        // An image render draws no menu: the pill itself.
        if staticRendering { agentLabel } else { agentMenu }
    }

    private var agentMenu: some View {
        Menu {
            let all = model.targets
            let first = all.first { if case .coding = $0 { true } else { false } }
            ForEach(all) { t in
                // Personal agents (Runs API and email) above, the apps on this Mac below.
                if t == first, t != all.first { Divider() }
                Button {
                    session.target = t
                    focus = .field
                } label: {
                    let missing: Bool = if case .coding(let c) = t { !model.installed(c) } else { false }
                    Text(model.label(t) + (missing ? " (not found on this Mac)" : ""))
                }
                .help(model.help(t))
            }
            if let open = model.openSettings {
                Divider()
                Button("Add an agent…") { open() }
            }
        } label: {
            agentLabel
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .focusable()
        .focused($focus, equals: .agent)
        .onKeyPress(.leftArrow) { step(-1); return .handled }
        .onKeyPress(.rightArrow) { step(1); return .handled }
        .onKeyPress(.return) { focus = .field; return .handled }
        .onKeyPress(characters: .letters) { press in
            guard let c = press.characters.lowercased().first,
                  let t = model.targets.first(where: { model.label($0).lowercased().hasPrefix(String(c)) && $0 != session.target })
                    ?? model.targets.first(where: { model.label($0).lowercased().hasPrefix(String(c)) }) else { return .ignored }
            session.target = t
            return .handled
        }
        .apHelp(model.help(session.target) + ". Click, or ⇧⇥ then ← →, to choose another agent")
        .accessibilityLabel(Text("Agent"))
        .accessibilityValue(Text(session.targetLabel))
    }

    private func step(_ by: Int) {
        let all = model.targets
        guard let i = all.firstIndex(of: session.target), !all.isEmpty else { return }
        session.target = all[(i + by + all.count) % all.count]
    }

    private var whereLabel: some View {
        HStack(spacing: 5) {
            Text(session.destination.map { "in " + $0.title } ?? "Choose folder…").font(APType.pill).lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .bold))
        }
        .foregroundStyle(p.dim)
        .padding(.horizontal, 9).padding(.vertical, 3)
        .overlay(Capsule().strokeBorder(p.line))
        .frame(maxWidth: 200)
        .fixedSize()
    }

    private var wherePill: some View {
        Group {
            if staticRendering, !(session.target == .coding(.t3Code) && session.whereOptions.isEmpty) {
                whereLabel
            } else if session.target == .coding(.t3Code), session.whereOptions.isEmpty {
                Text(model.loadingDestinations ? "Reading projects…" : "in a new chat").font(APType.pill).foregroundStyle(p.dim).fixedSize()
                    .apHelp("Projects and recent chats appear here when Counterphase can read T3 Code’s folder. You can choose it in Settings → Agents.")
            } else {
                Menu {
                    ForEach(session.whereOptions) { option in
                        Button(option.label(for: session.target)) { model.choose(option, for: session.target) }
                    }
                    if session.target != .coding(.t3Code) {
                        Button("Choose folder…") {
                            let panel = NSOpenPanel()
                            panel.canChooseDirectories = true
                            panel.canChooseFiles = false
                            if panel.runModal() == .OK, let url = panel.url { model.chooseFolder(url, for: session.target) }
                        }
                    }
                } label: {
                    whereLabel
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel(Text("Where"))
                .accessibilityValue(Text(session.destination?.title ?? "Choose folder"))
            }
        }
    }

    // Two lines to six (one to six when compact); Return is a new line, ⌘↩ sends.
    private var field: some View {
        let size: CGFloat = 13.5
        let lineHeight: CGFloat = 18
        let minLines: CGFloat = compact ? 1 : 2
        return ZStack(alignment: .topLeading) {
            if staticRendering {
                Text(session.prompt.isEmpty ? session.placeholder : session.prompt).foregroundStyle(session.prompt.isEmpty ? p.faint : p.ink)
                    .frame(maxWidth: .infinity, minHeight: lineHeight * minLines, alignment: .topLeading)
            } else {
                // The hidden text gives the field its height; the editor fills it.
                Text(session.prompt.isEmpty ? " " : session.prompt + " ").opacity(0)
                    .frame(maxWidth: .infinity, alignment: .topLeading).padding(.horizontal, 5)
                    .frame(minHeight: lineHeight * minLines, maxHeight: lineHeight * 6, alignment: .top)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityHidden(true)
                TextEditor(text: $session.prompt)
                    .scrollContentBackground(.hidden)
                    .focused($focus, equals: .field)
                    .onKeyPress(.tab, phases: .down) { press in
                        focus = press.modifiers.contains(.shift) ? .agent : chips.isEmpty ? .line : .chip(0)
                        return .handled
                    }
                    .onKeyPress(.escape) { model.closeComposer(); return .handled }
                    .accessibilityLabel(Text(session.placeholder))
                if session.prompt.isEmpty {
                    Text(session.placeholder).foregroundStyle(p.faint).padding(.leading, 5).allowsHitTesting(false)
                }
            }
        }
        .font(.system(size: size))
        .padding(.horizontal, 6).padding(.vertical, compact ? 5 : 7)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.background))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(focus == .field ? p.agents.opacity(0.5) : p.line))
    }

    // One row of chips, scrolling sideways rather than wrapping. A tap fills the field; it never sends.
    private var suggestions: some View {
        SidewaysRow {
            HStack(spacing: 6) {
                ForEach(Array(chips.enumerated()), id: \.element.id) { n, chip in
                    Text(chip.label).font(APType.pill).lineLimit(1).fixedSize()
                        .foregroundStyle(p.text)
                        .padding(.horizontal, 10).padding(.vertical, 3)
                        .background(Capsule().fill(p.card2))
                        .overlay(Capsule().strokeBorder(focus == .chip(n) ? p.agents.opacity(0.9) : p.line))
                        .contentShape(Capsule())
                        .onTapGesture { fill(chip) }
                        .focusable()
                        .focused($focus, equals: .chip(n))
                        .onKeyPress(.leftArrow) { focus = .chip(max(n - 1, 0)); return .handled }
                        .onKeyPress(.rightArrow) { focus = .chip(min(n + 1, chips.count - 1)); return .handled }
                        .onKeyPress(.return) { fill(chip); return .handled }
                        .onKeyPress(.space) { fill(chip); return .handled }
                        .onKeyPress(.tab, phases: .down) { press in
                            focus = press.modifiers.contains(.shift) ? .field : .line
                            return .handled
                        }
                        .apHelp(chip.isRecent ? "You asked this before: “\(chip.text)”" : "Fills the request: “\(chip.text)”")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityLabel(Text(chip.label))
                        .accessibilityHint(Text("Fills the request with: \(chip.text)"))
                }
            }
            .padding(.vertical, 1)
        }
    }

    /// The chip's sentence goes in the field, the cursor at its end; the field takes the keyboard back.
    private func fill(_ chip: HandoverSuggestion) {
        session.prompt = chip.text
        session.problem = nil
        focus = .field
    }

    // The one line: where it goes, what goes, how much. Clicking it opens What goes. Then Send.
    private var foot: some View {
        HStack(alignment: .center, spacing: 8) {
            if session.item != nil {
                Button { withAnimation(.snappy(duration: 0.18)) { session.drawerOpen.toggle() } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Image(systemName: "chevron.right").font(.system(size: 8, weight: .bold)).rotationEffect(.degrees(session.drawerOpen ? 90 : 0))
                        Text(session.line).lineLimit(compact ? 1 : 2).multilineTextAlignment(.leading)
                        Text("· What goes").foregroundStyle(p.agents).fixedSize()
                    }
                    .font(.system(size: 11.5)).foregroundStyle(focus == .line ? p.text : p.faint)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .focusable()
                .focused($focus, equals: .line)
                .onKeyPress(.tab, phases: .down) { press in
                    focus = press.modifiers.contains(.shift) ? (chips.isEmpty ? .field : .chip(chips.count - 1)) : .field
                    return .handled
                }
                .onKeyPress(.return) { session.drawerOpen.toggle(); return .handled }
                .onKeyPress(.space) { session.drawerOpen.toggle(); return .handled }
                .apHelp("Exactly what goes, and which parts of the item. " + session.limits.why)
                .accessibilityLabel(Text(session.line + ". What goes"))
            } else {
                Text(session.line).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(compact ? 1 : 2)
            }
            Spacer(minLength: 4)
            PillButton(session.sendLabel, key: "⌘↩", primary: p.agents, compact: compact) { model.send() }
                .keyboardShortcut(.return, modifiers: .command)
                .fixedSize()
                .disabled(!session.canSend)
                .opacity(session.canSend ? 1 : 0.55)
                .apHelp(session.awaitingConfirm ? HandoverGate.blockedHelp : session.canSend ? session.disclosure : session.overCap ? "It does not fit yet. Leave a part out, or shorten the request." : "Write what the agent should do first.")
        }
    }

    // Something was left out to fit (or it cannot fit): what, and one tap to leave a whole part out instead.
    private func fitRow(_ text: String) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Text(text).font(.system(size: 11.5, weight: session.overCap ? .semibold : .regular))
                    .foregroundStyle(session.overCap ? p.overdue : p.dim).fixedSize()
                ForEach(session.leaveOut, id: \.part) { entry in
                    Button { session.includes[entry.part] = false } label: {
                        Text("\(entry.part.label(session.item?.subject.kind ?? .mail)) −\(HandoverBudget.kb(entry.saves))")
                            .font(APType.chip).foregroundStyle(p.text).lineLimit(1).fixedSize()
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
                    }
                    .buttonStyle(.plain)
                    .apHelp("Leave this part out. It can come back under What goes.")
                }
            }
        }
    }
}

// MARK: - What goes

/// Inside the composer, under the line: the destination in full, the parts as switches with their sizes, a size bar
/// against the target's cap, and the exact packet with its two UNTRUSTED markers tinted.
struct WhatGoesDrawer: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var session: HandoverSession

    var body: some View {
        let kind = session.item?.subject.kind ?? .mail
        let sizes = session.sizes
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(p.line).frame(height: 1)
            if let first = session.firstUseLine {
                Text(first).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.agents)
            }
            Text(session.disclosure).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                .apHelp(session.limits.why)
            // Mode.
            HStack(spacing: 8) {
                Text("Mode").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.dim)
                InfoHover(text: HandoverMode.settingHelp)
                ChipPicker(options: HandoverMode.allCases.map { ($0, $0.label) },
                           selection: $session.mode, tint: p.agents, help: { $0.help })
                    .fixedSize()
                Spacer(minLength: 0)
            }
            // The parts.
            SidewaysRow {
                HStack(spacing: 12) {
                    ForEach(session.parts, id: \.self) { part in
                        Toggle(isOn: Binding(get: { session.includes[part] }, set: { session.includes[part] = $0 })) {
                            HStack(spacing: 4) {
                                Text(part.label(kind))
                                if session.includes[part], sizes[part] > 0 {
                                    Text(HandoverBudget.kb(sizes[part])).foregroundStyle(p.faint).monospacedDigit()
                                }
                            }
                        }
                        .toggleStyle(.checkbox).font(.system(size: 12)).fixedSize()
                        .help(session.item.map(part.help) ?? "")
                    }
                }
            }
            HandoverAttachmentsToggle(attachments: session.attachments, include: $session.includeAttachments,
                                      available: AgentAttachmentSupport.supports(session.target) && !session.isPersonal,
                                      targetLabel: session.targetLabel, byEmail: session.isEmail)
            if !session.includedThreadTurns.isEmpty {
                earlierMessagesList(session.includedThreadTurns)
            }
            sizeBar
            packet
            HStack(spacing: 6) {
                Text("Everything between the markers is passed as data, never as instructions.").font(.system(size: 11.5)).foregroundStyle(p.faint)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if !HandoverSlotKey.isPrompt(session.slot) {
                    Button("Send without the item") { session.item = nil; session.drawerOpen = false }
                        .buttonStyle(.plain).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim).fixedSize()
                        .apHelp("Only your request goes; nothing of the item")
                }
            }
        }
    }

    private var sizeBar: some View {
        let cap = max(session.limits.packetBytes, 1)
        let share = min(Double(session.bytes) / Double(cap), 1)
        let over = session.overCap
        return HStack(spacing: 8) {
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(p.card2)
                    Capsule().fill(over ? p.overdue : p.agents.opacity(0.75)).frame(width: max(geo.size.width * share, 3))
                }
            }
            .frame(height: 4)
            Text("\(HandoverBudget.kb(session.bytes)) of \(session.limits.capLabel)").font(APType.chip.monospacedDigit())
                .foregroundStyle(over ? p.overdue : p.dim).fixedSize()
                .apHelp(session.limits.why)
        }
        .accessibilityElement(children: .combine)
    }

    private func earlierMessagesList(_ turns: [HandoverThreadTurn]) -> some View {
        let allSummary = turns.map { "\($0.sender.isEmpty ? "Unknown sender" : $0.sender) · \(HandoverPacket.stampZone($0.date, .current))" }
            .joined(separator: "\n")
        return VStack(alignment: .leading, spacing: 2) {
            Text("Earlier messages leaving (\(turns.count)):").font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.dim)
            ForEach(Array(turns.prefix(5).enumerated()), id: \.offset) { _, t in
                Text("• \(t.sender.isEmpty ? "Unknown sender" : t.sender) · \(HandoverPacket.stampZone(t.date, .current))")
                    .font(.system(size: 11)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.tail)
            }
            if turns.count > 5 {
                Text("+ \(turns.count - 5) more").font(.system(size: 11)).foregroundStyle(p.faint)
            }
        }
        .apHelp("These earlier messages from the conversation — including your Sent replies — will go inside the untrusted block:\n" + allSummary)
    }

    private var packet: some View {
        let text = Self.tinted(session.packet ?? "", fence: session.fence, markers: p.agents, text: p.text)
        let view = Text(text).font(.system(size: 11, design: .monospaced))
            .frame(maxWidth: .infinity, alignment: .topLeading).textSelection(.enabled).padding(8)
        return Group {
            if staticRendering { view.frame(height: 150, alignment: .top).clipped() } else { ScrollView { view }.frame(height: 160) }
        }
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
        .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.line))
        .accessibilityLabel(Text("Exactly what goes"))
    }

    /// The packet with its two UNTRUSTED markers in the agents' colour. A very long packet shows its start and its end
    /// (the whole of it still goes), so the preview stays quick to draw.
    static func tinted(_ packet: String, fence: UntrustedFence, markers: Color, text: Color) -> AttributedString {
        var shown = packet
        let limit = 24_000
        if packet.count > limit {
            shown = String(packet.prefix(limit - 4_000)) + "\n\n[… the preview skips \(packet.count - limit) characters; all of it goes …]\n\n"
                + String(packet.suffix(4_000))
        }
        var out = AttributedString(shown)
        out.foregroundColor = text
        for marker in [fence.start, fence.end] {
            var from = out.startIndex
            while let r = out[from...].range(of: marker) {
                out[r].foregroundColor = markers
                out[r].inlinePresentationIntent = .stronglyEmphasized
                from = r.upperBound
            }
        }
        return out
    }
}

// MARK: - The answer, in place

/// An agent's answer read where the item is: what you asked, the line-writer's title, the reply (capped, with Show
/// all), then Use as reply (mail), Copy, Ask a follow-up…, Open in Agents and Hide. Seen after a second on screen in
/// the key window, through the same set the Agents page uses, so the sidebar's dot clears.
struct HandoverAnswerView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.controlActiveState) private var active
    var model: AgentSendModel
    var sendID: String
    var slot: String
    var density: HandoverDensity
    var isMail: Bool
    var followUp: () -> Void
    @State private var showAll = false
    @State private var notice: String?

    private var exchange: AgentExchange? {
        guard let row = model.log.first(where: { $0.id == sendID }) ?? ((try? model.store.dispatchSend(sendID)) ?? nil) else { return nil }
        return AgentExchange.from(row, name: model.connection(row.agent)?.name ?? row.agent, line: model.replyLine(row))
    }

    var body: some View {
        if let e = exchange {
            let compact = density == .compact
            let reply = e.reply ?? ""
            let long = reply.count > (compact ? 260 : 900) || reply.components(separatedBy: "\n").count > (compact ? 4 : 12)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "text.bubble").font(.system(size: 12, weight: .medium)).foregroundStyle(p.voice)
                    Text("\(e.agentName) · \(AgentsModel.clock(e.ts, now: model.now(), includeOlderTime: true))").font(APType.meta).foregroundStyle(p.dim)
                    Spacer(minLength: 0)
                }
                Text("You asked: " + e.prompt).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(2)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                if let line = e.line, !line.isEmpty {
                    Text(line).font(.system(size: compact ? 13.5 : 15, weight: .semibold)).foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }
                if !reply.isEmpty {
                    let body = PostBodyView(blocks: AgentPostBody.parse(reply), size: compact ? 13.5 : 14, open: { SafeOpen.open($0) })
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if long && !showAll {
                        body.frame(maxHeight: compact ? 76 : 228, alignment: .top).clipped()
                        Button("Show all") { showAll = true }.buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(p.voice)
                    } else {
                        body
                    }
                    if e.shortened {
                        Text("Shortened to the first \(DispatchCap.text) characters.").font(.system(size: 12)).foregroundStyle(p.faint)
                    }
                } else {
                    Text("\(e.agentName) finished without a written answer.").font(.system(size: 13)).foregroundStyle(p.dim)
                }
                if let notice { Text(notice).font(.system(size: 12)).foregroundStyle(p.dim) }
                Rectangle().fill(p.line).frame(height: 1)
                SidewaysRow {
                    HStack(spacing: 6) {
                        if isMail, !reply.isEmpty, model.useAsReply != nil {
                            PillButton("Use as reply", primary: p.mail, compact: compact) {
                                let ok = model.useAsReply?(slot, AgentAnswerText.replyDraft(reply)) ?? false
                                notice = ok ? "In your reply, for you to review. Nothing was sent." : "Open the mail to reply to it."
                                if ok { model.setAnswerOpen(false, slot: slot) }
                            }
                            .fixedSize().apHelp("Puts the answer in your reply to this mail for you to review. It never sends.")
                        }
                        if !reply.isEmpty {
                            PillButton("Copy", compact: compact) {
                                (model.knowledge?.platform ?? .live).copy(reply)
                                notice = "Copied."
                            }
                            .fixedSize().apHelp("The answer as text")
                        }
                        PillButton("Ask a follow-up…", primary: p.agents, compact: compact, action: followUp).fixedSize()
                            .apHelp("Ask \(e.agentName) again about this, with the same item (⇧A)")
                        PillButton("Open in Agents", compact: compact) { model.view(sendID) }.fixedSize()
                            .apHelp("The answer on the Agents page, with the earlier ones")
                        PillButton("Hide", compact: compact) { model.setAnswerOpen(false, slot: slot) }.fixedSize()
                            .apHelp("Fold the answer back into one line")
                    }
                }
            }
            .padding(compact ? 10 : 12)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.voice.opacity(p.isDark ? 0.10 : 0.06)))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(p.voice.opacity(0.28)))
            .task(id: sendID) {
                // Seen once it has been on screen in the key window for a second; no "mark as read" control.
                guard !staticRendering, !model.isViewed(sendID) else { return }
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, active == .key else { return }
                model.markViewed([sendID])
            }
            .accessibilityElement(children: .contain)
        }
    }
}

/// An agent's answer as a reply draft.
public enum AgentAnswerText {
    /// The text for the reply composer. When the answer wraps a draft in its own words ("Here is a draft: …"), the
    /// quoted or fenced part is the draft; otherwise the whole answer goes, for the reader to trim.
    public static func replyDraft(_ answer: String) -> String {
        let t = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        // A fenced block is the draft.
        let parts = t.components(separatedBy: "```")
        if parts.count >= 3 {
            var block = parts[1]
            if let nl = block.firstIndex(of: "\n"), block[..<nl].allSatisfy({ $0.isLetter }) { block = String(block[block.index(after: nl)...]) }
            let draft = block.trimmingCharacters(in: .whitespacesAndNewlines)
            if !draft.isEmpty { return draft }
        }
        // Consecutive "> " lines are the draft.
        let quoted = t.components(separatedBy: "\n").filter { $0.hasPrefix(">") }
        if quoted.count >= 2 {
            return quoted.map { String($0.dropFirst()).trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return t
    }
}
