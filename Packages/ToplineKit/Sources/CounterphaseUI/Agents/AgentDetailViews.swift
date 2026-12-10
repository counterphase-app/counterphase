// The Agents page's right pane (docs/proposals/2026-12-04-agents-polish-fable.md, sections 1–2): one leading-aligned
// block that the pane measures for itself, the header with Ask at the block's trailing edge and a hairline under it,
// then Needs you, Now, Latest (the one card) and Earlier, beside the conversation in a 300 pt rail when there is room.
// A session agent (Claude Code, Codex, T3 Code) has no Latest card or rail: Needs you, Working now, Recent
// (SessionAgentViews.swift).
// A personal agent's chat (9 December 2026): the header pinned at the top, the thread filling the space between and
// opening at its newest line, the composer pinned at the foot under a hairline (AgentComposerDock.swift). Switching agents
// swaps the content in place; nothing is torn down and rebuilt.

import SwiftUI
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseRunnerKit
import CounterphaseStore

private final class AgentAnchorBox {
    var visibleRect = CGRect.zero
    var readingAnchor: AgentReadingAnchor?
}

struct AgentDetailPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: AgentsModel
    @State private var scrollPosition = ScrollPosition()
    @State private var anchorBox = AgentAnchorBox()
    var single: Bool

    var body: some View {
        GeometryReader { geo in
            let row = model.selectedRow
            let isConvo = row.map { model.isConversation($0.key) } ?? false
            let convo = (isConvo ? row.map { model.conversation(of: $0.key) } : nil)
            let cols = columns(pane: geo.size.width, row: row, isConvo: isConvo)
            // A personal agent's chat, or a CLI-capable coding agent: header and composer stay put while the thread scrolls.
            let chat: AgentListRow? = (!staticRendering && !model.page.history && isConvo) ? row : nil
            let cliDock: AgentListRow? = (!staticRendering && !model.page.history && !isConvo
                                          && model.cliRunner != nil && row.flatMap { model.cliAgent(for: $0.key) } != nil) ? row : nil
            let pinned = chat ?? cliDock
            VStack(alignment: .leading, spacing: 0) {
                if let pinned {
                    chatTop(cols, row: pinned, conversation: convo)
                }
                scrollArea(cols, row: row, conversation: convo, chat: chat, pinned: pinned != nil)
                    .overlay(alignment: .bottom) { bars }
                if let chat, chat.ask != nil {
                    AgentComposerDock(model: model, row: chat, cols: cols)
                } else if let cliDock {
                    AgentComposerDock(model: model, row: cliDock, cols: cols)
                }
            }
        }
        .animation(.easeOut(duration: 0.18), value: model.page.undo?.serial)
        .animation(.easeOut(duration: 0.18), value: model.page.reply?.serial)
        .background { undoShortcut }
        .background(p.background)
    }

    /// The chat's fixed top: ‹ Back, the agent's header and, for an email agent, its one route line; a hairline under.
    private func chatTop(_ cols: AgentsPageLayout.Columns, row: AgentListRow, conversation: AgentConversation?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                backBar
                AgentDetailHeader(model: model, row: row, conversation: conversation)
                if model.emailTarget(row.key) != nil {
                    AgentRouteLine(model: model, row: row).padding(.top, 8)
                }
            }
            .frame(width: cols.block, alignment: .topLeading)
            .padding(.horizontal, cols.padding)
            .padding(.top, single || model.page.cameFrom != nil ? 14 : 30)
            .padding(.bottom, 12)
            .frame(maxWidth: .infinity, alignment: .top)
            Rectangle().fill(p.line).frame(height: 1)
        }
    }

    /// The scrolling part: the whole page, or between a chat's header and composer, where it opens at the newest line.
    @ViewBuilder private func scrollArea(_ cols: AgentsPageLayout.Columns, row: AgentListRow?, conversation convo: AgentConversation?,
                                         chat: AgentListRow?, pinned: Bool = false) -> some View {
        let openKey = chat?.key
        let lastID = convo?.entries.last?.id
        if staticRendering {
            Color.clear.overlay(alignment: .top) { content(cols, row: row, conversation: convo, pinned: false).fixedSize(horizontal: false, vertical: true) }.clipped()
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    content(cols, row: row, conversation: convo, pinned: pinned)
                        .coordinateSpace(.named(AgentReadingAnchor.space))
                }
                    .defaultScrollAnchor(chat != nil ? .bottom : .top)
                    .scrollPosition($scrollPosition)
                    .onScrollGeometryChange(for: CGRect.self) { $0.visibleRect } action: { _, rect in
                        anchorBox.visibleRect = rect
                    }
                    .onPreferenceChange(AgentReadingAnchorKey.self, perform: keepReadingPosition)
                    .onChange(of: model.page.scrollTarget) { _, id in
                        guard let id else { return }
                        let target: String
                        if row != nil, convo != nil, let ex = model.exchange(id) {
                            target = (ex.hasAnswer || ex.state == .finished) ? "answer:\(id)" : "ask:\(id)"
                        } else {
                            target = id
                        }
                        withAnimation(.snappy(duration: 0.2)) { proxy.scrollTo(target, anchor: .top) }
                        model.page.scrollTarget = nil
                    }
                    .task(id: openKey) {
                        // The bottom anchor opens the thread at its newest line; this only corrects a lazily measured one.
                        guard let key = openKey else { return }
                        await Task.yield()
                        proxy.scrollTo("conversation-bottom:\(key)", anchor: .bottom)
                    }
                    .onChange(of: lastID) { _, last in
                        guard last != nil, let key = openKey else { return }
                        withAnimation(.snappy(duration: 0.2)) { proxy.scrollTo("conversation-bottom:\(key)", anchor: .bottom) }
                    }
            }
        }
    }

    /// The reply's pause and the Undo bar, floating over the foot of the scrolling part (above a pinned composer).
    @ViewBuilder private var bars: some View {
        if let reply = model.page.reply, reply.phase == .waiting || reply.phase == .sending || reply.phase == .sent {
            AgentReplyBar(model: model, reply: reply).padding(.bottom, 18).padding(.horizontal, 24)
                .transition(.move(edge: .bottom).combined(with: .opacity))
        } else if let undo = model.page.undo {
            AgentsUndoBar(model: model, undo: undo).padding(.bottom, 18).padding(.horizontal, 24)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: undo.serial) {
                    guard !staticRendering else { return }
                    try? await Task.sleep(for: .seconds(AgentArchive.barSeconds))
                    guard !Task.isCancelled, model.page.undo?.serial == undo.serial else { return }
                    model.dismissUndo()
                }
        }
    }

    private func keepReadingPosition(_ anchor: AgentReadingAnchor?) {
        let previous = anchorBox.readingAnchor
        anchorBox.readingAnchor = anchor
        if let anchor, let previous, let offset = anchor.offset(from: previous, viewport: anchorBox.visibleRect) {
            scrollPosition.scrollTo(y: offset)
        }
    }

    /// ⌘R refreshes (R is Follow up…, 7 December 2026); ⌘Z goes through the shell.
    @ViewBuilder private var undoShortcut: some View {
        Button("Refresh") { Task { await model.refresh() } }.keyboardShortcut("r", modifiers: .command)
            .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
    }

    /// The pane's own columns: History and the empty state are one column; an agent gains the rail with Earlier.
    private func columns(pane: CGFloat, row: AgentListRow?, isConvo: Bool) -> AgentsPageLayout.Columns {
        guard let row else { return AgentsPageLayout.single(pane: pane) }
        // A session agent keeps one column: its Recent list is the page, not a rail beside it (7 December 2026);
        // an email agent's page is its conversation.
        return AgentsPageLayout.columns(pane: pane, earlier: row.kind != .coding && !isConvo
                                        && !model.earlierLines(of: row).isEmpty)
    }

    @ViewBuilder private func content(_ cols: AgentsPageLayout.Columns, row: AgentListRow?, conversation: AgentConversation?,
                                      pinned: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if !pinned { backBar }
            // An agent asking to push its updates: Allow, above whatever is selected.
            if let push = model.push, !push.requests.isEmpty {
                PushRequestCards(model: push).frame(width: cols.conversation, alignment: .leading).padding(.bottom, 18)
            }
            if model.page.history {
                AgentHistoryView(model: model)
            } else if let row {
                // No .id(row.key): switching agents swaps the content in place (per-agent state lives in the model).
                AgentDetailView(model: model, row: row, cols: cols, prebuiltConversation: conversation, chrome: !pinned)
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Connect an agent to see its work here.").font(.system(size: 14)).foregroundStyle(p.dim)
                    if model.canAddAgent { PillButton("Add an agent…", primary: p.agents) { model.startAddingAgent() } }
                }
                .padding(.top, 60)
            }
        }
        .frame(width: cols.block, alignment: .topLeading)
        .padding(.horizontal, cols.padding)
        .padding(.top, pinned ? 16 : single || model.page.cameFrom != nil ? 14 : 30)
        .padding(.bottom, pinned ? 16 : 60)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    @ViewBuilder private var backBar: some View {
        let back: (String, () -> Void)? = if let from = model.page.cameFrom {
            ("‹ Back to \(from.title)", { model.page.cameFrom = nil; model.goBack?(from) })
        } else if single {
            ("‹ Agents", { model.backToList() })
        } else { nil }
        if let back {
            Button(action: back.1) {
                Text(back.0).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.agents)
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.cancelAction)
            .padding(.bottom, 12)
            .apHelp("Esc")
        }
    }
}

