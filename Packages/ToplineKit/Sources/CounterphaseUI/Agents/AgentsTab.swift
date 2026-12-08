// R2-D / R3-A Agents tab, since 4 December 2026 a list beside a conversation (AgentsPage.swift). The rows and cards
// below are drawn inside an agent's detail: Needs you cards, working chats with their helpers.
// Attention first (3 December 2026): Needs you is cards with the agent's own question and Open / Dismiss. A row is the
// thread's real name, where it works (repository · branch, never a worktree's hash), one status line (the model's line
// on where the work stands, else one written by rule; never raw shell or code, the raw last step is on hover, a quiet
// working indicator while a model writes) and one state chip; helpers sit under their parent behind "3 helpers".

import SwiftUI
import CounterphaseCore

/// "now", "4 min", "2 h", "yesterday", "3 d".
enum AgeText {
    static func short(_ date: Date, now: Date) -> String {
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case ..<60: return "now"
        case ..<3600: return "\(Int(s / 60)) min"
        case ..<86_400: return "\(Int(s / 3600)) h"
        case ..<(2 * 86_400): return "yesterday"
        default: return "\(Int(s / 86_400)) d"
        }
    }
}

/// The Agents page: the agents' list beside the selected agent (Mail's split, divider and keys); one column below
/// `AgentsPageLayout.splitFloor` with ‹ Agents (AgentsPage.swift; views in AgentListViews, AgentDetailViews,
/// AgentAnswerViews and AgentEarlierViews).
public struct AgentsTab: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var widths: PanelWidths

    public init(model: AgentsModel, widths: PanelWidths? = nil) {
        self.model = model
        self.widths = widths ?? PanelWidths()
    }

    public var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            let single = AgentsPageLayout.mode(content: width) == .single
            Group {
                if !single {
                    ListDetailSplit(widths: widths, panel: .agentList, content: width) {
                        AgentListColumn(model: model)
                    } detail: {
                        AgentDetailPane(model: model, single: false)
                    }
                } else if model.page.showingDetail {
                    AgentDetailPane(model: model, single: true)
                } else {
                    AgentListColumn(model: model)
                }
            }
            .onAppear { model.page.single = single }
            .onChange(of: single) { _, s in model.page.single = s }
        }
        .background(p.background)
        .task {
            guard !staticRendering else { return }
            await model.refresh()
            model.choosePageSelection()
            // One status check now; while a run waits, the outbox's own watcher checks on its back-off schedule.
            await model.dispatch?.refreshLog()
        }
        .onDisappear { model.endT3Reading() }
    }
}

/// "Recent · 2 replied · 1 done", collapsed until clicked.
struct RecentLine: View {
    @Environment(\.apPalette) private var p
    var items: [AgentStatus]
    var expanded: Bool
    var toggle: () -> Void

    var summary: String {
        let replied = items.filter { $0.state == .replied || $0.state == .stopped }.count, done = items.filter { $0.state == .done }.count
        return [replied > 0 ? "\(replied) replied" : nil, done > 0 ? "\(done) done" : nil].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        Button(action: toggle) {
            HStack(spacing: 12) {
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                    .frame(width: 26, height: 26)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
                Text("Recent").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.text)
                Text(summary).font(.system(size: 13)).foregroundStyle(p.faint)
                Text("· answered, not necessarily finished").font(.system(size: 13)).foregroundStyle(p.faint).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text("Recent, \(summary). \(expanded ? "Collapse" : "Expand")"))
    }
}

