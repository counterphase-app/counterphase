// The Agents page as a list beside a conversation (docs/proposals/2026-12-04-agents-layout-fable.md; owner, 4 December
// 2026: "I can't easily read Hermes's reply"). Left: one row per agent (state, one line, a dot for a new answer, History
// pinned at the foot). Right: the selected agent in four blocks (Needs you, Now, Latest, Earlier); an answer is read in
// place, rendered, with what was asked and the item it was about. Below ~700 pt of content: one column with ‹ Agents.
//
// This file is the pure part: the widths, an exchange (a request and its answer, read from `dispatch_send`), an agent's
// row, and the page's state (selection, what has been seen). The views are in AgentListViews.swift,
// AgentDetailViews.swift, AgentAnswerViews.swift and AgentEarlierViews.swift.
// Entry point for the rest of the app: `ShellModel.showAnswer(requestID:)` (switches tab, then
// `AgentsModel.showAnswer(requestID:from:)`); every View on a cue goes there through `AgentSendModel.view`. What has
// been seen is one set, the outbox's `viewed` (AgentRequestCues.swift), read here by `isUnviewed(requestID:)`.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch

// MARK: - Widths

/// The page's widths. The right pane holds one leading-aligned block, never wider than `block`; everything in it, the
/// header included, shares the block's edges, so Ask ends where the content ends (polish round, 4 December 2026:
/// "the history timeline and ask timeline are all the way to the right edge"). A pure function of the pane's own
/// width, measured by the pane itself, so it cannot overflow. Tested without a view.
public enum AgentsPageLayout {
    /// Two panes at this content width and above; one column below.
    public static let splitFloor: CGFloat = 700
    /// The detail's floor beside the list.
    public static let detailMin: CGFloat = 440
    /// The conversation (header, Needs you, Now, Latest) never runs wider than this: the reading measure.
    public static let measure: CGFloat = 720
    /// Earlier's rail beside the conversation, fixed.
    public static let rail: CGFloat = 300
    /// Between the conversation and the rail, with a hairline down its middle.
    public static let gutter: CGFloat = 40
    /// The whole block: measure + gutter + rail.
    public static let block: CGFloat = measure + gutter + rail
    /// The rail appears when the pane's inner width reaches this (a 520 pt conversation beside it).
    public static let railFrom: CGFloat = 520 + gutter + rail
    /// Under this conversation width, Copy and Open item fold into ⋯ so no pill wraps.
    public static let foldBelow: CGFloat = 520

    public enum Mode: Equatable, Sendable { case split, single }

    /// Unmeasured (0) counts as wide.
    public static func mode(content: CGFloat) -> Mode { content <= 0 || content >= splitFloor ? .split : .single }

    /// The detail's width beside a list `list` wide (an estimate; the pane measures itself).
    public static func detail(content: CGFloat, list: CGFloat) -> CGFloat { max(0, content - list - PanelLayout.divider) }

    /// Where things sit in a pane: its padding, the conversation's width, and Earlier's rail (nil: Earlier sits under
    /// Latest at the conversation's width).
    public struct Columns: Equatable, Sendable {
        public var padding: CGFloat
        public var conversation: CGFloat
        public var rail: CGFloat?
        /// The block's width: the conversation, plus the gutter and the rail when there is one.
        public var block: CGFloat { conversation + (rail.map { $0 + AgentsPageLayout.gutter } ?? 0) }
        /// The answer's action row folds Copy and Open item into ⋯.
        public var folds: Bool { AgentsPageLayout.folds(conversation: conversation) }
    }

    /// 32 pt each side, 24 under 520 pt of pane.
    public static func padding(pane: CGFloat) -> CGFloat { pane < 520 ? 24 : 32 }

    /// The columns for a pane `pane` wide. `earlier`: the agent has Earlier entries (no rail without them).
    public static func columns(pane: CGFloat, earlier: Bool = true) -> Columns {
        let pad = padding(pane: pane)
        let inner = max(0, pane - 2 * pad)
        if earlier, inner >= railFrom {
            return Columns(padding: pad, conversation: min(measure, inner - gutter - rail), rail: rail)
        }
        return Columns(padding: pad, conversation: min(measure, inner), rail: nil)
    }

    /// One column of `measure` at most (History, the empty state).
    public static func single(pane: CGFloat) -> Columns { columns(pane: pane, earlier: false) }

    public static func folds(conversation: CGFloat) -> Bool { conversation < foldBelow }
}

// MARK: - An exchange: what was asked, and the answer

/// The item a request was about, as the request itself names it (read from the packet that went; nothing copied).
public struct ExchangeItem: Sendable, Hashable {
    /// The item's knowledge key (Message-ID, "feed:…"), when the request recorded it.
    public var key: String?
    /// "Email", "Article".
    public var kind: String
    public var title: String
    public var author: String
    /// As the packet wrote it ("2026-12-01 09:12").
    public var date: String

    public init(key: String?, kind: String, title: String, author: String = "", date: String = "") {
        self.key = key; self.kind = kind; self.title = title; self.author = author; self.date = date
    }

    public var symbol: String {
        switch kind {
        case "Email": "envelope"
        case "Article": "doc.text"
        case "Calendar event": "calendar"
        case "Reminder": "checklist"
        default: "paperclip"
        }
    }

    var subjectKind: KnowledgeSubject.Kind {
        switch kind {
        case "Email": .mail
        case "Calendar event": .event
        case "Reminder": .reminder
        case "Agent thread": .agent
        default: .feed
        }
    }
}

/// One request to an agent and what came back.
public struct AgentExchange: Sendable, Hashable, Identifiable {
    public enum State: Sendable, Hashable {
        /// Sent; its run has not finished.
        case waiting
        /// Its run finished with text.
        case answered
        /// Finished without text.
        case finished
        /// Not sent, failed, or to check: its words.
        case problem(String)
    }

    /// The request's id (`dispatch_send.id`).
    public var id: String
    /// The connection id ("hermes").
    public var agent: String
    public var agentName: String
    public var asked: Date
    /// The prompt in full, as written.
    public var prompt: String
    public var item: ExchangeItem?
    public var state: State
    public var answered: Date?
    public var reply: String?
    /// The model's short line for the reply (or the plain fallback).
    public var line: String?
    /// The reply reached the cap and was cut.
    public var shortened: Bool
    /// The run ended without finishing (failed, stopped, unknown to the agent): it counts for the unseen dot.
    public var couldNotFinish = false

    public init(id: String, agent: String, agentName: String, asked: Date, prompt: String, item: ExchangeItem? = nil,
                state: State, answered: Date? = nil, reply: String? = nil, line: String? = nil, shortened: Bool = false) {
        self.id = id; self.agent = agent; self.agentName = agentName; self.asked = asked; self.prompt = prompt; self.item = item
        self.state = state; self.answered = answered; self.reply = reply; self.line = line; self.shortened = shortened
    }

    /// When it last changed: the answer's time, else when it was asked.
    public var ts: Date { answered ?? asked }

    public var hasAnswer: Bool { state == .answered && !(reply ?? "").isEmpty }

    /// From a row of the outbox. Set-up requests (the email key exchange) are never shown as exchanges.
    public static func from(_ s: DispatchSend, name: String, line: String?) -> AgentExchange? {
        guard s.title != AgentMailSetup.title else { return nil }
        let packet = DispatchPacket.read(s.body)
        let reply = s.reply.flatMap { $0.isEmpty ? nil : $0 }
        let state: State
        switch s.status {
        case .sent:
            if reply != nil { state = .answered }
            else if ["completed", "failed", "interrupted", "cancelled", "unknown"].contains(s.runStatus ?? "") {
                state = s.runStatus == "completed" ? .finished : .problem(s.error ?? "\(name) stopped without an answer.")
            } else { state = .waiting }
        case .queued: state = .problem(s.error ?? "Could not reach \(name) yet.")
        case .held, .failed, .check: state = .problem(s.error ?? "Not sent to \(name).")
        }
        let item = s.item.map { key in
            ExchangeItem(key: key, kind: packet.item?.kind ?? "Item", title: packet.item?.title ?? "", author: packet.item?.author ?? "",
                         date: packet.item?.date ?? "")
        } ?? packet.item
        var e = AgentExchange(id: s.id, agent: s.agent, agentName: name, asked: s.created, prompt: packet.prompt ?? s.title, item: item,
                              state: state, answered: reply == nil ? nil : (s.checked ?? s.lastAttempt ?? s.created), reply: reply,
                              line: reply == nil ? nil : line, shortened: (reply?.count ?? 0) >= DispatchLimits.replyCharacters)
        e.couldNotFinish = s.status == .sent && ["failed", "interrupted", "cancelled", "unknown"].contains(s.runStatus ?? "")
        return e
    }
}