/// Measured in the scroll content's space, so scrolling itself never moves the anchor.
struct AgentReadingAnchor: Equatable {
    static let space = "agents-detail-content"
    var id: String
    var frame: CGRect

    func offset(from previous: Self, viewport: CGRect) -> CGFloat? {
        guard id == previous.id, previous.frame.intersects(viewport) else { return nil }
        let movement = frame.minY - previous.frame.minY
        return abs(movement) >= 0.5 ? max(0, viewport.minY + movement) : nil
    }
}

private struct AgentReadingAnchorKey: PreferenceKey {
    static let defaultValue: AgentReadingAnchor? = nil
    static func reduce(value: inout AgentReadingAnchor?, nextValue: () -> AgentReadingAnchor?) {
        value = nextValue() ?? value
    }
}

extension View {
    func agentReadingAnchor(_ id: String, active: Bool) -> some View {
        background {
            if active {
                GeometryReader { geometry in
                    Color.clear.preference(key: AgentReadingAnchorKey.self,
                                           value: AgentReadingAnchor(id: id, frame: geometry.frame(in: .named(AgentReadingAnchor.space))))
                }
            }
        }
    }
}

/// The selected agent: the header across the block, then Needs you, Now, Latest, and Earlier (in the rail, or under
/// Latest). A section with nothing in it is absent.
struct AgentDetailView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.controlActiveState) private var active
    @Bindable var model: AgentsModel
    var row: AgentListRow
    var cols: AgentsPageLayout.Columns
    var prebuiltConversation: AgentConversation? = nil
    /// The header and composer drawn in the page; false when the pane pins them around a scrolling chat.
    var chrome = true

    var body: some View {
        if let convo = prebuiltConversation { conversationPage(convo) }
        else if model.isConversation(row.key) { conversationPage(model.conversation(of: row.key)) }
        else { requestsPage }
    }

    /// A personal agent's conversation (Muse / email agents and Hermes / Runs API agents): Needs you pinned on top,
    /// then one single-column chat timeline, oldest first, with the composer under it.
    private func conversationPage(_ convo: AgentConversation) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if chrome {
                AgentDetailHeader(model: model, row: row, conversation: convo)
                if model.emailTarget(row.key) != nil {
                    AgentRouteLine(model: model, row: row).padding(.top, 8)
                }
                Rectangle().fill(p.line).frame(height: 1).padding(.top, 12).padding(.bottom, 16)
            }
            VStack(alignment: .leading, spacing: 0) {
                needsSection
                AgentConversationView(model: model, row: row, conversation: convo)
                if chrome, !staticRendering, row.ask != nil {
                    AgentQuickDispatchBar(model: model, row: row).id(row.key).padding(.top, 16)
                }
                Color.clear.frame(height: 1).id("conversation-bottom:\(row.key)")
            }
            .frame(width: cols.conversation, alignment: .topLeading)
        }
    }

    private var requestsPage: some View {
        VStack(alignment: .leading, spacing: 0) {
            if chrome {
                AgentDetailHeader(model: model, row: row)
                Rectangle().fill(p.line).frame(height: 1).padding(.top, 12).padding(.bottom, 16)
                if !staticRendering, row.ask != nil {
                    AgentQuickDispatchBar(model: model, row: row).id(row.key)
                        .frame(width: cols.conversation, alignment: .leading)
                        .padding(.bottom, 18)
                }
            }
            if row.key == KnownAgent.t3Code.key, model.t3NotRead, let open = model.openSettings {
                T3AccessNote(open: open).frame(width: cols.conversation).padding(.bottom, 18)
            }
            let layout = cols.rail == nil ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
                : AnyLayout(HStackLayout(alignment: .top, spacing: AgentsPageLayout.gutter))
            layout {
                VStack(alignment: .leading, spacing: 0) {
                    conversationBlocks
                    AgentMailBlock(model: model, rows: model.agentMail[row.key] ?? [], name: row.name).id(row.key)
                }
                    .frame(width: cols.conversation, alignment: .topLeading)
                VStack(alignment: .leading, spacing: 0) { earlierBlock(inRail: cols.rail != nil) }
                    .frame(width: cols.rail ?? cols.conversation, alignment: .topLeading)
            }
            .background(alignment: .topLeading) {
                if cols.rail != nil {
                    Rectangle().fill(p.line).frame(width: 1)
                        .padding(.leading, cols.conversation + AgentsPageLayout.gutter / 2)
                }
            }
        }
    }

    private var needs: [AgentStatus] {
        let t = model.now()
        return model.visible.filter { model.belongs($0, to: row.key) && AgentTier.of($0, now: t) == .needsYou }.sorted { $0.ts > $1.ts }
    }

    private var running: [AgentStatus] {
        model.runningActivity(of: row.key)
    }

    @ViewBuilder private var conversationBlocks: some View {
        needsSection
        restOfBlocks
    }

    /// Needs you: questions and requests pinned above everything else.
    @ViewBuilder private var needsSection: some View {
        let ex = model.exchanges(of: row.key)
        let asks = (model.personal?.assistants.asks ?? []).filter { AgentConnections.key($0.assistant.name) == row.key }
        // In the unified chat view, failed Runs API requests render inline as right-side bubbles with Retry/Clear.
        let problems = model.isConversation(row.key) ? [] : ex.filter(model.isProblem)
        let needs = self.needs
        let posted = model.postedQuestions(of: row.key)
        if row.kind == .coding {
            let sections = model.sessionSections(of: row)
            if sections.calm { SessionCalmLine(text: sections.calmLine) }
        }
        if !needs.isEmpty || !asks.isEmpty || !problems.isEmpty || !posted.isEmpty {
            BlockTitle("Needs you")
            VStack(spacing: 8) {
                ForEach(needs) { s in
                    if s.requests.isEmpty, let r = model.guessRequest(s) {
                        // A closing question the model confirmed: its words, Open and Copy (AgentClosingAsks.swift).
                        AgentQuestionCard(model: model, status: s, request: r)
                    } else if s.requests.isEmpty {
                        NeedsYouCard(model: model, status: s, selected: model.selectedID == s.id)
                    } else {
                        // Agent questions: every waiting request in full (AgentQuestionCard.swift).
                        ForEach(s.requests) { r in AgentQuestionCard(model: model, status: s, request: r) }
                    }
                }
                ForEach(posted, id: \.1.id) { s, r in AgentQuestionCard(model: model, status: s, request: r) }
                if let assistants = model.personal?.assistants {
                    ForEach(asks) { u in AssistantAskCard(model: assistants, update: u, now: model.now()) }
                }
                if let send = model.dispatch {
                    ForEach(problems.prefix(3)) { e in
                        if let s = send.conversationSends.first(where: { $0.id == e.id }) { AgentSendRow(model: send, send: s) }
                    }
                }
            }
            .padding(.bottom, BlockTitle.after)
            .task(id: problems.map(\.id)) {
                // A run that could not finish counts as seen once it has been on screen for a second, like an answer.
                let unseen = problems.filter(model.isUnviewed)
                guard !staticRendering, !unseen.isEmpty else { return }
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, active == .key else { return }
                for e in unseen { model.markSeen(requestID: e.id) }
            }
        }
    }

    @ViewBuilder private var restOfBlocks: some View {
        let ex = model.exchanges(of: row.key)
        // New: questions only guessed from a transcript (decision 8), until they have been on screen.
        let guesses = model.visible.filter { model.belongs($0, to: row.key) && $0.parentID == nil && model.itemState($0) == .new }
        if !guesses.isEmpty {
            BlockTitle("New")
            VStack(spacing: 8) {
                ForEach(guesses) { s in
                    if let r = model.guessRequest(s) { AgentQuestionCard(model: model, status: s, request: r) }
                }
            }
            .padding(.bottom, BlockTitle.after)
            .task(id: guesses.map(\.id)) {
                guard !staticRendering else { return }
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, active == .key else { return }
                for s in guesses { model.markGuessSeen(s) }
            }
        }
        let waiting = ex.filter { $0.state == .waiting }
        let running = self.running
        let hasActiveCLI = model.cliRunner?.hasActiveRun(for: row.key) ?? false
        if !running.isEmpty || !waiting.isEmpty || hasActiveCLI {
            BlockTitle("Working now")
            VStack(alignment: .leading, spacing: 8) {
                if hasActiveCLI {
                    AgentCLIRunsTimeline(model: model, row: row, includeActive: true, includeCompleted: false)
                }
                ForEach(waiting) { e in AskedLine(model: model, exchange: e) }
                ForEach(running) { s in
                    Group {
                        if row.kind == .coding {
                            // A session agent's live rows are compact (SessionAgentViews.swift).
                            SessionLiveRow(model: model, status: s, focused: model.page.sessionFocus == s.id)
                                .onTapGesture { model.page.sessionFocus = s.id; model.selectActivity(s, parent: s, inLatest: false) }
                        } else {
                            AgentRowView(model: model, status: s, selected: model.selectedID == s.id)
                                .contentShape(Rectangle())
                                .onTapGesture { model.selectActivity(s, parent: s, inLatest: false) }
                        }
                    }
                    .agentReadingAnchor(s.id, active: model.t3Reading?.selectedID == s.id)
                    helpers(of: s, inLatest: false)
                }
            }
            .padding(.bottom, BlockTitle.after)
        }
        if row.kind == .coding {
            AgentCLIRunsTimeline(model: model, row: row, includeActive: false, includeCompleted: true)
        }
        latestBlock
        if let personal = model.personal {
            ForEach(personal.assistants.assistants.filter { AgentConnections.key($0.name) == row.key }) { a in
                MailAssistantCard(model: personal.assistants, assistant: a, now: model.now())
                    .padding(.bottom, BlockTitle.after)
            }
        }
    }

    @ViewBuilder private var latestBlock: some View {
        switch row.kind {
        case .requests:
            if let e = model.latest(of: row.key) {
                HStack(spacing: 8) {
                    // An older entry opened from Earlier or History reads "Earlier · Tue 14:05", with ‹ Latest.
                    BlockTitle(model.page.opened == nil ? "Latest"
                               : "\(model.isArchived(e) ? "Archived" : "Earlier") · \(AgentsModel.clock(e.ts, now: model.now()))")
                    if model.page.opened != nil {
                        Button("‹ Latest") { model.backToLatest() }.buttonStyle(.plain)
                            .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents).padding(.bottom, BlockTitle.below)
                            .apHelp("Back to the newest answer")
                    }
                }
                AnswerEntryView(model: model, exchange: e, folds: cols.folds).id(e.id).padding(.bottom, BlockTitle.after)
            } else if !model.conversationHistory(of: row.key).isEmpty {
                BlockTitle("Latest")
                CaughtUp(model: model, row: row).padding(.bottom, BlockTitle.after)
            } else if model.exchanges(of: row.key).isEmpty {
                BlockTitle("Latest")
                VStack(alignment: .leading, spacing: 10) {
                    Text("Nothing from \(row.name) yet.").font(.system(size: 13.5)).foregroundStyle(p.dim)
                    if row.ask != nil { PillButton("Ask \(row.name)…", primary: p.agents) { model.ask(row) }.fixedSize() }
                }
                .padding(.bottom, BlockTitle.after)
            }
            if let personal = model.personal {
                let matchingAgents = personal.activeAgents.filter { a in
                    AgentConnections.key(a.name) == row.key
                        && (!personal.series(of: a.id).isEmpty || !personal.pagePosts(of: a.id).isEmpty || !personal.quiet(of: a.id).isEmpty)
                }
                if !matchingAgents.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(matchingAgents) { a in PersonalAgentCard(model: personal, agent: a) }
                    }
                    .padding(.bottom, BlockTitle.after)
                }
            }
        case .coding:
            // Finished sessions: one quiet Recent list, never a big card (SessionAgentViews.swift, 7 December 2026).
            let recent = model.finished(of: row.key)
            if !recent.isEmpty { SessionRecentBlock(model: model, sessions: recent).id(row.key) }
        case .updates:
            // An email agent's page is its conversation (AgentConversation.swift); this is every other agent with updates.
            if let personal = model.personal {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(personal.activeAgents.filter { AgentConnections.key($0.name) == row.key }) { a in
                        PersonalAgentCard(model: personal, agent: a, asked: !needs.isEmpty)
                    }
                }
                .padding(.bottom, BlockTitle.after)
            }
            let finished = model.finished(of: row.key)
            if let s = finished.first {
                BlockTitle("Latest")
                CodingEntryView(model: model, status: s).padding(.bottom, BlockTitle.after)
            }
        }
    }

    @ViewBuilder private func helpers(of parent: AgentStatus, inLatest: Bool) -> some View {
        let helpers = model.activityHelpers(of: parent.id, inLatest: inLatest)
        if !helpers.isEmpty {
            HelpersGroup(model: model, parent: parent, helpers: helpers, inLatest: inLatest)
        }
    }

    @ViewBuilder private func earlierBlock(inRail: Bool) -> some View {
        let lines = row.kind == .coding ? [] : model.earlierLines(of: row)
        let more = row.kind == .requests && model.hasMoreExchanges(of: row.key)
        if !lines.isEmpty || more {
            let heading = row.kind == .requests && model.latest(of: row.key) == nil ? "History" : "Earlier"
            // Under Latest, a hairline runs from the label to the block's edge; in the rail the gutter's hairline does it.
            BlockTitle(heading, rule: !inRail)
            let initialLimit = row.kind == .requests
                ? EarlierList.pageSize - (model.newestEntry(of: row.key) == nil ? 0 : 1)
                : nil
            EarlierList(model: model, lines: lines, inRail: inRail, initialLimit: initialLimit,
                        canLoadMore: more, loadMore: { model.loadMoreExchanges(of: row.key) })
                .id(row.key)
        }
    }
}

