// Settings → Agents: one row per agent with a lasting status pill (Connected, Waiting…, Needs attention), what it can
// do in plain lines under it, one small action each, and its details under Edit (SettingsAgents.swift has the
// actions). Short titles; explanations on hover.

import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch

struct AgentsPane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    static let subtitle = "Choose the agents you use and what they can share with Counterphase. Counterphase tells you when an agent "
        + "finishes, fails or needs you, and hands it new work; you still run it in its own app, such as T3 Code, Claude Code or Codex."
    static let emptyLine = "If you use an agent, you can bring its work here."
    /// The pane's three sections, in order (owner, 5 December 2026: "a lot of different sections, it's really messy").
    static let sections = ["Your agents", "Display", "Advanced"]

    var body: some View {
        GuidedTitle(symbol: "sparkles", title: "Agents", subtitle: Self.subtitle, tint: tint).settingAnchor("pane.agents")
        let rows = model.agentRows

        // Your agents: what waits for Allow first, then a row per agent with its status, then Add.
        GuidedHeading(Self.sections[0], tint: tint).settingAnchor("agents.yours")
        if let push = model.services.push, !push.requests.isEmpty {
            GuidedCard(tint: tint) { PushRequestCards(model: push) }
        }
        ForEach(model.personal.pending) { pending in
            GuidedCard(tint: tint) { PersonalPendingRow(model: model, pending: pending, tint: tint) }
        }
        if let r = model.personal.revealed { PersonalRevealedKey(model: model, revealed: r, tint: tint) }
        UsageSuggestionCards(model: model, tint: tint)
        if rows.isEmpty {
            GuidedCard(tint: tint) {
                HStack(spacing: 12) {
                    Text(Self.emptyLine).font(.system(size: 13.5)).foregroundStyle(p.text)
                    Spacer(minLength: 8)
                    PillButton("Add an agent…", primary: tint) { model.startAddingAgent() }
                }
            }
        } else {
            ForEach(rows) { row in AgentRowCard(model: model, row: row, tint: tint) }
            HStack {
                PillButton("Add an agent…", primary: tint) { model.startAddingAgent() }
                    .help("Agents found on this Mac first, then Hermes on another computer, an assistant that emails you or a folder")
                Spacer()
            }
        }

        // Display: what the app shows of agents, in one card.
        GuidedHeading(Self.sections[1], tint: tint).settingAnchor("agents.display").padding(.top, 6)
        AgentDisplayCard(model: model, tint: tint)

        // Advanced: what belongs to no single agent, folded away.
        AdvancedAgentOptions(model: model, tint: tint)
    }
}

/// Display: Show Hand to agent, History and where agent emails are kept, in one card.
struct AgentDisplayCard: View {
    @Environment(\.apPalette) private var p
    var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard {
            HandoverVisibilitySetting(model: model, tint: tint)
            Rectangle().fill(p.line).frame(height: 1)
            AgentHistorySetting(model: model, tint: tint)
            Rectangle().fill(p.line).frame(height: 1)
            AgentMailFolderSetting(model: model, tint: tint)
        }
    }
}

/// History on the Agents page: only how much shows. Lines are kept 30 days on this Mac whatever is shown; changing
/// this never deletes anything (Fable's proposal, 4 December 2026).
struct AgentHistorySetting: View {
    @Environment(\.apPalette) private var p
    var model: SettingsModel
    var tint: Color
    @State private var show = AgentHistoryShow.standard

    var body: some View {
        HStack(spacing: 8) {
            Text("History").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
            InfoHover(text: "One line for what each agent finished, per chat per day, at the foot of the Agents list. Only the short line is kept, never the answer itself, for 30 days on this Mac. This chooses how much shows; it never deletes.")
            Spacer(minLength: 8)
            ChipPicker(options: AgentHistoryShow.choices.map { ($0, AgentHistoryShow.title($0)) },
                       selection: Binding(get: { show }, set: { set($0) }), tint: tint)
                .fixedSize()
        }
        .settingAnchor("agents.history")
        .onAppear { show = AgentHistoryShow.load(from: model.services.store) }
    }

    private func set(_ days: Int) {
        show = days
        AgentHistoryShow.save(days, to: model.services.store)
        model.services.agentsChanged()
    }
}

