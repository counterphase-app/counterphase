// The Ask component's state (5 December 2026): one field, one short plain answer that replaces the last, no chat
// transcript or bubbles. Keeps the single previous question, answer and source items in memory while the field is open
// so follow-ups ("what does he say about X?") work, and supports asking about the item currently open in the reader.
// Mail, Agenda and the Brief share this model and only differ in the items `retrieve` returns, how `loadContent` reads
// full text, and where `open` takes the reader.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseModels

/// What the app must supply. `retrieve`, `openItem` and `open` are set by the shell (they read the in-memory models);
/// `ask` and `loadContent` are set by the runtime (the assistant model's stream and full-body/article/transcript loader).
/// Nil closures mean the feature has no items, no reader item, no extra body store or no model.
public struct AskServices {
    /// Bounded candidates for a question, in scope, best first. Runs on the main actor.
    public var retrieve: (@MainActor (String) -> [AskItem])?
    /// Candidates the in-memory models do not hold (archived mail and body-only FTS hits in the store): given the
    /// question and what `retrieve` found, returns the final bounded list. Nil keeps `retrieve`'s answer.
    public var retrieveMore: (@MainActor (String, [AskItem]) async -> [AskItem])?
    /// The item currently open in the reader, if any, so Ask can answer questions about it.
    public var openItem: (@MainActor () -> AskItem?)?
    /// Loads full text (mail body table, live read-only archived fetch, full article/newsletter, transcript) for the
    /// bounded candidates. Returns `item.id → text`. Nil keeps each item's existing `content`.
    public var loadContent: (@MainActor ([AskItem], String) async -> [String: String])?
    /// One answer's stream; nil when no assistant model is set up.
    public var ask: (@Sendable (AskRequest) -> AsyncThrowingStream<String, any Error>?)?
    /// Opens a cited item. Runs on the main actor.
    public var open: (@MainActor (AskItem) -> Void)?
    /// One live X search (X via Grok); set for the Brief only.
    public var xSearch: (@Sendable (String) async -> GrokXResult)?
    /// Opens Ask about this item in the reader for the open item (Mail). When set, the reader has its own Ask line and
    /// the field shows no "Ask about this mail" chip (command placement, 7 December 2026).
    public var askInReader: (@MainActor () -> Void)?
    /// Favourite people with their @handles, so a name in a question finds their X posts (7 December 2026).
    public var people: (@MainActor () -> [AskPerson])?
    /// The one line to show when the question names a person whose items are all kept from AI by the reader's
    /// settings ("<name>'s X posts are here, but…"); nil otherwise. Set for the Brief.
    public var blockedPerson: (@MainActor (String) -> String?)?
    /// Actions under an answer (Ask/AskActions.swift): one small call that proposes them, as text to be checked. Nil
    /// offers none.
    public var proposeActions: (@Sendable (AskActionRequest) async -> String?)?
    /// The people on the cited mail and the owner's contacts, for checking a new email's recipients on this Mac.
    public var actionPeople: (@MainActor ([AskItem]) async -> AskActionPeople)?
    /// Opens what an action is about: the reply box, the New message sheet or the quick-add card. Called only from
    /// the reader's click (`AskModel.perform`); it never sends, saves or adds.
    public var perform: (@MainActor (AskAction, AskItem?) -> Void)?
    /// The quick-add card an event or a reminder opens in; nil offers neither.
    public var quickAdd: (@MainActor () -> QuickAddModel?)?
    /// Handles a direct "write/send an email…" request (and its follow-up answers) from Ask.
    public var composeEmail: (@MainActor (_ text: String, _ mode: AskActionValidator.DirectEmail?) async -> Void)?
    /// Drafts a new email (subject + body) using the configured assistant model.
    public var draftNewEmail: (@Sendable (_ prompt: String, _ recipientName: String?, _ language: String?) async -> AskEmailDraft?)?
    /// Fills in what the list does not hold for the final items, such as a mail's sender address, recipients and cc
    /// (7 December 2026), so Ask can say who it went to and where a follow-up goes. Nil leaves the items as they are.
    public var enrich: (@MainActor ([AskItem]) async -> [AskItem])?
    /// Saves one sentence the reader asked Counterphase to remember (AskMemory) in the knowledge store Settings →
    /// Learning & You lists. Nil: nothing can be remembered here.
    public var remember: (@MainActor (String) async -> AskRemembered?)?
    /// Takes a remembered sentence back (Undo).
    public var forget: (@MainActor (AskRemembered) async -> Void)?
    /// The question as retrieval should read it: a remembered alias ("mum") gains the name and address it stands for.
    public var recall: (@MainActor (String) -> String)?
    /// The remembered sentences that bear on a question and the people it names, bounded (AskMemory.notes).
    public var memoryNotes: (@MainActor (_ question: String, _ names: [String]) -> [String])?
    /// Records what kind of request this was, on this Mac (AskSignal; never the words).
    public var signal: (@MainActor (AskSignal) -> Void)?
    /// "Reply to <person>": finds their recent emails and opens Reply, or asks which one (and handles the pick).
    /// Returns false when nothing of theirs was found, so Ask answers the question as usual.
    public var replyTo: (@MainActor (_ text: String, _ person: String?) async -> Bool)?
    /// "Forward this to Sam" (Ask/AskForwardShell.swift): a fresh request, or the reader's answer to the last forward
    /// question (`pending`). Opens New message with the forward filled in; never sends.
    public var forward: (@MainActor (_ text: String, _ request: AskForward.Request?, _ pending: AskForwardPending?,
                                     _ context: AskForwardContext) async -> AskForwardStep)?
    /// A brain-dump ("dentist Thursday at 3, lunch with Sam on Friday, remind me to…", OmnibarDumpGate): opens the
    /// one review sheet, which reads it into events and reminders (Upcoming/AgendaReviewModel.swift). `fallback` gets
    /// the words back when nothing in them was an event or a reminder, to ask as a question. Returns false when no
    /// sheet is set up here, so the words take today's route.
    public var brainDump: (@MainActor (_ text: String, _ fallback: @escaping @MainActor (String) -> Void) -> Bool)?