extension AgentExchange {
    /// The question as a title: its first line, cut on a whole word at about 90 characters, no "…"; "Answer" when
    /// there is none. Used until the line-writer has written a line, never a generic "<agent> replied".
    public static func questionTitle(_ prompt: String) -> String {
        let first = prompt.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
        var t = first.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if t.count > 90 {
            let cut = String(t.prefix(90))
            t = cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? cut
            while let last = t.last, ",;:—–-".contains(last) { t.removeLast() }
        }
        return t.isEmpty ? "Answer" : t
    }

    /// The first non-empty plain line of a reply, cut on a whole word at about 100 characters, no "…".
    public static func replyFirstLine(_ reply: String) -> String? {
        let first = reply.split(whereSeparator: \.isNewline).lazy
            .map { AgentPostBody.plain(AgentPostBody.parse(String($0))).trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty } ?? ""
        var t = first.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if t.count > 100 {
            let cut = String(t.prefix(100))
            t = cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? cut
            while let last = t.last, ",;:—–-".contains(last) { t.removeLast() }
        }
        t = AgentUpdateLine.unclipped(t)
        return t.isEmpty ? nil : t
    }

    /// The first non-empty plain line of this exchange's reply, if one has arrived.
    public var replyFirstLine: String? {
        guard let reply, !reply.isEmpty else { return nil }
        return Self.replyFirstLine(reply)
    }

    /// What a row, Earlier and History call it: the line-writer's line, else the reply's first line once a reply has
    /// arrived, else the question.
    public var title: String { line ?? replyFirstLine ?? Self.questionTitle(prompt) }
}

/// What a request's stored body says: the prompt, and the item's title, kind, sender and date when one went.
public enum DispatchPacket {
    public struct Read: Sendable, Hashable {
        public var prompt: String?
        public var item: ExchangeItem?
    }

    public static func read(_ body: Data) -> Read {
        guard let obj = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any], let input = obj["input"] as? String else {
            return Read()
        }
        return read(input: input)
    }

    /// A packet starts "# Instruction", then the prompt, then "Rules: …"; the item's heading ("# Email: Title") and its
    /// "About" lines follow. Anything else is a prompt alone.
    public static func read(input: String) -> Read {
        guard input.hasPrefix("# Instruction") else { return Read(prompt: input.trimmingCharacters(in: .whitespacesAndNewlines)) }
        let lines = input.components(separatedBy: "\n")
        var prompt: [String] = []
        var i = 1
        while i < lines.count, !lines[i].hasPrefix("Rules: ") { prompt.append(lines[i]); i += 1 }
        var item: ExchangeItem?
        while i < lines.count {
            let l = lines[i]
            if item == nil, l.hasPrefix("# "), let colon = l.firstIndex(of: ":") {
                let kind = String(l[l.index(l.startIndex, offsetBy: 2)..<colon])
                item = ExchangeItem(key: nil, kind: kind, title: l[l.index(after: colon)...].trimmingCharacters(in: .whitespaces))
            } else if item != nil, l.hasPrefix("- From: ") || l.hasPrefix("- By: ") {
                let v = String(l.drop(while: { $0 != ":" }).dropFirst()).trimmingCharacters(in: .whitespaces)
                item?.author = v.components(separatedBy: " <").first ?? v
            } else if item != nil, l.hasPrefix("- Date: ") {
                item?.date = String(l.dropFirst(8)).trimmingCharacters(in: .whitespaces)
            } else if item != nil, l.hasPrefix("## ") && !l.hasPrefix("## About") {
                break
            }
            i += 1
        }
        let p = prompt.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        return Read(prompt: p.isEmpty ? nil : p, item: item)
    }
}

// MARK: - An agent's row

/// The state word on an agent's row. Amber states replace the old red line (round 1, section 4).
public enum AgentRowState: Sendable, Hashable {
    case needsYou, working, ready
    /// Its activity could not be read for a while.
    case notUpdating
    /// Its requests did not get through.
    case cantReach

    public var word: String {
        switch self {
        case .needsYou: "Needs you"
        case .working: "Working"
        case .ready: ""            // the quiet default: no word, no dot (polish round)
        case .notUpdating: "Not updating"
        case .cantReach: "Can't reach"
        }
    }

    public var isHealth: Bool { self == .notUpdating || self == .cantReach }
}

/// What kind of agent a row is: where its answers live, and what Ask does.
public enum AgentRowKind: Sendable, Hashable {
    /// Claude Code, Codex, T3 Code: answers stay in their own app.
    case coding
    /// Hermes and its kin over a Runs API: answers are read here.
    case requests
    /// ChatGPT dots, Claude Duet, paired posts: what they send by email or post.
    case updates
}

/// Which of the list's two fixed sections an agent sits in: what it is, not how it is reached
/// (docs/proposals/2026-12-09-agents-pane-redesign-fable.md §2). Personal first, then Coding.
public enum AgentFamily: String, Sendable, Hashable, CaseIterable, Identifiable {
    /// Hermes, Muse, ChatGPT dots and any assistant that emails or posts.
    case personal
    /// T3 Code, Claude Code, Codex, Antigravity CLI.
    case coding

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .personal: "Personal"
        case .coding: "Coding"
        }
    }

    /// The known coding agents (T3 Code, Claude Code, Codex, Antigravity CLI) and any coding row are Coding; Hermes and
    /// everything else is Personal.
    public static func of(key: String, kind: AgentRowKind) -> AgentFamily {
        if let known = KnownAgent(key: key) { return known == .hermes ? .personal : .coding }
        return kind == .coding ? .coding : .personal
    }
}

public struct AgentListRow: Sendable, Hashable, Identifiable {
    /// The agent's key (`AgentConnections.key`).
    public var key: String
    public var name: String
    public var symbol: String
    public var kind: AgentRowKind
    /// Its section in the list (Personal or Coding); set once the row's kind is known.
    public var family: AgentFamily = .personal
    public var state: AgentRowState
    /// What it asks, else where its work stands, else its latest answer or finished line.
    public var line: String
    /// Hover for the state word.
    public var stateHelp: String
    /// Hover for the line.
    public var lineHelp: String?
    /// A request is waiting for its answer (the row shows the dots).
    public var asking = false
    /// How many things wait on the owner (shown beside Needs you when more than one).
    public var needsCount = 0
    /// It has an answer not read yet.
    public var newAnswer = false
    /// The line-writer is writing the line for its newest answer (the row shows the dots after the question).
    public var writing = false
    /// Its latest activity.
    public var latest: Date?
    /// Where Ask <agent>… opens the window; nil when it cannot be asked from here.
    public var ask: SendTarget?
    /// The connection ids whose requests belong to it.
    public var dispatchIDs: [String] = []
    /// Its health fix, when amber: ("Choose folder again…", Settings) or ("Try again", retry).
    public var fix: String?

    public var id: String { key }

    /// What VoiceOver reads: "Hermes, new answer, Two dates to act on".
    public var accessibilityLabel: String {
        var parts = [name]
        if newAnswer { parts.append("new answer") } else if state != .ready { parts.append(state.word.lowercased()) }
        if !line.isEmpty { parts.append(line) }
        return parts.joined(separator: ", ")
    }
}

/// One of the list's two sections: its agents in their fixed order, and the faint count at the label's trailing edge.
public struct AgentListSection: Sendable, Hashable, Identifiable {
    public var family: AgentFamily
    public var rows: [AgentListRow]
    /// Whether the label shows: only when both families are present.
    public var titled = true

