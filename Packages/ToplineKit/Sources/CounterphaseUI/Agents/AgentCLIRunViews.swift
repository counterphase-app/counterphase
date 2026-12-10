// Headless CLI run cards and composer controls (Slice 2, 9 December 2026;
// docs/proposals/2026-12-09-agents-pane-redesign-fable.md §3.2).
//
// Active runs render a calm progress card: live status pill (`Working…` + current step + elapsed time + Stop),
// folded step list (at most 4 recent lines, earlier ones behind a disclosure), and streaming Markdown output.
// Completed runs offer Follow up, Copy, Continue in Terminal (via the runner's safe `resume.command`), and Archive.

import SwiftUI
import CounterphaseCore
import CounterphaseRunnerKit

// MARK: - Composer CLI Controls (Folder Pill, Mode Pill, Channel Toggle)

/// Compact strip sitting inside `AgentComposerDock` for CLI-capable coding agents (Claude Code, Codex, Antigravity CLI):
/// approved project folder pill, Look-only / Can-edit mode pill, and a quiet Run here / Open app channel toggle.
struct AgentCLIComposerControls: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow
    var agent: AgentCLIAgent
    var cli: AgentCLIRunnerClient
    @State private var folderError: String?

    private var channel: AgentCLISendChannel { cli.channel(for: agent) }
    private var selectedFolder: AgentCLIFolder? { cli.selectedFolder(for: row.key) }
    private var mode: AgentCLIMode { cli.mode(for: row.key) }
    private var selectedModel: String? { cli.selectedModel(for: row.key) }
    private var modelLabel: String {
        let presets = AgentCLIRunnerClient.modelPresets(for: agent)
        if let selectedModel, let match = presets.first(where: { $0.id == selectedModel }) { return match.label }
        return selectedModel ?? "Model: Default"
    }
    private var hasHandoff: Bool { agent.knownAgent.handoff != nil }
    private var available: Bool { cli.isAvailable(agent) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                if channel == .cli {
                    folderMenu
                    modeMenu
                    if AgentCLIRunnerClient.modelPresets(for: agent).count > 1 {
                        modelMenu
                    }
                }
                if hasHandoff {
                    channelMenu
                }
                if channel == .cli, cli.availabilityChecked, !available {
                    Text("\(agent.executableName) not found")
                        .font(.system(size: 11))
                        .foregroundStyle(p.faint)
                        .lineLimit(1)
                        .apHelp("\(agent.displayName) CLI (\(agent.executableName)) wasn't found in your login PATH.")
                }
                Spacer(minLength: 0)
            }
            if let folderError {
                Text(folderError)
                    .font(.system(size: 11))
                    .foregroundStyle(p.overdue)
                    .lineLimit(2)
                    .padding(.leading, 2)
            }
        }
        .task(id: agent) {
            // Lazy, cached check on first visit to a CLI coding agent; never runs during view body evaluation.
            await cli.checkAvailability()
        }
    }

    private var folderMenu: some View {
        Menu {
            if !cli.folders.isEmpty {
                ForEach(cli.folders) { folder in
                    Button {
                        cli.selectFolder(folder.path, for: row.key)
                        folderError = nil
                    } label: {
                        HStack {
                            Text(folder.name)
                            if selectedFolder?.path == folder.path {
                                Image(systemName: "checkmark")
                            }
                        }
                    }
                }
                Divider()
            }
            Button("Choose project folder…") {
                if let result = cli.chooseFolder(for: row.key) {
                    switch result {
                    case .success: folderError = nil
                    case .failure(let problem): folderError = AgentCLIRunnerClient.problemMessage(problem, agent: agent)
                    }
                }
            }
            if !cli.folders.isEmpty {
                Menu("Remove folder") {
                    ForEach(cli.folders) { folder in
                        Button(folder.name, role: .destructive) {
                            cli.removeFolder(folder.path)
                        }
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "folder")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(selectedFolder == nil ? p.agents : p.dim)
                Text(selectedFolder?.name ?? "Choose folder…")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(selectedFolder == nil ? p.agents : p.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 7.5, weight: .semibold))
                    .foregroundStyle(p.faint)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Capsule().fill(selectedFolder == nil ? p.agents.opacity(p.isDark ? 0.2 : 0.1) : p.card))
            .overlay(Capsule().strokeBorder(selectedFolder == nil ? p.agents.opacity(0.35) : p.line, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp(selectedFolder.map { "Project folder: \($0.displayPath(home: cli.homeDirectory())). First run asks for folder permission." }
                ?? "Choose a project folder for \(agent.displayName) to work in.")
    }

    private var modeMenu: some View {
        Menu {
            ForEach(AgentCLIMode.allCases) { option in
                Button {
                    cli.setMode(option, for: row.key)
                } label: {
                    HStack {
                        Text(option.title)
                        if mode == option { Image(systemName: "checkmark") }
                    }
                }
                .help(option.help(for: agent))
            }
            Divider()
            Text(mode.help(for: agent))
        } label: {
            HStack(spacing: 4) {
                Image(systemName: mode.symbol)
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(p.dim)
                Text(mode.title)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 7.5, weight: .semibold))
                    .foregroundStyle(p.faint)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp(mode.help(for: agent))
    }

    private var modelMenu: some View {
        let presets = AgentCLIRunnerClient.modelPresets(for: agent)
        return Menu {
            ForEach(presets, id: \.label) { option in
                Button {
                    cli.setModel(option.id, for: row.key)
                } label: {
                    HStack {
                        Text(option.label)
                        if selectedModel == option.id { Image(systemName: "checkmark") }
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: "sparkles")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(selectedModel == nil ? p.faint : p.agents)
                Text(modelLabel)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(selectedModel == nil ? p.dim : p.ink)
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 7.5, weight: .semibold))
                    .foregroundStyle(p.faint)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(selectedModel == nil ? p.line : p.agents.opacity(0.35), lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp("Choose which model \(agent.displayName) uses for the next run or follow-up.")
    }

    private var channelMenu: some View {
        Menu {
            Button {
                cli.setChannel(.cli, for: agent)
            } label: {
                HStack {
                    Text("Run here (CLI)")
                    if channel == .cli { Image(systemName: "checkmark") }
                }
            }
            Button {
                cli.setChannel(.handoff, for: agent)
            } label: {
                HStack {
                    Text("Open \(agent.displayName)")
                    if channel == .handoff { Image(systemName: "checkmark") }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: channel == .cli ? "terminal" : "arrow.up.forward.app")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(p.faint)
                Text(channel.title)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 7.5, weight: .semibold))
                    .foregroundStyle(p.faint)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp(channel == .cli
                ? "Runs \(agent.displayName) headlessly in the background and streams progress here."
                : "Opens \(agent.displayName) in its own app or terminal with your prompt filled in.")
    }
}

// MARK: - Headless CLI Runs Timeline

/// Active and completed headless CLI runs for a coding agent, rendered cleanly in the thread timeline.
struct AgentCLIRunsTimeline: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow
    var includeActive = true
    var includeCompleted = true

    var body: some View {
        if let cli = model.cliRunner {
            let runs = cli.visibleRuns(for: row.key)
            let active = includeActive ? runs.filter(\.isActive) : []
            let completed = includeCompleted ? runs.filter { !$0.isActive } : []

            if !active.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(active) { run in
                        AgentCLIRunCard(model: model, cli: cli, run: run)
                    }
                }
            }

            if !completed.isEmpty {
                BlockTitle("Runs here")
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(completed) { run in
                        AgentCLIRunCard(model: model, cli: cli, run: run)
                    }
                }
                .padding(.bottom, BlockTitle.after)
            }
        }
    }
}

