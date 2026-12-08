// Ask about this item, in the reader (8 December 2026). The state behind the "Ask" verb (A) and the panel under the
// summary callout: one conversation per item, kept in memory for the session (never stored), reopened when the item is
// opened again, cleared by Clear. Each turn loads the item's text once (cached with the conversation), checks it with
// InjectionDetector, and streams one answer through the shared Ask route (`ItemAskEngine`, the "Summaries and drafts"
// model with its backups and usage recording). Answers keep only links the item itself holds (ItemAskOutput).
// A source whose terms restrict AI use (Telegram) never reaches a model: the turn says why.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseModels

/// What the item holds beside its row: its text, a mail's earlier messages and extra detail lines; for a feed item,
/// what its text is and one rule for the model (`ItemAskFeedText`).
public struct ItemAskSource: Sendable, Hashable {
    public var text: String
    public var thread: [ItemAskThreadMessage]
    public var details: [ItemAskField]
    /// What the text is ("Article text", "Posts"); "Text" when nothing more is known.
    public var textLabel: String
    /// One rule for this kind of item, written by Counterphase (never taken from the item).
    public var guidance: String
    /// Who the item is by, when the row's source line would mislead (X via Grok: the person and @handle).
    public var from: String?
    /// The reader keeps this source from AI: the one line Ask shows instead of an answer. Nothing is sent.
    public var blocked: String?
    public init(text: String = "", thread: [ItemAskThreadMessage] = [], details: [ItemAskField] = [], textLabel: String = "Text",
                guidance: String = "", from: String? = nil, blocked: String? = nil) {
        self.text = text; self.thread = thread; self.details = details; self.textLabel = textLabel
        self.guidance = guidance; self.from = from; self.blocked = blocked
    }
}

/// What one request about an item did (a reminder, an event, a reply, an email, a fact to remember).
public enum ItemAskActionStep: Equatable, Sendable {
    /// Ask needs one more answer ("Which recipient did you mean…?"): show it and wait.
    case question(String)
    /// Done: the line to show ("The card is ready to check. Nothing is added until you press Add.").
    case done(String)
    /// Not a request after all: the model answers as usual.
    case notHandled
}

/// What the app supplies. The shell sets a store-free `loadSource`; the runtime replaces it and sets `ask`.
public struct ItemAskServices {
    /// The item's text and context. Nil keeps what the subject carries itself.
    public var loadSource: (@MainActor (KnowledgeSubject) async -> ItemAskSource?)?
    /// One answer's stream; nil when no assistant model is set up (or none is consented to).
    public var ask: (@Sendable (ItemAskRequest) -> AsyncThrowingStream<String, any Error>?)?
    /// The injection check on the item's text.
    public var inspect: @Sendable (_ text: String, _ subject: String) async -> InjectionAssessment = { text, subject in
        await InjectionDetector.inspectAsync(text: text, html: nil, subject: subject)
    }
    public init() {}
}

@MainActor @Observable
public final class ItemAskCenter {
    public enum TurnState: Equatable, Sendable {
        /// The model is writing; `partial` is what has arrived so far (empty while the item is read).
        case working(partial: String)
        case answered(String)
        case failed(String)
    }

    public struct Turn: Identifiable, Equatable, Sendable {
        public var id = UUID()
        /// What the conversation shows: the chip's title or the reader's own words.
        public var label: String
        /// What the model is asked.
        public var question: String
        public var state: TurnState
    }

    public struct Conversation: Equatable, Sendable {
        public var key: String
        public var kind: ItemAskKind
        public var title: String
        public var turns: [Turn] = []
        /// The injection check on the item's text, once read.
        public var assessment: InjectionAssessment?
        public var flagged: Bool { assessment?.isFlagged == true }
        /// The starters already asked (their chips step aside).
        public var asked: Set<ItemAskStarter> = []
    }

    public static let noModelText = "Ask needs an assistant model. Choose one in Settings → AI & Usage."
    public static let emptyText = "No answer came back. Try again."
    nonisolated public static let grokBlockedText = "Ask can't read this: Grok's text stays out of your summary model while “Allow AI summaries and hand-over” is off in Settings → Feeds & Podcasts → X (via Grok)."
    nonisolated public static let telegramBlockedText = "Ask can't read this: Telegram's terms. You can allow AI for Telegram in Settings → Feeds & Podcasts."

    /// The one line Ask shows for a source the reader keeps from AI.
    nonisolated public static func blockedLine(_ reason: String) -> String {
        switch reason {
        case SourcePolicy.grokBlockedText: grokBlockedText
        case SourcePolicy.telegramBlockedText: telegramBlockedText
        default: reason
        }
    }
    /// Turns kept per item, and items kept per session.
    public static let maxTurns = 12
    public static let maxConversations = 40