    public var id: AgentFamily { family }
    public var title: String { family.title }

    /// "1 needs you", "2 need you", else "1 working"; nil when the section is quiet.
    public var count: String? {
        let needs = rows.filter { $0.state == .needsYou }.count
        if needs > 0 { return needs == 1 ? "1 needs you" : "\(needs) need you" }
        let working = rows.filter { $0.state == .working || $0.asking }.count
        return working > 0 ? "\(working) working" : nil
    }

    /// The count's hover.
    public var countHelp: String {
        let needs = rows.filter { $0.state == .needsYou }.map(\.name)
        if !needs.isEmpty { return "Waiting for you: " + needs.joined(separator: ", ") + "." }
        let working = rows.filter { $0.state == .working || $0.asking }.map(\.name)
        return working.isEmpty ? "" : "Working now: " + working.joined(separator: ", ") + "."
    }
}

// MARK: - The page's state

/// A follow-up being written in an agent's bar.
public struct AgentBarFollowUp: Sendable, Hashable {
    /// The row it is for.
    public var agent: String
    /// "Follow up on ‘Two dates to act on’".
    public var placeholder: String
    /// The item the answer was about: it goes with the follow-up.
    public var item: HandoverItem?
}

@MainActor @Observable
public final class AgentsPage {
    /// The selected agent's key; the History row when `history` is on.
    public var selectedAgent: String?
    /// The History row is selected (all agents' timeline in the right pane).
    public var history = false
    /// An Earlier entry opened in Latest's place (‹ Latest returns); nil shows the newest.
    public var opened: String?
    /// One column: the detail is in front of the list.
    public var showingDetail = false
    /// The page is one column now (the view sets it from its width; keys follow it).
    public var single = false
    /// Where a View came from ("Mail"): the header offers ‹ Back to it.
    public var cameFrom: ShellTab?
    /// The entry to scroll to once drawn.
    public var scrollTarget: String?
    /// Answers read in previews and tests, when no outbox is connected (the app uses the outbox's one `viewed` set).
    public var fixtureViewed: Set<String> = []
    /// What is typed in each agent's composer, by agent key: a draft survives switching agents.
    public var composerDrafts: [String: String] = [:]
    /// The files attached in each agent's composer, by agent key: they survive switching agents like the words do.
    /// Each set is observed on its own; the map itself is not, so a view may make one as it draws (`composerFiles(for:)`).
    @ObservationIgnored public var composerFiles: [String: AgentComposerFiles] = [:]

    /// The agent's composer files, made empty the first time.
    public func composerFiles(for key: String) -> AgentComposerFiles {
        if let kept = composerFiles[key] { return kept }
        let made = AgentComposerFiles()
        composerFiles[key] = made
        return made
    }
    /// The From an email agent's messages go from when the owner changed it on the route line, by agent key.
    public var emailFrom: [String: ReplyFromOption] = [:]
    /// An answer arrived for the agent being read while an older one is open: "New answer ↑".
    public var newAbove = false
    /// Bumped to put the keyboard in the selected agent's bar (Ask <agent>…, Ask a follow-up…, Ask an Agent… ⇧⌘K).
    public var barFocus = 0
    /// What the bar's next request follows up: its placeholder and the item that goes with it. Cleared once sent,
    /// when the reader cancels it, or when another agent is selected.
    public var barFollowUp: AgentBarFollowUp?
    /// Text to put in the bar (a quick note sent to an agent); the bar takes it once.
    public var barText: String?
    /// The Brief's quick replies (AgentQuickReply.swift): what is typed on each card, by status id, and the cards whose
    /// reply went, with when ("Replied · 14:05" until the next refresh).
    public var quickText: [String: String] = [:]
    public var quickReplied: [String: Date] = [:]
    /// Cards whose reply (Runs API or T3 Code) is in its pause or going: their outcome is noted as a quick reply.
    public var quickPending: Set<String> = []
    /// The connections as Settings sees them (the runtime loads them on each refresh).
    public var connections: [AgentConnection] = []
    /// Exchanges for previews and tests, when no outbox is connected.
    public var fixtureExchanges: [AgentExchange] = []
    /// Coding sources whose read failed, with how often and since when (amber after three passes or 30 minutes).
    public private(set) var failing: [AgentStatus.Source: (count: Int, since: Date)] = [:]
    /// A transient line ("Copied", "Saved to the Reading list").
    public var notice: String?
    /// How many days History shows: 0 (Off), 1 (Today), 2 (the default), 7, 30. Kept 30 days whatever is shown.
    public var historyShow = AgentHistoryShow.standard
    /// The stored lines within what is shown (nil without a store: previews and tests compute them from what is here).
    public var historyEntries: [AgentHistoryEntry]?

    /// Archived results: archive key (`AgentArchive.key`) → when (the setting `agents.archived`, loaded by the runtime).
    public var archived: [String: Double] = [:]
    /// What Undo takes back while its bar shows.
    public var undo: AgentsUndo?
    /// A request deleted with ⋯ Delete, hidden until its Undo bar goes, then removed.
    public var pendingDelete: String?
    /// Saves the archive marks; false when the write failed (the runtime sets it; nil keeps them in memory).
    @ObservationIgnored public var saveArchived: (@MainActor ([String: Double]) -> Bool)?
    /// Removes one History line: agent, stream, day (the runtime sets it).
    @ObservationIgnored public var deleteHistory: (@MainActor (String, String, String) -> Void)?

    /// Writes finished lines and returns what is shown (the runtime sets it to the `agent_history` table).
    @ObservationIgnored public var recordHistory: (@MainActor ([AgentHistoryEntry], _ since: Date) -> [AgentHistoryEntry])?
    /// Reads Settings → Agents → History → Show (the runtime sets it).
    @ObservationIgnored public var loadHistoryShow: (@MainActor () -> Int)?

    /// Loads the agents as Settings shows them (the runtime sets it).
    @ObservationIgnored public var loadConnections: (@MainActor () -> [AgentConnection])?

    // Agent questions (AgentAttentionStates.swift, AgentReplies.swift).
    /// Guessed questions seen: guess key → when (the setting `agents.seenGuesses`, 30 days).
    public var seenGuesses: [String: Double] = [:]
    /// The session row ↑/↓ are on, on a session agent's page (SessionAgentViews.swift); nil: ↑/↓ move between agents.
    public var sessionFocus: String?
    @ObservationIgnored public var saveSeenGuesses: (@MainActor ([String: Double]) -> Void)?
    /// Requests seen waiting at the last read, by request id: where they were, to notice one answered elsewhere.
    public var waiting: [String: WaitingRequest] = [:]
    /// History lines written for handled questions this session (`finishedEntries` carries them to the store).
    public var handledEntries: [AgentHistoryEntry] = []
    /// What Counterphase sent, by request id: its History line ("Answered: Nearest station", "Replied").
    public var sentAnswers: [String: String] = [:]
    /// Each question card's draft: request id → its choices and text (kept when a send fails or is undone).
    public var drafts: [String: QuestionDraft] = [:]
    /// The reply waiting out its 5 seconds, or its outcome line.
    public var reply: PendingReply?

    // An email agent's conversation (AgentConversation.swift).
    /// The item the keyboard is on (↑/↓, E, R); nil: the keys move through the agents.
    public var cursor: String?
    /// Agents whose cleared items show, greyed ("Show cleared").
    public var showCleared: Set<String> = []
    /// The item the composer answers, by agent key (R, or Reply on an item).
    public var replyingTo: [String: String] = [:]

    public init() {}

    /// A refresh's failed coding sources: counts go up, a good read clears them.
    func noteFailures(_ failed: Set<AgentStatus.Source>, now: Date) {
        var next: [AgentStatus.Source: (count: Int, since: Date)] = [:]
        for s in failed { next[s] = failing[s].map { ($0.count + 1, $0.since) } ?? (1, now) }
        failing = next
    }

    /// A source counts as not updating after three failed passes or 30 minutes; a single failed read shows nothing.
    func notUpdating(_ s: AgentStatus.Source, now: Date) -> Date? {
        guard let f = failing[s], f.count >= 3 || now.timeIntervalSince(f.since) >= 30 * 60 else { return nil }
        return f.since
    }
}

