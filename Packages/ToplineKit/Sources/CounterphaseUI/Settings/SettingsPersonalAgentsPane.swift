// R4 personal agents, as parts of Settings → Agents' rows (SettingsAgentsPane.swift): the folders posts arrive in, a
// waiting agent's Allow, the key shown once, and one agent's options (what it may send, signing, expected times,
// Revoke). Short titles; explanations on hover.

import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore

/// Posts (read-only) and Receipts (read-write): shared by every agent that sends updates.
struct PersonalFolderRows: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            folderRow("Posts", path: model.personal.folders.posts, badge: "Read-only",
                      help: "Agents write posts/<agent>/*.json here. Counterphase only reads it. Shared by every agent that sends updates.",
                      choose: { pick(write: false) { model.choosePostsFolder($0) } }, remove: { model.removePersonalFolder(out: false) })
            folderRow("Receipts", path: model.personal.folders.out, badge: "Writes here",
                      help: "counterphase-out: Counterphase writes <agent>/status.json and feedback.jsonl here, nothing else. Keep it apart from the posts folder.",
                      choose: { pick(write: true) { model.chooseOutFolder($0) } }, remove: { model.removePersonalFolder(out: true) })
        }
    }

    private func folderRow(_ title: String, path: GrantedPath?, badge: String, help: String, choose: @escaping () -> Void,
                           remove: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).frame(width: 70, alignment: .leading)
            if let path {
                StatusPill(text: badge, color: p.today).fixedSize()
                Text(path.path).font(.system(size: 12.5)).foregroundStyle(p.text).lineLimit(1).truncationMode(.middle)
                Spacer()
                QuietButton(title: "Change…", action: choose)
                QuietButton(title: "Remove", action: remove)
            } else {
                PillButton("Choose a folder…", primary: tint, compact: true, action: choose)
                Spacer()
            }
        }
        .help(help)
    }

    private func pick(write: Bool, _ done: @escaping @MainActor (GrantedPath) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = write ? "Allow writing receipts" : "Allow reading"
        // A sheet on Settings: the grant ends with Settings in front, on this pane.
        FilePanels.present(panel) { url in if let url { done(write ? .grantReadWrite(url) : .grant(url)) } }
    }
}

/// "New agent wants to post · Allow": a folder under posts/ with no paired agent.
struct PersonalPendingRow: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var pending: PendingPersonalAgent
    var tint: Color

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "hand.raised").foregroundStyle(p.agents)
            Text("New agent wants to send updates").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).fixedSize()
            Text("\(pending.id) · \(pending.files) file\(pending.files == 1 ? "" : "s")").font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1)
            Spacer()
            PillButton("Allow", primary: tint, compact: true) { model.allowPendingAgent(pending.id) }
        }
        .help("A folder posts/\(pending.id) appeared. Nothing in it is read until you allow it; Allow pairs it and shows a key once.")
    }
}

/// The key just made, shown once, with the setup line and where posts go.
struct PersonalRevealedKey: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var revealed: PersonalSettingsState.RevealedKey
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Key for \(revealed.name)").font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
            GuidedNote("Shown once. Give it to the agent as COUNTERPHASE_AGENT_KEY; Counterphase keeps it in the Keychain.", color: p.overdue)
            Text(revealed.key).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text).textSelection(.enabled).lineLimit(1)
                .truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 6) {
                PillButton("Copy key", primary: tint, compact: true) { model.copyToPasteboard(revealed.key, notice: "Key copied.") }
                PillButton("Copy setup line", compact: true) {
                    model.copyToPasteboard(model.envLine(revealed),
                                           notice: "Copied. Replace the two folders with the paths as your agent sees them, then run counterphase-post doctor.")
                }
                .help("export COUNTERPHASE_AGENT=… COUNTERPHASE_AGENT_KEY=… COUNTERPHASE_POSTS=\"<posts folder>\" COUNTERPHASE_OUT=\"<receipts folder>\"")
                Spacer()
                QuietButton(title: "Done") { model.dismissRevealedKey() }
            }
            GuidedNote(model.envNote)
            if model.personal.folders.posts == nil {
                GuidedNote("Choose where its posts arrive on this Mac:")
                PersonalFolderRows(model: model, tint: tint)
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card2))
    }
}

