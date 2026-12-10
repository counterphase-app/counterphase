// Feed-based Agents UI:
// - `AgentFeedColumn`: priority-ordered coding session cards (app, model, chat, project), live search,
//   dynamically auto-detected project topics, and Calmness folding for older/stale sessions.
// - `AgentFeedDetailPane`: intelligent CLI session view — hides raw terminal/code spam behind a playful
//   collapsible activity pill, highlights final answers & decisions, and pins the CLI follow-up composer.

import SwiftUI
import CounterphaseCore
import CounterphaseRunnerKit
import CounterphaseStore

// MARK: - Left Column: Coding Agents Feed

struct AgentFeedColumn: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var snapshot: AgentFeedSnapshot
    @Binding var selectedItemID: String?
    @Binding var searchText: String
    @Binding var selectedTopic: String?
    @Binding var selectedAgentKey: String?
    @Binding var showStale: Bool
    var onSelectItem: (AgentFeedItem) -> Void
    var onStartNewRun: (AgentListRow) -> Void
    var onArchiveItem: (AgentFeedItem) -> Void
    var onTogglePin: (AgentFeedItem) -> Void
    var onOpenPersonalSheet: (() -> Void)? = nil
    var personalUnreadCount: Int = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(EdgeInsets(top: 28, leading: 16, bottom: 10, trailing: 14))
            searchAndTopics
                .padding(EdgeInsets(top: 0, leading: 14, bottom: 10, trailing: 14))
            Rectangle().fill(p.line).frame(height: 1)

            Group {
                if staticRendering {
                    Color.clear.overlay(alignment: .top) {
                        feedList.fixedSize(horizontal: false, vertical: true)
                    }.clipped()
                } else {
                    ScrollView { feedList }
                }
            }

            if snapshot.staleHiddenCount > 0 || showStale {
                Rectangle().fill(p.line).frame(height: 1)
                staleFooter
            }
            if model.historyDays > 0 {
                Rectangle().fill(p.line).frame(height: 1)
                AgentHistoryRow(model: model, selected: model.page.history)
                    .padding(.horizontal, 10).padding(.vertical, 7)
            }
        }
        .background(p.background)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "point.3.connected.trianglepath.dotted")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(p.agents)
                .frame(width: 26, height: 26)
                .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous)
                    .fill(p.agents.opacity(p.isDark ? 0.22 : 0.14)))
            Text("Agents")
                .font(APType.sectionTitle)
                .foregroundStyle(p.ink)
            if snapshot.needsYouCount > 0 {
                Text("\(snapshot.needsYouCount) needs you")
                    .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                    .foregroundStyle(p.agents)
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(Capsule().fill(p.agents.opacity(p.isDark ? 0.22 : 0.12)))
                    .lineLimit(1)
            } else if snapshot.workingCount > 0 {
                Text("\(snapshot.workingCount) working")
                    .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                    .foregroundStyle(p.today)
                    .padding(.horizontal, 7).padding(.vertical, 2)
                    .background(Capsule().fill(p.today.opacity(p.isDark ? 0.22 : 0.12)))
                    .lineLimit(1)
            }
            Spacer(minLength: 4)
            if let openPersonal = onOpenPersonalSheet {
                Button(action: openPersonal) {
                    HStack(spacing: 4) {
                        Image(systemName: "bubble.left.and.bubble.right")
                            .font(.system(size: 10.5, weight: .semibold))
                        if personalUnreadCount > 0 {
                            Text("\(personalUnreadCount)")
                                .font(.system(size: 10, weight: .bold).monospacedDigit())
                        }
                    }
                    .foregroundStyle(personalUnreadCount > 0 ? p.agents : p.dim)
                    .padding(.horizontal, 7).padding(.vertical, 4)
                    .background(Capsule().fill(p.card))
                    .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .apHelp("Open Personal agents (Muse, Hermes)")
            }
            newRunMenu
        }
    }

    private var codingAgentRows: [AgentListRow] {
        model.agentRows.filter { $0.family == .coding }
    }

    private var newRunMenu: some View {
        Menu {
            if !codingAgentRows.isEmpty {
                Section("New coding run") {
                    ForEach(codingAgentRows) { row in
                        Button(row.name) { onStartNewRun(row) }
                    }
                }
            }
            if model.canAddAgent {
                Divider()
                Button("Add an agent…") { model.startAddingAgent() }
            }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(p.dim)
                .frame(width: 24, height: 24)
                .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp("Start a new coding run or add an agent")
    }

    private var searchAndTopics: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11))
                        .foregroundStyle(p.faint)
                    TextField("Search chats, projects…", text: $searchText)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12))
                        .foregroundStyle(p.ink)
                    if !searchText.isEmpty {
                        Button { searchText = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 11))
                                .foregroundStyle(p.faint)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 8).padding(.vertical, 5)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line, lineWidth: 1))

                if snapshot.agentTypes.count > 1 || selectedAgentKey != nil {
                    agentTypeFilterMenu
                }
            }

            if !snapshot.topics.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 5) {
                        topicChip("All", active: selectedTopic == nil) {
                            selectedTopic = nil
                        }
                        ForEach(snapshot.topics, id: \.self) { topic in
                            topicChip(topic, active: selectedTopic == topic) {
                                selectedTopic = (selectedTopic == topic) ? nil : topic
                            }
                        }
                    }
                }
            }
        }
    }

    private var agentTypeFilterMenu: some View {
        let activeName = selectedAgentKey.flatMap { key in snapshot.agentTypes.first(where: { $0.key == key })?.name }
        return Menu {
            Button {
                selectedAgentKey = nil
            } label: {
                if selectedAgentKey == nil {
                    Label("All agents", systemImage: "checkmark")
                } else {
                    Text("All agents")
                }
            }
            Divider()
            ForEach(snapshot.agentTypes) { opt in
                Button {
                    selectedAgentKey = (selectedAgentKey == opt.key) ? nil : opt.key
                } label: {
                    if selectedAgentKey == opt.key {
                        Label(opt.name, systemImage: "checkmark")
                    } else {
                        Text(opt.name)
                    }
                }
            }
        } label: {
            HStack(spacing: 4) {
                Image(systemName: activeName == nil ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
                    .font(.system(size: 11, weight: .medium))
                if let activeName {
                    Text(activeName)
                        .font(.system(size: 11, weight: .semibold))
                        .lineLimit(1)
                }
            }
            .foregroundStyle(activeName == nil ? p.dim : p.agents)
            .padding(.horizontal, activeName == nil ? 7 : 8)
            .frame(height: 26)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(activeName == nil ? p.card : p.agents.opacity(0.12)))
            .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(activeName == nil ? p.line : p.agents.opacity(0.35), lineWidth: 1))
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp(activeName.map { "Filtered to \($0) — click to change" } ?? "Filter by agent (T3 Code, Claude Code, Codex, Antigravity)")
    }

    private func topicChip(_ title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.system(size: 11, weight: active ? .semibold : .medium))
                .foregroundStyle(active ? Color.white : p.dim)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Capsule().fill(active ? p.agents : p.card))
                .overlay(Capsule().strokeBorder(active ? p.agents : p.line, lineWidth: 1))
                .lineLimit(1)
        }
        .buttonStyle(.plain)
    }

    private var feedList: some View {
        VStack(alignment: .leading, spacing: 6) {
            if snapshot.allVisible.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text(searchText.isEmpty && selectedTopic == nil && selectedAgentKey == nil
                         ? "No active coding sessions right now."
                         : "No matching sessions.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(p.faint)
                    if searchText.isEmpty, selectedTopic == nil, selectedAgentKey == nil {
                        if let first = codingAgentRows.first {
                            PillButton("New \(first.name) run", primary: p.agents, compact: true) {
                                onStartNewRun(first)
                            }
                        } else {
                            let installed = AgentCLIAgent.allCases.filter { model.cliRunner?.availability[$0] != nil }
                            if !installed.isEmpty {
                                Text("Detected on this Mac:")
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundStyle(p.dim)
                                    .padding(.top, 2)
                                ForEach(installed, id: \.self) { cliAgent in
                                    HStack(spacing: 8) {
                                        Text(cliAgent.displayName)
                                            .font(.system(size: 12.5, weight: .medium))
                                            .foregroundStyle(p.ink)
                                        Spacer()
                                        if model.canAddAgent {
                                            PillButton("Add", primary: p.agents, compact: true) {
                                                model.startAddingAgent()
                                            }
                                        }
                                    }
                                    .padding(.horizontal, 10).padding(.vertical, 6)
                                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
                                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line, lineWidth: 1))
                                }
                            } else if model.canAddAgent {
                                PillButton("Add an agent…", primary: p.agents, compact: true) {
                                    model.startAddingAgent()
                                }
                            }
                        }
                    }
                }
                .padding(.horizontal, 10).padding(.top, 14)
            } else {
                let effectiveSelectedID: String? = {
                    if let id = selectedItemID, snapshot.allVisible.contains(where: { $0.id == id }) { return id }
                    return snapshot.allVisible.first?.id
                }()
                if !snapshot.active.isEmpty {
                    sectionHeader("Needs you & Active", count: snapshot.active.count)
                    ForEach(snapshot.active) { item in
                        AgentFeedCardView(
                            model: model,
                            item: item,
                            selected: !model.page.history && effectiveSelectedID == item.id
                        )
                        .onTapGesture { onSelectItem(item) }
                        .contextMenu {
                            Button(item.isPinned ? "Unpin (P)" : "Pin to top (P)") { onTogglePin(item) }
                            Button("Archive (E)") { onArchiveItem(item) }
                        }
                    }
                }
                if !snapshot.history.isEmpty {
                    sectionHeader("History", count: snapshot.history.count)
                        .padding(.top, snapshot.active.isEmpty ? 0 : 8)
                    ForEach(snapshot.history) { item in
                        AgentFeedCardView(
                            model: model,
                            item: item,
                            selected: !model.page.history && effectiveSelectedID == item.id
                        )
                        .onTapGesture { onSelectItem(item) }
                        .contextMenu {
                            Button(item.isPinned ? "Unpin (P)" : "Pin to top (P)") { onTogglePin(item) }
                            Button("Archive (E)") { onArchiveItem(item) }
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 10)
    }

    private func sectionHeader(_ title: String, count: Int) -> some View {
        HStack {
            Text(title.uppercased())
                .font(.system(size: 10, weight: .semibold))
                .tracking(0.5)
                .foregroundStyle(p.faint)
            Spacer(minLength: 4)
            Text("\(count)")
                .font(.system(size: 10, weight: .semibold).monospacedDigit())
                .foregroundStyle(p.faint)
        }
        .padding(.horizontal, 4).padding(.top, 2)
    }

    private var staleFooter: some View {
        Button { withAnimation(.easeOut(duration: 0.16)) { showStale.toggle() } } label: {
            HStack {
                Text(showStale ? "Showing older sessions" : "\(snapshot.staleHiddenCount) older hidden")
                    .font(.system(size: 11))
                    .foregroundStyle(p.dim)
                Spacer(minLength: 4)
                Text(showStale ? "Hide" : "Show")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(p.agents)
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(p.card.opacity(0.6))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Feed Session Card

struct AgentFeedCardView: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var item: AgentFeedItem
    var selected: Bool
    @State private var hover = false

    private var statusColor: Color {
        switch item.priority {
        case .needsYou: p.agents
        case .working: p.today
        case .finished: p.voice
        case .recent: p.faint
        }
    }

    private var appAccent: Color {
        switch item.appKey {
        case KnownAgent.t3Code.key: p.agents
        case KnownAgent.claudeCode.key: Color(red: 0.85, green: 0.47, blue: 0.34)
        case KnownAgent.codex.key: Color(red: 0.06, green: 0.64, blue: 0.50)
        case KnownAgent.antigravity.key: p.today
        default: p.dim
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                    .fill(appAccent)
                    .frame(width: 7, height: 7)
                Text(item.appName)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                if item.isPinned {
                    Image(systemName: "pin.fill")
                        .font(.system(size: 9))
                        .foregroundStyle(p.agents)
                }
                Spacer(minLength: 4)
                HStack(spacing: 4) {
                    if item.priority == .working {
                        WorkingDots(tint: statusColor, size: 3)
                    } else if item.isUnread && item.priority == .finished {
                        Circle().fill(p.agents).frame(width: 5, height: 5)
                    }
                    Text(item.statusLabel(now: model.now(), calendar: model.calendar))
                        .font(.system(size: 10, weight: .semibold).monospacedDigit())
                        .foregroundStyle(statusColor)
                        .lineLimit(1)
                }
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Capsule().fill(statusColor.opacity(p.isDark ? 0.18 : 0.10)))
            }

            Text(item.title)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(p.ink)
                .lineLimit(1)

            HStack(spacing: 4) {
                if !item.project.isEmpty {
                    metaBadge(item.project)
                }
                if let modelName = item.modelName, !modelName.isEmpty {
                    metaBadge(modelName)
                }
            }

            if !item.gist.isEmpty {
                Text(item.gist)
                    .font(.system(size: 11.5))
                    .foregroundStyle(item.priority == .needsYou ? p.text : p.dim)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(selected ? p.agents.opacity(p.isDark ? 0.16 : 0.08) : (hover ? p.card : p.background))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(selected ? p.agents.opacity(0.65) : p.line, lineWidth: selected ? 1.2 : 1)
        )
        .opacity(item.isStale && !selected ? 0.78 : 1)
        .contentShape(Rectangle())
        .onHover { hover = $0 }
    }

    private func metaBadge(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 10, design: .monospaced))
            .foregroundStyle(p.dim)
            .padding(.horizontal, 5).padding(.vertical, 1.5)
            .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(p.card2))
            .lineLimit(1)
    }
}