// MARK: - The Agents model's page

extension AgentStatus.Source {
    /// The agent's row key for a coding source; nil for the drop folder (its rows name their agent).
    var agentKey: String? {
        switch self {
        case .t3: KnownAgent.t3Code.key
        case .codex: KnownAgent.codex.key
        case .claude: KnownAgent.claudeCode.key
        case .drop: nil
        }
    }
}

extension AgentsModel {
    // MARK: Exchanges

    /// Every exchange, newest first: the outbox's rows, or the fixture's.
    public var exchanges: [AgentExchange] { exchangeIndex.all }

    /// The exchanges grouped by row and by id, rebuilt only when the outbox, the connections or a pending delete change.
    var exchangeIndex: AgentExchangeIndex {
        _ = derivedRevision
        return derived.exchanges.get(now: now()) { buildExchangeIndex() }
    }

    private func buildExchangeIndex() -> AgentExchangeIndex {
        let hidden = page.pendingDelete
        var index = AgentExchangeIndex()
        index.all = allExchanges.filter { $0.id != hidden }
        var keyOf: [String: String] = [:]
        for e in index.all {
            let key: String
            if let hit = keyOf[e.agent] { key = hit } else { key = rowKey(dispatch: e.agent); keyOf[e.agent] = key }
            if index.byRow[key] == nil { index.rowOrder.append(key) }
            index.byRow[key, default: []].append(e)
            if index.byID[e.id] == nil { index.byID[e.id] = e }
        }
        return index
    }

    /// Every exchange, a pending delete included.
    var allExchanges: [AgentExchange] {
        guard let dispatch else { return page.fixtureExchanges.sorted { $0.ts > $1.ts } }
        return dispatch.conversationSends.compactMap { s in
            AgentExchange.from(s, name: dispatch.connection(s.agent)?.name ?? s.agent, line: dispatch.replyLine(s))
        }
        .sorted { ($0.ts, $0.asked, $0.id) > ($1.ts, $1.asked, $1.id) }
    }

    func exchangeIncludingHidden(_ id: String) -> AgentExchange? { allExchanges.first { $0.id == id } }

    public func exchange(_ id: String) -> AgentExchange? { exchangeIndex.byID[id] }

    /// The row key a connection's requests belong to.
    func rowKey(dispatch id: String) -> String {
        if let row = page.connections.first(where: { $0.dispatch.contains { $0.id == id } }) { return row.key }
        return AgentConnections.key(dispatch?.connection(id)?.name ?? page.fixtureExchanges.first { $0.agent == id }?.agentName ?? id)
    }

    func exchanges(of key: String) -> [AgentExchange] { exchangeIndex.byRow[key] ?? [] }

    // MARK: Seen (one set: the outbox's `viewed`, which the sidebar dot and the item chips read too)

    /// Whether an answer, or a request that could not finish, has not been seen yet.
    public func isUnviewed(requestID id: String) -> Bool {
        guard let e = exchange(id) else { return false }
        return isUnviewed(e)
    }

    func isUnviewed(_ e: AgentExchange) -> Bool {
        guard e.hasAnswer || e.state == .finished || e.couldNotFinish else { return false }
        if let dispatch { return !dispatch.isViewed(e.id) }
        return !page.fixtureViewed.contains(e.id)
    }

    /// Answers not seen yet, newest first (their request ids).
    public var unviewedAnswers: [String] { exchanges.filter(isUnviewed).map(\.id) }

    /// One second on screen in the key window: seen. View elsewhere marks it at once (`AgentSendModel.view`).
    public func markSeen(requestID id: String) {
        if let dispatch { dispatch.markViewed([id]) } else { page.fixtureViewed.insert(id) }
    }

    /// ⋯ Mark as new.
    public func markNew(requestID id: String) {
        if let dispatch { dispatch.markUnviewed(id) } else { page.fixtureViewed.remove(id) }
    }

    // MARK: Rows

    /// The agents in the list: those Settings knows, and any that reported activity or got a request without one.
    /// Personal first, then Coding, each in a fixed order that never changes with state (§2 of the 9 December proposal).
    /// Built once per change, not once per read.
    public var agentRows: [AgentListRow] {
        _ = derivedRevision
        return derived.rows.get(now: now()) { buildAgentRows() }
    }

    private func buildAgentRows() -> [AgentListRow] {
        let t = now()
        let items = visible
        let index = exchangeIndex
        let personal = self.personal
        var rows: [String: AgentListRow] = [:]
        var order: [String] = []
        func add(_ key: String, name: String, symbol: String, kind: AgentRowKind) {
            guard rows[key] == nil else { return }
            rows[key] = AgentListRow(key: key, name: name, symbol: symbol, kind: kind, state: .ready, line: "", stateHelp: "")
            order.append(key)
        }
        for c in page.connections where !c.isDropFolder {
            let kind: AgentRowKind = !c.dispatch.isEmpty ? .requests : (c.known?.handoff != nil || c.known == .antigravity) ? .coding : .updates
            add(c.key, name: c.name, symbol: c.symbol, kind: kind)
            rows[c.key]?.dispatchIDs = c.dispatch.map(\.id)
            if let id = c.dispatch.first?.id { rows[c.key]?.ask = .agent(id) }
            else if let t = c.known?.handoff { rows[c.key]?.ask = .coding(t) }
            // An email agent with a confirmed address is written to by email; copy-and-open ChatGPT only without one.
            else if let m = c.mail, !AgentEmailRecipient.addresses(m.senders).isEmpty { rows[c.key]?.ask = .email(m.agent) }
            else if c.mail?.trust == .sender { rows[c.key]?.ask = .coding(.chatgpt) }
        }
        let activityRoots = items.filter { $0.parentID == nil }
        let retainedRoot = t3Reading.map { [$0.parent] } ?? []
        for s in activityRoots + retainedRoot {
            let key = s.source.agentKey ?? AgentConnections.key(s.agent)
            let known = KnownAgent(key: key)
            add(key, name: known?.title ?? s.agent, symbol: known?.symbol ?? "point.3.connected.trianglepath.dotted",
                kind: known?.handoff != nil ? .coding : .updates)
            if rows[key]?.ask == nil, let target = known?.handoff { rows[key]?.ask = .coding(target) }
        }
        for c in dispatch?.connections ?? [] {
            let key = rowKey(dispatch: c.id)
            add(key, name: c.name, symbol: KnownAgent.hermes.symbol, kind: .requests)
            if !(rows[key]?.dispatchIDs.contains(c.id) ?? true) { rows[key]?.dispatchIDs.append(c.id) }
            rows[key]?.kind = .requests
            if rows[key]?.ask == nil { rows[key]?.ask = .agent(c.id) }
        }
        for key in index.rowOrder {
            guard let e = index.byRow[key]?.first else { continue }
            add(key, name: e.agentName, symbol: KnownAgent.hermes.symbol, kind: .requests)
            rows[key]?.kind = .requests
            if rows[key]?.ask == nil, dispatch == nil { rows[key]?.ask = .agent(e.agent) }
        }
        for a in personal?.activeAgents ?? [] { add(AgentConnections.key(a.name), name: a.name, symbol: "envelope", kind: .updates) }
        for a in personal?.assistants.assistants ?? [] {
            add(AgentConnections.key(a.name), name: a.name, symbol: a.kind.symbol, kind: .updates)
            let k = AgentConnections.key(a.name)
            if rows[k]?.ask == nil, !AgentEmailRecipient.addresses(a.senders).isEmpty { rows[k]?.ask = .email(AgentEmailRecipient.assistantPrefix + a.id) }
            if rows[k]?.ask == nil, a.kind == .chatgptDots { rows[k]?.ask = .coding(.chatgpt) }
        }
        if let cli = cliRunner {
            for run in cli.runs where !run.archived {
                let known = run.agent.knownAgent
                add(known.key, name: known.title, symbol: known.symbol, kind: .coding)
                if rows[known.key]?.ask == nil, let target = known.handoff { rows[known.key]?.ask = .coding(target) }
            }
        }
        // Fill each row's state, line and dot.
        for key in order {
            guard var r = rows[key] else { continue }
            let mine = items.filter { ($0.source.agentKey ?? AgentConnections.key($0.agent)) == key && $0.parentID == nil }
            let ex = index.byRow[key] ?? []
            let asks = (personal?.assistants.asks ?? []).filter { AgentConnections.key($0.assistant.name) == key }
            fill(&r, statuses: mine, exchanges: ex, asks: asks, now: t)
            r.family = AgentFamily.of(key: r.key, kind: r.kind)
            rows[key] = r
        }
        return Self.stableOrder(order.compactMap { rows[$0] }, settings: page.connections.map(\.key))
    }