struct AgentRowView: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    @Bindable var model: AgentsModel
    var status: AgentStatus
    var selected: Bool
    /// Drawn inside a parent's helpers: smaller, with a "helper" badge.
    var nested = false

    static func dot(_ state: AgentStatus.State, _ p: APPalette) -> Color {
        switch state {
        case .needsYou: p.agents
        case .stopped: p.overdue
        case .running: p.today
        case .replied: p.voice
        case .done, .unavailable: p.faint
        }
    }

    private var quiet: Bool { [.replied, .done, .unavailable].contains(status.state) }

    private var stateLabel: String { Self.stateLabel(status, nested: nested) }

    /// The row's state word. A finished turn that ends by asking is "Asks you", never "Replied" or "Finished"
    /// (7 December 2026).
    static func stateLabel(_ status: AgentStatus, nested: Bool) -> String {
        if status.guess != nil, status.state == .replied || status.state == .needsYou { return AgentStatus.asksDetail }
        guard nested, status.source == .t3 else { return status.state.label }
        switch status.state {
        case .replied: return status.detail == "Stopped early" ? status.detail : "Finished"
        case .stopped: return "Failed"
        default: return status.state.label
        }
    }

    var body: some View {
        let dot = Self.dot(status.state, p)
        // Rows sit inside an agent's own page, which already names the agent: the model leads ("Opus 5.5 · Homelab ·
        // master"; Marc, 7 December 2026).
        let place = [status.modelName ?? "", status.whereLabel].filter { !$0.isEmpty }.joined(separator: " · ")
        HStack(alignment: .top, spacing: 12) {
            if !nested { AgentAvatar(spec: model.iconSpec(status), size: 30) }
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 7) {
                    Circle().fill(dot).frame(width: 7, height: 7).accessibilityLabel(stateLabel)
                    Text(status.title).font(.system(size: nested ? 13 : 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    if nested { CategoryChip("helper", hue: .grey).apHelp("A helper this chat started (a subagent)") }
                    if nested, let modelName = status.modelName {
                        CategoryChip(modelName, hue: .grey).apHelp("Model: \(status.model ?? modelName)")
                    }
                    if let pr = status.pullRequest { CategoryChip(pr, hue: .teal) }
                }
                if !nested, !place.isEmpty {
                    Text(place).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                        .apHelp(status.model.map { "Model: \($0)" } ?? place)
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(model.statusLine(status)).font(APType.row).foregroundStyle(quiet ? p.dim : p.text).lineLimit(2)
                    if model.isWritingStatus(status) { WorkingDots(tint: p.agents.opacity(0.7), size: 3.5) }
                }
                .apHelp(model.statusHelp(status))
                if !nested, let helpers = model.helperLine(of: status.id) {
                    Text(helpers).font(APType.chip).foregroundStyle(p.faint).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if hover || selected {
                HStack(spacing: 4) {
                    if model.canOpen(status) {
                        PillButton("Open", icon: .open, compact: true) { model.selectedID = status.id; model.open(status) }
                            .apHelp(AgentRowView.openHelp(status, model: model))
                    }
                    if status.state != .done && status.state != .running {
                        PillButton("Mark done", compact: true) { model.markDone(status) }
                            .apHelp("Hide it until \(status.agent) does more")
                    }
                    Menu {
                        if status.state == .running {
                            Button("Mark done") { model.markDone(status) }
                        }
                        Button("Dismiss") { model.dismiss(status) }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                            .frame(width: 22, height: 22).contentShape(Rectangle())
                    }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .apHelp("More actions")
                }
            }
            VStack(alignment: .trailing, spacing: 4) {
                Text(stateLabel).font(APType.chip).foregroundStyle(status.state == .done || status.state == .unavailable ? p.faint : dot)
                    .lineLimit(1).fixedSize()
                    .help(status.trustNote.map { "\(status.detail). \($0)." } ?? status.detail)
                Text(AgeText.short(status.ts, now: model.now())).font(APType.time).foregroundStyle(p.faint).fixedSize()
            }
        }
        .padding(.vertical, nested ? 8 : 10).padding(.horizontal, nested ? 12 : 14)
        .rowSurface(RowShape(kind: .solo), selected: selected, palette: p)
        .onHover { hover = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(status.title). \(place). \(stateLabel): \(model.statusLine(status))"))
    }

    static func openHelp(_ s: AgentStatus, model: AgentsModel) -> String {
        let host = s.host ?? s.parentID.flatMap { id in model.allItems.first { $0.id == id }?.host }
        switch host {
        case .t3Code?: return "Bring T3 Code to the front (it has no link to one chat yet)"
        case .terminal?: return "Bring the terminal that runs this session to the front"
        case .app?: return "Open \(host!.name)"
        case nil: return "Open the link \(s.agent) gave"
        }
    }
}

/// Subagents under a parent: active helpers (running, waiting, failed, or finished in the last 30 min) are shown
/// automatically at a glance; older finished helpers stay auto-hidden behind a quiet collapsible pill (capped to 5
/// initially with "Show all N…" so 69 old helpers never flood the page).
struct HelpersGroup: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: AgentsModel
    var parent: AgentStatus
    var helpers: [AgentStatus]
    var inLatest: Bool
    @State private var showAllFinished = false

    private static let recentWindow: TimeInterval = 30 * 60
    private static let finishedPageSize = 5

    private var split: (active: [AgentStatus], finished: [AgentStatus]) {
        let now = model.now()
        var active: [AgentStatus] = []
        var finished: [AgentStatus] = []
        for h in helpers {
            let isLive = h.state == .running || h.state == .needsYou || h.state == .stopped
            let isVeryRecent = now.timeIntervalSince(h.ts) < Self.recentWindow
            if isLive || isVeryRecent {
                active.append(h)
            } else {
                finished.append(h)
            }
        }
        return (active, finished)
    }

    var body: some View {
        let groups = split
        let openFinished = model.expandedHelpers.contains(parent.id)
        VStack(alignment: .leading, spacing: 6) {
            if !groups.active.isEmpty {
                HStack(alignment: .top, spacing: 10) {
                    Rectangle().fill(p.agents.opacity(0.45)).frame(width: 1.5).padding(.vertical, 2)
                    VStack(spacing: 4) {
                        ForEach(groups.active) { h in helperRow(h) }
                    }
                }
                .padding(.leading, 6)
            }
            if !groups.finished.isEmpty {
                Button {
                    if !openFinished, parent.source == .t3 { model.selectActivity(parent, parent: parent, inLatest: inLatest) }
                    model.toggleHelpers(parent.id)
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: openFinished ? "chevron.down" : "chevron.right").font(.system(size: 9.5, weight: .semibold))
                        Text(finishedSummary(groups.finished.count, open: openFinished))
                            .font(.system(size: 12, weight: .medium))
                    }
                    .foregroundStyle(p.faint)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp(openFinished ? "Hide older finished helpers" : "Show older finished helpers (subagents)")
                if openFinished {
                    let shown = showAllFinished ? groups.finished : Array(groups.finished.prefix(Self.finishedPageSize))
                    HStack(alignment: .top, spacing: 10) {
                        Rectangle().fill(p.line).frame(width: 1.5).padding(.vertical, 2)
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(shown) { h in helperRow(h) }
                            if !showAllFinished, groups.finished.count > Self.finishedPageSize {
                                Button("Show all \(groups.finished.count) finished helpers…") { showAllFinished = true }
                                    .buttonStyle(.plain)
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(p.agents)
                                    .padding(.top, 4).padding(.leading, 4)
                            }
                        }
                    }
                    .padding(.leading, 6)
                }
            }
        }
        .padding(.leading, 44)
    }

    private func finishedSummary(_ count: Int, open: Bool) -> String {
        if count == 1 { return open ? "Hide 1 finished helper" : "1 finished helper" }
        return open ? "Hide \(count) finished helpers" : "\(count) finished helpers"
    }

    private func helperRow(_ h: AgentStatus) -> some View {
        AgentRowView(model: model, status: h, selected: model.selectedID == h.id, nested: true)
            .contentShape(Rectangle())
            .onTapGesture { model.selectActivity(h, parent: parent, inLatest: inLatest) }
            .agentReadingAnchor(h.id, active: model.t3Reading?.selectedID == h.id)
    }
}