/// "Hand to agent": opt-in toggle, off by default for new installs. The first time it is turned on, shows the same
/// safety warning as onboarding before enabling. Messaging agents with your own text works either way.
struct HandoverVisibilitySetting: View {
    @Environment(\.apPalette) private var p
    var model: SettingsModel
    var tint: Color
    @State private var enabled = false
    @State private var warningSeen = false
    @State private var confirmingWarning = false

    var body: some View {
        let center = model.services.handover
        let currentOn = center?.showsHandOver ?? enabled
        let seen = center?.handoverWarningSeen ?? warningSeen
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Hand to agent").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
                InfoHover(text: "Pass an email, feed item, event or reminder to an agent with ⇧A. Off by default. Messaging agents with your own text still works when off.")
                Spacer(minLength: 8)
                GuidedSwitch("Hand to agent", on: Binding(
                    get: { currentOn || confirmingWarning },
                    set: { want in
                        if want {
                            if seen {
                                confirmingWarning = false
                                set(true)
                            } else {
                                confirmingWarning = true
                            }
                        } else {
                            confirmingWarning = false
                            set(false)
                        }
                    }
                ))
            }
            .settingAnchor("agents.handover")
            if confirmingWarning && !currentOn {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle").font(.system(size: 13)).foregroundStyle(ConsentBox.warm).padding(.top, 1)
                        GuidedNote(HandoverSafety.warningText, color: p.text)
                    }
                    HStack(spacing: 8) {
                        PillButton("Turn on", primary: tint, compact: true) {
                            confirmingWarning = false
                            set(true)
                        }
                        QuietButton(title: "Cancel") {
                            confirmingWarning = false
                        }
                        Spacer(minLength: 0)
                    }
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(ConsentBox.warm.opacity(p.isDark ? 0.12 : 0.08)))
                .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).strokeBorder(ConsentBox.warm.opacity(0.35)))
            } else if currentOn, let a = center?.availability {
                GuidedNote("On. " + a.reason)
            } else {
                GuidedNote(HandoverSafety.offNote)
            }
        }
        .onAppear {
            center?.refreshAvailability()
            let s = StoreKnowledgeServices.loadSettings(model.services.store)
            enabled = s.handoverEnabled
            warningSeen = s.handoverWarningSeen
        }
    }

    private func set(_ on: Bool) {
        enabled = on
        if on { warningSeen = true }
        if let center = model.services.handover {
            center.setHandoverEnabled(on)
        } else {
            var s = StoreKnowledgeServices.loadSettings(model.services.store)
            s.handoverEnabled = on
            if on { s.handoverWarningSeen = true }
            s.handoverOptInMigrated = true
            StoreKnowledgeServices.saveSettings(model.services.store, s)
        }
    }
}

// MARK: - One agent