    /// Personal, then Coding; inside each, the order the agents were set up in Settings, then the known agents in their
    /// own order, then by name. State never moves a row: the word and the dot say what changed, and the eye finds an
    /// agent by where it always is.
    static func stableOrder(_ rows: [AgentListRow], settings: [String]) -> [AgentListRow] {
        var place: [String: Int] = [:]
        for (i, k) in settings.enumerated() where place[k] == nil { place[k] = i }
        let known = Dictionary(uniqueKeysWithValues: KnownAgent.allCases.enumerated().map { ($0.element.key, $0.offset) })
        let families = AgentFamily.allCases
        func rank(_ r: AgentListRow) -> (Int, Int, Int, String, String) {
            (families.firstIndex(of: r.family) ?? 0, place[r.key] ?? Int.max, known[r.key] ?? Int.max, r.name.lowercased(), r.key)
        }
        return rows.sorted { rank($0) < rank($1) }
    }

    /// The list's sections: Personal, then Coding, each absent when empty. With one family only, its title is hidden
    /// (`AgentListSection.titled`).
    static func sections(_ rows: [AgentListRow]) -> [AgentListSection] {
        let present = AgentFamily.allCases.compactMap { f -> AgentListSection? in
            let list = rows.filter { $0.family == f }
            return list.isEmpty ? nil : AgentListSection(family: f, rows: list)
        }
        return present.map { var s = $0; s.titled = present.count > 1; return s }
    }

    private func fill(_ r: inout AgentListRow, statuses: [AgentStatus], exchanges ex: [AgentExchange], asks: [AssistantUpdate], now t: Date) {
        let needs = statuses.filter { AgentTier.of($0, now: t) == .needsYou }.sorted { $0.ts > $1.ts }
        let running = statuses.filter { $0.state == .running && AgentTier.of($0, now: t) == .running }.sorted { $0.ts > $1.ts }
        let waiting = ex.filter { $0.state == .waiting }
        let newest = ex.first(where: \.hasAnswer)
        let unread = ex.first { isUnviewed($0) && !isArchived($0) }
        let finished = statuses.filter { [.replied, .done].contains($0.state) }.sorted { $0.ts > $1.ts }.first
        let key = r.key
        let latestMail = personal.flatMap { p in
            p.assistants.assistants.filter { AgentConnections.key($0.name) == key }
                .compactMap { p.assistants.history(of: $0).first { !$0.outbound } }
                .max { ($0.item.ts, $0.item.id) < ($1.item.ts, $1.item.id) }
        }
        // An update stays the row's latest after it is dismissed (off the Brief, not out of the agent's history).
        let personalPost = personal.flatMap { p in
            p.snapshot.posts.first { $0.status == .accepted && $0.post != nil && AgentConnections.key(p.agentName($0.agent)) == key }
        }
        // An email agent's questions, open or not: the newest is a candidate for the row's line.
        let lastAsk = r.kind == .coding ? nil : (Array(needs.prefix(1)) + earlierAsks(of: key)).max { $0.ts < $1.ts }
        let cliRuns = cliRunner?.visibleRuns(for: key) ?? []
        let activeCLI = cliRuns.filter(\.isActive)
        let unreadCLI = cliRuns.filter { $0.unread && !$0.isActive }.last
        let latestCLI = cliRuns.last
        r.latest = ([statuses.map(\.ts).max(), ex.first?.ts, asks.first?.date, latestMail?.date, personalPost?.ts, lastAsk?.ts,
                     latestCLI.map { $0.finishedAt ?? $0.startedAt }]
            .compactMap { $0 }).max()
        let guessed = statuses.filter { $0.guess != nil && itemState($0) == .new }.sorted { $0.ts > $1.ts }
        r.newAnswer = unread != nil || !guessed.isEmpty || unreadCLI != nil
        r.asking = !waiting.isEmpty
        r.needsCount = needs.reduce(0) { $0 + max(1, $1.requests.filter(\.confirmed).count) } + asks.count
        // Health first: amber on the row, never red text elsewhere.
        let sources = Set(statuses.map(\.source)).union([AgentStatus.Source.t3, .codex, .claude].filter { $0.agentKey == r.key })
        let stale = sources.compactMap { page.notUpdating($0, now: t) }.min()
        let lastProblem = ex.first.flatMap { e -> String? in if case .problem(let m) = e.state { m } else { nil } }
        if let s = needs.first {
            r.state = .needsYou
            r.line = s.briefLine ?? s.question.map { String($0.prefix(120)) } ?? cardLine(s)
            r.stateHelp = "\(r.name) is waiting for you. Its question is at the top."
        } else if let q = postedQuestions(of: r.key).first {
            r.state = .needsYou
            r.line = String(q.1.headline.prefix(120))
            r.needsCount = max(r.needsCount, postedQuestions(of: r.key).count)
            r.stateHelp = "\(r.name) is waiting for you. Its question is at the top."
        } else if let a = asks.first {
            r.state = .needsYou
            r.line = a.previewLine
            r.stateHelp = "\(r.name) is waiting for you. Its question is at the top."
        } else if let lastProblem, ex.first.map({ $0.ts > t.addingTimeInterval(-86_400) }) ?? false {
            r.state = .cantReach
            r.line = lastProblem
            r.stateHelp = "\(r.name) didn't get your last request. Requests wait 15 minutes, then ask you."
            r.fix = "Try again"
        } else if !activeCLI.isEmpty {
            r.state = .working
            r.stateHelp = activeCLI.count > 1 ? "\(activeCLI.count) headless runs working."
                : "\(r.name) is working in \(activeCLI[0].folderName)."
        } else if let since = stale {
            r.state = .notUpdating
            r.stateHelp = "Counterphase hasn't been able to read \(r.name)'s activity since \(Self.clock(since, now: t)). Asking \(r.name) still works."
            r.fix = "Choose folder again…"
        } else if !running.isEmpty || !waiting.isEmpty {
            r.state = .working
            r.stateHelp = running.count > 1 ? "\(running.count) chats working. The line is where the latest one stands."
                : !waiting.isEmpty ? "\(r.name) is working on what you asked." : "Working. The line is where it stands."
        } else {
            r.state = .ready
            r.stateHelp = r.latest.map { "Last heard from \(r.name) at \(Self.clock($0, now: t)). Nothing running." }
                ?? "Nothing running. Ask it something, or hand it an item with ⇧A."
        }
        // For personal agents the sidebar keeps the newest reply preview independently of the attention state.
        let previews: [(Date, String, String)] = [
            newest.map { ($0.ts, $0.replyFirstLine ?? "Open reply", "replied") },
            latestMail.map { ($0.date, $0.previewLine, "replied") },
            personalPost.flatMap { post in post.post.map { (post.ts, $0.body.flatMap(AgentExchange.replyFirstLine) ?? $0.title, "posted") } },
            lastAsk.map { ($0.ts, askLine($0), "asked") }
        ].compactMap { $0 }
        if r.kind != .coding, let reply = previews.max(by: { $0.0 < $1.0 }) {
            r.line = reply.1
            r.lineHelp = "\(r.name) \(reply.2) at \(Self.clock(reply.0, now: t))."
            return
        }
        guard r.state != .needsYou, r.state != .cantReach else { return }
        if let live = activeCLI.last {
            r.line = live.previewLine
            r.lineHelp = "\(r.name) is working in \(live.folderName)."
        } else if let unreadRun = unreadCLI {
            r.line = unreadRun.previewLine
            r.lineHelp = "\(r.name) finished at \(Self.clock(unreadRun.finishedAt ?? unreadRun.startedAt, now: t)). Not read yet."
        } else if let g = guessed.first, unread.map({ g.ts >= $0.ts }) ?? true {
            r.line = AgentLogLines.one(g.guess ?? g.title, max: 120)
            r.lineHelp = "\(r.name) may be asking this at the end of \(g.title). Not read yet."
        } else if let u = unread {
            r.line = u.title
            r.writing = u.line == nil && (dispatch?.isWritingLine(u.id) ?? false)
            r.lineHelp = "\(r.name) answered at \(Self.clock(u.ts, now: t)). Not read yet."
        } else if let w = waiting.first {
            r.line = "Asked \(Self.clock(w.asked, now: t))"
            r.lineHelp = "\(r.name) is working on what you asked."
        } else if let s = running.first {
            r.line = statusLine(s)
        } else if let n = newest, n.ts >= (finished?.ts ?? .distantPast) {
            r.line = n.title
            r.lineHelp = "\(r.name) answered at \(Self.clock(n.ts, now: t))."
        } else if let f = finished {
            // A finished turn: the model's line, else the chat's own title (never "Finished" or a log verb).
            r.line = f.summary.map(AgentUpdateLine.unclipped) ?? f.title
            r.lineHelp = "Finished at \(Self.clock(f.ts, now: t)). Open it in \(f.agent) to read it."
        } else if let last = latestCLI {
            r.line = last.previewLine
            r.lineHelp = "\(r.name) ran in \(last.folderName) at \(Self.clock(last.finishedAt ?? last.startedAt, now: t))."
        }
    }