// MARK: - Single CLI Run Card

struct AgentCLIRunCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.controlActiveState) private var active
    var model: AgentsModel
    var cli: AgentCLIRunnerClient
    var run: AgentCLIRun

    @State private var showAllSteps = false
    @State private var expandedAnswer = false
    @State private var copied = false
    @State private var terminalFeedback: String?

    private static let visibleStepLimit = 4

    var body: some View {
        AgentCard(new: run.unread && !run.isActive) {
            VStack(alignment: .leading, spacing: 10) {
                headerRow
                promptInset
                if run.isActive {
                    liveStatusBar
                }
                if !run.steps.isEmpty {
                    stepsBlock
                }
                if !run.output.isEmpty {
                    answerBlock
                }
                if let error = run.errorMessage {
                    errorBanner(error)
                }
                if let terminalFeedback {
                    Text(terminalFeedback)
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.dim)
                }
                if !run.isActive {
                    completedFooter
                }
            }
        }
        .task(id: run.unread && !run.isActive) {
            guard !staticRendering, run.unread, !run.isActive else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled, active == .key else { return }
            cli.markSeen(run.id)
        }
        .accessibilityElement(children: .contain)
    }

    // MARK: Header & Prompt

    private var headerRow: some View {
        HStack(spacing: 6) {
            Text(run.agent.displayName)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(p.ink)
            Text("·").foregroundStyle(p.faint)
            Text(run.folderName)
                .font(APType.meta)
                .foregroundStyle(p.dim)
                .lineLimit(1)
                .truncationMode(.middle)
            Text("·").foregroundStyle(p.faint)
            Text(run.mode.title)
                .font(APType.meta)
                .foregroundStyle(p.dim)
            if let modelName = run.modelName {
                Text("·").foregroundStyle(p.faint)
                Text(modelName)
                    .font(APType.meta)
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
            }
            Spacer(minLength: 6)
            if run.unread && !run.isActive {
                Text("New")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(p.agents)
            }
            Text(AgentsModel.clock(run.finishedAt ?? run.startedAt, now: model.now(), calendar: model.calendar))
                .font(APType.time.monospacedDigit())
                .foregroundStyle(p.faint)
                .fixedSize()
        }
    }

    private var promptInset: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(run.prompt)
                .font(.system(size: 13))
                .foregroundStyle(p.ink)
                .lineLimit(4)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if !run.attachmentNames.isEmpty {
                AgentSentAttachmentsLine(names: run.attachmentNames)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
    }

    // MARK: Live Status Pill + Stop

    private var liveStatusBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 6) {
                WorkingDots(tint: p.today, size: 3.5)
                Text("Working…")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(p.today)
                if run.statusSummary != "Starting…" {
                    Text("·")
                        .foregroundStyle(p.faint)
                    Text(run.statusSummary)
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.ink)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(Capsule().fill(p.today.opacity(p.isDark ? 0.18 : 0.1)))

            if staticRendering {
                Text(run.elapsedLabel(now: model.now()))
                    .font(APType.time.monospacedDigit())
                    .foregroundStyle(p.faint)
                    .fixedSize()
            } else {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(run.elapsedLabel(now: context.date))
                        .font(APType.time.monospacedDigit())
                        .foregroundStyle(p.faint)
                        .fixedSize()
                }
            }

            Spacer(minLength: 4)

            PillButton("Stop", compact: true) {
                Task { await cli.cancel(runID: run.id) }
            }
            .fixedSize()
            .apHelp("Interrupts \(run.agent.displayName) cleanly (SIGINT, then SIGTERM after 5 seconds).")
        }
    }

    // MARK: Calm Folded Step List

    @ViewBuilder private var stepsBlock: some View {
        let total = run.steps.count
        let hiddenCount = showAllSteps ? 0 : max(0, total - Self.visibleStepLimit)
        let shown = showAllSteps ? run.steps : Array(run.steps.suffix(Self.visibleStepLimit))

        VStack(alignment: .leading, spacing: 4) {
            if hiddenCount > 0 {
                Button("Show \(hiddenCount) earlier \(hiddenCount == 1 ? "step" : "steps")") {
                    showAllSteps = true
                }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(p.agents)
            } else if showAllSteps && total > Self.visibleStepLimit {
                Button("Hide earlier steps") { showAllSteps = false }
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(p.faint)
            }

            ForEach(Array(shown.enumerated()), id: \.element.id) { idx, step in
                let isLatestActive = run.isActive && idx == shown.count - 1
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    if step.denied {
                        Image(systemName: "hand.raised.fill")
                            .font(.system(size: 9.5))
                            .foregroundStyle(p.mail)
                            .frame(width: 12)
                    } else if isLatestActive {
                        Circle()
                            .fill(p.today)
                            .frame(width: 6, height: 6)
                            .frame(width: 12)
                    } else {
                        Image(systemName: "checkmark")
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(p.faint)
                            .frame(width: 12)
                    }
                    Text(step.displayLine)
                        .font(.system(size: 12))
                        .foregroundStyle(step.denied ? p.mail : (isLatestActive ? p.ink : p.dim))
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Spacer(minLength: 4)
                }
                .apHelp(step.raw ?? step.displayLine)
            }
        }
        .padding(.vertical, 2)
    }

    // MARK: Streaming Markdown / Plain Text Answer Box

    private var answerBlock: some View {
        let isLong = ClippedText.isLong(run.output)
        return VStack(alignment: .leading, spacing: 6) {
            Group {
                if isLong && expandedAnswer {
                    ScrollView {
                        PostBodyView(blocks: AgentPostBody.parse(run.output), size: 13.5, open: { AgentLinkOpener.open($0) })
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                    }
                    .frame(maxHeight: 360)
                } else {
                    PostBodyView(blocks: AgentPostBody.parse(run.output), size: 13.5, open: { AgentLinkOpener.open($0) })
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .frame(maxHeight: isLong && !expandedAnswer ? 140 : nil, alignment: .top)
                        .clipped()
                        .mask {
                            if isLong && !expandedAnswer {
                                LinearGradient(
                                    stops: [.init(color: .black, location: 0.7), .init(color: .clear, location: 1)],
                                    startPoint: .top, endPoint: .bottom
                                )
                            } else {
                                Rectangle()
                            }
                        }
                        .textSelection(.enabled)
                }
            }
            if isLong {
                Button(expandedAnswer ? "Show less" : "Show full answer") {
                    expandedAnswer.toggle()
                }
                .buttonStyle(.plain)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(p.agents)
            }
        }
        .padding(.top, 2)
    }

    // MARK: Error Banner

    private func errorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 11.5))
                .foregroundStyle(p.overdue)
                .padding(.top, 1)
            Text(message)
                .font(.system(size: 12.5))
                .foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.overdue.opacity(p.isDark ? 0.16 : 0.08)))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.overdue.opacity(0.28), lineWidth: 1))
    }

    // MARK: Completed Footer Actions

    private var completedFooter: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(run.footerSummary(now: model.now()))
                .font(APType.meta.monospacedDigit())
                .foregroundStyle(p.faint)
            CardFoot {
                if run.sessionID != nil {
                    PillButton("Follow up", primary: p.agents, compact: true) {
                        cli.followUpRunByAgent[run.agentKey] = run.id
                        model.page.barFocus += 1
                    }
                    .fixedSize()
                    .apHelp("Continue this \(run.agent.displayName) session headlessly.")
                }
                if !run.output.isEmpty {
                    PillButton(copied ? "Copied" : "Copy", compact: true) {
                        model.copyText(run.output)
                        copied = true
                        Task {
                            try? await Task.sleep(for: .seconds(1.5))
                            copied = false
                        }
                    }
                    .fixedSize()
                    .apHelp("Copy the answer as text.")
                }
                if run.canResumeInTerminal {
                    PillButton("Continue in Terminal", icon: .open, compact: true) {
                        Task {
                            switch await cli.openInTerminal(runID: run.id) {
                            case .success:
                                terminalFeedback = "Opened in Terminal."
                            case .failure(let problem):
                                terminalFeedback = AgentCLIRunnerClient.problemMessage(problem, agent: run.agent)
                            }
                        }
                    }
                    .fixedSize()
                    .apHelp("Resumes this exact session in Terminal via the runner's safe resume script.")
                }
                Spacer(minLength: 0)
                PillButton("Archive", compact: true) {
                    cli.archiveRun(run.id)
                }
                .fixedSize()
                .apHelp("Remove this run from the thread timeline.")
            }
        }
    }
}
