// "Add an agent…" as one sheet (owner, 5 December 2026: agent set-up was confusing, with nothing to say it was done).
// Three steps: Which agent? (tiles with tinted icons), its details, then a finish step that says what was saved. The
// footer always has Back (on a details step), Cancel and one coloured button; that button is the only thing that
// saves. Opened from Settings → Agents and from the Agents page (SettingsAgents.swift has the steps and actions).

import SwiftUI
import CounterphaseCore
import CounterphaseDispatch

struct AddAgentSheet: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var showGuide = false

    static let width: CGFloat = 500

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 14) {
                switch model.agentsState.adding {
                case .finish?:
                    if let row = model.finishingRow { AgentFinishBody(finish: model.agentFinish(row), tint: tint) }
                case .assistant?:
                    heading("An assistant that emails you", "Which one, and the address it writes from. Still a work in progress — replies arrive on the agent's email schedule (not instant) and there may be quirks.")
                    assistant
                case .remote?:
                    heading(model.agentsState.choice == .hermes ? "Hermes on another computer" : "Another agent",
                            "Its address and key. Connect saves them and checks that it answers.")
                    remote
                default:
                    chooseHeading
                    choose
                }
                if let problem = model.agentsState.addProblem {
                    Text(problem).font(.system(size: 12.5)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(22)
            Rectangle().fill(p.line).frame(height: 1)
            footer.padding(.horizontal, 22).padding(.vertical, 14)
        }
        .frame(width: Self.width)
        .background(p.background)
    }

    private func heading(_ title: String, _ line: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(p.ink)
            Text(line).font(.system(size: 13)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var chooseHeading: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text("Add an agent").font(.system(size: 17, weight: .semibold)).foregroundStyle(p.ink)
                Spacer(minLength: 0)
                Button { showGuide.toggle() } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "info.circle").font(.system(size: 12))
                        Text("Which option?").font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(tint)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(tint.opacity(0.1)))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .popover(isPresented: $showGuide, arrowEdge: .bottom) { agentSupportGuide }
                .help("See which agents are supported and how each option works")
            }
            Text("Choose how this agent talks to Counterphase.").font(.system(size: 13)).foregroundStyle(p.dim)
        }
    }

    private var agentSupportGuide: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Supported agents").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
            guideRow(symbol: "laptopcomputer", title: "Coding agents on this Mac",
                     detail: "Claude Code, Codex, Antigravity, T3 Code, and Hermes are detected automatically when installed and offered here first.")
            guideRow(symbol: "envelope.badge", title: "An assistant that emails you",
                     detail: "ChatGPT dots, Claude Duet, Meta Muse, or any assistant that emails you updates. Async by email — best for reports and occasional requests, not live back-and-forth chat.")
            guideRow(symbol: "point.3.connected.trianglepath.dotted", title: "Another agent (API / webhook)",
                     detail: "Hermes on another computer, or any custom agent with a compatible HTTP API and key (e.g. over Tailscale).")
            guideRow(symbol: "tray.and.arrow.down", title: "A folder (drop folder)",
                     detail: "Any local CLI agent (like OpenCode) or script that writes JSON status lines to a folder Counterphase watches.")
            Divider()
            Text("Chat apps without email or an API (like Claude Desktop or ChatGPT web chat) are not supported directly — use their email assistants (Duet / dots) instead.")
                .font(.system(size: 11.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(width: 360)
    }

    private func guideRow(symbol: String, title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(tint).frame(width: 18, height: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink)
                Text(detail).font(.system(size: 11.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: Which agent?

    private var choose: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(model.addChoices) { tile in
                AddAgentTile(symbol: tile.symbol, title: tile.title, detail: tile.detail, tint: tint,
                             selected: model.agentsState.choice == tile.choice) { model.chooseAdd(tile.choice) }
                    .apHelp(tile.help)
            }
        }
    }

    // MARK: An assistant that emails

    /// Which assistant (four small tiles), its name and the address it writes from. Add saves it; no key.
    private var assistant: some View {
        VStack(alignment: .leading, spacing: 12) {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(MailAssistantKind.allCases) { kind in
                    AddAgentTile(symbol: kind.symbol, title: kind.shortTitle, detail: nil, tint: tint,
                                 selected: model.agentsState.assistantKind == kind) { model.chooseAssistantKind(kind) }
                        .apHelp(kind.help)
                }
            }
            GuidedField(label: "Name", placeholder: MailAssistantKind.chatgptDots.defaultName, text: $model.agentsState.assistantName)
            VStack(alignment: .leading, spacing: 4) {
                GuidedField(label: "Writes from", placeholder: "ada@example.test", text: $model.agentsState.assistantSender)
                    .apHelp("The address its emails come from. A dot sends from your own connected account, so that is filled in.")
                Text(AgentMailSenders.advice).font(.system(size: 12)).foregroundStyle(p.dim).apHelp(AgentMailSenders.adviceHelp)
            }
            if model.updateAddresses.count > 1, let to = model.updateAddress {
                HStack(spacing: 8) {
                    Text("Sends to").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    Picker("", selection: Binding(get: { to.account }, set: { model.agentsState.emailAccount = $0 })) {
                        ForEach(model.updateAddresses, id: \.account) { a in Text(a.address).tag(a.account) }
                    }
                    .labelsHidden().pickerStyle(.menu).fixedSize()
                    Spacer(minLength: 0)
                }
                .apHelp("Which of your connected mailboxes receives this assistant's updates.")
            }
            GuidedNote("No key is needed. Its first email asks you to allow it; its updates are notices only.")
        }
    }

    // MARK: An address and a key

    @ViewBuilder private var remote: some View {
        if let dispatch = model.services.dispatch {
            AddAgentAddressFields(dispatch: dispatch, named: model.agentsState.choice == .hermes)
            if model.agentsState.choice != .hermes, dispatch.form.editing == nil {
                HStack(spacing: 6) {
                    Text("No address?").font(.system(size: 12.5)).foregroundStyle(p.dim)
                    QuietButton(title: "Give it a key instead", color: tint) { model.addOtherForUpdates() }
                        .apHelp("For an agent that saves its updates as files. Counterphase gives it a key, shown once.")
                }
            }
            GuidedNote("Counterphase sends to its API over your network, for example Tailscale. Nothing listens on this Mac.")
        }
    }

    // MARK: Footer

    /// Back on a details step, Cancel, and the one coloured button. On the finish step: Done (or Not now) and, when
    /// there is something worth doing now, the coloured button for it.
    @ViewBuilder private var footer: some View {
        HStack(spacing: 14) {
            if case .finish? = model.agentsState.adding, let row = model.finishingRow {
                let finish = model.agentFinish(row)
                Spacer(minLength: 0)
                if let b = finish.primary {
                    QuietButton(title: finish.secondary.title) { model.finishAction(finish.secondary.action) }
                        .keyboardShortcut(.cancelAction)
                        .apHelp(finish.secondary.help.isEmpty ? "Close. It is saved." : finish.secondary.help)
                    PrimaryButton(title: b.title, tint: tint) { model.finishAction(b.action) }
                        .keyboardShortcut(.defaultAction)
                        .apHelp(b.help)
                } else {
                    PrimaryButton(title: finish.secondary.title, tint: tint) { model.finishAction(finish.secondary.action) }
                        .keyboardShortcut(.defaultAction)
                        .apHelp("Close. It is saved.")
                }
            } else {
                if model.canGoBackAdding {
                    QuietButton(title: "Back") { model.backAddingAgent() }.apHelp("Back to Which agent?")
                }
                Spacer(minLength: 0)
                QuietButton(title: "Cancel") { model.cancelAddingAgent() }
                    .keyboardShortcut(.cancelAction)
                    .apHelp("Close without adding anything")
                if let b = model.addButton {
                    PrimaryButton(title: b.title, tint: tint, enabled: b.enabled) { model.confirmAdd() }
                        .keyboardShortcut(.defaultAction)
                        .apHelp(Self.help(b.title))
                }
            }
        }
    }

    static func help(_ button: String) -> String {
        switch button {
        case "Add": "Saves it. The next step says so."
        case "Connect": "Saves the address and key, then checks that the agent answers"
        case "Choose folder…": "Choose the folder; Counterphase only reads it"
        default: "Its details come next. Nothing is saved yet."
        }
    }
}