    /// The quiet row's trailing time: "11:53" today, "Tue" this week, else "3 Dec".
    static func rowTime(_ d: Date, now: Date, calendar: Calendar = .current) -> String {
        if calendar.isDate(d, inSameDayAs: now) { return AgentHistory.time(d, calendar: calendar) }
        let format: Date.FormatString = now.timeIntervalSince(d) < 6 * 86_400 ? "\(weekday: .abbreviated)" : AgentDateLabel.dayMonth
        return AgentDateLabel.string(d, format, calendar)
    }

    /// "11:51" today, else "Tue 11:51", else "3 Dec".
    static func clock(_ d: Date, now: Date, calendar: Calendar = .current, includeOlderTime: Bool = false) -> String {
        if calendar.isDate(d, inSameDayAs: now) { return AgentHistory.time(d, calendar: calendar) }
        if now.timeIntervalSince(d) < 6 * 86_400 {
            return AgentDateLabel.string(d, "\(weekday: .abbreviated) \(hour: AgentDateLabel.hour):\(minute: .twoDigits)", calendar)
        }
        let format: Date.FormatString = includeOlderTime
            ? "\(day: .defaultDigits) \(month: .abbreviated) \(year: .padded(4)), \(hour: AgentDateLabel.hour):\(minute: .twoDigits)"
            : AgentDateLabel.dayMonth
        return AgentDateLabel.string(d, format, calendar)
    }

    // MARK: Selection

    /// The selected agent's row (the first when nothing is chosen, unless History is).
    public var selectedRow: AgentListRow? {
        guard !page.history else { return nil }
        return selectedRow(in: agentRows)
    }

    func selectedRow(in rows: [AgentListRow]) -> AgentListRow? {
        guard !page.history else { return nil }
        return rows.first { $0.key == page.selectedAgent } ?? rows.first
    }

    /// Opening the page: the entry a View asked for (already set), else the first agent with a new answer, else the
    /// first that needs you, else the agent chosen last.
    public func choosePageSelection() {
        guard page.cameFrom == nil, t3Reading == nil else { return }
        let rows = agentRows
        if let r = rows.first(where: \.newAnswer) ?? rows.first(where: { $0.state == .needsYou }) {
            page.selectedAgent = r.key
            page.history = false
            page.opened = nil
        } else if page.selectedAgent == nil || !rows.contains(where: { $0.key == page.selectedAgent }) {
            page.selectedAgent = rows.first?.key
        }
    }

    public func selectAgent(_ key: String) {
        page.history = false
        if key != KnownAgent.t3Code.key { endT3Reading() }
        if page.selectedAgent != key { page.opened = nil; page.newAbove = false; page.sessionFocus = nil; page.cursor = nil }
        if page.barFollowUp?.agent != key { page.barFollowUp = nil }      // a follow-up belongs to the agent it was asked of
        page.selectedAgent = key
        page.showingDetail = true
    }

    public func selectHistory() {
        guard historyDays > 0 else { return }            // Off: no History row
        endT3Reading()
        page.history = true
        page.opened = nil
        page.showingDetail = true
    }

    /// The single entry point for "View" elsewhere: selects the agent, opens that entry in Latest's place and puts it on
    /// screen. Call through the shell (`ShellModel.showAnswer(requestID:)`), which switches to Agents first.
    public func showAnswer(requestID id: String, from: ShellTab? = nil) {
        guard let e = exchange(id) else { return }
        endT3Reading()
        page.history = false
        page.selectedAgent = rowKey(dispatch: e.agent)
        page.opened = newestEntry(of: page.selectedAgent!)?.id == id ? nil : id
        page.scrollTarget = id
        page.showingDetail = true
        page.newAbove = false
        page.cameFrom = from
    }

    /// The entry Latest shows for an agent: the one opened from Earlier, else the newest answer, else the newest request.
    func latest(of key: String) -> AgentExchange? {
        if let id = page.opened, let e = exchanges(of: key).first(where: { $0.id == id }) { return e }
        return newestEntry(of: key)
    }

    /// The newest unarchived answer (or finished run) of an agent: Latest when nothing older is opened.
    /// Read answers stay visible across switches and relaunches.
    func newestEntry(of key: String) -> AgentExchange? {
        let ex = exchanges(of: key).filter { !isArchived($0) }
        return ex.first { $0.hasAnswer || $0.state == .finished } ?? ex.first { $0.state != .waiting && !isProblem($0) }
    }

    /// The agent's conversation history beyond Latest: every answered or finished exchange that is not `newestEntry`,
    /// newest first, kept across reads, archives and relaunches.
    /// An entry opened in Latest's place stays in the list, highlighted, so the list holds still.
    func earlier(of key: String) -> [AgentExchange] {
        let newest = newestEntry(of: key)?.id
        return exchanges(of: key).filter { $0.id != newest && ($0.hasAnswer || $0.state == .finished) }
    }

    /// Every answered or finished exchange for this agent, newest first (so "All caught up." never replaces the history).
    public func conversationHistory(of key: String) -> [AgentExchange] {
        exchanges(of: key).filter { $0.hasAnswer || $0.state == .finished }
    }

    func hasMoreExchanges(of key: String) -> Bool {
        exchanges(of: key).contains { dispatch?.hasMoreConversation($0.agent) == true }
    }

    func loadMoreExchanges(of key: String) {
        dispatch?.loadMoreConversation(Array(Set(exchanges(of: key).map(\.agent))))
    }

    func isProblem(_ e: AgentExchange) -> Bool { if case .problem = e.state { true } else { false } }

    // MARK: Actions

    /// Ask <agent>…: that agent selected and the keyboard in its bar.
    public func ask(_ row: AgentListRow) {
        guard row.ask != nil || (cliRunner != nil && cliAgent(for: row.key) != nil) else { return }
        if page.selectedAgent != row.key || page.history { selectAgent(row.key) }
        if page.barFollowUp?.agent != row.key { page.barFollowUp = nil }
        page.showingDetail = true
        page.barFocus += 1
    }

    /// Ask an Agent… (⇧⌘K): the agent used last (else the first that can be asked), its bar ready, with `text` in it.
    public func askAnAgent(text: String? = nil) {
        let rows = agentRows.filter { $0.ask != nil }
        guard let row = rows.first(where: { $0.ask == dispatch?.lastTarget }) ?? rows.first(where: { $0.key == page.selectedAgent }) ?? rows.first else { return }
        if let text, !text.isEmpty { page.barText = text }
        ask(row)
    }