/// The detail's head: symbol, name and state, then Ask <agent>… and ⋯ at the block's trailing edge.
struct AgentDetailHeader: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: AgentsModel
    var row: AgentListRow
    var conversation: AgentConversation? = nil

    var body: some View {
        let tint = AgentListRowView.color(row.state, p)
        HStack(alignment: .center, spacing: 12) {
            AgentAvatar(spec: model.iconSpec(row), size: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.name).font(APType.sectionTitle).foregroundStyle(p.ink).lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                let latest = model.latestModel(of: row.key)
                // Quiet (nothing running, nothing asked): the name and its model. Otherwise the state, and its one fix.
                if row.state == .ready, let latest {
                    Text(latest.name).font(APType.chip).foregroundStyle(p.dim).fixedSize()
                        .apHelp("Model of its latest session: \(latest.id)")
                }
                if row.state != .ready {
                    HStack(spacing: 6) {
                        if let latest {
                            Text(latest.name).font(APType.chip).foregroundStyle(p.dim).fixedSize()
                                .apHelp("Model of its latest session: \(latest.id)")
                            Text("·").font(APType.chip).foregroundStyle(p.faint)
                        }
                        StateDot(state: row.state, tint: tint)
                        Text(row.state.word).font(APType.chip).foregroundStyle(tint).fixedSize()
                        if let fix = row.fix {
                            Button(fix) { model.fix(row) }.buttonStyle(.plain)
                                .font(.system(size: 12, weight: .medium)).foregroundStyle(p.agents).fixedSize()
                        }
                    }
                    .apHelp(row.stateHelp)
                }
            }
            .layoutPriority(1)
            Spacer(minLength: 8)
            if row.ask != nil || (model.cliRunner != nil && model.cliAgent(for: row.key) != nil) {
                PillButton(Self.askTitle(row), key: "A", primary: p.agents) { model.ask(row) }
                    .fixedSize()
                    .apHelp(Self.askHelp(row))
                    .accessibilityLabel(Text("Ask \(row.name)"))
            }
            if !staticRendering {     // an image render draws a Menu as a placeholder
            Menu {
                if let convo = conversation {
                    let tidy = convo.tidyCounts(now: model.now(), calendar: model.calendar)
                    Button("Clear older than today") { model.clearOlderThanToday(of: row.key) }
                        .disabled(tidy.olderThanToday == 0)
                    Button("Clear older than 7 days") { model.clearOlderThan7Days(of: row.key) }
                        .disabled(tidy.olderThan7Days == 0)
                    Button("Clear all") { model.clearAll(of: row.key) }
                        .disabled(tidy.all == 0)
                    Divider()
                    Button(convo.showsCleared ? "Hide cleared" : "Show cleared (\(tidy.cleared))") {
                        model.toggleCleared(row.key)
                    }
                    .disabled(tidy.cleared == 0 && !convo.showsCleared)
                    Divider()
                }
                if let open = model.openSettings { Button("Settings…", action: open) }
                Button("Refresh") { Task { await model.refresh() } }
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim).frame(width: 24, height: 24)
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .apHelp("More")
            }
        }
    }

    /// "Ask Hermes…"; "Ask…" for a long name, so the button stays on one line (its full name is on hover and for VoiceOver).
    static func askTitle(_ row: AgentListRow) -> String { row.name.count > 16 ? "Ask…" : "Ask \(row.name)…" }

    static func askHelp(_ row: AgentListRow) -> String {
        switch row.ask {
        case .agent?: "Send \(row.name) a prompt (A, or ⇧⌘K from anywhere). To include an item, use Hand to agent (⇧A) on it."
        case .coding(.chatgpt)?: "Copies and opens ChatGPT; nothing is sent. Paste it into your dot there."
        case .email?: "Emails \(row.name) from your account, with [Counterphase] in the subject. Send waits a few seconds so you can undo; \(row.name) answers by email in the same thread."
        case .coding?: "Opens \(row.name) with your prompt filled in. Nothing runs until you press Return there."
        case nil: ""
        }
    }
}