struct AgentRowCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var row: AgentConnection
    var tint: Color

    var body: some View {
        let state = model.setupState(row)
        let editing = model.agentsState.editing == row.key
        GuidedCard(tint: tint) {
            HStack(spacing: 10) {
                if row.isDropFolder {
                    Image(systemName: row.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(tint)
                        .frame(width: 28, height: 28)
                        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(tint.opacity(0.15)))
                } else {
                    AgentIconMenu(spec: row.iconSpec, size: 28)
                }
                Text(row.name).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                if model.agentsState.confirmingDisconnect == row.key {
                    Spacer(minLength: 8)
                    Text("Disconnect \(row.name)?").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    QuietButton(title: "Cancel") { model.agentsState.confirmingDisconnect = nil }
                    PillButton("Disconnect", primary: p.overdue, compact: true) { model.disconnectAgent(row) }
                } else {
                    AgentStatePill(state: state, name: row.name)
                    Spacer(minLength: 8)
                    if state == .waitingForYou {
                        PillButton("Allow", primary: tint, compact: true) { model.allowAgent(row) }
                            .apHelp("Lets \(row.name) send you updates. Nothing it sent shows until you allow it.")
                    } else if state.awaitsAgent {
                        PillButton("Copy request", compact: true) { model.copyEmailSetup(row) }
                            .apHelp("Copies \(row.name)'s instructions again, to paste into it. Copying changes nothing here.")
                    }
                    if hasOptions {
                        QuietButton(title: editing ? "Done" : "Edit") { model.toggleEditing(row) }
                            .help(editing ? "Close its details. Changes are saved as you make them." : "Its address, key, senders and hooks")
                    }
                    QuietButton(title: "Disconnect") { model.agentsState.confirmingDisconnect = row.key }
                        .help(disconnectHelp)
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                ForEach(row.capabilities) { cap in line(cap) }
            }
            if let needs = AgentNeeds.of(row) { AgentNeedsDisclosure(needs: needs) }
            if let note = model.agentsState.notes[row.key] { GuidedNote(note) }
            if model.agentsState.settingUpPush == row.key, let request = model.setupRequest(row) { pushSetup(request) }
            if model.agentsState.settingUpEmail == row.key || (editing && (row.remote || row.mail != nil)) {
                EmailSetupForm(model: model, row: row, tint: tint, inEdit: editing)
            }
            if model.agentsState.connecting == row.key, let dispatch = model.services.dispatch {
                AgentConnectForm(dispatch: dispatch, tint: tint, nameFixed: true, connect: { model.connectAgent() }, cancel: { model.closeConnect() })
            }
            if let keep = model.sameAgentCandidate(row) {
                HStack(spacing: 8) {
                    PillButton("These are the same agent", compact: true) { model.mergeAgents(keep: keep, merge: row) }
                        .help("Show \(row.name) as part of \(keep.name). Nothing else changes.")
                    Spacer()
                }
            }
            if editing, hasFolderOptions { options }
        }
    }

    private var disconnectHelp: String {
        var parts: [String] = []
        if !row.dispatch.isEmpty { parts.append("forgets its address and key") }
        if !row.activePersonal.isEmpty || row.mail != nil { parts.append("stops its updates") }
        if row.activity != nil { parts.append("stops reading its activity") }
        return parts.isEmpty ? "Takes it off this list" : "Disconnect " + AgentRowCard.join(parts)
    }

    static func join(_ parts: [String]) -> String {
        parts.count < 2 ? parts.joined() : parts.dropLast().joined(separator: ", ") + " and " + parts.last!
    }

    private func line(_ cap: AgentCapability) -> some View {
        let report = cap.kind == .requests ? model.requestsReport(row) : nil
        let state: AgentCapability.State = report.map { $0.ok ? .ready : .problem } ?? cap.state
        return HStack(spacing: 8) {
            Circle().fill(color(state)).frame(width: 7, height: 7)
            Text(cap.title).font(.system(size: 13, weight: .medium)).foregroundStyle(p.text).fixedSize()
            Text(report?.text ?? cap.detail).font(.system(size: 12.5)).foregroundStyle(state == .problem ? p.overdue : p.faint)
                .lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 6)
            if let action = cap.action {
                PillButton(action, primary: cap.state == .ready ? nil : tint, compact: true) { act(cap) }
            }
        }
        .help(cap.help)
    }

    private func color(_ s: AgentCapability.State) -> Color {
        switch s {
        case .ready: p.today
        case .available: p.faint
        case .problem: p.overdue
        }
    }

    private func act(_ cap: AgentCapability) {
        switch (cap.kind, cap.action) {
        case (.requests, "Check"): model.checkAgent(row)
        case (.requests, _): model.openConnect(row)
        case (.updates, "Check") where row.remote: model.checkEmail(row)
        case (.updates, _): model.setUpUpdatesOrPush(row)
        case (.activity, _): model.showActivity(row)
        }
    }

    // MARK: Push setup

    /// The one line the owner gives the agent, Copy, and Set up for me. No key is shown.
    @ViewBuilder private func pushSetup(_ request: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Ask \(row.name) to set itself up").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
            Text(request).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.faint.opacity(0.08)))
            HStack(spacing: 8) {
                PillButton("Copy request", primary: tint, compact: true) { model.copySetupRequest(row) }
                    .apHelp("Paste it to \(row.name). It runs the helper bundled with Counterphase, which adds its hooks; then Counterphase asks you to allow it.")
                PillButton("Set up for me", compact: true) { model.setUpPushForMe(row) }
                    .apHelp("Choose \(row.name)'s folder and Counterphase adds the hooks itself. Nothing else in the folder changes.")
                Spacer()
                QuietButton(title: "Cancel") { model.agentsState.settingUpPush = nil }
            }
            GuidedNote("It then tells Counterphase when it's working, waiting or done. When it needs you, its question comes first. Nothing listens on this Mac; its folder is only read for names and logs.")
        }
        .padding(.top, 4)
    }

    // MARK: Edit

    /// The hand-over target this row maps to for per-agent mode (a dispatch connection, coding app, or ChatGPT dot).
    private var modeTarget: SendTarget? {
        if let c = row.dispatch.first { return .agent(c.id) }
        if let handoff = row.known?.handoff { return .coding(handoff) }
        if row.mail?.trust == .sender { return .coding(.chatgpt) }
        return nil
    }

    /// Folders, hooks, mode, the address and the updates key: what Edit opens besides the email set-up.
    private var hasFolderOptions: Bool {
        row.activity != nil || row.known?.hook != nil || !row.dispatch.isEmpty || !row.personal.isEmpty || modeTarget != nil
    }

    /// Anything to edit: Edit shows only then.
    private var hasOptions: Bool { hasFolderOptions || row.remote || row.mail != nil }

    @ViewBuilder private var options: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let target = modeTarget {
                HStack(spacing: 8) {
                    Text("Mode").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    InfoHover(text: HandoverMode.settingHelp)
                    Spacer(minLength: 4)
                    ChipPicker(options: HandoverMode.allCases.map { ($0, $0.label) },
                               selection: Binding(get: { model.handoverMode(for: target) },
                                                  set: { model.setHandoverMode($0, for: target) }),
                               tint: tint, help: { $0.help })
                    .fixedSize()
                }
            }
            if let path = row.activity {
                HStack(spacing: 10) {
                    StatusPill(text: "Read-only", color: p.today).fixedSize()
                    Text(path.path).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    if row.isDropFolder {
                        QuietButton(title: "Change…") { model.addOtherForActivity() }
                    } else {
                        QuietButton(title: "Change…") { model.showActivity(row) }
                        QuietButton(title: "Stop") { model.hideActivity(row) }.help("Stop reading its activity")
                    }
                }
                .help(row.isDropFolder ? "Any local script or CLI agent can append one JSON line per update to a .jsonl file in this folder."
                      : row.known?.watched?.help ?? "")
            }
            if let known = row.known, known.hook != nil || !AttentionSnippet.of(known).isEmpty { hooksRow(known, known.hook) }
            if row.known == .t3Code, row.activity != nil { T3RepliesRow(model: model, tint: tint) }
            ForEach(row.dispatch) { c in
                HStack(spacing: 10) {
                    Text("Address").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    Text(c.baseURL.absoluteString).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text)
                        .lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 4)
                    QuietButton(title: "Change…") { model.openConnect(row) }
                        .help("Its address, or a new key")
                    QuietButton(title: "Remove", color: p.overdue) { model.services.dispatch?.removeConnection(c.id); model.services.agentsChanged() }
                        .help("Forget this address and delete its key from the Keychain")
                }
                .help(c.lastTest.map { $0.features.isEmpty ? $0.summary : $0.summary + "\nFeatures: " + $0.features.joined(separator: ", ") } ?? "")
            }
            ForEach(row.personal) { a in PersonalAgentOptions(model: model, agent: a, tint: tint) }
            if !row.personal.isEmpty { PersonalFolderRows(model: model, tint: tint) }
        }
    }

    /// The snippets that let an agent tell you it needs you, for pasting by hand (docs/agents-attention.md): Claude
    /// Code's Notification and Stop hooks, Codex's hooks and its notify line. Set up writes the same lines for you.
    enum AttentionSnippet: String, CaseIterable, Identifiable {
        case claudeHooks = "Copy Claude Code hooks", codexHooks = "Copy Codex hooks", codexNotify = "Copy Codex notify"
        case antigravityHooks = "Copy Antigravity hooks"

        var id: String { rawValue }
        var title: String { rawValue }

        var help: String {
            switch self {
            case .claudeHooks: "JSON for ~/.claude/settings.json: Notification and Stop ask through counterphase-agent; a new prompt says it is working"
            case .codexHooks: "JSON for ~/.codex/hooks.json: a permission request and a finished turn that asks something reach you"
            case .codexNotify: "A notify line for ~/.codex/config.toml, if you use notify instead of hooks"
            case .antigravityHooks: "A \"counterphase\" entry for ~/.gemini/config/hooks.json: a new prompt says it is working, a finished turn that asks something reaches you"
            }
        }

        /// The snippets that belong on an agent's row.
        static func of(_ agent: KnownAgent) -> [AttentionSnippet] {
            switch agent {
            case .claudeCode: [.claudeHooks]
            case .codex: [.codexHooks, .codexNotify]
            case .antigravity: [.antigravityHooks]
            case .t3Code, .hermes: []
            }
        }

        @MainActor func copy(_ model: SettingsModel) {
            switch self {
            case .claudeHooks: model.copyAttentionHooks(.claudeCode)
            case .codexHooks: model.copyAttentionHooks(.codex)
            case .codexNotify: model.copyCodexNotify()
            case .antigravityHooks: model.copyAttentionHooks(.antigravity)
            }
        }
    }

    static let hooksHelp = "Set up adds these for you; they are the same lines to paste by hand. When the agent waits for approval, or its last message asks you something, its question shows at the top of Agents and the Brief."

    /// Hooks to paste by hand: the ones that raise the agent's questions, and (while it does not push) the one that
    /// appends approvals and states to the drop folder. Counterphase never edits the agent's settings here.
    @ViewBuilder private func hooksRow(_ known: KnownAgent, _ agent: AgentHooks.Agent?) -> some View {
        HStack(spacing: 8) {
            Text("Hooks").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
            InfoHover(text: Self.hooksHelp)
            ForEach(AttentionSnippet.of(known)) { snippet in
                PillButton(snippet.title, compact: true) { snippet.copy(model) }.apHelp(snippet.help)
            }
            if !row.pushing, let agent {
                if model.agentSources.dropFolder == nil {
                    PillButton("Choose a drop folder…", compact: true) { model.addOtherForActivity() }
                        .help("For the approvals hook: it appends to \(agent.logFile) there; Counterphase only reads it")
                } else {
                    PillButton("Copy hook", compact: true) { model.copyHook(agent) }
                        .help("The approvals hook. Paste it into \(agent.settingsFile). It appends state lines to \(agent.logFile): ids, times and states only, never prompts or replies. Needs jq (built into macOS 15).")
                }
            }
            Spacer(minLength: 0)
        }
    }
}