    public private(set) var conversations: [String: Conversation] = [:]
    /// Items whose panel is open. A conversation stays open across visits until closed or cleared.
    public private(set) var openKeys: Set<String> = []
    /// What the reader is typing, per item.
    public var drafts: [String: String] = [:]
    /// The item whose field should take the keyboard once (the A key, the pill, a chip in the list column). The panel
    /// takes it and sets it back to nil, so coming back to an item later never steals the keyboard from J and K.
    public var pendingFocus: String?

    /// No assistant model is chosen (AI off): the Ask line and the menu entry are hidden (command placement,
    /// 7 December 2026). The runtime sets it with the summaries route.
    public var aiOff = false
    /// Called as the panel opens for an item, so the shell can fold a Reply or Hand-to-agent drawer first (their
    /// drafts are kept).
    @ObservationIgnored public var willOpen: (@MainActor (KnowledgeSubject) -> Void)?

    @ObservationIgnored public var services = ItemAskServices()
    /// Records the kind of question asked about one item, on this Mac (AskSignal; never the words).
    @ObservationIgnored public var signal: (@MainActor (AskSignal) -> Void)?
    /// "Forward this to Sam" about a mail (Ask/AskForwardShell.swift): a fresh request, or the answer to the last
    /// forward question. Opens New message with the forward filled in; never sends. Nil: forwards go to the model.
    @ObservationIgnored public var forward: (@MainActor (_ subject: KnowledgeSubject, _ text: String,
                                                         _ request: AskForward.Request?, _ pending: AskForwardPending?)
                                             async -> AskForwardStep)?
    /// A forward waiting for one more answer, per item.
    public private(set) var pendingForward: [String: AskForwardPending] = [:]
    /// A request about the item that is not a question for the model (8 December 2026; Ask/ItemAskActionsShell.swift):
    /// "add a reminder for 18 Feb", "add to calendar…", "reply saying Tuesday works", "write to Sam about…",
    /// "remember that…". `awaiting` is true when the last step asked something and these words are the answer. It only
    /// opens the reply box, New message or the quick-add card: nothing is sent or added. Nil: everything is a question.
    @ObservationIgnored public var act: (@MainActor (_ subject: KnowledgeSubject, _ text: String, _ awaiting: Bool)
                                         async -> ItemAskActionStep)?
    /// Items whose last action step asked a question and waits for the answer.
    public private(set) var awaitingAction: Set<String> = []
    /// The quick-add card (Agenda's own) a reminder or an event opens in; nil offers neither.
    @ObservationIgnored public var quickAdd: (@MainActor () -> QuickAddModel?)?
    /// The item whose quick-add card is showing, on its Ask field. Closing the card adds nothing.
    public var quickAddKey: String?
    @ObservationIgnored public var now: @MainActor () -> Date = { Date() }
    /// The last request sent to the model (for tests).
    @ObservationIgnored public private(set) var lastRequest: ItemAskRequest?
    @ObservationIgnored private var sources: [String: (source: ItemAskSource, allowed: String)] = [:]
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var used: [String] = []

    public init() {}

    public static func kind(_ subject: KnowledgeSubject) -> ItemAskKind {
        switch subject.kind {
        case .mail: .mail
        case .feed, .agent: .item
        case .event: .event
        case .reminder: .reminder
        }
    }

    /// The kind of request a question about one item is: a podcast episode, a feed item, a mail or an agenda item.
    static func signal(_ subject: KnowledgeSubject, question: String) -> AskSignal {
        switch subject.kind {
        case .mail: return .mailLookup
        case .event, .reminder: return .agendaLookup
        case .agent: return .feedLookup
        case .feed:
            let hay = ([subject.title, subject.publication, subject.feedAddress] + subject.details.map(\.label)).joined(separator: " ")
            return AskSignal.kind(question + " " + hay, scope: .feed, person: false)
        }
    }

    public func isOpen(_ key: String) -> Bool { openKeys.contains(key) }
    public func conversation(_ key: String) -> Conversation? { conversations[key] }
    public func isWorking(_ key: String) -> Bool {
        conversations[key]?.turns.last.map { if case .working = $0.state { true } else { false } } ?? false
    }

    /// The A key and the Ask pill: opens the panel (keyboard in its field), or closes it when it is open.
    public func toggle(_ subject: KnowledgeSubject) {
        if isOpen(subject.key) { close(subject.key) } else { open(subject) }
    }

    public func open(_ subject: KnowledgeSubject, focus: Bool = true) {
        willOpen?(subject)
        ensure(subject)
        openKeys.insert(subject.key)
        if focus { pendingFocus = subject.key }
    }

    /// Folds the panel away; the conversation is kept for the session.
    public func close(_ key: String) { openKeys.remove(key) }