/// A section's label in sentence case: Needs you · Now · Latest · Earlier. With `rule`, a hairline runs from it to the
/// block's edge (Earlier under Latest).
struct BlockTitle: View {
    @Environment(\.apPalette) private var p
    var title: String
    var rule: Bool
    /// Below a label.
    static let below: CGFloat = 10
    /// After a section, before the next label.
    static let after: CGFloat = 28

    init(_ title: String, rule: Bool = false) { self.title = title; self.rule = rule }

    var body: some View {
        HStack(spacing: 10) {
            Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim).fixedSize()
                .accessibilityAddTraits(.isHeader)
            if rule { Rectangle().fill(p.line).frame(height: 1) }
        }
        .padding(.bottom, Self.below)
    }
}

/// "Asked 11:51 · What matters in this one? ···" while the agent works on it. A plain line, no box.
struct AskedLine: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var exchange: AgentExchange

    var body: some View {
        HStack(spacing: 8) {
            Text("Asked \(AgentsModel.clock(exchange.asked, now: model.now()))").font(APType.chip.monospacedDigit()).foregroundStyle(p.faint).fixedSize()
            Text(exchange.prompt).font(APType.row).foregroundStyle(p.text).lineLimit(1)
            if exchange.item != nil { Image(systemName: "paperclip").font(.system(size: 10)).foregroundStyle(p.faint) }
            WorkingDots(tint: p.agents.opacity(0.7), size: 3.5)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
        .apHelp("\(exchange.agentName) is working on what you asked.")
    }
}