// MARK: - T3 Code → Allow replies

/// Opt-in (owner, 4 December 2026): with a key from T3 Code, Send on a question card answers it. Off by default; off
/// deletes the key. The key is pasted once, kept in the Keychain and never shown again.
struct T3RepliesRow: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    static let help = "This lets Counterphase answer T3 Code's questions when you press Send. The key could also send messages to chats; Counterphase does not. Approvals and passwords stay in T3 Code."

    private var state: T3RepliesState { model.agentsState.t3Replies }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Allow replies").font(.system(size: 12.5)).foregroundStyle(p.text)
                InfoHover(text: Self.help)
                Spacer()
                GuidedSwitch("Allow replies", on: Binding(get: { state.on || state.pasting }, set: { on in
                    if on { model.setT3Replies(true) } else if state.on { model.setT3Replies(false) } else { model.cancelT3ReplyKey() }
                }))
            }
            .help(Self.help)
            if state.pasting && !state.on { paste }
            if let line = state.line {
                Text(line).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private var paste: some View {
        GuidedNote("T3 Code gives Counterphase a key. Copy the command, run it in Terminal, and paste the key it prints.")
        HStack(spacing: 8) {
            PillButton("Copy command", compact: true) { model.copyT3ReplyCommand() }
                .apHelp(T3ReplyKey.issueCommand)
            GuidedField(placeholder: "Paste the key", text: $model.agentsState.t3Replies.draft, secure: true, width: 260)
            PillButton(state.checking ? "Checking…" : "Save", primary: tint, compact: true) {
                Task { await model.saveT3ReplyKey() }
            }
            .disabled(state.checking || state.draft.isEmpty)
            QuietButton(title: "Cancel") { model.cancelT3ReplyKey() }
            Spacer(minLength: 0)
        }
    }
}