/// One agent waiting on the owner: a short line saying what is asked (written by the on-Mac model, AgentPushBrief.swift),
/// whose chat, Open and Dismiss. In the Agents tab the agent's own words follow; on the Brief they are on hover only, so
/// an agent's raw text never fills the Brief.
struct NeedsYouCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: AgentsModel
    var status: AgentStatus
    var selected = false
    var inBrief = false
    /// The Brief: a click or ↩ opens this agent's item in Agents (AgentQuickReply.swift).
    var openTab: (() -> Void)? = nil
    @State private var hover = false
    @FocusState private var cardFocused: Bool

    /// What the box under the line shows: never the agent's own words on the Brief.
    static func boxText(_ status: AgentStatus, cardLine: String, inBrief: Bool) -> String? {
        if inBrief { return status.question == nil && status.briefLine == nil ? cardLine : nil }
        return status.question ?? cardLine
    }

    var body: some View {
        let parent = model.parentTitle(status)
        // The model's line leads; the chat's own name moves to the place line.
        let named = !AgentStatus.isPlaceholderTitle(status.line) || status.opening != nil
        let chat = status.briefLine != nil && status.ownTitle != status.title && named ? status.ownTitle : ""
        // "Claude Code · Opus 5.5 · <chat> · Homelab · master": which agent and model lead (7 December 2026).
        let place = [status.who, chat, status.whereLabel].filter { !$0.isEmpty }.joined(separator: " · ")
        let writing = status.briefLine == nil && status.lineKey.map { model.push?.writingLines.contains($0) ?? false } ?? false
        let box = Self.boxText(status, cardLine: model.cardLine(status), inBrief: inBrief)
        HStack(alignment: .top, spacing: 12) {
            AgentAvatar(spec: model.iconSpec(status), size: 30)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 7) {
                    Circle().fill(AgentRowView.dot(status.state, p)).frame(width: 7, height: 7)
                    Text(status.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                        .apHelp(inBrief ? (status.question.map { "\(status.agent)'s own words: \($0)" } ?? status.title) : status.title)
                    if writing { WorkingDots().apHelp("Writing a short line for it…") }
                    if let parent {
                        Text("Helper in " + parent).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
                            .apHelp("A helper (subagent) that the chat “\(parent)” started")
                    }
                    Spacer(minLength: 6)
                    Text(AgeText.short(status.ts, now: model.now())).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                if !place.isEmpty {
                    Text(place).font(APType.meta).foregroundStyle(p.dim).lineLimit(1).truncationMode(.middle)
                        .apHelp(status.model.map { "Model: \($0)" } ?? place)
                }
                if let box {
                    Text(box)
                        .font(APType.row).foregroundStyle(p.text)
                        .lineLimit(6).fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.agents.opacity(0.07)))
                        .apHelp(status.question != nil ? "\(status.agent)'s own words" : model.statusHelp(status))
                }
                HStack(spacing: 6) {
                    Text(status.detail).font(APType.chip).foregroundStyle(p.agents).lineLimit(1)
                        .apHelp(status.trustNote.map { "\(status.detail). \($0)." } ?? status.detail)
                    Spacer(minLength: 6)
                    if model.canOpen(status) {
                        PillButton(inBrief ? "Open in \(status.host?.name ?? status.agent)" : "Open", icon: .open, primary: inBrief ? nil : p.agents,
                                   compact: true) { model.selectedID = status.id; model.open(status) }
                            .apHelp(AgentRowView.openHelp(status, model: model) + " to answer")
                    }
                    PillButton("Dismiss", key: inBrief ? "E" : nil, compact: true) { inBrief ? model.dismissFromBrief(status) : model.dismiss(status) }
                        .apHelp("Hide this until the agent asks again or does more. Z undoes it.")
                }
                // On the Agents page too, for an agent answered by email: the same field, always shown.
                if inBrief || model.quickReplyRoute(status) != nil {
                    BriefQuickReply(model: model, status: status, active: inBrief ? hover || cardFocused : true, inBrief: inBrief)
                }
            }
        }
        .padding(.vertical, 12).padding(.horizontal, 14)
        .rowSurface(RowShape(kind: .solo), selected: selected || (inBrief && cardFocused), palette: p, level: inBrief ? .lifted : .standard, edge: inBrief, shadow: !inBrief)
        .modifier(BriefCardOpen(enabled: inBrief, focused: $cardFocused, hover: $hover, dismiss: { model.dismissFromBrief(status) }) {
            model.openFromBrief(status)
            openTab?()
        })
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(status.title) needs you. \(status.question ?? status.detail)"))
    }
}