/// Every result of an agent archived: a quiet line, and Ask.
struct CaughtUp: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("All caught up.").font(.system(size: 13.5)).foregroundStyle(p.dim)
                .apHelp("Nothing new waiting from \(row.name). Past replies stay in this agent’s history.")
            if row.ask != nil { PillButton(AgentDetailHeader.askTitle(row), primary: p.agents) { model.ask(row) } }
        }
    }
}

/// "Answer archived.  Undo" at the pane's foot for eight seconds (the Tracking panel's Undo bar).
struct AgentsUndoBar: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var undo: AgentsUndo

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: undo.kind == .delete ? "trash" : [.dismiss, .post, .bulkClear].contains(undo.kind) ? "xmark.circle" : "archivebox").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
            Text(undo.text).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
            Spacer(minLength: 6)
            PillButton("Undo", key: "Z", primary: p.agents, compact: true, help: "Puts it back exactly as it was (⌘Z)") { model.undoLast() }
            Button { model.dismissUndo() } label: {
                Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim)
            }
            .buttonStyle(.plain).apHelp("Close")
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .frame(maxWidth: 420)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line))
        .shadow(color: .black.opacity(p.isDark ? 0.4 : 0.12), radius: 12, y: 4)
        .accessibilityElement(children: .contain)
    }
}

