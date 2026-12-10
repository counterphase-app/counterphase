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

/// The Agents page: Feed-based coding sessions (left), intelligent CLI view (center), and collapsible/resizable
/// Personal Agents companion rail (right) with 3 responsive breakpoints (wide >= 1100, medium 820..<1100, compact < 820).
public struct AgentsTab: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var widths: PanelWidths

    @State private var breakpoint: Breakpoint = .wide
    @State private var clampedContent: CGFloat = 1100
    @State private var liveWidth = LiveWidthRef()
    @State private var liveTotalWidth = LiveWidthRef()

    // Feed state
    @State private var selectedItemID: String?
    @State private var searchText = ""
    @State private var selectedTopic: String?
    @State private var selectedAgentKey: String?
    @State private var showStale = false
    @State private var composingAgent: AgentListRow?
    @State private var compactShowingDetail = false
    @State private var knownRunIDs: Set<UUID> = []
    @State private var pinnedIDs: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "agents.feed.pinnedIDs") ?? [])
    @State private var pendingArchiveConfirm: AgentFeedItem?
    @State private var lastArchivedCLI: (runIDs: [UUID], cardID: String, title: String, archivedTwins: Int)?
    @State private var lastArchivedT3Thread: String?
    @State private var archivedUndoToken = 0

    // Personal rail state
    @State private var selectedPersonalKey: String?
    @AppStorage("agents.personalRail.collapsed") private var railCollapsed = false
    @AppStorage("agents.personalRail.width") private var railWidth: Double = 300
    @State private var mediumOverlayOpen = false
    @State private var compactPersonalSheet = false

    private enum Breakpoint: Equatable { case wide, medium, compact }

    private static func breakpoint(for width: CGFloat) -> Breakpoint {
        if width >= 1100 { return .wide }
        if width >= 820 { return .medium }
        return .compact
    }

    /// The width the docked Personal rail takes at `total`: expanded (clamped) or the 46 pt strip in wide, the strip in
    /// medium, none in compact. When there are no personal agents yet, the rail stays collapsed to the slim strip until expanded.
    static func railFootprint(total: CGFloat, hasPersonal: Bool, collapsed: Bool, railWidth: CGFloat) -> CGFloat {
        guard total >= 820 else { return 0 }
        let effectiveCollapsed = hasPersonal ? collapsed : true
        if total < 1100 || effectiveCollapsed { return PersonalAgentsRail.collapsedWidth }
        return min(PersonalAgentsRail.maxWidth, max(PersonalAgentsRail.minWidth, railWidth))
    }

    private var hasPersonal: Bool { model.agentRows.contains { $0.family == .personal } }

    private func splitWidth(total: CGFloat) -> CGFloat {
        max(0, total - Self.railFootprint(total: total, hasPersonal: hasPersonal, collapsed: railCollapsed, railWidth: CGFloat(railWidth)))
    }

    /// Re-clamps the list │ detail split after the window or the rail changed size.
    private func updateSplitWidth(total: CGFloat, force: Bool = false) {
        let content = splitWidth(total: total)
        liveWidth.width = content
        let currentList = SplitLayout.listWidth(.agentList, stored: widths[.agentList], content: clampedContent)
        let nextList = SplitLayout.listWidth(.agentList, stored: widths[.agentList], content: content)
        if force || abs(nextList - currentList) >= 1 { clampedContent = content }
    }

    public init(model: AgentsModel, widths: PanelWidths? = nil) {
        self.model = model
        self.widths = widths ?? PanelWidths()
    }

    public var body: some View {
        let snapshot = AgentFeedBuilder.build(
            model: model,
            search: searchText,
            topic: selectedTopic,
            agentKey: selectedAgentKey,
            showStale: showStale,
            pinnedIDs: pinnedIDs
        )
        let personalRows = model.agentRows.filter { $0.family == .personal }
        let personalUnread = personalRows.filter { $0.newAnswer || $0.state == .needsYou }.count
        let selectedItem = snapshot.allVisible.first { $0.id == selectedItemID } ?? snapshot.allVisible.first
        let railWidthBinding = Binding<CGFloat>(
            get: { CGFloat(railWidth) },
            set: { railWidth = Double($0) }
        )

        ZStack(alignment: .trailing) {
            HStack(spacing: 0) {
                mainArea(
                    snapshot: snapshot,
                    selectedItem: selectedItem,
                    personalUnread: personalUnread
                )
                .frame(minWidth: 0, maxWidth: .infinity)
                .clipped()

                switch breakpoint {
                case .wide:
                    PersonalAgentsRail(
                        model: model,
                        personalRows: personalRows,
                        selectedKey: $selectedPersonalKey,
                        collapsed: personalRows.isEmpty ? Binding(
                            get: { !mediumOverlayOpen },
                            set: { collapsed in mediumOverlayOpen = !collapsed }
                        ) : $railCollapsed,
                        railWidth: railWidthBinding
                    )
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(1)
                case .medium:
                    PersonalAgentsRail(
                        model: model,
                        personalRows: personalRows,
                        selectedKey: $selectedPersonalKey,
                        collapsed: Binding(
                            get: { true },
                            set: { collapsed in if !collapsed { mediumOverlayOpen = true } }
                        ),
                        railWidth: railWidthBinding
                    )
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(1)
                case .compact:
                    EmptyView()
                }
            }

            // Medium-width floating overlay drawer for Personal agents
            if breakpoint == .medium && mediumOverlayOpen {
                Color.black.opacity(p.isDark ? 0.35 : 0.12)
                    .ignoresSafeArea()
                    .onTapGesture { withAnimation(.easeOut(duration: 0.16)) { mediumOverlayOpen = false } }

                PersonalAgentsRail(
                    model: model,
                    personalRows: personalRows,
                    selectedKey: $selectedPersonalKey,
                    collapsed: .constant(false),
                    railWidth: railWidthBinding,
                    isOverlay: true,
                    onCloseOverlay: { withAnimation(.easeOut(duration: 0.16)) { mediumOverlayOpen = false } }
                )
                .transition(.move(edge: .trailing))
            }
        }
        .overlay(alignment: .top) {
            undoToastOverlay
                .padding(.top, 12)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { newWidth in
            liveTotalWidth.width = newWidth
            let nextBP = Self.breakpoint(for: newWidth)
            if breakpoint != nextBP { breakpoint = nextBP }
            let isCompact = nextBP == .compact
            if model.page.single != isCompact { model.page.single = isCompact }
            updateSplitWidth(total: newWidth)
            if nextBP == .wide && !personalRows.isEmpty { mediumOverlayOpen = false }
        }
        .onChange(of: widths.agentList) { _, _ in
            clampedContent = liveWidth.width
        }
        .onChange(of: pinnedIDs) { _, newValue in
            UserDefaults.standard.set(Array(newValue).sorted(), forKey: "agents.feed.pinnedIDs")
        }
        // The rail opening, closing, being dragged or appearing changes what the split may use.
        .onChange(of: railCollapsed) { _, _ in updateSplitWidth(total: liveTotalWidth.width, force: true) }
        .onChange(of: railWidth) { _, _ in updateSplitWidth(total: liveTotalWidth.width, force: true) }
        .onChange(of: hasPersonal) { _, _ in updateSplitWidth(total: liveTotalWidth.width, force: true) }
        .onChange(of: model.cliRunner?.runs.count ?? 0) { _, _ in
            guard let runs = model.cliRunner?.runs else { return }
            let currentSet = Set(runs.map(\.id))
            if let newest = runs.last(where: { !knownRunIDs.contains($0.id) && !$0.archived }) {
                model.page.history = false
                composingAgent = nil
                let cardID = newest.sessionID.map { "run-session:\($0)" } ?? "run:\(newest.id.uuidString)"
                selectedItemID = cardID
                compactShowingDetail = true
                if newest.sessionID != nil {
                    model.cliRunner?.followUpRunByAgent[newest.agentKey] = newest.id
                }
            }
            knownRunIDs = currentSet
        }
        .onChange(of: model.selectedRow?.key) { _, newKey in
            guard let key = newKey,
                  let row = model.agentRows.first(where: { $0.key == key }),
                  row.family == .personal else { return }
            selectedPersonalKey = key
            switch breakpoint {
            case .wide: railCollapsed = false
            case .medium: mediumOverlayOpen = true
            case .compact: compactPersonalSheet = true
            }
        }
        .sheet(isPresented: $compactPersonalSheet) {
            PersonalAgentsRail(
                model: model,
                personalRows: personalRows,
                selectedKey: $selectedPersonalKey,
                collapsed: .constant(false),
                railWidth: .constant(380),
                isOverlay: true,
                onCloseOverlay: { compactPersonalSheet = false }
            )
            .frame(minWidth: 340, minHeight: 480)
        }
        .background(p.background)
        .task {
            knownRunIDs = Set(model.cliRunner?.runs.map(\.id) ?? [])
            guard !staticRendering else { return }
            await model.refresh()
            await model.cliRunner?.checkAvailability(force: true)
            model.choosePageSelection()
            await model.dispatch?.refreshLog()
        }
        .task(id: snapshot.workingCount > 0) {
            guard !staticRendering, snapshot.workingCount > 0 else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(2500))
                guard !Task.isCancelled else { break }
                await model.refresh()
            }
        }
        .onDisappear {
            model.feedKeyHandler = nil
            model.endT3Reading()
        }
        .onAppear {
            wireFeedKeys()
        }
        .onChange(of: selectedItemID) { _, _ in
            pendingArchiveConfirm = nil
        }
    }

    @ViewBuilder
    private func mainArea(
        snapshot: AgentFeedSnapshot,
        selectedItem: AgentFeedItem?,
        personalUnread: Int
    ) -> some View {
        let onSelect: (AgentFeedItem) -> Void = { item in
            model.page.history = false
            composingAgent = nil
            selectedItemID = item.id
            compactShowingDetail = true
            if case .session(let status) = item.payload {
                model.markSessionsSeen([status])
                model.markViewedInAgents(status)
                model.cliRunner?.followUpRunByAgent[item.appKey] = nil
                // Match this session's project folder in the composer when already approved.
                if let root = status.projectRoot,
                   let cli = model.cliRunner,
                   cli.folders.contains(where: { $0.path == root }) {
                    cli.selectFolder(root, for: item.appKey)
                }
            } else if case .cliRun(let turns) = item.payload, let latest = turns.last {
                for r in turns { model.cliRunner?.markSeen(r.id) }
                model.cliRunner?.followUpRunByAgent[latest.agentKey] = latest.sessionID != nil ? latest.id : nil
            }
        }
        let onStartNew: (AgentListRow) -> Void = { row in
            model.page.history = false
            model.cliRunner?.followUpRunByAgent[row.key] = nil
            composingAgent = row
            compactShowingDetail = true
        }
        let onArchive: (AgentFeedItem) -> Void = { item in
            archiveFeedItem(item, in: snapshot)
        }
        let onPin: (AgentFeedItem) -> Void = { item in
            if pinnedIDs.contains(item.id) {
                pinnedIDs.remove(item.id)
            } else {
                pinnedIDs.insert(item.id)
            }
        }

        if breakpoint != .compact {
            ListDetailSplit(widths: widths, panel: .agentList, content: clampedContent, liveContent: liveWidth) {
                AgentFeedColumn(
                    model: model,
                    snapshot: snapshot,
                    selectedItemID: $selectedItemID,
                    searchText: $searchText,
                    selectedTopic: $selectedTopic,
                    selectedAgentKey: $selectedAgentKey,
                    showStale: $showStale,
                    onSelectItem: onSelect,
                    onStartNewRun: onStartNew,
                    onArchiveItem: onArchive,
                    onTogglePin: onPin
                )
            } detail: {
                AgentFeedDetailPane(
                    model: model,
                    selectedItem: selectedItem,
                    composingAgent: composingAgent,
                    single: false,
                    onBack: { compactShowingDetail = false },
                    onClearComposing: { composingAgent = nil },
                    onStartNewRun: onStartNew,
                    onArchiveItem: onArchive,
                    onTogglePin: onPin
                )
            }
        } else if compactShowingDetail {
            AgentFeedDetailPane(
                model: model,
                selectedItem: selectedItem,
                composingAgent: composingAgent,
                single: true,
                onBack: { compactShowingDetail = false },
                onClearComposing: { composingAgent = nil },
                onStartNewRun: onStartNew,
                onArchiveItem: onArchive,
                onTogglePin: onPin
            )
        } else {
            AgentFeedColumn(
                model: model,
                snapshot: snapshot,
                selectedItemID: $selectedItemID,
                searchText: $searchText,
                selectedTopic: $selectedTopic,
                selectedAgentKey: $selectedAgentKey,
                showStale: $showStale,
                onSelectItem: onSelect,
                onStartNewRun: onStartNew,
                onArchiveItem: onArchive,
                onTogglePin: onPin,
                onOpenPersonalSheet: { compactPersonalSheet = true },
                personalUnreadCount: personalUnread
            )
        }
    }

    private func archiveFeedItem(_ item: AgentFeedItem, in snapshot: AgentFeedSnapshot) {
        let visible = snapshot.allVisible
        let nextID: String? = {
            guard let idx = visible.firstIndex(where: { $0.id == item.id }) else { return nil }
            if idx + 1 < visible.count { return visible[idx + 1].id }
            if idx > 0 { return visible[idx - 1].id }
            return nil
        }()
        pinnedIDs.remove(item.id)
        switch item.payload {
        case .session(let status):
            lastArchivedCLI = nil
            lastArchivedT3Thread = status.source == .t3 ? status.thread : nil
            model.archive(turn: status)
            if status.source == .t3 {
                let thread = status.thread
                Task { await model.settleT3Thread(thread, settled: true) }
            }
        case .cliRun(let turns):
            lastArchivedT3Thread = nil
            for run in turns { model.cliRunner?.archiveRun(run.id) }
            // Also dismiss any observed disk-reader twin (e.g. ~/.codex or ~/.claude) so it leaves the Brief immediately.
            let sids = Set(turns.compactMap { $0.sessionID?.lowercased() })
            var archivedTwins = 0
            for status in model.visible where status.parentID == nil {
                let key = AgentConnections.key(status.agent)
                let matchesSession = !sids.isEmpty && sids.contains(status.thread.lowercased())
                let matchesRecent = turns.contains { run in
                    run.agentKey == key && abs((run.finishedAt ?? run.startedAt).timeIntervalSince(status.ts)) < 180
                        && (run.prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == status.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())
                }
                if matchesSession || matchesRecent {
                    model.archive(turn: status)
                    archivedTwins += 1
                }
            }
            if !turns.isEmpty {
                lastArchivedCLI = (turns.map(\.id), item.id, item.title, archivedTwins)
                archivedUndoToken += 1
            }
        }
        if selectedItemID == item.id {
            selectedItemID = nextID
        }
    }

    private func undoArchive() {
        if let cliArchive = lastArchivedCLI {
            for runID in cliArchive.runIDs {
                model.cliRunner?.unarchiveRun(runID)
            }
            if cliArchive.archivedTwins > 0, model.page.undo != nil {
                model.undoLast()
            }
            selectedItemID = cliArchive.cardID
            lastArchivedCLI = nil
        } else if model.page.undo != nil {
            let t3Thread = lastArchivedT3Thread
            lastArchivedT3Thread = nil
            model.undoLast()
            if let t3Thread {
                Task { await model.settleT3Thread(t3Thread, settled: false) }
            }
        }
    }

    @ViewBuilder
    private var undoToastOverlay: some View {
        if let confirm = pendingArchiveConfirm {
            HStack(spacing: 10) {
                Text("Archive “\(confirm.title)”?")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                Text("Press E again")
                    .font(.system(size: 11.5))
                    .foregroundStyle(p.faint)
                PillButton("Archive", primary: p.agents, compact: true) {
                    let snap = AgentFeedBuilder.build(model: model, search: searchText, topic: selectedTopic, agentKey: selectedAgentKey, showStale: showStale, pinnedIDs: pinnedIDs)
                    pendingArchiveConfirm = nil
                    archiveFeedItem(confirm, in: snap)
                }
                Button("Cancel") { pendingArchiveConfirm = nil }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(p.dim)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(p.agents.opacity(0.45), lineWidth: 1))
            .shadow(color: Color.black.opacity(p.isDark ? 0.35 : 0.12), radius: 10, y: 4)
            .transition(.move(edge: .top).combined(with: .opacity))
            .task(id: confirm.id) {
                try? await Task.sleep(for: .seconds(4))
                if pendingArchiveConfirm?.id == confirm.id {
                    pendingArchiveConfirm = nil
                }
            }
        } else if let undo = model.page.undo {
            AgentsUndoBar(model: model, undo: undo)
                .padding(.horizontal, 24)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: undo.serial) {
                    let delay = undo.kind == .delete ? 6.0 : 3.5
                    try? await Task.sleep(for: .seconds(delay))
                    guard !Task.isCancelled, model.page.undo?.serial == undo.serial else { return }
                    model.dismissUndo()
                }
        } else if let cliArchive = lastArchivedCLI {
            HStack(spacing: 10) {
                Text("Archived \"\(cliArchive.title)\"")
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                PillButton("Undo", primary: p.agents, compact: true) {
                    undoArchive()
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
            .shadow(color: Color.black.opacity(p.isDark ? 0.35 : 0.12), radius: 10, y: 4)
            .transition(.move(edge: .top).combined(with: .opacity))
            .task(id: archivedUndoToken) {
                try? await Task.sleep(for: .seconds(3.5))
                if lastArchivedCLI?.cardID == cliArchive.cardID {
                    lastArchivedCLI = nil
                }
            }
        }
    }

    private func wireFeedKeys() {
        model.feedKeyHandler = { key in
            let snap = AgentFeedBuilder.build(model: model, search: searchText, topic: selectedTopic, agentKey: selectedAgentKey, showStale: showStale, pinnedIDs: pinnedIDs)
            let list = snap.allVisible
            let current = list.first { $0.id == selectedItemID } ?? list.first
            switch key {
            case .char("e"):
                guard let item = current else { return false }
                if pendingArchiveConfirm?.id == item.id {
                    pendingArchiveConfirm = nil
                    archiveFeedItem(item, in: snap)
                } else {
                    withAnimation(.easeOut(duration: 0.14)) { pendingArchiveConfirm = item }
                }
                return true
            case .char("p"):
                guard let item = current else { return false }
                if pinnedIDs.contains(item.id) { pinnedIDs.remove(item.id) } else { pinnedIDs.insert(item.id) }
                return true
            case .char("z"):
                if lastArchivedCLI != nil || model.page.undo != nil {
                    undoArchive()
                    return true
                }
                return false
            case .down, .char("j"):
                guard !list.isEmpty else { return false }
                let idx = current.flatMap { c in list.firstIndex { $0.id == c.id } } ?? -1
                selectedItemID = list[min(idx + 1, list.count - 1)].id
                return true
            case .up, .char("k"):
                guard !list.isEmpty else { return false }
                let idx = current.flatMap { c in list.firstIndex { $0.id == c.id } } ?? 0
                selectedItemID = list[max(idx - 1, 0)].id
                return true
            case .escape:
                if pendingArchiveConfirm != nil {
                    pendingArchiveConfirm = nil
                    return true
                }
                return false
            default:
                return false
            }
        }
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