/// T3 Code is here but its chats are not read: one line to allow it.
struct T3AccessNote: View {
    @Environment(\.apPalette) private var p
    var open: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "rectangle.split.3x1").foregroundStyle(p.agents)
            Text("See T3 Code's chat names, questions and helpers here").font(.system(size: 13)).foregroundStyle(p.text).lineLimit(1)
            Spacer(minLength: 8)
            PillButton("Allow T3 Code…", primary: p.agents, compact: true, action: open)
                .apHelp("Settings → Agents → T3 Code → Show activity…: choose ~/.t3/userdata. Read-only; nothing is changed.")
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.agents.opacity(0.06)))
    }
}

struct ShippedRowView: View {
    @Environment(\.apPalette) private var p
    var repo: ShippedRepo
    var now: Date

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "arrow.triangle.branch").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.today)
                .frame(width: 30, height: 30)
                .background(Circle().fill(p.today.opacity(0.14)))
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 7) {
                    Text(repo.repo).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    CategoryChip("\(repo.count) commit\(repo.count == 1 ? "" : "s")", hue: .teal)
                }
                Text(repo.last).font(APType.row).foregroundStyle(p.text).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(AgeText.short(repo.ts, now: now)).font(APType.time).foregroundStyle(p.faint).fixedSize()
        }
        .padding(.vertical, 10).padding(.horizontal, 14)
        .rowSurface(RowShape(kind: .solo), selected: false, palette: p)
        .accessibilityElement(children: .combine)
    }
}