/// The bar at the top of an agent's page: type a request and press Return to send it to that agent, in place. Ask
/// <agent>…, Ask a follow-up… and Ask an Agent… (⇧⌘K) all put the keyboard here; a follow-up names the answer in the
/// placeholder and takes the same item with it.
struct AgentQuickDispatchBar: View {
    @Environment(\.apPalette) private var p
    var model: AgentsModel
    var row: AgentListRow
    @State private var draft = ""
    @State private var sending = false
    @State private var feedback: (text: String, failed: Bool)?
    /// Files to send with it (AgentComposerAttachments.swift): email agents and coding agents on this Mac only. Kept on
    /// the page by agent, so they are still there after looking at another agent.
    private var files: AgentComposerFiles { model.page.composerFiles(for: row.key) }
    @FocusState private var focused: Bool

    /// The email agent's From, when the owner changed it on the route line (else the account its updates arrive in).
    private var from: ReplyFromOption? { model.page.emailFrom[row.key] }
    private var cliAgent: AgentCLIAgent? { model.cliAgent(for: row.key) }
    private var isCLIMode: Bool {
        guard let cli = model.cliRunner, let agent = cliAgent else { return false }
        return cli.channel(for: agent) == .cli
    }
    private var cliFollowUpRun: AgentCLIRun? {
        guard isCLIMode, let cli = model.cliRunner, let id = cli.followUpRunByAgent[row.key] else { return nil }
        return cli.run(id: id)
    }
    private var takesFiles: Bool { isCLIMode || AgentAttachmentSupport.supports(row.ask) }
    private var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (takesFiles && !files.isEmpty) }

    private var followUp: AgentBarFollowUp? { model.page.barFollowUp.flatMap { $0.agent == row.key ? $0 : nil } }

    private var emailAgent: String? { if case .email(let id)? = row.ask { id } else { nil } }

    /// The line the composer answers (R on a line of the conversation).
    private var replying: AgentConversationEntry? { emailAgent == nil ? nil : model.replyTarget(of: row.key) }

    private var placeholder: String {
        if let replying { return "Reply to \u{201C}\(String(replying.title.prefix(40)))\u{201D}…" }
        if let cliFollowUpRun { return "Follow up on \u{201C}\(String(cliFollowUpRun.prompt.prefix(40)))\u{201D}…" }
        if let followUp { return followUp.placeholder }
        if isCLIMode {
            if let folder = model.cliRunner?.selectedFolder(for: row.key) {
                return "Give \(row.name) a task in \(folder.name)…"
            }
            return "Give \(row.name) a task…"
        }
        if emailAgent != nil { return "Send a request to \(row.name) by email…" }
        if model.isConversation(row.key) { return "Write to \(row.name)…" }
        return "Send a task or message to \(row.name)…"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let replying {
                HStack(spacing: 6) {
                    Image(systemName: "arrowshape.turn.up.left").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.agents)
                    Text("Replying to " + replying.title).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                    Button { model.page.replyingTo[row.key] = nil } label: {
                        Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .apHelp("Write a new message instead, not in that thread")
                }
                .padding(.leading, 4)
            } else if let cliFollowUpRun {
                HStack(spacing: 6) {
                    Image(systemName: "arrowshape.turn.up.left").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.agents)
                    Text("Continuing session in \(cliFollowUpRun.folderName)").font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                    Button { model.cliRunner?.followUpRunByAgent[row.key] = nil } label: {
                        Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .apHelp("Start a fresh run instead of continuing that session")
                }
                .padding(.leading, 4)
            } else if isCLIMode, let folder = model.cliRunner?.selectedFolder(for: row.key) {
                // Says plainly that this starts a new session: Counterphase continues only sessions it started itself
                // (the runner resumes ids from its own ledger, never one picked up from another app).
                HStack(spacing: 6) {
                    Image(systemName: "plus.circle").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.faint)
                    Text("New run in \(folder.name)").font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                }
                .padding(.leading, 4)
                .apHelp("Starts a new \(row.name) session in \(folder.name). Sessions started outside Counterphase continue in their own app or terminal.")
            }
            VStack(alignment: .leading, spacing: 8) {
                TextField(placeholder, text: $draft, axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                    .foregroundStyle(p.ink)
                    .lineLimit(1...6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .disabled(sending)
                    .focused($focused)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        if !sending, canSend {
                            dispatch()
                            return .handled
                        }
                        return .ignored
                    }
                    .onSubmit { dispatch() }
                    .onExitCommand {
                        if replying != nil { model.page.replyingTo[row.key] = nil }
                        else if followUp != nil { model.page.barFollowUp = nil } else { focused = false }
                    }
                    .onChange(of: model.email?.refill) { _, refill in
                        guard let refill, refill.agent == emailAgent else { return }
                        draft = refill.text
                        focused = true
                        model.email?.refill = nil
                    }
                if takesFiles { AgentAttachmentChips(files: files) }
                HStack(spacing: 8) {
                    if sending {
                        ProgressView().controlSize(.small).frame(width: 14, height: 14)
                        if model.cliRunner?.awaitingGrant == true {
                            Text("Approve in the dialog…")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(p.agents)
                        }
                    } else if isCLIMode {
                        Image(systemName: "terminal")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(p.agents.opacity(0.75))
                            .apHelp("Runs \(row.name) headlessly in the chosen folder.")
                    } else if emailAgent != nil {
                        Image(systemName: "envelope")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(p.agents.opacity(0.75))
                            .apHelp("Goes by email, from the address on the line under \(row.name)'s name")
                    } else {
                        Image(systemName: "paperplane.fill")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(p.agents.opacity(0.75))
                    }
                    Spacer(minLength: 4)
                    if !sending, !draft.isEmpty {
                        Button { draft = "" } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 12.5))
                                .foregroundStyle(p.faint)
                        }
                        .buttonStyle(.plain)
                        .help("Clear")
                        .accessibilityLabel(Text("Clear"))
                    }
                    if !sending, takesFiles { AgentAttachButton(files: files) }
                    if !sending { DictationButton(text: $draft, mode: .compact, tint: p.agents) }
                    if canSend && !sending {
                        PillButton("Send", key: "↩", primary: p.agents, compact: true) { dispatch() }
                    }
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.agents.opacity(focused ? 0.6 : 0.3)))
            .agentAttachmentInput(files, enabled: takesFiles && !sending, active: focused)

            if model.dispatch?.allowsItemHandover == true, let followUp, let item = followUp.item {
                HStack(spacing: 6) {
                    Image(systemName: "paperclip").font(.system(size: 10.5)).foregroundStyle(p.agents)
                    Text("With " + (item.subject.title.isEmpty ? "the same item" : item.subject.title)).font(.system(size: 11.5)).foregroundStyle(p.dim)
                        .lineLimit(1)
                    Button { model.page.barFollowUp = nil } label: {
                        Image(systemName: "xmark").font(.system(size: 9, weight: .semibold)).foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .apHelp("Send without the item, as a new request")
                }
                .padding(.leading, 4)
            }
            if let id = emailAgent, let pending = model.pendingEmail(to: id) {
                HStack(spacing: 8) {
                    WorkingDots(tint: p.agents, size: 3.5)
                    Text("Emailing \(row.name) in a moment").font(.system(size: 11.5)).foregroundStyle(p.dim)
                    Button("Undo") {
                        if let back = model.email?.undoWithFiles(pending.id) {
                            // Files alone went with placeholder words: only the files come back.
                            draft = back.text == AgentEmailRequest.attachmentsOnly(back.attachments) ? "" : back.text
                            files.restore(back.attachments)
                        }
                        feedback = ("Not sent. Your message is back.", false)
                    }
                    .buttonStyle(.plain).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.agents)
                    .apHelp("Nothing has gone yet. Undo puts your words back here.")
                }
                .padding(.leading, 4)
            } else if let feedback {
                Text(feedback.text)
                    .font(.system(size: 11.5))
                    .foregroundStyle(feedback.failed ? p.overdue : p.dim)
                    .padding(.leading, 4)
                    .transition(.opacity)
            }
        }
        .onAppear {
            if draft.isEmpty, let kept = model.page.composerDrafts[row.key] { draft = kept }
            take()
        }
        .onChange(of: draft) { _, text in model.page.composerDrafts[row.key] = text.isEmpty ? nil : text }
        // A send that finished after switching away and back cleared the kept words: this bar drops its copy too.
        .onChange(of: model.page.composerDrafts[row.key]) { _, kept in if kept == nil, !draft.isEmpty, !sending { draft = "" } }
        .onChange(of: model.page.barFocus) { _, _ in take() }
    }

    /// The keyboard comes here when it was asked for, with any text handed to the bar.
    private func take() {
        if let text = model.page.barText {
            draft = text
            model.page.barText = nil
        }
        if model.page.barFocus != taken {
            taken = model.page.barFocus
            focused = true
        }
    }

    @State private var taken = 0

    private func dispatch() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let attached = takesFiles ? files.items : []
        if isCLIMode, let cli = model.cliRunner, let agent = cliAgent {
            guard !text.isEmpty || !attached.isEmpty, !sending else { return }
            let followUpID = cliFollowUpRun?.id
            var folderPath = cliFollowUpRun?.folder ?? cli.selectedFolder(for: row.key)?.path
            if folderPath == nil {
                guard let chosen = cli.chooseFolder(for: row.key) else {
                    feedback = ("Choose a project folder to run \(row.name) here.", false)
                    return
                }
                switch chosen {
                case .success(let folder):
                    folderPath = folder.path
                case .failure(let problem):
                    feedback = (AgentCLIRunnerClient.problemMessage(problem, agent: agent), true)
                    return
                }
            }
            guard let targetFolder = folderPath else { return }
            sending = true
            feedback = nil
            let sentKey = row.key
            let sentFiles = files
            let runMode = cli.mode(for: sentKey)
            let runModel = cli.selectedModel(for: sentKey)
            Task {
                let result: Result<AgentCLIRun, RunProblem>
                if let followUpID {
                    result = await cli.followUp(runID: followUpID, prompt: text, mode: runMode, attachments: attached, model: runModel)
                } else {
                    result = await cli.startRun(agent: agent, folder: targetFolder, mode: runMode, prompt: text, attachments: attached, model: runModel)
                }
                sending = false
                switch result {
                case .success:
                    draft = ""
                    model.page.composerDrafts[sentKey] = nil
                    sentFiles.clear()
                    model.page.composerFiles[sentKey] = nil
                    feedback = nil
                case .failure(let problem):
                    feedback = (AgentCLIRunnerClient.problemMessage(problem, agent: agent), true)
                }
            }
            return
        }
        if let id = emailAgent, !text.isEmpty || !attached.isEmpty {
            // An email agent: a real email after the undo pause (AgentEmailSend.swift), never a copy and open.
            let outcome = model.sendInConversation(text, to: id, key: row.key, from: from, attachments: attached)
            let failed = outcome.kind == .failed
            if !failed {
                draft = ""
                model.page.composerDrafts[row.key] = nil
                files.clear()
            }
            feedback = (outcome.message, failed)
            return
        }
        guard !text.isEmpty || !attached.isEmpty, !sending, let target = row.ask, let dispatcher = model.dispatch else { return }
        sending = true
        feedback = nil
        let item = dispatcher.allowsItemHandover ? followUp?.item : nil
        // The agent it went to: the reader may switch agents while it sends, and the sent words and files must not come
        // back in that agent's composer afterwards.
        let sentKey = row.key
        let sentFiles = files
        Task {
            let outcome = await dispatcher.quickSend(target: target, prompt: text, item: item, attachments: attached)
            sending = false
            let failed = outcome.kind == .failed
            if !failed {
                draft = ""
                model.page.composerDrafts[sentKey] = nil
                sentFiles.clear()
                model.page.composerFiles[sentKey] = nil
                if model.page.barFollowUp?.agent == sentKey { model.page.barFollowUp = nil }
            }
            feedback = (outcome.message, failed)
            if !failed {
                try? await Task.sleep(for: .seconds(4))
                if feedback?.text == outcome.message { feedback = nil }
            }
        }
    }
}