// MARK: - Updates by email

/// An agent on another computer: where its updates go and the address it sends from, then Set up for me (through its
/// Runs API) or Copy request. Nothing secret: the agent replies with its public key, read from the reply or pasted here.
struct EmailSetupForm: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var row: AgentConnection
    var tint: Color
    /// Inside the row's Edit: Done on the row closes it, so the form has no Close of its own.
    var inEdit = false

    var body: some View {
        let addresses = model.updateAddresses
        let sending = model.agentsState.sendingEmailSetup == row.key
        let viaAPI = model.canSendEmailSetup(row)
        let byMail = !viaAPI && model.canMailSetup(row)
        let awaitingKey = row.mail.map { $0.trust == .signed && $0.fingerprint == nil } ?? false
        VStack(alignment: .leading, spacing: 8) {
            Text("Updates by email").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
            if let to = model.updateAddress {
                HStack(spacing: 8) {
                    Text("Sends to").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    if addresses.count > 1 {
                        Picker("", selection: Binding(get: { to.account }, set: { model.agentsState.emailAccount = $0 })) {
                            ForEach(addresses, id: \.account) { a in Text(a.address).tag(a.account) }
                        }
                        .labelsHidden().pickerStyle(.menu).fixedSize()
                    } else {
                        Text(to.address).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                    }
                    Spacer(minLength: 0)
                }
                .apHelp(row.mail?.trust == .sender
                    ? "One of your own addresses. Counterphase files \(row.name)'s updates from it and archives the emails."
                    : "One of your own addresses. Counterphase files \(row.name)'s signed updates from it and archives the emails.")
            }
            if row.mail?.trust != .sender {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("Sends from").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    GuidedField(label: nil, placeholder: "its own address, e.g. hermes@example.test", text: $model.agentsState.emailFrom)
                }
                .apHelp("The address \(row.name) sends its updates from. Optional: if you leave it empty, Counterphase learns it from the first update.")
                Text(AgentMailSenders.advice).font(.system(size: 12)).foregroundStyle(p.dim)
                    .apHelp(AgentMailSenders.adviceHelp)
            }
            if let m = row.mail, m.trust == .sender {
                SenderAddressEditor(current: m.senders.first ?? "", tint: tint, help: AgentMailNotice.trustNote + " — any email address works, even one not connected as a main account.") { next in
                    model.updateAssistantSender(row, sender: next)
                }
            }
            if let fp = row.mail?.fingerprint {
                HStack(spacing: 8) {
                    Text("Key").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                    Text(fp).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text).lineLimit(1)
                    Spacer(minLength: 0)
                }
                .apHelp("The fingerprint of \(row.name)'s public key. Counterphase keeps only the public half; every update is checked against it.")
            }
            if awaitingKey {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    GuidedField(label: nil, placeholder: "\(AgentMailSetup.keyLine) ed25519:…", text: $model.agentsState.pastedKey)
                    PillButton("Pin key", primary: tint, compact: true) { model.pinPastedKey(row) }
                        .disabled(model.agentsState.pastedKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .apHelp("Paste the two lines \(row.name) replied with. Only its public key: Counterphase checks the fingerprint and keeps it in your Keychain.")
                }
            }
            if model.agentsState.readingKey == row.key {
                HStack(spacing: 6) {
                    WorkingDots()
                    Text("Reading \(row.name)'s key from its reply").font(.system(size: 12)).foregroundStyle(p.dim)
                }
            }
            if byMail || row.mail?.setupMailed != nil {
                Text(AgentMailPromise.line(row.name)).font(.system(size: 12)).foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
                    .apHelp(AgentMailPromise.help(row.name))
            }
            // Saving and copying are separate: Set up for me and Save save; Copy request only copies what was saved.
            HStack(spacing: 8) {
                if byMail {
                    PillButton(row.mail == nil ? "Set up for me" : "Send set-up again", primary: row.mail == nil ? tint : nil, compact: true) {
                        model.mailEmailSetup(row)
                    }
                    .disabled(sending || model.updateAddress == nil)
                    .apHelp("Emails \(row.name) its instructions at its own address, from your account, after a pause to undo. Nothing secret is in them\(row.mail?.trust == .sender ? "" : "; it replies with its public key, which Counterphase pins").")
                }
                if row.mail != nil {
                    PillButton("Copy request", primary: !byMail && (row.mail?.trust == .sender || awaitingKey) ? tint : nil, compact: true) { model.copyEmailSetup(row) }
                        .disabled(sending)
                        .apHelp(row.mail?.trust == .sender
                                ? "The instructions to paste to \(row.name): a subject and three status words. No key. Copying changes nothing here."
                                : "The instructions to paste to \(row.name). No secret in them; paste the public key it replies with here. Copying changes nothing here.")
                }
                if row.mail?.trust != .sender {
                    if viaAPI {
                        PillButton("Set up for me", primary: row.mail == nil ? tint : nil, compact: true) { model.sendEmailSetup(row) }
                            .disabled(sending || model.updateAddress == nil)
                            .apHelp(row.mail == nil
                                    ? "Saves, then sends \(row.name) the instructions through its API. It makes its own key pair and replies with the public half, which Counterphase pins. Nothing secret is sent."
                                    : "Sends \(row.name) the instructions again through its API and waits for its new key.")
                    }
                    if row.mail == nil {
                        PillButton("Save", primary: viaAPI || byMail ? nil : tint, compact: true) { model.saveEmailSetup(row) }
                            .disabled(sending || model.updateAddress == nil)
                            .apHelp("Saves it without sending anything. Then copy the request, give it to \(row.name) yourself and paste the key it replies with.")
                    }
                }
                if sending {
                    WorkingDots().apHelp("Sending to \(row.name)…")
                }
                Spacer()
                if !inEdit { QuietButton(title: row.mail == nil ? "Cancel" : "Close") { model.agentsState.settingUpEmail = nil } }
            }
            GuidedNote("Email agents are still a work in progress — replies arrive on \(row.name)'s email schedule (not instant) and there may be occasional quirks with threading or filing. Nothing listens on this Mac.")
        }
        .padding(.top, 4)
    }
}