    public init(retrieve: (@MainActor (String) -> [AskItem])? = nil,
                retrieveMore: (@MainActor (String, [AskItem]) async -> [AskItem])? = nil,
                openItem: (@MainActor () -> AskItem?)? = nil,
                loadContent: (@MainActor ([AskItem], String) async -> [String: String])? = nil,
                ask: (@Sendable (AskRequest) -> AsyncThrowingStream<String, any Error>?)? = nil,
                open: (@MainActor (AskItem) -> Void)? = nil) {
        self.retrieve = retrieve; self.retrieveMore = retrieveMore; self.openItem = openItem
        self.loadContent = loadContent; self.ask = ask; self.open = open
    }
}

@MainActor @Observable
public final class AskModel {
    public enum State: Equatable {
        case idle
        /// The model is writing; `partial` is what has arrived so far.
        case working(partial: String)
        case answered(AskAnswer)
        /// Nothing retrieved covered the question.
        case notFound
        /// No assistant model, or it failed: the words say which.
        case failed(String)
        /// The person asked about has items here, but the reader keeps them from AI: the line says where to change it.
        case blocked(String)
        /// A fact typed straight into Ask was remembered: "Remembered: Mum is priya@example.test".
        case remembered(String)
    }

    /// The quiet "Remember…" field on an Ask card (8 December 2026).
    public enum Teach: Equatable {
        case closed
        /// The one-line field is open; `notQuite` when it came from the Not quite cue.
        case editing(notQuite: Bool)
        case saving
        /// Saved: the line and Undo.
        case saved(AskRemembered)
        /// It could not be saved: one plain line.
        case failed(String)
    }

    public static let noModelText = "Ask needs an assistant model. Choose one in Settings → AI & Usage."
    /// How long each placeholder example shows before the next.
    private static let exampleInterval: Duration = .seconds(6)

    public var question = ""
    public internal(set) var state: State = .idle
    /// The items the last turn saw, for the source chips and `open`.
    public internal(set) var items: [AskItem] = []
    /// The immediately preceding question, answer and source items kept in memory while the result stays open (never a
    /// transcript: cleared on `clear()` and replaced on each new answer).
    public internal(set) var previousTurn: AskPreviousTurn?
    /// When true and an item is open in the reader, the next question asks directly about that open item.
    public var focusOpenItem = false
    /// The last request sent to the model (for tests).
    @ObservationIgnored public internal(set) var lastRequest: AskRequest?
    public let scope: AskScope

