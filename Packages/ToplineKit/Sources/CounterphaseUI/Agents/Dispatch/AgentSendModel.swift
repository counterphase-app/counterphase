// Asking an agent (docs/briefs/counterphase-agent-dispatch.md; Marc, 2 December 2026: send-only). A request, or an item
// plus a request, goes to a connected personal agent (Hermes over its Runs API) or is handed to a coding agent: the file
// in Hand-overs, then the agent's own link with a pointer prompt (HandoverDelivery.swift). Since 6 December 2026 it is
// written inline, in the slot of the item it is about (HandoverSession.swift, HandoverSlotViews.swift,
// docs/proposals/2026-12-06-hand-to-agent-inline.md); the pop-up window is gone. A request without an item is written
// in the bar on the Agents page. After sending, the slot says exactly what happened; Agents keeps the trail.
// No chat, no approvals: people set their agents' permissions in the agents themselves.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
import CounterphaseModels

/// A destination in the window: a connected personal agent, or one of the coding hand-over targets.
public enum SendTarget: Hashable, Sendable, Identifiable {
    case agent(String)
    case coding(HandoverTarget)
    /// An agent that sends updates by email from a confirmed address (Muse, say): written to by email
    /// (AgentEmailSend.swift), by its pairing's agent id. The Agents page's bar, the Brief's quick reply, and Hand to
    /// agent (9 December 2026), where the item goes in the email body and a mail's files as real attachments.
    case email(String)

    public var id: String {
        switch self {
        case .agent(let id): "agent:\(id)"
        case .coding(let t): "coding:\(t.rawValue)"
        case .email(let id): "email:\(id)"
        }
    }

    public init?(id: String) {
        if id.hasPrefix("agent:") { self = .agent(String(id.dropFirst(6))); return }
        if id.hasPrefix("email:") { self = .email(String(id.dropFirst(6))); return }
        if id.hasPrefix("coding:"), let t = HandoverTarget(rawValue: String(id.dropFirst(7))) { self = .coding(t); return }
        return nil
    }
}

/// The line under the field after Send.
public struct SendOutcome: Sendable, Hashable {
    /// `fallback`: something was copied for the reader to paste; never shown as done.
    public enum Kind: Sendable, Hashable { case sent, waiting, failed, done, fallback }
    public var kind: Kind
    public var message: String
    /// The log row a Retry acts on.
    public var retryID: String?
    public var retryLabel: String?
    public var openLabel: String?
    /// A coding hand-over's receipt: its lines, Show file, Open again, Reconnect folder….
    public var receipt: HandoverReceipt?
    /// The request "View" opens in Agents → Sent to agents.
    public var viewID: String?

    public init(kind: Kind, message: String, retryID: String? = nil, retryLabel: String? = nil, openLabel: String? = nil,
                receipt: HandoverReceipt? = nil, viewID: String? = nil) {
        self.kind = kind; self.message = message; self.retryID = retryID; self.retryLabel = retryLabel; self.openLabel = openLabel
        self.receipt = receipt; self.viewID = viewID
    }

    /// Done only when the agent opened with the prompt, the file went to a watched folder, or a copy was what was asked.
    static func coding(_ r: HandoverReceipt, target: HandoverTarget) -> SendOutcome {
        let kind: Kind = r.status == .failed ? .failed : r.done || target == .clipboard ? .done : .fallback
        return SendOutcome(kind: kind, message: r.summary, receipt: r)
    }
}

/// Settings → Agents → Send to agents: the add/edit form. The key field is never filled from the Keychain.
public struct ConnectionForm: Sendable, Hashable {
    public var editing: String?
    public var name = "Hermes"
    public var url = ""
    public var token = ""
    public var problem: String?
    public init() {}
}

@MainActor @Observable
public final class AgentSendModel {
    public private(set) var connections: [DispatchConnection] = []
    /// The agent used last, for any kind of item (the fallback when a kind has none of its own yet).
    public private(set) var lastTarget: SendTarget
    /// The agent used last for each kind of item ("mail", "feed", …): the composer opens on it.
    private(set) var kindTargets: [String: String]
    /// The one open composer, in the slot of the item it is about.
    public private(set) var session: HandoverSession?
    /// Slots whose Send is being written now, with the agent's name: the strip says "Sending to Hermes…".
    public private(set) var pending: [String: String] = [:]
    /// What a coding hand-over did, by slot, for this session of the app.
    public private(set) var receipts: [String: HandoverSlotReceipt] = [:]
    /// Slots whose answer is open in place.
    public private(set) var answersOpen: Set<String> = []
    /// The request sent from a slot without an item (the Brief's line), so its strip can follow it.
    public private(set) var promptSends: [String: String] = [:]
    /// Why a Retry or Send again did not go, by request, for its strip.
    public private(set) var actionProblems: [String: String] = [:]
    /// Unsent requests, by slot, kept until the app quits or the request is sent.
    @ObservationIgnored var drafts: [String: String] = [:]
    /// Where files for local coding agents are staged (~/.counterphase/attachments); tests use a temporary folder.
    @ObservationIgnored public var staging: AgentAttachmentStaging = .live
    /// Addresses a hand-over has gone to (a personal agent's full address): the first one to a new address shows the
    /// exact packet before Send.
    @ObservationIgnored var disclosedOrigins: Set<String>
    /// The last requests sent for each kind of item, newest first; offered among the suggestions.
    @ObservationIgnored var recentPrompts: [String: [String]]
    var loadingDestinations = false
    var repoFolders: [AgentDestination] = []
    var destinations: [AgentDestination] = []
    var rememberedWhere: [String: String]
    var customFolder: [String: String]
    /// Newest requests for the outbox and cues.
    public private(set) var log: [DispatchSend] = []
    /// Hand-overs to email agents, by slot: the outbox row to follow, and what Undo puts back in the composer.
    public private(set) var emailSlots: [String: HandoverSlotEmailSend] = [:]
    static let conversationPageSize = 50
    private var conversationLimits: [String: Int] = [:]
    private var conversations: [String: [DispatchSend]] = [:]

    var conversationSends: [DispatchSend] {
        conversations.flatMap { agent, rows in rows.prefix(conversationLimit(agent)) }
    }

    func hasMoreConversation(_ agent: String) -> Bool {
        (conversations[agent]?.count ?? 0) > conversationLimit(agent)
    }