    /// Ask a follow-up…: the same agent's bar, a placeholder naming the answer, and the same item going with it only
    /// while Hand to agent is turned on.
    public func followUp(_ e: AgentExchange) {
        let item: HandoverItem? = (dispatch?.allowsItemHandover ?? false) ? e.item.flatMap { i -> HandoverItem? in
            guard let key = i.key else { return nil }
            return HandoverItem(subject: KnowledgeSubject(key: key, kind: i.subjectKind, title: i.title, author: i.author, date: now()))
        } : nil
        let key = rowKey(dispatch: e.agent)
        if page.selectedAgent != key || page.history { selectAgent(key) }
        page.barFollowUp = AgentBarFollowUp(agent: key, placeholder: "Follow up on " + AgentRequestText.quoted(e.line ?? e.prompt, max: 44), item: item)
        page.showingDetail = true
        page.barFocus += 1
    }

    /// Copy: the reply as text; with the question when `withQuestion` (⌥C, as Markdown).
    public func copy(_ e: AgentExchange, withQuestion: Bool = false) {
        guard let reply = e.reply else { return }
        let text = withQuestion ? "**You asked:** \(e.prompt)\n\n**\(e.agentName):**\n\n\(reply)" : reply
        copyText(text)
        page.notice = "Copied"
    }

    /// Open item: the item in its own tab.
    public func openItem(_ e: AgentExchange) {
        guard let key = e.item?.key else { return }
        openItemKey?(key)
    }

    /// Save to Reading list: the answer as a note-like item, with what was asked.
    public func saveToReadingList(_ e: AgentExchange) {
        guard let reply = e.reply, let save = saveAnswer else { return }
        let title = "\(e.agentName): \(e.title)"
        var text = "You asked: \(e.prompt)\n\n"
        if let i = e.item { text += "About: \(i.title)\n\n" }
        text += reply
        let item = SavedItem(ref: "agent-answer:\(e.id)", kind: .post, title: title, source: e.agentName,
                             text: String(text.prefix(SavedDraft.maxText)), published: e.ts, saved: now(), gist: e.line ?? "")
        page.notice = save(item) ?? "Saved to the Reading list"
    }

    /// ← / Esc on one column, or ‹ Agents.
    public func backToList() {
        endT3Reading()
        page.showingDetail = false
    }

    /// ‹ Latest: the newest entry again.
    public func backToLatest() {
        page.opened = nil
        page.newAbove = false
    }

    // MARK: Keys (the page)

    /// The page's keys; `single` is one column.
    func handlePage(_ key: ShellKey, single: Bool) -> Bool {
        // On an email agent's conversation line: its own keys first (AgentConversation.swift).
        let rows = agentRows
        let current = selectedRow(in: rows)
        if let current, handleConversation(key, row: current) { return true }
        let entry = current.flatMap { latest(of: $0.key) }
        // A session agent's page: its own list takes ↑/↓, ↩, O and E while a row has the focus.
        if !page.history, let current, current.kind == .coding, let handled = handleSessionKey(key, row: current) { return handled }
        switch key {
        case .down, .char("j"), .up, .char("k"):
            guard !rows.isEmpty else { return true }
            let d = (key == .down || key == .char("j")) ? 1 : -1
            if page.history {
                if d < 0, let last = rows.last { selectAgent(last.key); page.showingDetail = !single }
                return true
            }
            let i = rows.firstIndex { $0.key == current?.key } ?? -1
            let n = i + d
            if n >= rows.count {
                if historyDays > 0 { selectHistory(); page.showingDetail = !single }
                return true
            }
            selectAgent(rows[max(0, n)].key)
            if single { page.showingDetail = false }
        case .enter, .right: page.showingDetail = true
        case .left: if single { backToList() } else { return false }
        case .escape:
            if page.opened != nil { backToLatest() }
            else if let from = page.cameFrom { page.cameFrom = nil; goBack?(from) }
            else if single { backToList() }
            else { return false }
        case .char("a"): if let current { ask(current) }
        // R: Follow up… (a follow-up is a reply; R means write back everywhere, 7 December 2026). Refresh is ⌘R.
        case .char("r"): if let entry, entry.hasAnswer { followUp(entry) }
        case .char("c"): if let entry { copy(entry) }
        case .char("o"): if let entry, entry.item?.key != nil { openItem(entry) } else if let s = selected { open(s) }
        case .char("h"): selectHistory()
        case .char("e"):
            // Archive the result open in Latest (an answer, or a coding agent's finished turn); else E falls through.
            if let entry, canArchive(entry), !isArchived(entry) { archive(requestID: entry.id) }
            else if let current, current.kind != .requests, let s = latestCodingActivity(of: current.key),
                    [.replied, .done].contains(s.state) { archive(turn: s) }
            else { return false }
        case .char("z"), .char("Z"):
            // A reply in its 5 seconds first: nothing has gone yet.
            if page.reply?.canUndo == true { undoReply(); return true }
            guard page.undo != nil else { return false }
            undoLast()
        case .char("n"): nextNew()
        default: return false
        }
        return true
    }

    /// N: the next new answer or question, across agents, each once.
    func nextNew() {
        let rows = agentRows.filter { $0.newAnswer || $0.state == .needsYou }
        guard !rows.isEmpty else { return }
        let i = rows.firstIndex { $0.key == page.selectedAgent && !page.history }
        let next = rows[((i ?? -1) + 1) % rows.count]
        selectAgent(next.key)
        if let id = exchanges(of: next.key).first(where: isUnviewed)?.id { showAnswer(requestID: id) }
    }
}

// MARK: - Earlier, History and fixes

extension AgentExchange {
    /// The stored reply's cap: a reply this long was cut.
    public static var replyCap: Int { DispatchLimits.replyCharacters }
}

/// Day titles and times for Earlier and History.
public enum AgentHistory {
    /// "Today", "Yesterday", "Tuesday", "28 November".
    public static func dayTitle(_ day: Date, now: Date, calendar: Calendar) -> String {
        if calendar.isDate(day, inSameDayAs: now) { return "Today" }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(day, inSameDayAs: y) { return "Yesterday" }
        let format: Date.FormatString = now.timeIntervalSince(day) < 6 * 86_400
            ? "\(weekday: .wide)" : "\(day: .defaultDigits) \(month: .wide)"
        return AgentDateLabel.string(day, format, calendar)
    }

    /// "14:05".
    public static func time(_ d: Date, calendar: Calendar) -> String {
        AgentDateLabel.string(d, "\(hour: AgentDateLabel.hour):\(minute: .twoDigits)", calendar)
    }
}

private enum AgentDateLabel {
    static let hour = Date.FormatStyle.Symbol.VerbatimHour.twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)
    static let dayMonth: Date.FormatString = "\(day: .defaultDigits) \(month: .abbreviated)"

    static func string(_ date: Date, _ format: Date.FormatString, _ calendar: Calendar) -> String {
        date.formatted(Date.VerbatimFormatStyle(format: format, locale: Locale(identifier: "en_GB"),
                                                timeZone: calendar.timeZone, calendar: calendar))
    }
}

extension AgentsModel {
    /// Whether a status row belongs to an agent's row.
    func belongs(_ s: AgentStatus, to key: String) -> Bool { (s.source.agentKey ?? AgentConnections.key(s.agent)) == key }

    /// An agent's finished turns in the last two days, newest first (helpers left out).
    func finished(of key: String, in items: [AgentStatus]? = nil) -> [AgentStatus] {
        let t = now()
        return (items ?? visible).filter { belongs($0, to: key) && $0.parentID == nil && [.replied, .done].contains($0.state) && AgentTier.of($0, now: t) == .recent
            && !isArchived($0) }
            .sorted { $0.ts > $1.ts }
    }

    /// Earlier / conversation history: the agent's other answers (including archived ones, so "All caught up." never
    /// replaces the history) and finished turns, newest first.
    func earlierLines(of row: AgentListRow) -> [EarlierLine] {
        var out = earlier(of: row.key).map { EarlierLine(exchange: $0, archived: isArchived($0)) }
        let start = historyStart(days: max(1, historyDays))
        let finished = finished(of: row.key)
        out += (row.kind == .requests ? finished : Array(finished.dropFirst())).filter { $0.ts >= start }.map(EarlierLine.init(status:))
        return out.sorted { $0.ts > $1.ts }
    }