// MARK: - Center Pane: Intelligent CLI Session View

struct AgentFeedDetailPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    var selectedItem: AgentFeedItem?
    var composingAgent: AgentListRow?
    var single: Bool
    var onBack: () -> Void
    var onClearComposing: () -> Void
    var onStartNewRun: (AgentListRow) -> Void = { _ in }
    var onArchiveItem: (AgentFeedItem) -> Void
    var onTogglePin: (AgentFeedItem) -> Void

    @State private var stepsExpanded = false
    @State private var terminalFeedback: String?
    @State private var paneWidth: CGFloat = 720
    @State private var timelineTurns: [AgentTimelineTurn] = []
    @State private var timelineSessionID: String?
    @State private var showAllTimelineTurns = false
    @State private var expandedTurnIDs: Set<String> = []

    @MainActor private static var parsedBodyCache: [String: [AgentPostBody.Block]] = [:]

    @MainActor
    private static func cachedBlocks(for run: AgentCLIRun) -> [AgentPostBody.Block] {
        guard !run.isActive else { return AgentPostBody.parse(run.output, allowLocalFiles: true) }
        let key = "\(run.id.uuidString):\(run.output.count)"
        if let hit = parsedBodyCache[key] { return hit }
        let blocks = AgentPostBody.parse(run.output, allowLocalFiles: true)
        if parsedBodyCache.count >= 64 { parsedBodyCache.removeAll(keepingCapacity: true) }
        parsedBodyCache[key] = blocks
        return blocks
    }

    var body: some View {
        let cols = AgentsPageLayout.single(pane: paneWidth)
        VStack(alignment: .leading, spacing: 0) {
            if model.page.history {
                ScrollView {
                    AgentHistoryView(model: model)
                        .frame(maxWidth: cols.block, alignment: .topLeading)
                        .padding(.horizontal, cols.padding)
                        .padding(.top, 24)
                        .frame(maxWidth: .infinity, alignment: .top)
                }
            } else if let composing = composingAgent {
                newRunView(row: composing, cols: cols)
            } else if let item = selectedItem {
                sessionView(item: item, cols: cols)
            } else {
                emptyView(cols: cols)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.background)
        .onGeometryChange(for: CGFloat.self, of: \.size.width) { newWidth in
            if abs(newWidth - paneWidth) >= 16 { paneWidth = newWidth }
        }
        .onChange(of: selectedItem?.id) { _, _ in
            stepsExpanded = false
            terminalFeedback = nil
            showAllTimelineTurns = false
            expandedTurnIDs = []
        }
    }

    // MARK: Selected Item View

    @ViewBuilder
    private func sessionView(item: AgentFeedItem, cols: AgentsPageLayout.Columns) -> some View {
        // Fixed Header
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                if single {
                    Button(action: onBack) {
                        Text("‹ Agents")
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(p.agents)
                    }
                    .buttonStyle(.plain)
                    .padding(.bottom, 4)
                }
                HStack(alignment: .top, spacing: 10) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.title)
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(p.ink)
                            .lineLimit(2)
                        HStack(spacing: 6) {
                            Text(item.appName)
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(p.text)
                            if !item.project.isEmpty {
                                Text("·").foregroundStyle(p.faint)
                                Text(item.project)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .foregroundStyle(p.dim)
                            }
                            if let branch = item.branch {
                                Text("(\(branch))")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(p.faint)
                            }
                            if let modelName = item.modelName {
                                Text("·").foregroundStyle(p.faint)
                                Text(modelName)
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(p.dim)
                            }
                        }
                    }
                    Spacer(minLength: 8)
                    headerActions(for: item)
                }
                if let terminalFeedback {
                    Text(terminalFeedback)
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.dim)
                }
            }
            .frame(maxWidth: cols.block, alignment: .leading)
            .padding(.horizontal, cols.padding)
            .padding(.top, single ? 14 : 24)
            .padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .center)
            Rectangle().fill(p.line).frame(height: 1)
        }

        // Scrollable Intelligence Stream (with Distilled Conversation Timeline & auto-scroll to latest)
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if item.priority != .working && item.priority != .needsYou
                        && model.now().timeIntervalSince(item.timestamp) >= AgentFeedBuilder.quietWarningThreshold {
                        staleBanner(for: item)
                    }
                    switch item.payload {
                    case .cliRun(let turns):
                        cliRunConversation(turns)
                    case .session(let status):
                        observedSessionStream(status)
                    }
                    Color.clear.frame(height: 1).id("timeline-bottom")
                }
                .frame(width: cols.conversation, alignment: .leading)
                .padding(.horizontal, cols.padding)
                .padding(.vertical, 18)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .task(id: timelineLoadKey(for: item)) {
                guard case .session(let status) = item.payload else {
                    timelineTurns = []
                    timelineSessionID = nil
                    return
                }
                if timelineSessionID != status.id {
                    timelineTurns = []
                    timelineSessionID = status.id
                }
                guard let loader = model.loadTimeline else { return }
                let loaded = await loader(status)
                guard !Task.isCancelled else { return }
                if loaded != timelineTurns {
                    timelineTurns = loaded
                    proxy.scrollTo("timeline-bottom", anchor: .bottom)
                }
            }
            .onChange(of: item.id) { _, _ in
                proxy.scrollTo("timeline-bottom", anchor: .bottom)
            }
        }

        // Pinned composer: T3 Code threads take a follow-up message; Counterphase-launched CLI runs take a follow-up;
        // external terminal sessions (e.g. Claude Code / Codex started outside Counterphase) cannot be resumed here,
        // so show an honest footer instead of a deceptive composer pointed at another folder.
        if case .session(let status) = item.payload, status.source == .t3 {
            T3FollowUpDock(model: model, status: status, cols: cols)
                .id("t3-follow-up-\(status.thread)")
        } else if case .cliRun = item.payload, let composerRow = composerRow(for: item) {
            AgentComposerDock(model: model, row: composerRow, cols: cols)
        } else if case .session(let status) = item.payload {
            externalSessionFooter(status: status, row: composerRow(for: item), cols: cols)
        }
    }

    @ViewBuilder
    private func headerActions(for item: AgentFeedItem) -> some View {
        HStack(spacing: 6) {
            Button { onTogglePin(item) } label: {
                Image(systemName: item.isPinned ? "pin.fill" : "pin")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(item.isPinned ? p.agents : p.dim)
                    .frame(width: 26, height: 24)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .apHelp(item.isPinned ? "Unpin (P)" : "Pin to top (P)")

            Button { onArchiveItem(item) } label: {
                Image(systemName: "archivebox")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .frame(width: 26, height: 24)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .apHelp("Archive conversation (E) · ⌘Z to undo")

            switch item.payload {
            case .cliRun(let turns):
                if let latest = turns.last {
                    if latest.isActive, let cli = model.cliRunner {
                        PillButton("Stop", compact: true) {
                            Task { _ = await cli.cancel(runID: latest.id) }
                        }
                    }
                    if latest.canResumeInTerminal, let cli = model.cliRunner {
                        PillButton("Terminal ↗", compact: true) {
                            Task {
                                switch await cli.openInTerminal(runID: latest.id) {
                                case .success: terminalFeedback = "Opened in Terminal."
                                case .failure(let problem):
                                    terminalFeedback = AgentCLIRunnerClient.problemMessage(problem, agent: latest.agent)
                                }
                            }
                        }
                    }
                }
            case .session(let status):
                PillButton("Open in \(status.agent) ↗", compact: true) {
                    model.openSession(status)
                }
            }
        }
    }

    private func staleBanner(for item: AgentFeedItem) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "clock")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(p.faint)
            Text("Conversation looks stale — quiet for \(AgeText.short(item.timestamp, now: model.now())).")
                .font(.system(size: 12))
                .foregroundStyle(p.dim)
            Spacer(minLength: 8)
            PillButton("Archive", compact: true) {
                onArchiveItem(item)
            }
            .apHelp("Archive this conversation (E)")
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(p.card.opacity(0.7)))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(p.line, lineWidth: 1))
    }

    // MARK: Headless CLI Run Stream (with subtle terminal flair)

    @ViewBuilder
    private func cliRunConversation(_ turns: [AgentCLIRun]) -> some View {
        ForEach(turns) { run in
            cliRunStream(run, isLatest: run.id == turns.last?.id)
        }
    }

    private func terminalAccent(for agentKey: String) -> Color {
        switch agentKey {
        case KnownAgent.claudeCode.key: Color(red: 0.85, green: 0.47, blue: 0.34)
        case KnownAgent.codex.key: Color(red: 0.06, green: 0.64, blue: 0.50)
        case KnownAgent.t3Code.key: p.agents
        default: p.today
        }
    }

    /// Subtle terminal-styled user prompt bubble (`> prompt` + monospace `~/folder`).
    private func terminalPromptBubble(_ text: String, folder: String, accent: Color, mode: AgentCLIMode? = nil) -> some View {
        HStack {
            Spacer(minLength: 36)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) {
                    Text("~/\(folder)")
                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                        .foregroundStyle(p.faint)
                    if let mode {
                        HStack(spacing: 3) {
                            Image(systemName: mode.symbol).font(.system(size: 8, weight: .semibold))
                            Text(mode.title).font(.system(size: 10, weight: .medium))
                        }
                        .foregroundStyle(mode == .canEdit ? p.agents : p.faint)
                        .apHelp(mode.help)
                    }
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(">")
                        .font(.system(size: 12.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(accent)
                    Text(text)
                        .font(.system(size: 13))
                        .foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        }
    }

    /// Subtle terminal-styled reply card with a quiet `>_` header bar and left accent rail.
    private func terminalReplyCard<Content: View>(
        headerLeft: String,
        kicker: String,
        kickerColor: Color,
        accent: Color,
        summary: AgentAnswerHeadline.Distilled? = nil,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "terminal")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(accent)
                Text(headerLeft)
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if let tag = summary?.outcomeTag {
                    Text(tag)
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(accent)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Capsule().fill(accent.opacity(p.isDark ? 0.18 : 0.10)))
                }
                Text(kicker)
                    .font(.system(size: 9.5, weight: .bold))
                    .tracking(0.6)
                    .foregroundStyle(kickerColor)
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(p.card2.opacity(p.isDark ? 0.55 : 0.7))

            Rectangle().fill(p.line).frame(height: 1)

            if let summary {
                Text(summary.headline)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14).padding(.top, 11).padding(.bottom, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(accent.opacity(p.isDark ? 0.06 : 0.035))
                Rectangle().fill(p.line.opacity(0.65)).frame(height: 1)
            }

            content()
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(p.card))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: 11, bottomLeadingRadius: 11, bottomTrailingRadius: 0, topTrailingRadius: 0)
                .fill(accent.opacity(0.8))
                .frame(width: 3)
        }
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(p.line, lineWidth: 1))
    }

    @ViewBuilder
    private func cliRunStream(_ run: AgentCLIRun, isLatest: Bool = true) -> some View {
        let accent = terminalAccent(for: run.agentKey)

        // User prompt bubble with subtle `>` terminal flair
        terminalPromptBubble(run.prompt, folder: run.folderName, accent: accent, mode: run.mode)

        // Playful collapsed working/steps pill (hides raw tool noise by default)
        let phrase = run.isActive
            ? AgentWorkingQuips.phrase(seed: run.id.uuidString, stepCount: run.steps.count)
            : Self.activityPhrase(for: run)

        activityCollapseCard(
            active: run.isActive,
            phrase: phrase,
            dot: Self.activityTone(for: run),
            stepLines: run.steps.map { $0.count > 1 ? "\($0.what) (\($0.count))" : $0.what },
            metaRight: run.durationSeconds.map { "\($0)s" }
        )

        // Distilled latest answer / update with subtle terminal header
        if !run.output.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let meta = [run.agent.executableName, run.folderName, run.modelName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
            terminalReplyCard(
                headerLeft: meta,
                kicker: run.isActive ? "LATEST UPDATE" : "LATEST ANSWER",
                kickerColor: run.isActive ? p.agents : p.voice,
                accent: accent,
                summary: AgentAnswerHeadline.distill(run.output)
            ) {
                PostBodyView(blocks: Self.cachedBlocks(for: run), open: { model.openURL($0) })
            }
        }

        if let err = run.errorMessage {
            VStack(alignment: .leading, spacing: 6) {
                Text(run.status == .timedOut ? "TIMED OUT" : "COULDN'T FINISH")
                    .font(.system(size: 10, weight: .bold))
                    .tracking(0.6)
                    .foregroundStyle(p.overdue)
                Text(err)
                    .font(.system(size: 13))
                    .foregroundStyle(p.ink)
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(p.overdue.opacity(0.08)))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(p.overdue.opacity(0.4), lineWidth: 1))
        }

        if !run.deniedSteps.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("HELD BACK IN LOOK ONLY")
                    .font(.system(size: 10, weight: .bold))
                    .tracking(0.6)
                    .foregroundStyle(p.mail)
                ForEach(run.deniedSteps, id: \.self) { step in
                    Text("• \(step)")
                        .font(.system(size: 12))
                        .foregroundStyle(p.dim)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        }

        // Quick footer actions on the latest finished turn
        if isLatest, !run.isActive, let cli = model.cliRunner {
            HStack(spacing: 8) {
                if !run.output.isEmpty {
                    PillButton("Copy", compact: true) {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(run.output, forType: .string)
                    }
                }
                PillButton("Archive", compact: true) {
                    cli.archiveRun(run.id)
                }
            }
        }
    }

    // MARK: Observed Session Stream (T3 Code / Claude Code / Codex / Antigravity)

    private func timelineLoadKey(for item: AgentFeedItem) -> String {
        if case .session(let status) = item.payload {
            return "\(status.id):\(Int(status.ts.timeIntervalSince1970)):\(status.tail.count):\(status.state.rawValue)"
        }
        return item.id
    }

    private func timelineUserTurn(_ turn: AgentTimelineTurn) -> some View {
        let expanded = expandedTurnIDs.contains(turn.id)
        return HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 3) {
                Text(turn.text)
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.ink)
                    .lineLimit(expanded ? nil : 3)
                    .multilineTextAlignment(.leading)
                if let ts = turn.timestamp {
                    Text(AgeText.short(ts, now: model.now()))
                        .font(.system(size: 10))
                        .foregroundStyle(p.faint)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            .contentShape(Rectangle())
            .onTapGesture {
                withAnimation(.easeOut(duration: 0.14)) {
                    if expanded { expandedTurnIDs.remove(turn.id) } else { expandedTurnIDs.insert(turn.id) }
                }
            }
        }
    }

    private func timelineCompactAssistantTurn(_ turn: AgentTimelineTurn, accent: Color) -> some View {
        let expanded = expandedTurnIDs.contains(turn.id)
        let badge = AgentAnswerHeadline.turnBadge(for: turn.text, stepCount: turn.stepCount)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: badge.icon)
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(accent)
                Text(badge.label)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(p.ink)
                if turn.stepCount >= 2 {
                    Text("· \(turn.stepCount) tools")
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(p.faint)
                }
                Spacer(minLength: 8)
                if let ts = turn.timestamp {
                    Text(AgeText.short(ts, now: model.now()))
                        .font(.system(size: 10.5))
                        .foregroundStyle(p.faint)
                }
                Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(p.faint)
            }
            if expanded {
                PostBodyView(blocks: AgentPostBody.parse(turn.text, allowLocalFiles: true), open: { model.openURL($0) })
            } else {
                Text(AgentAnswerHeadline.cleanPreview(turn.text))
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.text)
                    .lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card.opacity(0.65)))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture {
            withAnimation(.easeOut(duration: 0.14)) {
                if expanded { expandedTurnIDs.remove(turn.id) } else { expandedTurnIDs.insert(turn.id) }
            }
        }
    }

    @ViewBuilder
    private func observedSessionStream(_ status: AgentStatus) -> some View {
        let split = Self.splitTail(status.tail)
        let isRunning = status.state == .running
        let accent = terminalAccent(for: AgentConnections.key(status.agent))
        let meta = [status.agent.lowercased(), status.project, status.modelName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")

        if timelineSessionID == status.id, !timelineTurns.isEmpty {
            let visibleLimit = 6
            let hiddenCount = showAllTimelineTurns ? 0 : max(0, timelineTurns.count - visibleLimit)
            let displayed = hiddenCount > 0 ? Array(timelineTurns.suffix(visibleLimit)) : timelineTurns
            let latestID = displayed.last?.id

            if hiddenCount > 0 {
                Button {
                    withAnimation(.easeOut(duration: 0.16)) { showAllTimelineTurns = true }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: 11))
                        Text("Show \(hiddenCount) earlier \(hiddenCount == 1 ? "turn" : "turns")")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundStyle(p.dim)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(Capsule().fill(p.card))
                    .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, alignment: .center)
            }

            ForEach(displayed) { turn in
                let isHeroAssistant = (turn.id == latestID && turn.role == .assistant)
                if turn.role == .user {
                    timelineUserTurn(turn)
                } else if isHeroAssistant {
                    let phrase = isRunning
                        ? AgentWorkingQuips.phrase(seed: status.id, stepCount: max(split.steps.count, turn.stepCount))
                        : (turn.stepCount > 0
                           ? "Completed \(turn.stepCount) logged \(turn.stepCount == 1 ? "step" : "steps")"
                           : (split.steps.isEmpty ? status.state.label : "Completed \(split.steps.count) logged steps"))
                    activityCollapseCard(
                        active: isRunning,
                        phrase: phrase,
                        dot: status.state == .stopped ? .failed : (status.state == .needsYou ? .attention : .done),
                        stepLines: split.steps,
                        metaRight: AgeText.short(turn.timestamp ?? status.ts, now: model.now())
                    )
                    terminalReplyCard(
                        headerLeft: meta,
                        kicker: "LATEST ANSWER",
                        kickerColor: isRunning ? p.agents : p.voice,
                        accent: accent,
                        summary: AgentAnswerHeadline.distill(turn.text, fallbackSummary: status.summary)
                    ) {
                        PostBodyView(blocks: AgentPostBody.parse(turn.text, allowLocalFiles: true), open: { model.openURL($0) })
                    }
                } else {
                    timelineCompactAssistantTurn(turn, accent: accent)
                }
            }

            // If the agent is currently working after the latest user message, show the live working pill at the bottom.
            if isRunning && displayed.last?.role != .assistant {
                activityCollapseCard(
                    active: true,
                    phrase: AgentWorkingQuips.phrase(seed: status.id, stepCount: split.steps.count),
                    dot: .attention,
                    stepLines: split.steps,
                    metaRight: AgeText.short(status.ts, now: model.now())
                )
            }
        } else {
            if let opening = status.opening, !opening.isEmpty {
                HStack {
                    Spacer(minLength: 40)
                    Text(opening)
                        .font(.system(size: 13))
                        .foregroundStyle(p.ink)
                        .padding(.horizontal, 12).padding(.vertical, 9)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line, lineWidth: 1))
                }
            }

            let phrase = isRunning
                ? AgentWorkingQuips.phrase(seed: status.id, stepCount: split.steps.count)
                : (split.steps.isEmpty ? status.state.label : "Completed \(split.steps.count) logged steps")

            activityCollapseCard(
                active: isRunning,
                phrase: phrase,
                dot: status.state == .stopped ? .failed : (status.state == .needsYou ? .attention : .done),
                stepLines: split.steps,
                metaRight: AgeText.short(status.ts, now: model.now())
            )

            // Distilled news / final answer card (prefer real final verdict over generic "Waiting for next message")
            let genericWaiting = status.detail.lowercased().contains("waiting for the owner")
                || (status.summary?.lowercased().contains("waiting for the owner") ?? false)
            let rawNews = split.finalAnswer
                ?? (genericWaiting ? nil : (status.briefLine ?? status.summary))
                ?? status.briefLine ?? status.summary ?? (status.detail.isEmpty ? nil : status.detail)
            if let newsText = rawNews, !newsText.isEmpty {
                terminalReplyCard(
                    headerLeft: meta,
                    kicker: split.finalAnswer != nil ? "LATEST ANSWER" : (status.state == .done || status.state == .replied ? "LATEST ANSWER" : "CURRENT STATUS"),
                    kickerColor: isRunning ? p.agents : p.voice,
                    accent: accent
                ) {
                    if split.finalAnswer != nil {
                        PostBodyView(blocks: AgentPostBody.parse(newsText, allowLocalFiles: true), open: { model.openURL($0) })
                    } else {
                        Text(newsText)
                            .font(.system(size: 13.5))
                            .foregroundStyle(p.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }

        // Inline Question / Decision card (avoid duplicating the reply box when T3's live bottom composer is active)
        if !status.requests.isEmpty {
            ForEach(status.requests) { req in
                AgentQuestionCard(model: model, status: status, request: req)
            }
        } else if let req = model.guessRequest(status) {
            if status.source == .t3 && model.t3Replier?.send != nil {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "questionmark.circle.fill")
                        .font(.system(size: 13))
                        .foregroundStyle(p.agents)
                        .padding(.top, 1)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("ASKS YOU · REPLY BELOW")
                            .font(.system(size: 10, weight: .bold))
                            .tracking(0.6)
                            .foregroundStyle(p.agents)
                        Text(req.headline)
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(p.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    Button("Dismiss") { model.dismiss(status) }
                        .buttonStyle(.plain)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(p.dim)
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.agents.opacity(p.isDark ? 0.12 : 0.06)))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.agents.opacity(0.28), lineWidth: 1))
            } else {
                AgentQuestionCard(model: model, status: status, request: req)
            }
        } else if let q = status.question, !q.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text("NEEDS YOUR DECISION")
                    .font(.system(size: 10, weight: .bold))
                    .tracking(0.6)
                    .foregroundStyle(p.agents)
                Text(q)
                    .font(.system(size: 13.5))
                    .foregroundStyle(p.ink)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 8) {
                    PillButton("Answer in \(status.agent) ↗", primary: p.agents, compact: true) {
                        model.openSession(status)
                    }
                    PillButton("Dismiss", compact: true) {
                        model.dismiss(status)
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(p.agents.opacity(p.isDark ? 0.14 : 0.08)))
            .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).strokeBorder(p.agents.opacity(0.45), lineWidth: 1))
        }
    }

    // MARK: Playful Collapsible Activity Card

    /// The dot beside a finished activity line: green only when the run really finished.
    enum ActivityTone: Equatable { case done, stopped, failed, attention }

    /// The line on a finished run's activity pill. Never "Finished cleanly" for a run that failed, timed out or was
    /// stopped. Pure.
    static func activityPhrase(for run: AgentCLIRun) -> String {
        let count = run.steps.count
        let steps = "\(count) \(count == 1 ? "step" : "steps")"
        switch run.status {
        case .failed: return count > 0 ? "Couldn't finish after \(steps)" : "Couldn't finish"
        case .timedOut: return count > 0 ? "Timed out after \(steps)" : "Timed out"
        case .cancelled: return count > 0 ? "Stopped after \(steps)" : "Stopped"
        default: return count > 0 ? "Completed in \(steps)" : "Finished cleanly"
        }
    }

    static func activityTone(for run: AgentCLIRun) -> ActivityTone {
        switch run.status {
        case .failed, .timedOut: .failed
        case .cancelled: .stopped
        default: .done
        }
    }

    private func toneColor(_ tone: ActivityTone) -> Color {
        switch tone {
        case .done: p.voice
        case .stopped: p.faint
        case .failed: p.overdue
        case .attention: p.agents
        }
    }

    private func activityCollapseCard(active: Bool, phrase: String, dot: ActivityTone = .done, stepLines: [String], metaRight: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                guard !stepLines.isEmpty else { return }
                withAnimation(.easeOut(duration: 0.15)) { stepsExpanded.toggle() }
            } label: {
                HStack(spacing: 8) {
                    if active {
                        WorkingDots(tint: p.agents, size: 4)
                    } else {
                        Circle().fill(toneColor(dot)).frame(width: 7, height: 7)
                    }
                    Text(phrase)
                        .font(.system(size: 12.5).italic())
                        .foregroundStyle(p.dim)
                        .lineLimit(2)
                    Spacer(minLength: 6)
                    if let metaRight {
                        Text(metaRight)
                            .font(.system(size: 11).monospacedDigit())
                            .foregroundStyle(p.faint)
                    }
                    if !stepLines.isEmpty {
                        Text(stepsExpanded ? "▾ Hide" : "▸ \(stepLines.count) steps")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(p.faint)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 9)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if stepsExpanded && !stepLines.isEmpty {
                Rectangle().fill(p.line).frame(height: 1)
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(stepLines.suffix(20).enumerated()), id: \.offset) { _, line in
                        Text("• \(line)")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(p.dim)
                            .lineLimit(2)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(p.card2.opacity(0.6))
            }
        }
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line, lineWidth: 1))
    }

    // MARK: New Run Composer View

    @ViewBuilder
    private func newRunView(row: AgentListRow, cols: AgentsPageLayout.Columns) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                if single {
                    Button(action: onBack) {
                        Text("‹ Agents").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.agents)
                    }.buttonStyle(.plain)
                }
                AgentAvatar(spec: model.iconSpec(row), size: 24)
                Text("New \(row.name) run")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(p.ink)
                Spacer()
                Button("Done") { onClearComposing() }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(p.dim)
            }
            .frame(maxWidth: cols.block, alignment: .leading)
            .padding(.horizontal, cols.padding)
            .padding(.top, 24).padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .center)
            Rectangle().fill(p.line).frame(height: 1)
        }
        Spacer(minLength: 20)
        VStack(spacing: 6) {
            Text("Start a headless task with \(row.name)")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(p.ink)
            Text("Pick a project folder below — Counterphase streams only the key news and hides raw terminal noise.")
                .font(.system(size: 12.5))
                .foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 420)
        }
        .frame(maxWidth: .infinity)
        Spacer(minLength: 20)
        AgentComposerDock(model: model, row: row, cols: cols)
    }

    // MARK: Empty State

    private func emptyView(cols: AgentsPageLayout.Columns) -> some View {
        VStack(spacing: 10) {
            Spacer()
            Image(systemName: "terminal")
                .font(.system(size: 24))
                .foregroundStyle(p.faint)
            Text("Select a coding session")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(p.ink)
            Text("Pick a session card on the left, or press + to launch a new headless run.")
                .font(.system(size: 12.5))
                .foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func externalSessionFooter(status: AgentStatus, row: AgentListRow?, cols: AgentsPageLayout.Columns) -> some View {
        VStack(spacing: 0) {
            Rectangle().fill(p.line).frame(height: 1)
            HStack(spacing: 10) {
                Text("Started outside Counterphase — continue in \(status.agent) or start a new run here.")
                    .font(.system(size: 12))
                    .foregroundStyle(p.dim)
                    .lineLimit(2)
                Spacer(minLength: 8)
                if let row {
                    Button("New \(row.name) run") {
                        onStartNewRun(row)
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(p.agents)
                    .padding(.horizontal, 10).padding(.vertical, 5)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(p.agents.opacity(0.10)))
                }
            }
            .frame(width: cols.conversation, alignment: .leading)
            .padding(.horizontal, cols.padding)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .background(p.background)
    }

    private func composerRow(for item: AgentFeedItem) -> AgentListRow? {
        guard let row = model.agentRows.first(where: { $0.key == item.appKey }) else { return nil }
        if model.cliRunner != nil && model.cliAgent(for: row.key) != nil {
            return row
        }
        return nil
    }

    /// Separates tool-step lines from a trailing assistant answer/verdict in `status.tail`.
    private static func splitTail(_ tail: [String]) -> (steps: [String], finalAnswer: String?) {
        guard let last = tail.last?.trimmingCharacters(in: .whitespacesAndNewlines), !last.isEmpty else {
            return (tail, nil)
        }
        let toolPrefixes = ["Ran ", "Read ", "Used ", "Edited ", "Wrote ", "Searched ", "Checked ", "Listed ", "You:", "Thinking", "Preparing "]
        let looksLikeTool = toolPrefixes.contains { last.hasPrefix($0) }
        if !looksLikeTool && last.count >= 24 {
            return (Array(tail.dropLast()), last)
        }
        return (tail, nil)
    }
}