    private func conversationLimit(_ agent: String) -> Int {
        conversationLimits[agent] ?? Self.conversationPageSize
    }
    // Settings
    public var form = ConnectionForm()
    public private(set) var testing: Set<String> = []
    /// Connect's or Check's words when something is wrong, by connection; none when it is ready.
    public private(set) var testProblems: [String: String] = [:]
    /// The connection the last Connect saved, for its "Ready to send requests" line.
    public private(set) var lastConnected: String?
    /// Called after a connection is added, changed or removed (the shell shows or hides its Agents tab).
    @ObservationIgnored public var connectionsChanged: (@MainActor () -> Void)?
    /// Each reply's short line, by request id: what the on-Mac model wrote, cached here (AgentPushBrief.swift).
    public private(set) var replyLines: [String: String] = [:]
    /// Replies whose line is being written now: their rows show the dots.
    public private(set) var writingLines: Set<String> = []
    /// The one line-writer for agent updates (the runtime sets it); nil leaves the plain fallback.
    @ObservationIgnored public var writeLine: (@Sendable (AgentPushInput) async -> AgentPushJudgement?)?
    @ObservationIgnored private var linesLoaded = false
    /// How often each reply's line has been asked for this session (a failed write is asked again, up to three times).
    @ObservationIgnored var lineAttempts: [String: Int] = [:]
    /// Finished requests the owner has seen (Agents → Sent to agents, or View): no dot on Agents for them. Persisted.
    public internal(set) var viewed: Set<String> = []
    @ObservationIgnored var viewedLoaded = false
    /// The latest request about each item, by item key (from the log): the chips on mail, feed items and Brief cards.
    public private(set) var itemRequests: [String: DispatchSend] = [:]
    /// Shows Agents with the request's answer open (the runtime sets it: `ShellModel.showAnswer(requestID:)`).
    @ObservationIgnored public var showRequest: (@MainActor (String) -> Void)?
    /// The sidebar's dots beside Agents ("Hermes is working on 1 request"), or nil when nothing runs (the runtime sets it).
    @ObservationIgnored public var activityChanged: (@MainActor (String?) -> Void)? {
        didSet { activityChanged?(activityLine) }
    }
    /// Status checks while a run is waiting for an answer (`watch()`); off until the runtime turns it on.
    @ObservationIgnored public var watches = false
    @ObservationIgnored var watcher: Task<Void, Never>?
    @ObservationIgnored public var sleep: @Sendable (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) }

    @ObservationIgnored let store: CounterphaseStore
    @ObservationIgnored let engine: DispatchEngine
    @ObservationIgnored let secrets: any SecretWriting
    @ObservationIgnored let make: DispatchEngine.ConnectorFactory
    @ObservationIgnored let now: @Sendable () -> Date
    /// The shell's hand-over coordinator: item bodies, coding hand-over files, the "Handed over" record.
    @ObservationIgnored public weak var knowledge: KnowledgeCenter?
    /// Reorders the suggested requests for an item (the runtime sets it; a model that answers with catalogue ids only).
    @ObservationIgnored public var rankSuggestions: (@Sendable (HandoverSuggestionQuery) async -> [String]?)?
    /// Fills the mail's reply composer with an answer (the runtime sets it); it never sends.
    @ObservationIgnored public var useAsReply: (@MainActor (_ itemKey: String, _ text: String) -> Bool)?
    /// Opens Settings → Agents.
    @ObservationIgnored public var openSettings: (@MainActor () -> Void)?
    /// Sources changed: a connection added, edited or removed (the runtime sets it).
    @ObservationIgnored public var sourcesChanged: (@MainActor (SourceChange) -> Void)?
    /// Records a content-free security audit row (a held-back hand-over). Falls back to the hand-over coordinator's.
    @ObservationIgnored public var recordSecurityAudit: (@Sendable (SecurityAuditEntry) -> Void)?
    /// The paired email agents that can be written to (the runtime reads them from the email pairing book).
    @ObservationIgnored public var emailAgents: @MainActor () -> [AgentEmailRecipient] = { [] }
    /// Messages to email agents: the same undo pause and outbox as the Agents page's composer (the runtime sets it).
    @ObservationIgnored public var emailOutbox: @MainActor () -> AgentEmailOutbox? = { nil }

    func audit(_ entry: SecurityAuditEntry?) {
        guard let entry else { return }
        (recordSecurityAudit ?? knowledge?.recordSecurityAudit)?(entry)
    }

    public init(store: CounterphaseStore, engine: DispatchEngine, secrets: any SecretWriting, make: @escaping DispatchEngine.ConnectorFactory,
                now: @escaping @Sendable () -> Date = { Date() }) {
        self.store = store; self.engine = engine; self.secrets = secrets; self.make = make; self.now = now
        rememberedWhere = (try? store.setting("agents.dispatch.where", as: [String: String].self)) ?? [:]
        customFolder = (try? store.setting("agents.dispatch.folders", as: [String: String].self)) ?? [:]
        let conns = DispatchConnections.load(from: store)
        let last = ((try? store.setting(DispatchConnections.lastTargetKey)) ?? nil).flatMap(SendTarget.init(id:))
        connections = conns
        lastTarget = last.flatMap { t in Self.valid(t, conns) ? t : nil } ?? conns.first.map { .agent($0.id) } ?? .coding(.claudeCode)
        kindTargets = ((try? store.setting(Self.kindTargetsKey, as: [String: String].self)) ?? nil) ?? [:]
        disclosedOrigins = Set(((try? store.setting(Self.disclosedKey, as: [String].self)) ?? nil) ?? [])
        recentPrompts = ((try? store.setting(Self.recentPromptsKey, as: [String: [String]].self)) ?? nil) ?? [:]
        log = (try? store.dispatchSends(limit: 20)) ?? []
        reloadConversations()
    }

    static func valid(_ t: SendTarget, _ conns: [DispatchConnection]) -> Bool {
        if case .agent(let id) = t { return conns.contains { $0.id == id } }
        return true
    }

    // MARK: Agents

    /// Personal agents first (Runs API, then email), then the coding agents on this Mac (none that is not installed),
    /// then the agent folder and the clipboard (HandoverAvailability.sheetTargets, from the shell's cached detection).
    public var targets: [SendTarget] {
        connections.map { .agent($0.id) } + emailTargets.map { .email($0.agent) } + codingTargets.map { .coding($0) }
    }

    /// Paired email agents with a confirmed address, by name. One that is also connected over a Runs API (the same
    /// name or id) is offered once, through the API.
    public var emailTargets: [AgentEmailRecipient] {
        let connected = Set(connections.flatMap { [$0.id.lowercased(), AgentConnections.key($0.name)] })
        var seen = Set<String>()
        return emailAgents()
            .filter { !connected.contains($0.agent.lowercased()) && !connected.contains(AgentConnections.key($0.name)) }
            .filter { seen.insert($0.agent).inserted }
            .sorted { ($0.name.lowercased(), $0.agent) < ($1.name.lowercased(), $1.agent) }
    }

    /// The email agent behind `.email(id)`, while it is still paired.
    public func emailRecipient(_ id: String) -> AgentEmailRecipient? { emailAgents().first { $0.agent == id } }

    /// The coding hand-over targets offered. Without the shell's coordinator (previews), every one.
    public var codingTargets: [HandoverTarget] {
        guard let knowledge else { return HandoverTarget.allCases }
        return HandoverAvailability.sheetTargets(installed: knowledge.availability.installed, paste: knowledge.availability.pasteAgent)
    }

    /// Whether a coding target's app is on this Mac, from the shell's cached detection. Without it, every target counts.
    public func installed(_ t: HandoverTarget) -> Bool {
        guard !HandoverLinks.plan(t).isEmpty, let knowledge else { return true }
        return knowledge.availability.installed.contains(t)
    }

    public func connection(_ id: String) -> DispatchConnection? { connections.first { $0.id == id } }

    /// Per-agent hand-over mode (propose-only by default).
    public func mode(for target: SendTarget) -> HandoverMode {
        switch target {
        case .agent(let id): connection(id)?.mode ?? .default
        case .coding(let t): knowledge?.services.settings.mode(for: t) ?? .default
        case .email: .default
        }
    }

    /// Saves the per-agent hand-over mode.
    public func setMode(_ mode: HandoverMode, for target: SendTarget) {
        switch target {
        case .agent(let id):
            var list = connections
            guard let i = list.firstIndex(where: { $0.id == id }), list[i].mode != mode else { return }
            list[i].mode = mode
            try? DispatchConnections.save(list, to: store)
            connections = list
        case .coding(let t):
            guard let knowledge else { return }
            var s = knowledge.services.settings
            guard s.mode(for: t) != mode else { return }
            s.setMode(mode, for: t)
            knowledge.services.settings = s
        case .email:
            break
        }
    }

    /// True when attaching items to agent requests is turned on. Without a `KnowledgeCenter` (isolated unit tests),
    /// item attachment stays available so dispatch tests run directly.
    public var allowsItemHandover: Bool { knowledge?.showsHandOver ?? true }

    public func label(_ t: SendTarget) -> String {
        switch t {
        case .agent(let id): connection(id)?.name ?? id
        case .coding(let c): c.label
        case .email(let id): emailRecipient(id)?.name ?? id
        }
    }

    public func help(_ t: SendTarget) -> String {
        switch t {
        case .agent(let id): connection(id).map { "Sends to \($0.name) at \($0.originLabel) (\($0.kind.label) API)" } ?? id
        case .coding(let c): c.help
        case .email(let id):
            emailRecipient(id).map { "Emails \($0.name) at \($0.address) from your account; it answers by email when it checks its mail" }
                ?? "Emails the agent from your account; it answers by email in the same thread"
        }
    }

    static let kindTargetsKey = "dispatch.lastTarget.kinds"
    static let disclosedKey = "agents.dispatch.disclosedOrigins"
    static let recentPromptsKey = "agents.dispatch.recentPrompts"
    static let recentPromptsCap = 8

    /// The agent a composer opens on: the one used last for this kind of item, else the one used last at all, else the
    /// first on this Mac. One that is gone (a removed connection, an uninstalled app) is passed over.
    public func preferredTarget(kind: KnowledgeSubject.Kind?) -> SendTarget {
        let offered = targets
        func usable(_ t: SendTarget?) -> SendTarget? { t.flatMap { offered.contains($0) ? $0 : nil } }
        if let kind, let t = usable(kindTargets[kind.rawValue].flatMap(SendTarget.init(id:))) { return t }
        if let t = usable(lastTarget) { return t }
        if case .coding(let t) = lastTarget, let knowledge {
            return .coding(HandoverAvailability.defaultTarget(remembered: t, installed: knowledge.availability.installed,
                                                              paste: knowledge.availability.pasteAgent))
        }
        return offered.first ?? .coding(.clipboard)
    }

    /// The reader chose an agent: remembered for this kind of item and as the last one used.
    func remember(_ target: SendTarget, kind: KnowledgeSubject.Kind?) {
        if target != lastTarget {
            lastTarget = target
            try? store.setSetting(DispatchConnections.lastTargetKey, target.id)
        }
        if let kind, kindTargets[kind.rawValue] != target.id {
            kindTargets[kind.rawValue] = target.id
            try? store.setSetting(Self.kindTargetsKey, json: kindTargets)
        }
    }

    /// The address a request to `target` goes to, as the first-use check keeps it: a personal agent's full address.
    /// Coding hand-overs stay on this Mac and have none.
    func origin(_ target: SendTarget) -> String? {
        guard case .agent(let id) = target, let c = connection(id) else { return nil }
        return c.endpoint
    }

    /// Nothing has gone to this address yet (or it changed since): the composer shows the packet before Send.
    public func isFirstUse(_ target: SendTarget) -> Bool {
        origin(target).map { !disclosedOrigins.contains($0) } ?? false
    }

    private func markDisclosed(_ target: SendTarget) {
        guard let o = origin(target), disclosedOrigins.insert(o).inserted else { return }
        try? store.setSetting(Self.disclosedKey, json: disclosedOrigins.sorted())
    }

    /// The last requests sent for this kind of item, newest first.
    public func recent(kind: KnowledgeSubject.Kind?) -> [String] { recentPrompts[kind?.rawValue ?? "prompt"] ?? [] }

    private func noteRecent(_ prompt: String, kind: KnowledgeSubject.Kind?) {
        let key = kind?.rawValue ?? "prompt"
        // One line, short enough to be a chip's request; a long one-off is not a habit.
        let p = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !p.isEmpty, p.count <= 240, !p.contains("\n") else { return }
        var list = recentPrompts[key] ?? []
        list.removeAll { $0.caseInsensitiveCompare(p) == .orderedSame }
        list.insert(p, at: 0)
        recentPrompts[key] = Array(list.prefix(Self.recentPromptsCap))
        try? store.setSetting(Self.recentPromptsKey, json: recentPrompts)
    }

    // MARK: Composer

    /// The slot's key when a composer is open.
    public var composing: String? { session?.slot }

    /// What the slot of `key` shows now.
    public func slotState(_ key: String) -> HandoverSlotState {
        let cue: AgentRequestCue? = HandoverSlotKey.isPrompt(key)
            ? promptSends[key].flatMap { id in log.first { $0.id == id } }.map { self.cue($0) }
            : self.cue(forItem: key)
        return .resolve(composing: session?.slot == key, sending: pending[key], receipt: receipts[key], cue: cue, email: emailSend(slot: key))
    }

    /// Opens the composer in the item's slot (⇧A, the pill, the hover glyph), or in a prompt slot without an item. An
    /// unsent draft comes back; a composer open elsewhere closes and keeps its own. Opening sends nothing; the item's
    /// text is read from this Mac's store.
    @discardableResult
    public func compose(_ item: HandoverItem?, slot: String? = nil, target: SendTarget? = nil, placeholder: String? = nil) -> HandoverSession {
        let attached = allowsItemHandover ? item : nil
        let key = slot ?? attached?.subject.key ?? HandoverSlotKey.brief
        if let open = session, open.slot == key {
            if let target, Self.valid(target, connections) { open.target = target }
            if let placeholder { open.placeholderOverride = placeholder }
            open.focus()
            return open
        }
        closeComposer()
        reloadConnections()
        knowledge?.refreshAvailability()
        let chosen = target.flatMap { Self.valid($0, connections) ? $0 : nil } ?? preferredTarget(kind: attached?.subject.kind)
        let s = HandoverSession(slot: key, item: attached, target: chosen, prompt: drafts[key] ?? "", model: self)
        s.placeholderOverride = placeholder
        s.suggestions = HandoverSuggestions.pick(item: attached, target: chosen, recent: recent(kind: attached?.subject.kind))
        session = s
        answersOpen.remove(key)
        if let attached, let knowledge {
            Task { [weak self, weak s] in
                let filled = await knowledge.filled(attached)
                guard let s, self?.session === s else { return }
                // The selection and anything typed meanwhile stay; only what the store knows is added.
                if s.item?.subject.key == filled.subject.key { s.item = filled }
                self?.reorderSuggestions(s)
            }
        } else {
            reorderSuggestions(s)
        }
        return s
    }

    /// Esc: the composer closes and the request typed so far is kept for this item.
    public func closeComposer() {
        guard let s = session else { return }
        let text = s.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        drafts[s.slot] = text.isEmpty ? nil : s.prompt
        session = nil
    }

    /// Asks the runtime's model to reorder the chips by catalogue id, once, before the reader has looked at them for
    /// long; an answer with an unknown id, or one that comes late, is ignored (HandoverSuggestions.reordered).
    private func reorderSuggestions(_ s: HandoverSession) {
        guard let rankSuggestions, let item = s.item, s.suggestions.count > 1 else { return }
        let query = HandoverSuggestionQuery(kind: item.subject.kind, ids: s.suggestions.map(\.id), facts: HandoverFacts.of(item))
        let opened = now()
        Task { [weak self, weak s] in
            let ids = await rankSuggestions(query)
            guard let self, let s, self.session === s, let ids, self.now().timeIntervalSince(opened) < HandoverSuggestions.reorderWindow else { return }
            s.suggestions = HandoverSuggestions.reordered(s.suggestions, by: ids)
        }
    }

    /// Read on the strip, and Hide on the answer.
    public func setAnswerOpen(_ open: Bool, slot: String) {
        if open { answersOpen.insert(slot) } else { answersOpen.remove(slot) }
    }

    /// ⇧A on an item, one step at a time: no request, the composer; an answer not read yet, the answer; an answer
    /// open or read, the composer for a follow-up to the same agent.
    public enum SlotStep: Hashable, Sendable { case compose, read(String), followUp(agent: String, title: String) }

    public func nextStep(_ key: String) -> SlotStep {
        guard case .request(let cue) = slotState(key), cue.phase == .answered, let send = itemRequests[key] else { return .compose }
        if !answersOpen.contains(key), !isViewed(cue.sendID) { return .read(cue.sendID) }
        return .followUp(agent: send.agent, title: cue.line ?? cue.title)
    }

    /// Takes the item's hand-over one step on (⇧A, the pill). Returns what it did.
    @discardableResult
    public func advance(_ item: HandoverItem) -> SlotStep {
        let key = item.subject.key
        let step = nextStep(key)
        switch step {
        case .compose: compose(item)
        case .read: setAnswerOpen(true, slot: key)
        case .followUp(let agent, let title):
            compose(item, target: .agent(agent), placeholder: "Follow up on " + AgentRequestText.quoted(title, max: 44))
        }
        return step
    }

    /// The pill's hover: what ⇧A does next for this item.
    public func stepHelp(_ key: String) -> String {
        switch nextStep(key) {
        case .compose: "Pass this item to an agent with a request. You see exactly what goes (⇧A)"
        case .read: "Read the agent's answer here (⇧A)"
        case .followUp(let agent, _): "Ask \(connection(agent)?.name ?? agent) a follow-up about this (⇧A)"
        }
    }

    // MARK: Send

    /// ⌘↩ in the composer: the composer folds into the strip and the exact previewed payload goes. If nothing could be
    /// saved or handed over, the composer comes back with the request and the reason.
    public func send() {
        guard let s = session, s.canSend else { return }
        // A flagged item does not go in one click or to the agent folder: the first Send is held, logged, and opens What
        // goes; the second ("Send anyway") is the reader's explicit confirm.
        if s.item != nil, !s.awaitingConfirm, s.needsConfirm() {
            if let d = s.safety { audit(HandoverGate.auditEntry(d, target: s.target, now: now())) }
            s.awaitingConfirm = true
            s.drawerOpen = true
            return
        }
        let payload = s.payload
        let text = payload.prompt
        let slot = s.slot, item = s.item, includes = s.includes, target = s.target, destination = s.destination
        let placeholder = s.placeholderOverride
        // An email agent gets the mail's files as real attachments; a coding agent gets staged copies.
        let mailed = s.attachmentsGo && !s.stagesAttachments ? s.attachments : []
        let undo = HandoverSlotEmailSend(id: "", prompt: s.prompt, includes: includes, includeAttachments: s.includeAttachments)
        if s.stagesAttachments {
            // The files first, where the packet says they are; nothing is handed over without them.
            do {
                try staging.stage(s.attachments, batch: s.attachmentBatch, now: now())
            } catch {
                staging.discard(batch: s.attachmentBatch)
                s.problem = (error as? AgentAttachmentProblem)?.message ?? "Could not save the attachments for \(label(target))."
                return
            }
        }
        pending[slot] = label(target)
        drafts[slot] = s.prompt
        session = nil
        let batch = s.stagesAttachments ? s.attachmentBatch : nil
        Task { [weak self] in
            guard let self else { return }
            let outcome = await deliver(item: item, includes: includes, prompt: text, target: target, destination: destination,
                                        slot: slot, payload: payload, confirmed: true, attachments: mailed)
            if case .email = target, var sent = emailSlots[slot], outcome.kind != .failed {
                sent.prompt = undo.prompt; sent.includes = undo.includes; sent.includeAttachments = undo.includeAttachments
                emailSlots[slot] = sent
            }
            pending[slot] = nil
            // Nothing was saved or handed over (the request could not be written): back to the composer with the reason.
            if outcome.kind == .failed, outcome.retryID == nil, outcome.receipt?.failure == nil {
                // The staged copies went nowhere: removed now (a folder to fix or a retry keeps them, as its prompt names them).
                if let batch { staging.discard(batch: batch) }
                if session == nil {
                    let again = compose(item, slot: slot, target: target, placeholder: placeholder)
                    again.includes = includes
                    again.problem = outcome.message
                }
                return
            }
            if outcome.kind != .failed || outcome.retryID != nil {
                drafts[slot] = nil
                noteRecent(text, kind: item?.subject.kind)
            }
        }
    }

    /// The one delivery path (the composer and the Agents page's bar). A personal agent: the request saved in the
    /// outbox with the exact previewed packet, then sent. A coding agent: the hand-over file and the agent's link.
    /// `slot` is where the receipt shows. When Hand to agent is off, item attachments are stripped so messaging agents
    /// with the user's own text still works without item context. `confirmed`: the reader saw the packet and chose to
    /// send it (the composer's own check ran); otherwise a flagged item is refused here for one-click and folder targets.
    public func deliver(item rawItem: HandoverItem?, includes: HandoverIncludes = HandoverIncludes(), prompt text: String, target: SendTarget,
                        destination: AgentDestination? = nil, slot: String? = nil, payload: HandoverPayload? = nil,
                        confirmed: Bool = false, attachments: [AgentAttachment] = []) async -> SendOutcome {
        let item = allowsItemHandover ? rawItem : nil
        if let item, !confirmed, HandoverGate.isGated(target) {
            let d = HandoverSafetyDecision(assessment: await HandoverGate.assessAsync(item))
            if !HandoverGate.allows(d, target: target) {
                audit(HandoverGate.auditEntry(d, target: target, now: now()))
                return SendOutcome(kind: .failed, message: HandoverGate.refusedLine)
            }
        }
        let effectiveMode = payload?.mode ?? mode(for: target)
        switch target {
        case .agent(let id):
            guard let c = connection(id) else { return SendOutcome(kind: .failed, message: "That agent is not connected.") }
            var packet: String?
            var fenceEnd: String?
            if let item {
                let built = payload ?? HandoverPayload.build(item: item, includes: includes, prompt: text, targetLabel: c.name,
                                                             mode: effectiveMode, now: now(), limits: .of(target))
                guard built.fit?.fits ?? true else {
                    return SendOutcome(kind: .failed, message: "The request and the item's details alone are over \(HandoverLimits.of(target).capLabel). Shorten the request.")
                }
                packet = built.packet
                fenceEnd = built.fence.end
            }
            do {
                let saved = try await engine.enqueue(agent: id, prompt: text, packet: packet, item: item?.subject.key,
                                                     mode: effectiveMode, fenceEnd: fenceEnd)
                if let slot, HandoverSlotKey.isPrompt(slot) { promptSends[slot] = saved.id }
                markDisclosed(target)
                reloadLog()
                let row = await engine.send(saved.id) ?? saved
                if let item, let knowledge {
                    // The trail points at the send row; its live state (sent, done, failed) is read with it.
                    knowledge.services.recordHandover(item.subject, agent: "dispatch:\(id)", file: nil, status: row.status.rawValue,
                                                      via: nil, ref: row.id)
                    knowledge.refreshRecent()
                }
                reloadLog()
                return Self.outcome(row, name: c.name, connection: connection(id), request: true)
            } catch let e as DispatchError {
                return SendOutcome(kind: .failed, message: e.message)
            } catch {
                return SendOutcome(kind: .failed, message: "Could not save the request.")
            }
        case .coding(let t):
            let center = knowledge ?? KnowledgeCenter()
            let built: HandoverPayload? = if let item {
                payload ?? HandoverPayload.build(item: item, includes: includes, prompt: text, targetLabel: t.label,
                                                 mode: effectiveMode, now: now(), limits: .of(t))
            } else {
                nil
            }
            // Awaited: the first hand-over may open the folder setup sheet.
            let receipt = await center.deliver(item, includes: includes, prompt: text, target: t, destination: destination,
                                               mode: effectiveMode, payload: built)
            if let slot {
                receipts[slot] = HandoverSlotReceipt(target: t, receipt: receipt, at: now(), prompt: text, payload: built,
                                                     includes: includes)
            }
            return SendOutcome.coding(receipt, target: t)
        case .email(let id):
            return deliverEmail(item: item, includes: includes, prompt: text, agent: id, mode: effectiveMode, slot: slot,
                                payload: payload, attachments: attachments)
        }
    }

    /// Hand to an email agent: the request and the item (the exact previewed packet, fenced as untrusted) as the email's
    /// body, a mail's files as real attachments, through the same undo pause and outbox as the Agents page's composer.
    /// The trail records it once it went, never during the pause (an Undo leaves no trace).
    private func deliverEmail(item: HandoverItem?, includes: HandoverIncludes, prompt text: String, agent id: String, mode: HandoverMode,
                              slot: String?, payload: HandoverPayload?, attachments: [AgentAttachment]) -> SendOutcome {
        guard let r = emailRecipient(id) else { return SendOutcome(kind: .failed, message: "This agent has no address to write to.") }
        guard let outbox = emailOutbox() else { return SendOutcome(kind: .failed, message: "Mail isn't ready yet. Try again in a moment.") }
        var body = text
        if let item {
            let built = payload ?? HandoverPayload.build(item: item, includes: includes, prompt: text, targetLabel: r.name, mode: mode,
                                                         now: now(), limits: .of(SendTarget.email(id)))
            guard built.fit?.fits ?? true else {
                return SendOutcome(kind: .failed, message: "The request and the item's details alone are over \(HandoverLimits.inline.capLabel). Shorten the request.")
            }
            body = built.packet ?? text
        }
        switch outbox.send(body, to: r, attachments: attachments) {
        case .success(let row):
            if let slot { emailSlots[slot] = HandoverSlotEmailSend(id: row.id, prompt: text, includes: includes, includeAttachments: !attachments.isEmpty) }
            if let item, let knowledge {
                let subject = item.subject
                outbox.onSettled(row.id) { [weak knowledge] done in
                    guard let knowledge else { return }
                    let status: HandoverStatus = switch done.state {
                    case .sent: .sent
                    case .uncertain: .check
                    default: .failed
                    }
                    knowledge.services.recordHandover(subject, agent: HandoverSlotEmailSend.trailPrefix + r.name, file: nil,
                                                      status: status.rawValue, via: "email", ref: nil)
                    knowledge.services.log("handover:email", ok: status != .failed)
                    knowledge.refreshRecent()
                }
            }
            let wait = row.until.map { max(1, Int($0.timeIntervalSince(row.at).rounded())) }
            return SendOutcome(kind: .sent, message: wait.map { "Emailing \(r.name) in \($0) s · Undo" } ?? "Emailing \(r.name)…")
        case .failure(let p):
            return SendOutcome(kind: .failed, message: p.message)
        }
    }

    /// The email a slot's hand-over is following, as the outbox has it now; nil once undone or gone from the trail.
    public func emailSend(slot: String) -> AgentEmailSend? {
        guard let id = emailSlots[slot]?.id, !id.isEmpty else { return nil }
        return emailOutbox()?.sends.first { $0.id == id }
    }

    /// The strip's Undo during the pause: nothing was sent, and the composer comes back with the request as it was.
    public func undoEmail(slot: String, item: HandoverItem?) {
        guard let kept = emailSlots[slot], let send = emailSend(slot: slot), let outbox = emailOutbox(),
              outbox.undoWithFiles(kept.id) != nil else { return }
        emailSlots[slot] = nil
        let again = compose(item, slot: slot, target: .email(send.agent))
        again.prompt = kept.prompt
        again.includes = kept.includes
        again.includeAttachments = kept.includeAttachments
    }

    /// The strip's Retry after a failed email: the same message again, after the pause.
    public func retryEmail(slot: String) {
        guard var kept = emailSlots[slot], let outbox = emailOutbox() else { return }
        switch outbox.retry(kept.id) {
        case .success(let row):
            kept.id = row.id
            emailSlots[slot] = kept
            actionProblems[row.id] = nil
        case .failure(let p):
            actionProblems[kept.id] = p.message
        }
    }

    /// Sends a request directly to `target` from the bar on an agent's page, with the item a follow-up is about (only
    /// while Hand to agent is on; otherwise sends the user's own text without item context).
    public func quickSend(target: SendTarget, prompt raw: String, item: HandoverItem? = nil,
                          attachments: [AgentAttachment] = []) async -> SendOutcome {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !attachments.isEmpty else { return SendOutcome(kind: .failed, message: "Write a message first.") }
        let batch = UUID()
        if !attachments.isEmpty {
            // Files go to an agent on this Mac as staged copies it can read; a remote agent cannot read them.
            guard case .coding(let t) = target, t.readsLocalFiles else {
                return SendOutcome(kind: .failed, message: AgentAttachmentSupport.unsupportedLine)
            }
            do {
                let paths = try staging.stage(attachments, batch: batch, now: now())
                text = AgentAttachmentStaging.prompt(text, with: AgentAttachmentStaging.promptNote(paths, list: attachments, fromItem: false))
            } catch let p as AgentAttachmentProblem {
                staging.discard(batch: batch)
                return SendOutcome(kind: .failed, message: p.message)
            } catch {
                staging.discard(batch: batch)
                return SendOutcome(kind: .failed, message: "Could not save the files for \(t.label).")
            }
        }
        var full = allowsItemHandover ? item : nil
        if let attached = full, let knowledge { full = await knowledge.filled(attached) }
        let outcome = await deliver(item: full, prompt: text, target: target)
        if outcome.kind != .failed { remember(target, kind: nil) }
        // Failed or cancelled with nothing to retry: the staged copies went nowhere and go now.
        if !attachments.isEmpty, Task.isCancelled || (outcome.kind == .failed && outcome.retryID == nil && outcome.receipt?.failure == nil) {
            staging.discard(batch: batch)
        }
        return outcome
    }

    /// The strip's Open again.
    public func openAgain(slot: String) {
        guard let r = receipts[slot]?.receipt else { return }
        (knowledge ?? KnowledgeCenter()).openAgain(r)
    }

    public func revealFile(slot: String) {
        guard let file = receipts[slot]?.receipt.file else { return }
        (knowledge?.platform ?? .live).reveal(file)
    }

    /// The strip's Reconnect folder… / Choose folder…: the folder again, then the same hand-over.
    public func fixFolder(slot: String, item: HandoverItem?) async {
        guard let r = receipts[slot], let problem = r.receipt.failure, let knowledge, await knowledge.fixFolder(problem) else { return }
        receipts[slot] = nil
        pending[slot] = label(.coding(r.target))
        var full = item
        if let item { full = await knowledge.filled(item) }
        // The same hand-over again after the folder came back: it already went through Send (and any confirm), and the
        // exact payload that was previewed goes, with the reader's switches and the same fence.
        _ = await deliver(item: full, includes: r.includes ?? HandoverIncludes(), prompt: r.prompt, target: .coding(r.target),
                          slot: slot, payload: r.payload, confirmed: true)
        pending[slot] = nil
    }

    /// The reader moved on: the receipt leaves the slot (the item keeps its "Handed to …" chip). An email still in its
    /// undo pause or sending stays, so Undo is there when the item comes back.
    public func dismissReceipt(slot: String) {
        receipts[slot] = nil
        if let state = emailSend(slot: slot)?.state, state == .waiting || state == .sending { return }
        if emailSlots[slot] != nil { emailSlots[slot] = nil }
    }

    /// The line after Send. A request from the window says what happens next and offers View (owner, 4 December 2026:
    /// "Sent to Hermes ✓" and then nothing); it never promises a channel such as email or Telegram.
    static func outcome(_ row: DispatchSend, name: String, connection: DispatchConnection? = nil, request: Bool = false) -> SendOutcome {
        switch row.status {
        case .sent where request: SendOutcome(kind: .sent, message: AgentRequestText.sent(name), viewID: row.id)
        case .sent: SendOutcome(kind: .sent, message: "Sent to \(name) ✓")
        case .queued: SendOutcome(kind: .waiting, message: "Could not reach \(name) yet. Trying again for 15 minutes.",
                                  retryID: row.id, retryLabel: "Retry now")
        case .held, .failed, .check:
            SendOutcome(kind: .failed, message: row.error ?? "Not sent to \(name).", retryID: row.id,
                        retryLabel: row.action(now: Date(), connection: connection))
        }
    }

    /// A request Counterphase writes itself (the email set-up, AgentMailUpdates.swift): saved and sent through the
    /// outbox like any other, so a retry replays the same bytes under the same Idempotency-Key. The window stays shut;
    /// the log shows only its title.
    public func sendSetup(to id: String, prompt: String) async -> (outcome: SendOutcome, send: String?) {
        let name = connection(id)?.name ?? id
        do {
            let saved = try await engine.enqueue(agent: id, prompt: prompt)
            let row = await engine.send(saved.id) ?? saved
            reloadLog()
            return (Self.outcome(row, name: name, connection: connection(id)), row.id)
        } catch let e as DispatchError {
            return (SendOutcome(kind: .failed, message: e.message), nil)
        } catch {
            return (SendOutcome(kind: .failed, message: "Could not save the request."), nil)
        }
    }

    /// The final reply of a request Counterphase sent itself, once its run has finished: one status check. Nil while it
    /// runs, or when the request never reached the agent.
    public func setupReply(_ send: String) async -> String? {
        let row = await engine.checkStatus(send) ?? ((try? store.dispatchSend(send)) ?? nil)
        reloadLog()
        guard let row, let reply = row.reply, !reply.isEmpty else { return nil }
        return reply
    }

    // MARK: Log

    public func reloadLog() {
        if let next = try? store.dispatchSends(limit: 20), next != log { log = next }
        reloadConversations()
        loadViewed()
        var byItem: [String: DispatchSend] = [:]
        for s in log { if let key = s.item, byItem[key] == nil { byItem[key] = s } }
        if byItem != itemRequests { itemRequests = byItem }
        writeReplyLines()
        activityChanged?(activityLine)
        watch()
    }

    func loadMoreConversation(_ agents: [String]) {
        for agent in agents where hasMoreConversation(agent) {
            conversationLimits[agent] = conversationLimit(agent) + Self.conversationPageSize
        }
        reloadConversations()
    }

    private func reloadConversations() {
        if let next = try? store.dispatchConversations(excludingTitle: AgentMailSetup.title, pageSize: Self.conversationPageSize,
                                                       limits: conversationLimits), next != conversations {
            conversations = next
        }
    }

    // MARK: Reply lines

    static let replyLinesKey = "agents.dispatch.replyLines"
    static let replyLinesCap = 200

    /// The line a reply leads with: the line-writer's, or nil while there is none (each view then chooses: the question
    /// on a row and in Earlier, no title on the card). Never a generic "Hermes replied", never the reply itself
    /// (Agents polish, 4 December 2026).
    public func replyLine(_ send: DispatchSend) -> String? {
        guard send.reply != nil else { return nil }
        if send.title == AgentMailSetup.title { return "Replied with its public key" }
        return writtenLine(send.id, agent: connection(send.agent)?.name ?? send.agent)
    }

    /// The cached line for a request when it says something (an old generic line counts as none and is written again).
    func writtenLine(_ id: String, agent: String) -> String? {
        guard let line = replyLines[id].map(AgentUpdateLine.unclipped), !AgentUpdateLine.isGeneric(line, agent: agent) else { return nil }
        return line
    }

    /// The line-writer is writing this reply's line now (the views show WorkingDots in its place).
    public func isWritingLine(_ id: String) -> Bool { writingLines.contains(id) }

    /// Asks the line-writer once for each reply without a line, one at a time, off the main actor.
    func writeReplyLines() {
        if !linesLoaded {
            linesLoaded = true
            replyLines = ((try? store.setting(Self.replyLinesKey, as: [String: String].self)) ?? nil) ?? [:]
        }
        guard let writeLine else { return }
        // Due: no line yet, or only a generic one; a failed write is asked again on a later refresh, at most three times
        // a session, so a model that cannot answer is not asked on every poll.
        let due = log.filter {
            $0.reply != nil && $0.title != AgentMailSetup.title && !writingLines.contains($0.id) && (lineAttempts[$0.id] ?? 0) < 3
                && writtenLine($0.id, agent: connection($0.agent)?.name ?? $0.agent) == nil
        }
        guard !due.isEmpty else { return }
        for s in due { lineAttempts[s.id, default: 0] += 1 }
        writingLines.formUnion(due.map(\.id))
        let jobs = due.map { s in
            (id: s.id, input: AgentPushInput(agent: connection(s.agent)?.name ?? s.agent, kind: "reply", title: s.title, body: s.reply ?? ""))
        }
        Task { [weak self] in
            for job in jobs {
                let j = await Task.detached(priority: .utility) { await writeLine(job.input) }.value
                guard let self else { return }
                self.writingLines.remove(job.id)
                if let t = (j?.title).map(AgentUpdateLine.unclipped), !t.isEmpty, !AgentUpdateLine.isGeneric(t, agent: job.input.agent) {
                    self.replyLines[job.id] = t
                }
            }
            guard let self else { return }
            if self.replyLines.count > Self.replyLinesCap {
                let keep = Set(self.log.map(\.id))
                self.replyLines = self.replyLines.filter { keep.contains($0.key) }
            }
            try? self.store.setSetting(Self.replyLinesKey, json: self.replyLines)
        }
    }

    /// Launch, wake and Sync Now: finish interrupted sends, send what is due, hold what is too old.
    public func reconcile() {
        Task { [weak self] in
            guard let self else { return }
            await engine.reconcile()
            reloadLog()
        }
    }

    /// The Agents tab: one status check for recent requests whose run has not finished.
    public func refreshLog() async {
        await engine.pump()
        await engine.checkRecent()
        reloadLog()
    }

    /// Send now / Retry / Send again / Send anyway from the log or the outcome line. Send anyway is offered only for a
    /// request held because the agent's address changed; the row's hover names the address it now goes to.
    public func act(_ id: String) {
        guard let row = log.first(where: { $0.id == id }) ?? (try? store.dispatchSend(id)) ?? nil else { return }
        let current = connection(row.agent)
        let name = current?.name ?? row.agent
        let label = row.action(now: now(), connection: current)
        Task { [weak self] in
            guard let self else { return }
            do {
                let r = switch label {
                case "Send again": try await engine.sendAgain(id)
                case DispatchSend.sendAnywayLabel: try await engine.sendAnyway(id)
                default: try await engine.retry(id)
                }
                _ = (r, name)
                actionProblems[id] = nil
            } catch let e as DispatchError {
                actionProblems[id] = e.message
            } catch {}
            reloadLog()
        }
    }

    /// Discard a request held for another address: it stays in the log as not sent, and nothing sends it.
    public func discard(_ id: String) {
        Task { [weak self] in
            guard let self else { return }
            do { _ = try await engine.discard(id); actionProblems[id] = nil } catch { actionProblems[id] = "Could not discard the request." }
            reloadLog()
        }
    }

    public func forget(_ id: String) {
        try? store.deleteDispatch(id)
        reloadLog()
    }

    /// "14:05" today, else "Tue 14:05".
    public func when(_ d: Date, calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = calendar.isDate(d, inSameDayAs: now()) ? "HH:mm" : "EEE HH:mm"
        return f.string(from: d)
    }

    // MARK: Settings

    public func reloadConnections() {
        let next = DispatchConnections.load(from: store)
        if next != connections { connections = next }
        if !Self.valid(lastTarget, connections) { lastTarget = connections.first.map { .agent($0.id) } ?? .coding(.claudeCode) }
        if let s = session, !Self.valid(s.target, connections) { s.target = preferredTarget(kind: s.item?.subject.kind) }
        session?.refreshFirstUse()
    }

    public func edit(_ id: String) {
        guard let c = connection(id) else { return }
        form = ConnectionForm()
        form.editing = id
        form.name = c.name
        form.url = c.baseURL.absoluteString
    }

    public func cancelEdit() { form = ConnectionForm() }

    /// Connect: saves the form, then checks the agent with the saved key and says what happened in plain words.
    public func connect() {
        guard let id = saveConnection() else { return }
        lastConnected = id
        test(id)
    }

    /// Saves the form. A new address needs the key again: the key is stored under the exact address.
    @discardableResult
    public func saveConnection() -> String? {
        let name = form.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { form.problem = "Give the agent a name, such as Hermes."; return nil }
        let base: URL
        switch DispatchEndpoint.normalise(form.url) {
        case .success(let u): base = u
        case .failure(let p): form.problem = DispatchEndpoint.message(p); return nil
        }
        let token = form.token.trimmingCharacters(in: .whitespacesAndNewlines)
        var list = connections
        let saved: String
        do {
            if let id = form.editing, let i = list.firstIndex(where: { $0.id == id }) {
                let old = list[i]
                if old.baseURL != base {
                    guard !token.isEmpty else { form.problem = "A new address needs the key again."; return nil }
                    try? secrets.delete(old.keyAccount)
                    list[i].lastTest = nil
                }
                list[i].name = name
                list[i].baseURL = base
                if !token.isEmpty { try secrets.set(token, for: list[i].keyAccount) }
                saved = id
            } else {
                guard !token.isEmpty else { form.problem = "Enter \(name)'s key."; return nil }
                let c = DispatchConnection(id: DispatchConnections.newID(for: name, taken: Set(list.map(\.id))), name: name, baseURL: base,
                                           created: now())
                try secrets.set(token, for: c.keyAccount)
                list.append(c)
                saved = c.id
            }
            try DispatchConnections.save(list, to: store)
        } catch {
            form.problem = "Could not save the key in the Keychain."
            return nil
        }
        form = ConnectionForm()
        reloadConnections()
        if case .coding = lastTarget, let first = connections.first { remember(.agent(first.id), kind: nil) }
        sourcesChanged?(.dispatch)
        connectionsChanged?()
        return saved
    }

    public func removeConnection(_ id: String) {
        guard let c = connection(id) else { return }
        try? secrets.delete(c.keyAccount)
        try? DispatchConnections.save(connections.filter { $0.id != id }, to: store)
        if form.editing == id { form = ConnectionForm() }
        testProblems[id] = nil
        if lastConnected == id { lastConnected = nil }
        reloadConnections()
        sourcesChanged?(.dispatch)
        connectionsChanged?()
    }

    /// Check: health and capabilities, saved with the connection. The words match what was observed (ConnectReport).
    public func test(_ id: String) {
        guard let c = connection(id) else { return }
        testing.insert(id)
        testProblems[id] = nil
        let make = make
        Task { [weak self] in
            var result: ConnectorHealth?
            var failure: ConnectorError?
            do { result = try await make(c).probe() } catch let e as ConnectorError { failure = e } catch {}
            let problem = ConnectReport.message(failure, health: result, name: c.name, address: c.baseURL)
            guard let self else { return }
            testing.remove(id)
            testProblems[id] = problem
            if let result {
                var list = DispatchConnections.load(from: store)
                if let i = list.firstIndex(where: { $0.id == id && $0.baseURL == c.baseURL }) {
                    list[i].lastTest = result
                    try? DispatchConnections.save(list, to: store)
                }
                reloadConnections()
            }
        }
    }
}