    @ObservationIgnored public var services = AskServices()
    @ObservationIgnored public var now: @MainActor () -> Date = { Date() }
    @ObservationIgnored public var calendar: Calendar = .current
    @ObservationIgnored private var inFlight: Task<Void, Never>?
    /// The next question skips the brain-dump gate (`askAsQuestion`).
    @ObservationIgnored private var bypassDump = false
    /// The reader item the current answer (or the question being answered) is about, when it was asked with
    /// "This mail" on. Opening a different item forgets that answer (`openItemChanged(to:)`).
    @ObservationIgnored public private(set) var resultOpenItemID: String?
    @ObservationIgnored var generation = 0
    /// The fact typed straight into Ask that the card shows, for Undo.
    @ObservationIgnored var rememberedDirect: AskRemembered?
    public private(set) var exampleIndex = 0
    /// "Search X via Grok", or the question routed there.
    public private(set) var x: GrokXState?
    /// The last question asked, for "Search X via Grok".
    public internal(set) var lastQuestion: String?
    /// What the answer offers to do next (Ask/AskActions.swift): checked, at most three, gone with the answer.
    public internal(set) var actions: [AskAction] = []
    /// The proposing call is running (small dots where the pills will be).
    public internal(set) var proposingActions = false
    /// A dump's card (Ask/OmnibarActionEngine.swift): one row per kind, each waiting for its own click.
    public internal(set) var plan: OmnibarPlanModel?
    /// Once-a-session quiet hint when an on-device router could not read a request and fell back to Ask.
    public internal(set) var routerHint: String?
    /// Reads a dump into that card; nil keeps today's routes for every request.
    @ObservationIgnored public var catalogEngine: OmnibarActionEngine?
    @ObservationIgnored var actionsTask: Task<Void, Never>?
    @ObservationIgnored var actionsGeneration = 0

    /// The "Remember…" field under the answer, and what it typed.
    public internal(set) var teach: Teach = .closed
    public var teachText = ""
    /// Bumped to put the keyboard in the Remember field.
    public internal(set) var teachFocus = 0
    /// Non-nil while Ask waits for the reader to pick which email to reply to.
    public var pendingReply: PendingReply?
    /// Non-nil while Ask waits for which email to forward, or who to (Ask/AskForwardShell.swift).
    public var pendingForward: AskForwardPending?
    /// One bounded clarifying question from the Omnibar router (Omnibar v3); answering re-runs the router with the original words.
    public struct PendingClarify: Equatable, Sendable {
        public var original: String
        public var turns: [OmnibarClarifyTurn]
        public var question: String
        public var options: [String]
        public init(original: String, turns: [OmnibarClarifyTurn] = [], question: String, options: [String] = []) {
            self.original = original; self.turns = turns; self.question = question; self.options = options
        }
    }
    /// Non-nil while the Omnibar waits for an answer to a bounded `clarify` question.
    public internal(set) var pendingClarify: PendingClarify?
    /// Clicks a quick-reply clarify chip: re-runs the router with the original words and this answer.
    public func answerClarify(_ option: String) async { await ask(option) }
    /// Ask asked something ("Which recipient did you mean…?") and the next words are the answer, not a search.
    public var awaitingReply: Bool { pendingEmail != nil || pendingReply != nil || pendingForward != nil || pendingClarify != nil }
    /// Bumped by ⌘K on the Brief: the field takes the keyboard.
    public private(set) var focusRequest = 0
    public func focus() { focusRequest += 1 }
    /// Bumped each time a request went to the quick-add card ("remind me to…"), so a page whose card is not on
    /// screen (Mail, Feeds, the Reading list) shows it on its bar (Ask/OmnibarView.swift).
    public internal(set) var quickAddRequest = 0

    /// "Which email from Priya do you want to reply to?": the person and the emails listed, in order.
    public struct PendingReply: Equatable, Sendable {
        public var person: String
        public var candidates: [AskReplyPicker.Candidate]
        public init(person: String, candidates: [AskReplyPicker.Candidate]) { self.person = person; self.candidates = candidates }
    }