/// "What it sent": the agent's own mail on an account shared with it, and the replies (7 December 2026). Newest first,
/// a few at a time; Open shows it in Mail's reader. Shared threads (the owner wrote too) say so.
struct AgentMailBlock: View {
    @Environment(\.apPalette) private var p
    @State private var all = false
    var model: AgentsModel
    var rows: [AttributedMailRow]
    var name: String
    static let shown = 6

    private var visibleRows: [AttributedMailRow] {
        rows.filter { $0.attribution?.source != .update && !AgentMailTransport.isUpdateSubject($0.subject) }
    }

    var body: some View {
        let list = visibleRows
        if !list.isEmpty {
            BlockTitle("What it sent")
            VStack(spacing: 0) {
                ForEach(Array((all ? list : Array(list.prefix(Self.shown))).enumerated()), id: \.element.id) { i, r in
                    if i > 0 { Rectangle().fill(p.line).frame(height: 1).padding(.leading, 12) }
                    row(r)
                }
                if list.count > Self.shown {
                    Rectangle().fill(p.line).frame(height: 1)
                    Button(all ? "Show fewer" : "Show \(list.count - Self.shown) more") { all.toggle() }
                        .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                }
            }
            .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(p.card))
            .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            .padding(.bottom, BlockTitle.after)
        }
    }

    private func row(_ r: AttributedMailRow) -> some View {
        let who = r.sent ? "To " + (r.toAddrs.split(separator: " ").first.map(String.init) ?? "someone")
            : (r.fromName.isEmpty ? name : r.fromName)
        let subject = AgentMailTransport.cleanSubject(r.subject)
        let preview = AgentConversationEntry.cleanText(r.line)
        let when = Date(timeIntervalSince1970: TimeInterval(r.ts)).formatted(date: .abbreviated, time: .omitted)
        return Button { model.openAgentMail?(r.id) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: r.sent ? "paperplane.fill" : "arrowshape.turn.up.left.fill")
                    .font(.system(size: 10)).foregroundStyle(p.faint).frame(width: 14)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(who).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                        Text(subject).font(.system(size: 13)).foregroundStyle(p.text).lineLimit(1)
                        if r.attribution?.owner == .shared {
                            Text("Shared").font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
                                .help("You wrote in this thread too, so it also shows in your Mail")
                        }
                    }
                    if !preview.isEmpty {
                        Text(preview).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                Text(when).font(.system(size: 11.5)).foregroundStyle(p.faint).fixedSize()
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(r.attribution.map { MailAttribution.help($0, name: { _ in name }) } ?? "Open in Mail")
    }
}