    /// Clear: the conversation, its draft and the item's cached text go; a running answer stops.
    public func clear(_ key: String) {
        tasks[key]?.cancel()
        tasks[key] = nil
        if let c = conversations[key] { conversations[key] = Conversation(key: key, kind: c.kind, title: c.title) }
        drafts[key] = nil
        pendingForward[key] = nil
        awaitingAction.remove(key)
        if quickAddKey == key { quickAddKey = nil }
        sources[key] = nil
    }

    /// Drops the cached source text for `key` (e.g. after a podcast transcript is loaded or transcribed) so the next
    /// question reads the updated text.
    public func invalidateSource(_ key: String) {
        sources[key] = nil
    }

    public func ask(_ subject: KnowledgeSubject, starter: ItemAskStarter) {
        let kind = Self.kind(subject)
        conversations[subject.key]?.asked.insert(starter)
        submit(subject, label: starter.title, question: starter.question(kind))
    }

    /// The field's text (or `text`) as the next question.
    public func ask(_ subject: KnowledgeSubject, text: String? = nil) {
        let q = (text ?? drafts[subject.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        drafts[subject.key] = ""
        if forward != nil, pendingForward[subject.key] != nil || Self.forwardRequest(subject, q) != nil {
            submitForward(subject, question: q)
            return
        }
        if act != nil, awaitingAction.contains(subject.key) || ItemAskIntent.isAction(q, mail: subject.kind == .mail) {
            submitAction(subject, question: q)
            return
        }
        submit(subject, label: q, question: q)
    }

    /// "forward this to Sam" about a mail; "email this to Sam", "send this to Alex" about a mail or an article.
    static func forwardRequest(_ subject: KnowledgeSubject, _ q: String) -> AskForward.Request? {
        switch subject.kind {
        case .mail: AskForward.intent(q) ?? ItemAskIntent.share(q)
        case .feed, .agent: ItemAskIntent.share(q)
        case .event, .reminder: nil
        }
    }

    /// A request about the item: the turn shows what Ask opened ("The card is ready to check…") or its question.
    /// Words that turn out not to be a request go to the model as usual.
    private func submitAction(_ subject: KnowledgeSubject, question q: String) {
        guard !isWorking(subject.key), let act else { return }
        ensure(subject)
        openKeys.insert(subject.key)
        let key = subject.key
        let awaiting = awaitingAction.contains(key)
        let turn = Turn(label: q, question: q, state: .working(partial: ""))
        conversations[key]?.turns.append(turn)
        if let n = conversations[key]?.turns.count, n > Self.maxTurns {
            conversations[key]?.turns.removeFirst(n - Self.maxTurns)
        }
        tasks[key] = Task { [weak self] in
            let step = await act(subject, q, awaiting)
            guard let self, self.alive(key, turn.id) else { return }
            switch step {
            case .question(let text):
                self.awaitingAction.insert(key)
                self.update(key, turn.id, .answered(text))
            case .done(let line):
                self.awaitingAction.remove(key)
                self.update(key, turn.id, .answered(line))
            case .notHandled:
                self.awaitingAction.remove(key)
                self.conversations[key]?.turns.removeAll { $0.id == turn.id }
                self.submit(subject, label: q, question: q)
            }
        }
    }

    /// "Forward this to Sam": the turn shows Ask's question ("Which recipient did you mean…?") or a short line once New
    /// message is open. Words that turn out not to be a forward go to the model as usual.
    private func submitForward(_ subject: KnowledgeSubject, question q: String) {
        guard !isWorking(subject.key), let forward else { return }
        ensure(subject)
        openKeys.insert(subject.key)
        let pending = pendingForward[subject.key]
        let request = pending == nil ? Self.forwardRequest(subject, q) : nil
        if request != nil { signal?(.emailDraft) }
        let turn = Turn(label: q, question: q, state: .working(partial: ""))
        conversations[subject.key]?.turns.append(turn)
        if let n = conversations[subject.key]?.turns.count, n > Self.maxTurns {
            conversations[subject.key]?.turns.removeFirst(n - Self.maxTurns)
        }
        let key = subject.key
        tasks[key] = Task { [weak self] in
            let step = await forward(subject, q, request, pending)
            guard let self, self.alive(key, turn.id) else { return }
            switch step {
            case .question(let text, let next):
                self.pendingForward[key] = next
                self.update(key, turn.id, .answered(text))
            case .done(let line):
                self.pendingForward[key] = nil
                self.update(key, turn.id, .answered(line ?? Self.forwardOpenedText))
            case .notHandled:
                self.pendingForward[key] = nil
                self.conversations[key]?.turns.removeAll { $0.id == turn.id }
                self.submit(subject, label: q, question: q)
            }
        }
    }

    /// The line under "forward this to Sam" once New message is open.
    public static let forwardOpenedText = "Forward is ready in New message. Nothing is sent until you press Send."

    /// Waits for the item's running answer (tests).
    public func settle(_ key: String) async { await tasks[key]?.value }

    private func ensure(_ subject: KnowledgeSubject) {
        if conversations[subject.key] == nil {
            conversations[subject.key] = Conversation(key: subject.key, kind: Self.kind(subject), title: subject.title)
        }
        used.removeAll { $0 == subject.key }
        used.append(subject.key)
        while used.count > Self.maxConversations {
            let gone = used.removeFirst()
            tasks[gone]?.cancel(); tasks[gone] = nil
            conversations[gone] = nil; openKeys.remove(gone); drafts[gone] = nil; sources[gone] = nil
            pendingForward[gone] = nil; awaitingAction.remove(gone)
        }
    }

    private func submit(_ subject: KnowledgeSubject, label: String, question: String) {
        guard !isWorking(subject.key) else { return }
        ensure(subject)
        openKeys.insert(subject.key)
        signal?(Self.signal(subject, question: question))
        let turn = Turn(label: label, question: question, state: .working(partial: ""))
        conversations[subject.key]?.turns.append(turn)
        if let n = conversations[subject.key]?.turns.count, n > Self.maxTurns {
            conversations[subject.key]?.turns.removeFirst(n - Self.maxTurns)
        }
        tasks[subject.key] = Task { [weak self] in await self?.run(subject, turnID: turn.id) }
    }

    private func update(_ key: String, _ id: UUID, _ state: TurnState) {
        guard let i = conversations[key]?.turns.firstIndex(where: { $0.id == id }) else { return }
        conversations[key]?.turns[i].state = state
    }

    private func alive(_ key: String, _ id: UUID) -> Bool {
        !Task.isCancelled && conversations[key]?.turns.contains(where: { $0.id == id }) == true
    }

    private func run(_ subject: KnowledgeSubject, turnID id: UUID) async {
        let key = subject.key
        if let blocked = subject.aiBlocked { update(key, id, .failed(Self.blockedLine(blocked))); return }

        // The item's text, read once per conversation.
        let loaded: (source: ItemAskSource, allowed: String)
        if let cached = sources[key] {
            loaded = cached
        } else {
            var source = await services.loadSource?(subject) ?? ItemAskSource()
            guard alive(key, id) else { return }
            // The last check before anything leaves: the item's source as the store sees it now.
            if let blocked = source.blocked { update(key, id, .failed(blocked)); return }
            if source.text.isEmpty { source.text = subject.text }
            let allowed = ItemAskOutput.allowed([source.text, subject.title, subject.url?.absoluteString ?? ""]
                                                + source.thread.map(\.text))
            loaded = (source, allowed)
            sources[key] = loaded
            let assessment = await services.inspect(source.text, subject.title)
            guard alive(key, id) else { return }
            // The reader already logged a flagged item when it opened; Ask only passes the signal on.
            conversations[key]?.assessment = assessment
        }

        guard let convo = conversations[key] else { return }
        let history: [ItemAskTurn] = convo.turns.compactMap { t in
            guard t.id != id, case .answered(let a) = t.state else { return nil }
            return ItemAskTurn(question: t.question, answer: a)
        }
        let question = convo.turns.first { $0.id == id }?.question ?? ""
        let s = loaded.source
        let details = s.details.isEmpty ? subject.details.map { ItemAskField($0.label, $0.value) } : s.details
        let from = s.from ?? (subject.sourceLine.isEmpty ? subject.address : subject.sourceLine)
        let request = ItemAskRequest(kind: Self.kind(subject), title: subject.title, source: from,
                                     date: subject.date, gist: subject.gist, details: details, text: s.text, thread: s.thread,
                                     question: question, history: history, flagged: convo.flagged, now: now(),
                                     textLabel: s.textLabel, guidance: s.guidance)
        lastRequest = request
        guard let stream = services.ask?(request) else { update(key, id, .failed(Self.noModelText)); return }
        var full = ""
        do {
            for try await partial in stream {
                guard alive(key, id) else { return }
                full = partial
                update(key, id, .working(partial: ItemAskOutput.clean(partial, allowed: loaded.allowed)))
            }
            guard alive(key, id) else { return }
            let done = ItemAskOutput.clean(full, allowed: loaded.allowed).trimmingCharacters(in: .whitespacesAndNewlines)
            update(key, id, done.isEmpty ? .failed(Self.emptyText) : .answered(done))
        } catch is CancellationError {
            return
        } catch {
            guard alive(key, id) else { return }
            update(key, id, .failed(AskEngine.describe(error)))
        }
    }
}