// MARK: - Connect

/// Name, address and key; Connect saves, checks and says what happened.
struct AgentConnectForm: View {
    @Environment(\.apPalette) private var p
    @Bindable var dispatch: AgentSendModel
    var tint: Color
    /// The row already names the agent.
    var nameFixed = false
    var connect: () -> Void
    var cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .bottom, spacing: 8) {
                if !nameFixed {
                    GuidedField(label: "Name", placeholder: "Hermes", text: $dispatch.form.name, width: 110)
                }
                GuidedField(label: "Address", placeholder: "https://hermes.your-tailnet.ts.net", text: $dispatch.form.url)
                    .help("Its API server's address: https, for example through tailscale serve, or http://127.0.0.1 on this Mac")
            }
            HStack(alignment: .bottom, spacing: 8) {
                GuidedField(label: dispatch.form.editing == nil ? "Key" : "Key (only to change it)", placeholder: "API_SERVER_KEY",
                            text: $dispatch.form.token, secure: true)
                    .help("Kept in this Mac's Keychain, bound to this exact address. A new address needs the key again.")
                PillButton("Connect", primary: tint, compact: true) { connect() }
                    .help("Saves, then checks that the agent answers with this key")
                QuietButton(title: "Cancel") { cancel() }
            }
            if let problem = dispatch.form.problem {
                Text(problem).font(.system(size: 12)).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.top, 4)
    }
}