/// One choice: a tinted icon, a short title, one line under it, and a radio mark. The whole tile is the button.
struct AddAgentTile: View {
    @Environment(\.apPalette) private var p
    var symbol: String
    var title: String
    var detail: String?
    var tint: Color
    var selected: Bool
    var select: () -> Void

    var body: some View {
        Button(action: select) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 15, weight: .medium)).foregroundStyle(tint)
                    .frame(width: 32, height: 32)
                    .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(tint.opacity(p.isDark ? 0.22 : 0.12)))
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    if let detail { Text(detail).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1) }
                }
                Spacer(minLength: 0)
                RadioMark(on: selected, tint: tint)
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(selected ? tint.opacity(p.isDark ? 0.16 : 0.08) : p.card2))
            .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(selected ? tint.opacity(0.55) : .clear, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(detail.map { "\(title), \($0)" } ?? title))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// Name (unless it is Hermes), address and key, one under the other. The sheet's Connect button saves and checks.
struct AddAgentAddressFields: View {
    @Environment(\.apPalette) private var p
    @Bindable var dispatch: AgentSendModel
    /// The agent is already named (Hermes).
    var named: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !named {
                GuidedField(label: "Name", placeholder: "My agent", text: $dispatch.form.name)
            }
            GuidedField(label: "Address", placeholder: "https://hermes.your-tailnet.ts.net", text: $dispatch.form.url)
                .apHelp("Its API server's address: https, for example through tailscale serve, or http://127.0.0.1 on this Mac")
            GuidedField(label: dispatch.form.editing == nil ? "Key" : "Key (only to change it)", placeholder: "API_SERVER_KEY",
                        text: $dispatch.form.token, secure: true)
                .apHelp("Kept in this Mac's Keychain, bound to this exact address. A new address needs the key again.")
            if let problem = dispatch.form.problem {
                Text(problem).font(.system(size: 12.5)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