    public init(scope: AskScope) { self.scope = scope }

    public var isWorking: Bool { if case .working = state { true } else { false } }
    public var hasResult: Bool { state != .idle || x != nil || plan != nil || pendingClarify != nil }
    /// X via Grok is set up, so the answer offers "Search X via Grok".
    public internal(set) var canSearchX = false
    /// An X search is running.
    public var searchingX: Bool { x == .working }
    public var answered: AskAnswer? { if case .answered(let a) = state { a } else { nil } }
    /// The person the last question named, when nothing of theirs answered it.
    public private(set) var notFoundPerson: String?
    public var notFoundText: String {
        if let notFoundPerson { return "Nothing from \(notFoundPerson) here." }
        // A mail question on the Brief says where it looked (8 December 2026).
        if scope == .brief, let q = lastQuestion, AskMailIntent.isAboutOwnMail(q) { return Self.notInMailText }
        return scope.notFoundText
    }
    public static let notInMailText = "Nothing in your mail mentions that."
    /// In-flight multi-turn new-email composition (e.g. "write an email to Sam" → waiting for what to say).
    public struct PendingEmailCompose: Equatable, Sendable {
        public var recipientHint: String?
        public var recipientName: String?
        public var recipientAddress: String?
        public var candidates: [(name: String?, address: String)]
        public var topic: String?
        public var originalPrompt: String

        public static func == (lhs: PendingEmailCompose, rhs: PendingEmailCompose) -> Bool {
            lhs.recipientHint == rhs.recipientHint
                && lhs.recipientName == rhs.recipientName
                && lhs.recipientAddress == rhs.recipientAddress
                && lhs.topic == rhs.topic
                && lhs.originalPrompt == rhs.originalPrompt
                && lhs.candidates.map(\.address) == rhs.candidates.map(\.address)
        }
    }

    /// Non-nil while Ask is gathering missing recipient/topic details before opening New message.
    public var pendingEmail: PendingEmailCompose?

    /// Shows a calm follow-up question inside Ask (e.g. "What would you like to say to Sam (sam@…)?").
    public func showComposeQuestion(_ text: String) {
        items = []
        state = .answered(AskAnswer(parts: [.text(text)], cited: []))
    }

    /// Shows or clears the working indicator while drafting a direct email.
    public func setComposeWorking(_ message: String?) {
        state = message.map { .working(partial: $0) } ?? .idle
    }

    /// The last question named a person Ask knows (a favourite, a sender, an @handle).
    public private(set) var askedAboutPerson = false
    /// "Search X via Grok" is offered (8 December 2026) only when X via Grok is set up and the question could be about
    /// public posts or a person, never for a question about the owner's own mail.
    public var offersX: Bool {
        guard canSearchX, x == nil, let q = lastQuestion else { return false }
        if GrokXRouting.isXQuestion(q) { return true }
        if AskMailIntent.isAboutOwnMail(q) { return false }
        return askedAboutPerson || notFoundPerson != nil || AskMailIntent.isAboutPublicPosts(q)
    }
    /// The item currently open in the reader, if this scope has one.
    public var openReaderItem: AskItem? { services.openItem?() }

    /// Field title: prompts for a follow-up while an answer is open, else the scope's title.
    public var fieldTitle: String {
        if focusOpenItem, openReaderItem != nil {
            switch scope {
            case .mail: return "Ask about this mail…"
            case .agenda: return "Ask about this item…"
            default: return "Ask about what's open…"
            }
        }
        if pendingEmail != nil { return "Reply to finish your email…" }
        if pendingReply != nil { return "Pick 1, 2… or a word from the subject…" }
        if pendingForward != nil { return "Reply to finish forwarding…" }
        if pendingClarify != nil { return "Answer to continue…" }
        return previousTurn != nil ? "Ask a follow-up…" : scope.title
    }

    /// The current rotating placeholder example for this scope (hidden while asking a follow-up, composing an email, or focused on the open item).
    public var placeholderExample: String? {
        guard previousTurn == nil, pendingEmail == nil, pendingReply == nil, pendingForward == nil, pendingClarify == nil, !(focusOpenItem && openReaderItem != nil), !scope.examples.isEmpty else { return nil }
        return scope.examples[exampleIndex % scope.examples.count]
    }