// MARK: - Advanced

/// What belongs to no single agent, folded away: the repositories behind Shipped today, and the post skill.
struct AdvancedAgentOptions: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        DisclosureGroup(isExpanded: model.revealBinding("agents.advanced")) {
            GuidedCard {
                HStack(spacing: 8) {
                    Text("Shipped today").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
                    InfoHover(text: "Repositories whose commits since midnight show under Shipped today. Read from the local history only; nothing is fetched.")
                    Spacer()
                    PillButton("Add a repository…", compact: true) { pickRepo() }
                }
                .settingAnchor("agents.shippedToday")
                ForEach(model.agentSources.repos) { r in
                    HStack(spacing: 10) {
                        Image(systemName: "arrow.triangle.branch").foregroundStyle(p.today)
                        Text(r.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                        Text(r.path).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        QuietButton(title: "Remove") { model.removeRepo(r.path) }
                    }
                }
                Rectangle().fill(p.line).frame(height: 1)
                HStack(spacing: 8) {
                    Text("Post skill").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.ink)
                    InfoHover(text: "The counterphase skill folder. Copy it into an agent that saves its updates as files, so it knows how to send them to you.")
                    Spacer()
                    PillButton("Reveal the post skill", compact: true) { model.revealSkill() }
                }
                .settingAnchor("agents.postSkill")
            }
            .padding(.top, 8)
        } label: {
            Text(AgentsPane.sections[2]).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                .accessibilityAddTraits(.isHeader)
        }
        .settingAnchor("agents.advanced")
        .help("Shipped today repositories and the post skill")
        .padding(.top, 6)
    }

    private func pickRepo() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.showsHiddenFiles = true
        panel.prompt = "Allow reading"
        FilePanels.present(panel) { url in if let url { model.addRepo(.grant(url)) } }   // a sheet on Settings
    }
}