    /// An Earlier line opens its entry in Latest's place (an answer), or its chat in its app (a coding turn).
    func openEarlier(_ l: EarlierLine) {
        switch l.target {
        case .exchange(let id):
            page.opened = id
            page.scrollTarget = id
        case .status(let id):
            if let s = visible.first(where: { $0.id == id }) { open(s) }
        }
    }

    /// The amber state's one fix: Try again resends the last request; Choose folder again… opens Settings → Agents.
    public func fix(_ row: AgentListRow) {
        switch row.state {
        case .cantReach:
            if let e = exchanges(of: row.key).first(where: isProblem) { dispatch?.act(e.id) }
        default:
            openSettings?()
        }
    }

    /// "5 finished today", "nothing finished today".
    public var historySummary: String {
        guard historyDays > 0 else { return "off" }
        let start = historyStart(days: 1)
        let n = page.historyEntries?.count(where: { $0.ts >= start }) ?? historyLines(days: 1).count
        return n == 0 ? "nothing finished today" : "\(n) finished today"
    }

    /// How many days History shows (Settings → Agents → History).
    var historyDays: Int { page.historyShow }

    var historyEmpty: String {
        historyDays == 1 ? "Nothing finished today." : "Nothing finished in the last \(AgentHistoryShow.words(historyDays))."
    }

    func historyStart(days: Int) -> Date {
        calendar.date(byAdding: .day, value: -(max(1, days) - 1), to: calendar.startOfDay(for: now())) ?? now()
    }

    /// What finished, as History stores it: answered requests (one line each), and each chat's finished turn (one line
    /// per chat per day). Questions, work in progress, helpers, set-up requests and runs that failed write nothing.
    public var finishedEntries: [AgentHistoryEntry] {
        var out: [AgentHistoryEntry] = []
        out += page.handledEntries
        for e in exchanges where e.hasAnswer || e.state == .finished {
            out.append(AgentHistoryEntry(agent: rowKey(dispatch: e.agent), stream: "request:" + e.id,
                                         day: AgentHistoryEntry.day(e.ts, calendar: calendar), ts: e.ts,
                                         line: e.line ?? "Answer", ref: e.id))
        }
        for s in visible where s.parentID == nil && [.replied, .done].contains(s.state) {
            out.append(AgentHistoryEntry(agent: s.source.agentKey ?? AgentConnections.key(s.agent), stream: s.id,
                                         day: AgentHistoryEntry.day(s.ts, calendar: calendar), ts: s.ts,
                                         line: s.summary ?? s.historyChatTitle, title: s.project, ref: s.id, projectRoot: s.projectRoot, chatTitle: s.historyChatTitle))
        }
        return out
    }

    /// Writes what finished and reads back what History shows. Off records nothing.
    public func recordHistory() {
        if let load = page.loadHistoryShow { page.historyShow = load() }
        if historyDays == 0, page.history { page.history = false; choosePageSelection() }
        guard historyDays > 0, let record = page.recordHistory else { return }
        page.historyEntries = record(finishedEntries, historyStart(days: historyDays))
    }

    /// History, newest first: what finished within `days` days (1 = today), from the store when there is one.
    func historyLines(days: Int) -> [(agent: String, line: EarlierLine)] {
        guard days > 0 else { return [] }
        let start = historyStart(days: days)
        if let stored = page.historyEntries {
            let names = Dictionary(agentRows.map { ($0.key, $0.name) }, uniquingKeysWith: { a, _ in a })
            lazy var byID = Dictionary(exchanges.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            return stored.filter { $0.ts >= start }.map { h in
                let name = names[h.agent] ?? KnownAgent(key: h.agent)?.title ?? h.agent
                if h.stream.hasPrefix("request:") {
                    // The live answer's title when it is still here; the stored line otherwise (never a generic one).
                    if let e = byID[h.ref] { return (name, EarlierLine(exchange: e, id: h.id)) }
                    let line = AgentUpdateLine.isGeneric(h.line, agent: name) ? "Answer" : h.line
                    return (name, EarlierLine(id: h.id, ts: h.ts, line: line, detail: "", target: .exchange(h.ref)))
                }
                let detail = h.turns > 1 ? "\(h.title) · \(h.turns) turns" : h.title
                var row = EarlierLine(id: h.id, ts: h.ts, line: AgentUpdateLine.unclipped(h.line), detail: detail, coding: true, target: .status(h.ref))
                row.project = h.title
                row.projectRoot = h.projectRoot
                row.chatTitle = h.chatTitle
                return (name, row)
            }
        }
        var out: [(String, EarlierLine)] = []
        for e in exchanges where (e.hasAnswer || e.state == .finished) && e.ts >= start {
            out.append((e.agentName, EarlierLine(exchange: e)))
        }
        for s in visible where s.parentID == nil && [.replied, .done].contains(s.state) && s.ts >= start {
            out.append((KnownAgent(key: s.source.agentKey ?? "")?.title ?? s.agent, EarlierLine(status: s)))
        }
        return out.sorted { $0.1.ts > $1.1.ts }
    }

    /// A History line opens its agent on that entry.
    func openHistory(_ agent: String, _ l: EarlierLine) {
        switch l.target {
        case .exchange(let id): showAnswer(requestID: id)
        case .status(let id):
            if let s = visible.first(where: { $0.id == id }) { selectAgent(s.source.agentKey ?? AgentConnections.key(s.agent)); open(s) }
        }
    }
}

// MARK: - Fixtures

extension AgentExchange {
    /// Invented exchanges with Hermes for the fixture shell, previews and screenshots.
    public static func fixtures(now: Date) -> [AgentExchange] {
        let t = { (m: Double) in now.addingTimeInterval(-m * 60) }
        let reply = """
            ## What to do

            Two dates matter in this one, nothing else:

            - **Renewal is due by 14 December.** Pay at the site office or online.
            - The price rises in January, from £38 to £42 a year ([details](https://fieldnotes.example.org/allotments)).

            ## Nothing else needs you

            The rest is the committee's news: a seed swap on Saturday and a reminder to label water butts.
            Reference: `PLOT-14B`.
            """
        return [
            AgentExchange(id: "fx-answer-1", agent: "hermes", agentName: "Hermes", asked: t(8), prompt: "What matters in this one?",
                          item: ExchangeItem(key: "<renewal@fieldnotes.example.org>", kind: "Email", title: "Allotment renewal",
                                             author: "Field Notes", date: "2026-12-01 09:12"),
                          state: .answered, answered: t(6), reply: reply, line: "Two dates to act on, nothing else"),
            AgentExchange(id: "fx-wait-1", agent: "hermes", agentName: "Hermes", asked: t(1), prompt: "Find a free evening next week for the book club",
                          state: .waiting),
            AgentExchange(id: "fx-answer-0", agent: "hermes", agentName: "Hermes", asked: t(190), prompt: "Summarise this morning's newsletters",
                          state: .answered, answered: t(185), reply: "Six items. **Two** worth reading today.", line: "Morning digest: 6 items"),
        ]
    }
}

/// Settings → Agents → History → Show.
public enum AgentHistoryShow {
    public static let key = "agents.history.show"
    public static let standard = 2
    public static let choices = [0, 1, 2, 7, 30]

    /// "Off", "Today", "2 days", "A week", "A month".
    public static func load(from store: CounterphaseStore) -> Int {
        guard let v = try? store.setting(key), let n = Int(v), choices.contains(n) else { return standard }
        return n
    }

    public static func save(_ days: Int, to store: CounterphaseStore) {
        try? store.setSetting(key, days == standard ? nil : String(days))
    }

    public static func title(_ days: Int) -> String {
        switch days {
        case 0: "Off"
        case 1: "Today"
        case 7: "A week"
        case 30: "A month"
        default: "\(days) days"
        }
    }

    static func words(_ days: Int) -> String {
        switch days {
        case 7: "week"
        case 30: "month"
        default: "\(days) days"
        }
    }
}