/// One paired agent's options: what it may send, signing, expected times, Revoke or Remove.
struct PersonalAgentOptions: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var agent: PersonalAgent
    var tint: Color

    var body: some View {
        let file = model.personal.fromFile[agent.id]
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Updates key").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
                Text(agent.id).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.faint).lineLimit(1)
                if !agent.active { StatusPill(text: "Stopped", color: p.overdue).fixedSize() }
                if file != nil { CategoryChip("counterphase.toml", hue: .grey).help("Set in counterphase.toml; the file wins over these settings") }
                Spacer()
                if agent.active {
                    QuietButton(title: "Revoke", color: p.overdue) { model.revokePersonalAgent(agent.id) }
                        .help("Stop reading its posts, including any already waiting, and delete its key")
                } else {
                    QuietButton(title: "Remove") { model.removePersonalAgent(agent.id) }.help("Forget this key and what the agent sent")
                }
            }
            if agent.active {
                kinds(fileKinds: file?.kinds)
                Toggle(isOn: Binding(get: { agent.unsignedAllowed }, set: { model.setPersonalUnsigned(agent.id, $0) })) {
                    Text("Accept unsigned updates").font(.system(size: 12.5)).foregroundStyle(p.text)
                }
                .toggleStyle(.checkbox)
                .help("Accept posts without a signature. Only for a folder on this Mac that nothing else syncs into.")
                ForEach(model.personal.seriesNames[agent.id] ?? [], id: \.self) { s in SeriesTimeRow(model: model, agent: agent.id, series: s) }
            }
        }
    }

    private func kinds(fileKinds: [AgentPostKind]?) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text("May send").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize().padding(.top, 3)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 6, alignment: .leading)], alignment: .leading, spacing: 6) {
                ForEach(AgentPostKind.allCases, id: \.self) { k in
                    let on = (fileKinds ?? agent.kinds).contains(k)
                    Button { model.setPersonalKind(agent.id, k, allowed: !on) } label: {
                        HStack(spacing: 4) {
                            Image(systemName: on ? "checkmark" : "plus").font(.system(size: 9, weight: .bold))
                            Text(k.title).font(.system(size: 12, weight: .medium)).lineLimit(1).fixedSize()
                        }
                        .foregroundStyle(on ? tint : p.dim)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(Capsule().fill(on ? tint.opacity(0.14) : p.card2))
                    }
                    .buttonStyle(.plain)
                    .disabled(fileKinds != nil)
                    .help(k.help)
                }
            }
        }
    }
}

/// "Morning messages · expected daily by [08:00]".
struct SeriesTimeRow: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var agent: String
    var series: String
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var text = ""

    var body: some View {
        HStack(spacing: 8) {
            Text(PersonalSeriesHealth.name(series)).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.text).lineLimit(1)
            Text("expected daily by").font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize()
            if staticRendering {
                Text(model.expected(agent, series: series).isEmpty ? "—" : model.expected(agent, series: series))
                    .font(.system(size: 12.5).monospacedDigit()).foregroundStyle(p.ink).frame(width: 64, alignment: .leading)
            } else {
                TextField("—", text: $text)
                    .textFieldStyle(.roundedBorder).frame(width: 64)
                    .onSubmit { model.setExpected(agent, series: series, text) }
            }
            Spacer(minLength: 0)
        }
        .help("Optional. After this time plus 30 minutes, the Agents tab says when it has not arrived. Press Return to save; empty clears it.")
        .onAppear { text = model.expected(agent, series: series) }
    }
}