    /// Plain placeholder fallback (title or current example).
    public var placeholder: String {
        placeholderExample ?? fieldTitle
    }

    public var byID: [String: AskItem] { Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a }) }

    /// Advances to the next placeholder example (used by the timer and tests).
    public func advanceExample() {
        guard !scope.examples.isEmpty else { return }
        exampleIndex = (exampleIndex + 1) % scope.examples.count
    }

    func shouldRotateExamples(appActive: Bool) -> Bool {
        appActive && question.isEmpty && previousTurn == nil && scope.examples.count > 1
    }

    /// The view owns this task and cancels it when its rotation conditions change.
    func rotateExamples(clock: any Clock<Duration> = ContinuousClock()) async {
        while !Task.isCancelled, shouldRotateExamples(appActive: true) {
            do {
                try await clock.sleep(for: Self.exampleInterval)
            } catch {
                return
            }
            guard !Task.isCancelled, shouldRotateExamples(appActive: true) else { return }
            advanceExample()
        }
    }

    /// The item behind the answer's citation number (1-based), or nil.
    public func source(_ n: Int) -> AskItem? {
        guard let cited = answered?.cited, n >= 1, n <= cited.count else { return nil }
        return byID[cited[n - 1]]
    }

    /// Asks the words as a question, past the brain-dump gate (a dump that held no event or reminder after all).
    public func askAsQuestion(_ text: String) {
        bypassDump = true
        submit(text)
    }

    /// Submits a question from a view action (cancelling any previous in-flight run).
    public func submit(_ text: String? = nil) {
        inFlight?.cancel()
        inFlight = Task { await ask(text) }
    }

    /// Waits for the question sent with `submit` (tests).
    public func settle() async { await inFlight?.value }

    /// Asks `question` (the field's text when nil). The answer replaces the last; keeps the single previous turn in
    /// memory while open so follow-ups work without becoming a chat transcript.
    public func ask(_ text: String? = nil) async {
        var q = (text ?? question).trimmingCharacters(in: .whitespacesAndNewlines)
        let readsDump = !bypassDump
        bypassDump = false
        guard !q.isEmpty, !isWorking else { return }
        let pendingClarification = pendingClarify
        pendingClarify = nil
        generation += 1
        let gen = generation
        resetActions()
        resetTeach()
        plan = nil
        routerHint = nil
        question = ""
        x = nil
        lastQuestion = q
        notFoundPerson = nil
        askedAboutPerson = false

        let prior = previousTurn
        let readerItem = services.openItem?()
        let focusedReader = focusOpenItem && readerItem != nil
        resultOpenItemID = focusedReader ? readerItem?.id : nil
        var found: [AskItem]
        let people = focusedReader ? [] : (services.people?() ?? [])

        // Answer to a bounded clarify question (Omnibar v3): runs first so a one-word reply ("Friday") never goes
        // straight to Ask Q&A or local readers. "never mind" / "cancel" drops it with zero model calls.
        var skipRouting = false
        if let pending = pendingClarification {
            if Self.isClarifyCancel(q) {
                state = .idle
                return
            }
            if await routeClarifyReply(pending, answer: q, generation: gen) { return }
            guard gen == generation, !Task.isCancelled else { return }
            q = pending.original + " " + q
            lastQuestion = q
            skipRouting = true
        }

        if !skipRouting {
            // "remember that mum is priya@example.test", "always use … for mum": saved at once, with Undo (8 December 2026).
            if !focusedReader, pendingEmail == nil, pendingReply == nil, pendingForward == nil, let remember = services.remember,
               let fact = AskMemory.teaching(q) {
                await rememberDirect(fact, remember: remember, generation: gen)
                return
            }
            // The answer to "Which email do you want to forward to Sam?" or "Who would you like to forward it to?".
            if let pending = pendingForward, let forward = services.forward {
                let step = await forward(q, nil, pending, forwardContext(readerItem: readerItem, prior: prior))
                if applyForward(step) { return }
                guard gen == generation, !Task.isCancelled else { return }
            }
            // "forward this to Sam", "forward the invoice email to Priya saying please pay": also with "This mail" on,
            // where "this" is the open mail. Opens New message; never sends.
            if pendingEmail == nil, pendingReply == nil, let forward = services.forward, let request = AskForward.intent(q) {
                services.signal?(.emailDraft)
                let step = await forward(q, request, nil, forwardContext(readerItem: readerItem, prior: prior))
                if applyForward(step) { return }
                guard gen == generation, !Task.isCancelled else { return }
            }
            // The answer to "Which email from Priya do you want to reply to?".
            if pendingReply != nil, let replyTo = services.replyTo {
                if await replyTo(q, nil) { return }
                pendingReply = nil
                guard gen == generation, !Task.isCancelled else { return }
            }
            // Follow-up answer to a pending new-email compose question ("what would you like to say to Sam?").
            if !focusedReader, pendingEmail != nil, let compose = services.composeEmail {
                await compose(q, nil)
                return
            }
            // "reply to Priya": their recent emails, Matters now first; one opens Reply, several ask which.
            if !focusedReader, pendingEmail == nil, let replyTo = services.replyTo, let person = AskReplyPicker.intent(q) {
                if await replyTo(q, person) {
                    services.signal?(.reply)
                    return
                }
                guard gen == generation, !Task.isCancelled else { return }
            }

            // Exact single-clause local readers ("remind me to…", "email Priya about…") take their fast path unchanged.
            // Multi-clause dumps ("remind me to… and write to Priya…") bypass this so the model router reads every clause.
            // Note: an explicit email compose ("send an email to my mum with subject hi and message…") often contains
            // "and" inside the message itself, so let `directEmail` run whenever `OmnibarDumpGate` isn't a multi-item dump.
            let isDump = OmnibarDumpGate.read(q) != nil
            let singleClause = OmnibarActionCatalog.clauses(q).count == 1 && !isDump
            if !focusedReader, pendingEmail == nil, pendingReply == nil, pendingForward == nil {
                if singleClause, let quick = services.quickAdd?(),
                   let mode = AskActionValidator.directQuickAdd(q, hasPrior: prior != nil) {
                    state = .idle
                    services.signal?(.reminderEvent)
                    quickAddRequest += 1
                    switch mode {
                    case .submit:
                        quick.text = q
                        quick.submit()
                    case .openField:
                        quick.text = ""
                        quick.focus()
                    }
                    return
                }
                if !isDump, let compose = services.composeEmail,
                   let emailMode = AskActionValidator.directEmail(q, hasPrior: prior != nil) {
                    services.signal?(.emailDraft)
                    await compose(q, emailMode)
                    return
                }
            }

            // Model-first Omnibar router (or local readers when no model / Apple Intelligence): one card, review sheet,
            // quick-add card, clarify card, refusal, or clean fall-through to Ask Q&A.
            if !focusedReader, pendingEmail == nil, pendingReply == nil, pendingForward == nil,
               await routeCatalog(q, readsDump: readsDump, generation: gen) { return }
            guard gen == generation, !Task.isCancelled else { return }

            // Bare AskModel fallback when no catalogEngine is wired: keep brain-dump routing working.
            if catalogEngine == nil, readsDump, !focusedReader, pendingEmail == nil, pendingReply == nil, pendingForward == nil,
               let dump = services.brainDump, OmnibarDumpGate.read(q) != nil,
               dump(q, { [weak self] words in self?.askAsQuestion(words) }) {
                items = []
                previousTurn = nil
                state = .idle
                services.signal?(.reminderEvent)
                return
            }
        }

        // The person asked about has items here that the reader keeps from AI: say so, never answer from others.
        if !focusedReader, let line = services.blockedPerson?(q) {
            items = []
            lastRequest = nil
            previousTurn = nil
            askedAboutPerson = true
            state = .blocked(line)
            return
        }

        if focusedReader, let open = readerItem {
            found = [open]
        } else {
            // A remembered alias ("mum") reads as the person it stands for, for finding their items.
            let lookup = services.recall?(q) ?? q
            found = services.retrieve?(lookup) ?? []
            // A question about X or someone's posts goes straight to a live X search when X via Grok is set up,
            // unless the person's own posts are already here (7 December 2026).
            if canSearchX, GrokXRouting.isXQuestion(q) {
                let person = AskPersonQuery.resolve(q, items: found, people: people)
                if !(person.map { p in found.contains(where: p.owns) } ?? false) {
                    state = .idle
                    items = []
                    previousTurn = nil
                    await runX(q, generation: gen)
                    return
                }
            }
            // A follow-up about the previous answer's item ("draft a follow-up", "when was that?") answers from that
            // item: no new search of the store, no search-terms call (7 December 2026).
            let followsOn = prior.map { !$0.items.isEmpty && AskRetrieval.isFollowUp(q) } ?? false
            if let more = services.retrieveMore, !followsOn {
                state = .working(partial: "")   // the store is being read: the working indicator shows meanwhile
                found = await more(lookup, found)
                guard gen == generation, !Task.isCancelled else { return }
            }
            if let open = readerItem, !found.contains(where: { $0.id == open.id }) {
                let refersOpen = AskRetrieval.refersToOpenItem(q)
                let contentMatches = !open.content.isEmpty
                    && !AskRetrieval.candidates(q, items: [open], now: now(), cap: 1).isEmpty
                if refersOpen || contentMatches {
                    found.insert(open, at: 0)
                    if found.count > AskRetrieval.cap { found = Array(found.prefix(AskRetrieval.cap)) }
                }
            }
            if let prior, !prior.items.isEmpty {
                found = Self.mergeFollowUp(question: q, found: found, prior: prior, cap: AskRetrieval.cap)
            }
        }

        // Preserve any content already carried on previous turn items so follow-ups never re-fetch it.
        if let prior, !prior.items.isEmpty {
            let cachedContent = Dictionary(prior.items.compactMap { $0.content.isEmpty ? nil : ($0.id, $0.content) },
                                           uniquingKeysWith: { a, _ in a })
            for i in found.indices where found[i].content.isEmpty {
                if let cached = cachedContent[found[i].id] { found[i].content = cached }
            }
        }

        if let enrich = services.enrich, !found.isEmpty {
            let enriched = await enrich(found)
            guard gen == generation, !Task.isCancelled else { return }
            if enriched.map(\.id) == found.map(\.id) { found = enriched }
        }

        let openID = readerItem.flatMap { open in found.contains(where: { $0.id == open.id }) ? open.id : nil }
        let recalled = focusedReader ? q : (services.recall?(q) ?? q)
        let person = focusedReader ? nil : AskPersonQuery.resolve(recalled, items: found, people: people)
        askedAboutPerson = person != nil
        if !focusedReader { services.signal?(AskSignal.kind(q, scope: scope, person: person != nil)) }
        let memory = services.memoryNotes?(q, person.map { [$0.display] + $0.names } ?? []) ?? []

        guard !found.isEmpty else {
            items = []
            lastRequest = nil
            previousTurn = nil
            notFoundPerson = person?.display
            state = .notFound
            return
        }

        // Load full text (mail body table, live read-only archived fetch, article/newsletter text, transcript) for
        // candidates that still need it, showing the working indicator meanwhile.
        if let loader = services.loadContent {
            state = .working(partial: "")
            let loaded = await loader(found, q)
            guard gen == generation, !Task.isCancelled else { return }
            // An item whose source the reader has since kept from AI never reaches the model.
            found.removeAll { loaded[$0.id] == AskItem.blockedContent }
            for i in found.indices {
                if let text = loaded[found[i].id], !text.isEmpty, text.count > found[i].content.count {
                    found[i].content = text
                }
            }
            guard !found.isEmpty else {
                items = []
                lastRequest = nil
                previousTurn = nil
                notFoundPerson = person?.display
                state = .notFound
                return
            }
        }

        items = found
        let request = AskRequest(question: q, items: found, scope: scope, now: now(), calendar: calendar,
                                 previous: focusedReader ? nil : prior, openItemID: openID, person: person,
                                 memory: memory)
        lastRequest = request
        state = .working(partial: "")
        guard let stream = services.ask?(request) else {
            state = .failed(Self.noModelText)
            return
        }
        let refs = request.refs
        var full = ""
        do {
            for try await partial in stream {
                guard gen == generation, !Task.isCancelled else { return }
                full = partial
                // Never the NOT_FOUND marker, whole or arriving in pieces (7 December 2026).
                state = .working(partial: AskPrompt.visibleAnswer(partial))
            }
            guard gen == generation, !Task.isCancelled else { return }
            // Not found only when the marker is the whole reply; a marker after an answer is taken out.
            var done = AskPrompt.isNotFound(full) ? "" : AskPrompt.stripNotFound(full)
            // The code check: a sentence naming the person never keeps a citation of someone else's item.
            if let person, !done.isEmpty {
                done = AskAttribution.check(done, items: found, person: person) ?? ""
            }
            if done.isEmpty {
                previousTurn = nil
                notFoundPerson = person?.display
                state = .notFound
            } else {
                let parsed = AskCitations.parse(done, refs: refs)
                let lookup = Dictionary(found.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                let citedItems = parsed.cited.compactMap { lookup[$0] }
                let keptItems = citedItems.isEmpty ? Array(found.prefix(4)) : citedItems
                previousTurn = AskPreviousTurn(question: q, answer: parsed.plain, citedIDs: parsed.cited, items: keptItems)
                state = .answered(parsed)
                proposeActions(question: q, answer: parsed, items: found)
            }
        } catch is CancellationError {
            return
        } catch {
            guard gen == generation else { return }
            state = .failed(Self.words(error))
        }
    }

    /// "Search X via Grok" for the last question.
    public func searchX() {
        guard let q = lastQuestion, x != .working else { return }
        let gen = generation
        Task { await runX(q, generation: gen) }
    }

    private func runX(_ q: String, generation gen: Int) async {
        guard let search = services.xSearch else { x = .done(.unavailable(GrokResearchRunner.xUnavailable)); return }
        x = .working
        let r = await search(q)
        guard gen == generation, !Task.isCancelled else { return }
        x = .done(r)
    }

    /// Merges the previous turn's source items with fresh retrieval for a follow-up. Follow-ups ("what does he say
    /// about X?", "draft a follow-up", "when was that?") lead with the previous sources; fresh keyword queries lead
    /// with the newly matched items. Either way the previous sources always stay within `cap` (7 December 2026: a
    /// follow-up's fresh matches filled all twelve places and pushed the item out, so the model lost its address).
    static func mergeFollowUp(question: String, found: [AskItem], prior: AskPreviousTurn, cap: Int) -> [AskItem] {
        let priorLeads = found.isEmpty || AskRetrieval.isFollowUp(question)
        let kept = Array(prior.items.prefix(cap))
        let keptIDs = Set(kept.map(\.id))
        let fresh = found.filter { !keptIDs.contains($0.id) }
        let room = max(0, cap - kept.count)
        let combined = priorLeads ? (kept + fresh) : (Array(fresh.prefix(room)) + kept)
        var seen = Set<String>()
        var out: [AskItem] = []
        for item in combined where seen.insert(item.id).inserted {
            out.append(item)
            if out.count >= cap { break }
        }
        return out
    }

    /// Clears the answer, cancels any running request, forgets the previous turn and empties the field.
    public func clear() {
        forgetResult()
        question = ""
        focusOpenItem = false
    }

    /// The reader now shows `id` (7 December 2026). An answer asked about another item with "This mail" on is
    /// forgotten, with its follow-up memory and any run still writing, so it never shows under the new item's chip.
    /// The field's text and the "This mail" focus stay. Closing the reader (nil) keeps the answer.
    public func openItemChanged(to id: String?) {
        guard let id, let asked = resultOpenItemID, asked != id else { return }
        forgetResult()
    }

    private func forgetResult() {
        generation += 1
        pendingEmail = nil
        pendingReply = nil
        pendingForward = nil
        pendingClarify = nil
        resetActions()
        resetTeach()
        plan = nil
        routerHint = nil
        inFlight?.cancel()
        inFlight = nil
        state = .idle
        items = []
        previousTurn = nil
        x = nil
        lastQuestion = nil
        resultOpenItemID = nil
        notFoundPerson = nil
        askedAboutPerson = false
    }

    static func isClarifyCancel(_ s: String) -> Bool {
        let clean = s.trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ".!?")))
        return clean.range(of: #"^(?:cancel|never\s+mind|nvm|stop)$"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func words(_ error: any Error) -> String { AskEngine.describe(error) }
}