// MARK: - Finish

/// The finish step's words: what was saved, what to do next, the request Copy request copies, and what the last
/// action said. Its buttons are in the sheet's footer (AddAgentSheet.swift).
struct AgentFinishBody: View {
    @Environment(\.apPalette) private var p
    var finish: AgentFinish
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: finish.problem ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                    .font(.system(size: 15, weight: .semibold)).foregroundStyle(finish.problem ? p.mail : p.today)
                Text(finish.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let line = finish.line {
                Text(line).font(.system(size: 13.5)).foregroundStyle(finish.problem ? p.overdue : p.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .apHelp(finish.lineHelp ?? "")
            }
            if let request = finish.request {
                Text(request).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(p.dim).lineLimit(5).truncationMode(.tail)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.faint.opacity(0.08)))
                    .apHelp("What Copy request copies. Nothing secret is in it.")
            }
            if let working = finish.working {
                HStack(spacing: 6) {
                    WorkingDots()
                    Text(working).font(.system(size: 12.5)).foregroundStyle(p.dim)
                }
            }
            if let note = finish.note { GuidedNote(note) }
            if let needs = finish.needs {
                AgentNeedsList(needs: needs)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(tint.opacity(0.06)))
            }
        }
        .accessibilityElement(children: .contain)
    }
}

/// The lasting status on an agent's row: green Connected, amber while something is awaited, red when it needs
/// attention. The hover says what that means.
struct AgentStatePill: View {
    @Environment(\.apPalette) private var p
    var state: AgentSetupState
    var name: String

    static func color(_ tone: AgentSetupState.Tone, _ p: APPalette) -> Color {
        switch tone {
        case .good: ChipHue.green.color(p)
        case .waiting: ChipHue.amber.color(p)
        case .problem: p.overdue
        }
    }

    var body: some View {
        StatusPill(text: state.title, color: Self.color(state.tone, p))
            .fixedSize()
            .apHelp(state.help(name: name))
            .accessibilityLabel(Text("\(name): \(state.title). \(state.help(name: name))"))
    }
}

/// Inline editor for a sender-trusted email assistant's "Writes from" address (any email address works, even one not
/// connected as a main mail account).
private struct SenderAddressEditor: View {
    @Environment(\.apPalette) private var p
    var current: String
    var tint: Color
    var help: String
    var onSave: (String) -> Void
    @State private var draft = ""

    private var trimmed: String { draft.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    private var changed: Bool { !trimmed.isEmpty && trimmed != current.lowercased() }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("Writes from").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
            GuidedField(label: nil, placeholder: "assistant@example.test", text: $draft)
            if changed {
                PillButton("Save", primary: tint, compact: true) { onSave(draft) }
            }
        }
        .apHelp(help)
        .onAppear { if draft.isEmpty { draft = current } }
        .onChange(of: current) { _, next in
            if draft.isEmpty || draft.lowercased() == current.lowercased() { draft = next }
        }
    }
}
