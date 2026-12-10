// The Omnibar's action engine (slice 2, 9 December 2026; docs/proposals/2026-12-09-omnibar-actions-and-whimsy-fable.md
// §2–3). A dump that the catalog's gate takes (`OmnibarActionCatalog.gate`) makes one model call; the answer is checked
// in CounterphaseCore, every mail filter is resolved on this Mac (`OmnibarMailResolver`), and what is left becomes one
// card in the Ask answer slot (`OmnibarActionCard`), one row per kind. Nothing runs until the reader clicks a row's
// button; each row runs through the writers that already exist:
//   - Archive: Mail's guarded batch archive (`MailActions.archiveAll`), with Undo (the receipt, or Z);
//   - Track: `FollowUpCenter`'s chooser path, committed with the asked check-in day, as Track and archive;
//   - Read later: the Reading list's save plus Mail's set-aside, one receipt for the batch, with Undo;
//   - an email: New message, filled; never sent from here;
//   - events and reminders: the review sheet, where Add is the reader's.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail

/// What one confirmed row did, and how to take it back.
public struct OmnibarExecution {
    public var line: String
    public var ok: Bool
    /// Nil: nothing to undo (a draft opened, a failure).
    public var undo: (@MainActor () async -> String)?

    public init(line: String, ok: Bool, undo: (@MainActor () async -> String)? = nil) {
        self.line = line; self.ok = ok; self.undo = undo
    }
}

/// The model call, the names it may see, the inbox to resolve against and the executors. Set by the shell and the
/// runtime; nil executors leave that kind out of every card.
@MainActor
public final class OmnibarActionEngine {
    /// Which route backs the assistant model right now (determines on-device word floor and Apple Intelligence guard).
    public enum RouteMode: Equatable, Sendable {
        case hosted
        case local
        case appleOnDevice
        case none
    }

    /// The one parse call (the runtime's "Summaries and drafts" route). Nil: no model, local readers only.
    public var propose: (@Sendable (OmnibarActionRequest) async -> String?)?
    /// Which kind of model backs `propose`. Read live so Settings changes take effect immediately.
    public var routeMode: @MainActor () -> RouteMode = { .hosted }
    /// Calendar and reminder list names, for the prompt.
    public var names: @MainActor () -> (calendars: [String], lists: [String]) = { ([], []) }
    /// The live inbox (in the shown accounts) the filters resolve against.
    public var mailItems: @MainActor () -> [MailItem] = { [] }
    /// The mail currently open in Mail's reader, if any (for "archive this"; never sent to the model).
    public var openMailItem: @MainActor () -> MailItem? = { nil }
    /// The live items currently in Feeds (already-archived items are never here).
    public var feedItems: @MainActor () -> [SocialItem] = { [] }
    /// The feed item currently open in Feeds' reader, if any (never sent to the model).
    public var openFeedItem: @MainActor () -> SocialItem? = { nil }
    /// Quick Add's day-part defaults (morning, afternoon, evening) for vague times like "in the af".
    public var quickAddSettings: @MainActor () -> QuickAddSettings = { QuickAddSettings() }
    public var archive: (@MainActor ([MailItem]) async -> OmnibarExecution)?
    public var archiveFeed: (@MainActor ([SocialItem], String?) async -> OmnibarExecution)?
    public var track: (@MainActor (MailItem, OmnibarMailProposal) async -> OmnibarExecution)?
    public var readLater: (@MainActor ([MailItem]) async -> OmnibarExecution)?
    public var readLaterFeed: (@MainActor ([SocialItem]) async -> OmnibarExecution)?
    public var reviewAgenda: (@MainActor (AgendaExtraction) -> Void)?
    public var openDraft: (@MainActor (OmnibarDraftProposal) -> Void)?
    /// Content-free audit lines ("omnibar:route lane=model_first intent=do mail=1", "omnibar:confirmed archive 4").
    public var log: @MainActor (String) -> Void = { _ in }
    /// The last request sent to the model (tests check that no mail or feed content is in it).
    public private(set) var lastRequest: OmnibarActionRequest?
    /// The once-a-session on-device fallback hint has already been shown.
    private var shownLocalFallbackHint = false

    public init() {}

    /// Two clarify turns at most on hosted models, one on the built-in on-device model.
    public var maxClarifyTurns: Int {
        routeMode() == .local ? OmnibarActionCatalog.maxClarifyTurnsLocal : OmnibarActionCatalog.maxClarifyTurnsHosted
    }

    /// Returns true at most once per session so the on-device fallback hint is never repeated.
    func consumeLocalFallbackHint() -> Bool {
        guard !shownLocalFallbackHint else { return false }
        shownLocalFallbackHint = true
        return true
    }

    public enum Outcome {
        /// One card to confirm.
        case card(OmnibarPlanModel)
        /// Agenda items only (no mail/drafts/refusals): opens the review sheet directly, or quick-add card when single.
        case agenda(AgendaExtraction)
        /// One missing detail: ask a short bounded question with up to three quick-reply chips.
        case clarify(OmnibarClarify)
        /// The model classified the words as a question or search: fall cleanly through to Ask Q&A.
        case ask
        /// One plain line, no card ("No newsletters from today in your inbox.", "Open the mail first.", a refusal).
        case line(String)
        /// The model failed, timed out, or returned nothing valid: try local readers, then Ask.
        case unreadable
        /// No model set up.
        case unavailable
    }

    /// Reads the words into an outcome. The model sees the words, the date, the names, whether an item is open,
    /// and any prior clarify Q&As; never mail or feed content.
    public func plan(for words: String, scope: AskScope, clarifications: [OmnibarClarifyTurn] = [], now: Date, calendar: Calendar) async -> Outcome {
        guard let propose else { return .unavailable }
        let n = names()
        let hasOpen = scope == .feed ? (openFeedItem() != nil) : (openMailItem() != nil)
        let request = OmnibarActionRequest(words: words, now: now, timeZone: calendar.timeZone, page: scope,
                                           calendars: n.calendars, lists: n.lists, hasOpenItem: hasOpen,
                                           clarifications: clarifications)
        lastRequest = request
        guard let reply = await propose(request), var plan = OmnibarActionCatalog.parse(reply, now: now, calendar: calendar) else {
            log("omnibar:route lane=model_first intent=unreadable")
            return .unreadable
        }
        switch plan.intent {
        case .ask:
            log("omnibar:route lane=model_first intent=ask")
            return .ask
        case .unsupported:
            log("omnibar:route lane=model_first intent=unsupported")
            return .line(OmnibarActionCatalog.notAllowedLine)
        case .clarify:
            guard let c = plan.clarify else {
                log("omnibar:route lane=model_first intent=unreadable")
                return .unreadable
            }
            log("omnibar:route lane=model_first intent=clarify turn=\(clarifications.count + 1)")
            return .clarify(c)
        case .do:
            break
        }
        let allWords = ([words] + clarifications.map(\.answer)).joined(separator: " ")
        if !plan.agenda.isEmpty {
            plan.agenda = OmnibarActionCatalog.applyDayPartDefaults(plan.agenda, words: allWords, settings: quickAddSettings())
        }
        // A clause asking to delete or send (in the original words or any clarify answer) is refused even when the
        // model quietly left it out.
        let combinedClauses = OmnibarActionCatalog.clauses(words)
            + clarifications.flatMap { OmnibarActionCatalog.clauses($0.answer) }
            + OmnibarActionCatalog.clauses(allWords)
        if combinedClauses.contains(where: OmnibarActionCatalog.isForbiddenMailCommand) {
            plan.refused.append(OmnibarRefusal(tool: "words", reason: .notAllowed))
        }
        if plan.mail.isEmpty, plan.drafts.isEmpty, plan.refused.isEmpty, !plan.agenda.isEmpty {
            log("omnibar:route lane=model_first intent=do agenda=\(plan.agenda.events.count + plan.agenda.reminders.count)")
            return .agenda(plan.agenda)
        }
        if plan.isEmpty, plan.refused.isEmpty {
            log("omnibar:route lane=model_first intent=do empty=1")
            return .unreadable
        }
        log("omnibar:route lane=model_first intent=do mail=\(plan.mail.count) drafts=\(plan.drafts.count) agenda=\(plan.agenda.events.count + plan.agenda.reminders.count)")
        return build(plan, scope: scope, words: allWords, now: now, calendar: calendar)
    }

    /// The card for a checked plan: filters resolved locally against Mail and/or Feeds now, so the ids are fixed.
    public func build(_ plan: OmnibarActionPlan, scope: AskScope = .mail, words: String = "", now: Date, calendar: Calendar) -> Outcome {
        var rows: [OmnibarPlanModel.Row] = []
        var notes: [String] = []
        if !plan.agenda.isEmpty, reviewAgenda != nil {
            rows.append(.init(id: rows.count, kind: .agenda(plan.agenda)))
        }
        let inbox = plan.mail.isEmpty ? [] : mailItems()
        let openMail = plan.mail.isEmpty ? nil : openMailItem()
        let feeds = plan.mail.isEmpty ? [] : feedItems()
        let openFeed = plan.mail.isEmpty ? nil : openFeedItem()

        func resolve(_ p: OmnibarMailProposal, in place: OmnibarPlace) -> OmnibarPlanModel.Row? {
            switch place {
            case .mail:
                let match = OmnibarMailResolver.resolve(p.filter, in: inbox, now: now, calendar: calendar, openItem: openMail)
                guard !match.isEmpty else { return nil }
                let candidates = match.mails.enumerated().map { i, m -> OmnibarPlanModel.Candidate in
                    switch p.tool {
                    case .archiveMail:
                        let refusal = MailPresentation.archiveRefusal(m)
                        return .init(target: .mail(m), ticked: refusal == nil, refusal: refusal)
                    case .trackMail:
                        return .init(target: .mail(m), ticked: i == 0, refusal: nil)       // one conversation: the newest
                    default:
                        return .init(target: .mail(m), ticked: true, refusal: nil)
                    }
                }
                return .init(id: 0, kind: .mail(p), candidates: candidates, total: match.total)
            case .feeds:
                let match = OmnibarFeedResolver.resolve(p.filter, in: feeds, now: now, calendar: calendar, openItem: openFeed)
                guard !match.isEmpty else { return nil }
                let candidates = match.items.map { OmnibarPlanModel.Candidate(target: .feed($0), ticked: true, refusal: nil) }
                return .init(id: 0, kind: .feed(p), candidates: candidates, total: match.total)
            }
        }

        for p in plan.mail {
            let (rawFirst, rawFallback) = p.filter.places(page: scope, tool: p.tool)
            let first = rawFirst.filter { executes(p.tool, in: $0) }
            let fallback = rawFallback.filter { executes(p.tool, in: $0) }
            guard !first.isEmpty || !fallback.isEmpty else { continue }

            if p.filter.this {
                if first == [.mail], openMail == nil {
                    notes.append(OmnibarCardCopy.openMailFirst)
                    continue
                }
                if first == [.feeds], openFeed == nil {
                    notes.append(OmnibarCardCopy.openFeedFirst)
                    continue
                }
            }

            let hits = first.compactMap { resolve(p, in: $0) }
            if !hits.isEmpty {
                for var hit in hits {
                    hit.id = rows.count
                    rows.append(hit)
                }
            } else if let other = fallback.first, var fallbackRow = resolve(p, in: other) {
                fallbackRow.id = rows.count
                fallbackRow.isFallback = true
                rows.append(fallbackRow)
                if let asked = first.first {
                    notes.append(OmnibarCardCopy.foundElsewhere(p, asked: asked, found: other, words: words))
                }
            } else {
                notes.append(OmnibarCardCopy.nothingMatched(p, looked: first + fallback, words: words))
            }
        }
        if openDraft != nil {
            for d in plan.drafts { rows.append(.init(id: rows.count, kind: .draft(d))) }
        }
        rows = Array(rows.prefix(OmnibarPlanModel.maxRows))
        if let line = plan.refusalLine { notes.append(line) }
        log("omnibar:proposed \(rows.count) refused \(plan.refused.count)")
        guard !rows.isEmpty else {
            // When the plan's only content is a tooBroad refusal, ask counterphase's fixed clarify question so the
            // reader can narrow it in one phrase instead of retyping everything.
            if plan.isEmpty, !plan.refused.isEmpty, plan.refused.allSatisfy({ $0.reason == .tooBroad }) {
                return .clarify(OmnibarClarify(question: OmnibarActionCatalog.tooBroadLine, options: []))
            }
            if let line = notes.first { return .line(line) }
            return .unreadable
        }
        return .card(OmnibarPlanModel(rows: rows, notes: notes, engine: self))
    }

    func executes(_ tool: OmnibarTool, in place: OmnibarPlace) -> Bool {
        switch (tool, place) {
        case (.archiveMail, .mail): archive != nil
        case (.archiveMail, .feeds): archiveFeed != nil
        case (.trackMail, .mail): track != nil
        case (.saveReadingList, .mail): readLater != nil
        case (.saveReadingList, .feeds): readLaterFeed != nil
        default: false
        }
    }

    /// Runs one confirmed row. Only ticked items that are still allowed, never more than the cap.
    func execute(_ row: OmnibarPlanModel.Row) async -> OmnibarExecution {
        switch row.kind {
        case .agenda(let a):
            guard let reviewAgenda else { return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false) }
            reviewAgenda(a)
            log("omnibar:confirmed agenda \(a.events.count + a.reminders.count)")
            return OmnibarExecution(line: OmnibarCardCopy.reviewOpened(a), ok: true)
        case .draft(let d):
            guard let openDraft else { return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false) }
            openDraft(d)
            log("omnibar:confirmed draft")
            return OmnibarExecution(line: OmnibarCardCopy.draftOpened, ok: true)
        case .mail(let p):
            let picked = Array(row.picked.prefix(OmnibarActionCatalog.mailCap))
            guard !picked.isEmpty else { return OmnibarExecution(line: OmnibarCardCopy.nothingTicked, ok: false) }
            log("omnibar:confirmed \(p.tool.wireKey) \(picked.count)")
            switch p.tool {
            case .archiveMail:
                return await archive?(picked) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            case .trackMail:
                return await track?(picked[0], p) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            case .saveReadingList:
                return await readLater?(picked) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            case .emailDraft, .agendaItems:
                return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            }
        case .feed(let p):
            let picked = Array(row.pickedFeed.prefix(OmnibarActionCatalog.mailCap))
            guard !picked.isEmpty else { return OmnibarExecution(line: OmnibarCardCopy.nothingTicked, ok: false) }
            log("omnibar:confirmed \(p.tool.wireKey)_feed \(picked.count)")
            switch p.tool {
            case .archiveMail:
                let label = OmnibarCardCopy.feedSource(picked)
                return await archiveFeed?(picked, label) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            case .saveReadingList:
                return await readLaterFeed?(picked) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            case .trackMail, .emailDraft, .agendaItems:
                return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
            }
        }
    }
}

// MARK: - The card's state

/// One card: one row per kind, each its own decision. Lives in `AskModel.plan` while it shows.
@MainActor @Observable
public final class OmnibarPlanModel {
    public static let maxRows = 4
    /// Mail rows show this many before "and 9 more".
    public static let shownMails = 5

    public struct Candidate: Identifiable, Hashable, Sendable {
        public enum Target: Hashable, Sendable {
            case mail(MailItem)
            case feed(SocialItem)
        }
        public var target: Target
        public var ticked: Bool
        /// Why this item cannot take the verb (listed unticked and greyed).
        public var refusal: String?

        public var id: Int64 {
            switch target {
            case .mail(let m): m.id
            case .feed(let f): f.id
            }
        }

        public var who: String {
            switch target {
            case .mail(let m): m.from
            case .feed(let f): f.sourceTitle.isEmpty ? f.creator : f.sourceTitle
            }
        }

        public var what: String {
            switch target {
            case .mail(let m): m.subject
            case .feed(let f): f.title
            }
        }

        public var ts: Timestamp {
            switch target {
            case .mail(let m): m.ts
            case .feed(let f): Timestamp(f.published.timeIntervalSince1970)
            }
        }

        public var mailItem: MailItem? {
            if case .mail(let m) = target { return m }
            return nil
        }

        public var feedItem: SocialItem? {
            if case .feed(let f) = target { return f }
            return nil
        }

        public init(target: Target, ticked: Bool, refusal: String? = nil) {
            self.target = target; self.ticked = ticked; self.refusal = refusal
        }

        public init(item: MailItem, ticked: Bool, refusal: String? = nil) {
            self.target = .mail(item); self.ticked = ticked; self.refusal = refusal
        }
    }

    public enum Kind: Equatable, Sendable {
        case agenda(AgendaExtraction)
        case mail(OmnibarMailProposal)
        case feed(OmnibarMailProposal)
        case draft(OmnibarDraftProposal)
    }

    public enum Status: Equatable, Sendable {
        case waiting
        case running
        /// The receipt ("Archived 4 newsletters").
        case done(String)
        case failed(String)
        /// Taken back ("Back in the inbox: 4").
        case undone(String)
        case dismissed
    }

    public struct Row: Identifiable, Equatable, Sendable {
        public var id: Int
        public var kind: Kind
        /// The exact items, fixed when the card appeared.
        public var candidates: [Candidate] = []
        /// How many matched before the cap.
        public var total = 0
        public var status: Status = .waiting
        public var expanded = false
        public var canUndo = false
        /// True when a named place had no matches and this row fell over to the other place.
        public var isFallback = false

        public var picked: [MailItem] { candidates.compactMap { $0.ticked && $0.refusal == nil ? $0.mailItem : nil } }
        public var pickedFeed: [SocialItem] { candidates.compactMap { $0.ticked && $0.refusal == nil ? $0.feedItem : nil } }
        public var pickedCount: Int { candidates.count { $0.ticked && $0.refusal == nil } }
        public var hasCandidates: Bool {
            switch kind {
            case .mail, .feed: true
            case .agenda, .draft: false
            }
        }
        public var isWaiting: Bool { status == .waiting }
        public var isSettled: Bool {
            switch status {
            case .waiting, .running: false
            default: true
            }
        }
    }

    public private(set) var rows: [Row]
    /// Plain lines under the rows: what matched nothing, what was refused.
    public let notes: [String]
    @ObservationIgnored let engine: OmnibarActionEngine
    @ObservationIgnored private var undos: [Int: @MainActor () async -> String] = [:]
    /// Rows in the order they finished, for Z.
    @ObservationIgnored private var finished: [Int] = []
    @ObservationIgnored private var task: Task<Void, Never>?
    /// Every row was dismissed: the card goes.
    @ObservationIgnored public var onEmpty: @MainActor () -> Void = {}

    init(rows: [Row], notes: [String], engine: OmnibarActionEngine) {
        self.rows = rows; self.notes = notes; self.engine = engine
    }

    /// "From what you said" over a card of several rows; nil for one.
    public var heading: String? { rows.count > 1 ? OmnibarCardCopy.heading : nil }
    /// The first row still waiting (⌘↩ runs it).
    public var nextWaiting: Row? { rows.first(where: \.isWaiting) }
    public var isFinished: Bool { rows.allSatisfy(\.isSettled) }
    public var isRunning: Bool { rows.contains { $0.status == .running } }

    public func row(_ id: Int) -> Row? { rows.first { $0.id == id } }

    /// A mail row's tick. Track keeps one conversation: ticking one unticks the rest.
    public func toggle(row id: Int, mail mailID: Int64) {
        guard let r = rows.firstIndex(where: { $0.id == id }), rows[r].isWaiting,
              let c = rows[r].candidates.firstIndex(where: { $0.id == mailID }), rows[r].candidates[c].refusal == nil else { return }
        if case .mail(let p) = rows[r].kind, p.tool == .trackMail {
            for i in rows[r].candidates.indices { rows[r].candidates[i].ticked = i == c }
        } else {
            rows[r].candidates[c].ticked.toggle()
        }
    }

    public func toggleExpanded(_ id: Int) {
        guard let r = rows.firstIndex(where: { $0.id == id }) else { return }
        rows[r].expanded.toggle()
    }

    /// The row's button: runs it. Nothing else on the card runs anything.
    public func confirm(_ id: Int) {
        guard let r = rows.firstIndex(where: { $0.id == id }), rows[r].isWaiting, !isRunning else { return }
        if rows[r].hasCandidates, rows[r].pickedCount == 0 { return }
        rows[r].status = .running
        let row = rows[r]
        let previous = task
        task = Task { [weak self] in
            await previous?.value
            guard let self else { return }
            let result = await self.engine.execute(row)
            self.finish(id, result)
        }
    }

    /// ⌘↩: the first row still waiting.
    public func confirmNext() {
        if let next = nextWaiting { confirm(next.id) }
    }

    private func finish(_ id: Int, _ result: OmnibarExecution) {
        guard let r = rows.firstIndex(where: { $0.id == id }) else { return }
        rows[r].status = result.ok ? .done(result.line) : .failed(result.line)
        if result.ok, let undo = result.undo {
            undos[id] = undo
            rows[r].canUndo = true
            finished.append(id)
        }
    }

    /// The row's ✕: dismissed, nothing done. The card goes when every row is dismissed.
    public func dismiss(_ id: Int) {
        guard let r = rows.firstIndex(where: { $0.id == id }), rows[r].isWaiting else { return }
        rows[r].status = .dismissed
        if rows.allSatisfy({ $0.status == .dismissed }) { onEmpty() }
    }

    /// The receipt's Undo.
    public func undo(_ id: Int) {
        guard let r = rows.firstIndex(where: { $0.id == id }), rows[r].canUndo, let undo = undos[id] else { return }
        undos[id] = nil
        finished.removeAll { $0 == id }
        rows[r].canUndo = false
        let previous = task
        task = Task { [weak self] in
            await previous?.value
            let line = await undo()
            guard let self, let r = self.rows.firstIndex(where: { $0.id == id }) else { return }
            self.rows[r].status = .undone(line)
        }
    }

    /// Z in the empty bar: takes back the row that finished last. False when there is nothing to take back.
    public func undoLast() -> Bool {
        guard let id = finished.last else { return false }
        undo(id)
        return true
    }

    /// Waits for the running row or undo (tests).
    public func settle() async {
        while let t = task {
            await t.value
            if task == t { break }
        }
    }
}

// MARK: - Ask's route

extension AskModel {
    /// The model-first catalog router in `ask` (after waiting-for-answer and exact single-clause readers; before Ask
    /// Q&A). True when the words were handled here: a card, a review sheet, a quick-add card, a plain line, or a
    /// refusal. False falls cleanly through to Ask Q&A.
    func routeCatalog(_ q: String, readsDump: Bool = true, generation gen: Int) async -> Bool {
        if let line = OmnibarActionCatalog.refusedOutright(q) {
            items = []
            previousTurn = nil
            state = .failed(line)
            return true
        }
        guard readsDump, let engine = catalogEngine else { return false }

        let mode: OmnibarActionEngine.RouteMode = engine.propose == nil ? .none : engine.routeMode()
        if mode == .none || mode == .appleOnDevice {
            engine.log("omnibar:route lane=local_only")
            if let direct = OmnibarActionCatalog.directMailProposal(q),
               presentCatalogOutcome(engine.build(OmnibarActionPlan(mail: [direct]), scope: scope, words: q, now: now(), calendar: calendar),
                                     original: q, turns: [], engine: engine) {
                items = []
                previousTurn = nil
                return true
            }
            if let dump = services.brainDump, OmnibarDumpGate.read(q) != nil,
               dump(q, { [weak self] words in self?.askAsQuestion(words) }) {
                items = []
                previousTurn = nil
                state = .idle
                services.signal?(.reminderEvent)
                return true
            }
            return false
        }

        let lane = OmnibarRoute.lane(q, local: mode == .local, appleOnDevice: false)
        guard lane == .modelFirst else {
            engine.log("omnibar:route lane=\(lane.rawValue)")
            return false
        }

        items = []
        previousTurn = nil
        state = .working(partial: OmnibarCardCopy.reading)
        let outcome = await engine.plan(for: q, scope: scope, now: now(), calendar: calendar)
        guard gen == generation, !Task.isCancelled else { return true }
        switch outcome {
        case .card, .line, .clarify:
            return presentCatalogOutcome(outcome, original: q, turns: [], engine: engine)
        case .agenda(let found):
            if presentAgendaDirect(found, engine: engine) { return true }
            state = .idle
            return false
        case .ask:
            state = .idle
            return false
        case .unreadable, .unavailable:
            if let direct = OmnibarActionCatalog.directMailProposal(q),
               presentCatalogOutcome(engine.build(OmnibarActionPlan(mail: [direct]), scope: scope, words: q, now: now(), calendar: calendar),
                                     original: q, turns: [], engine: engine) {
                return true
            }
            if OmnibarDumpGate.read(q) != nil {
                let fallbackAgenda = AgendaTextFallback.read(q, now: now(), calendar: calendar)
                if !fallbackAgenda.isEmpty, presentAgendaDirect(fallbackAgenda, engine: engine) { return true }
            }
            if mode == .local, engine.consumeLocalFallbackHint() {
                routerHint = OmnibarCardCopy.localFallbackHint
            }
            state = .idle
            return false
        }
    }

    /// Handles the reader's answer (chip click or typed text) to a pending `clarify` question.
    /// Returns true when handled here; false when `.ask` or fallback should ask `original + " " + answer` as a question.
    func routeClarifyReply(_ pending: PendingClarify, answer: String, generation gen: Int) async -> Bool {
        let combined = pending.original + " " + answer
        if let line = OmnibarActionCatalog.refusedOutright(answer) ?? OmnibarActionCatalog.refusedOutright(combined) {
            items = []
            previousTurn = nil
            state = .failed(line)
            return true
        }
        guard let engine = catalogEngine else { return false }
        let turns = pending.turns + [OmnibarClarifyTurn(question: pending.question, answer: answer)]
        items = []
        previousTurn = nil
        state = .working(partial: OmnibarCardCopy.reading)
        let outcome = await engine.plan(for: pending.original, scope: scope, clarifications: turns, now: now(), calendar: calendar)
        guard gen == generation, !Task.isCancelled else { return true }
        switch outcome {
        case .card, .line, .clarify:
            return presentCatalogOutcome(outcome, original: pending.original, turns: turns, engine: engine)
        case .agenda(let found):
            if presentAgendaDirect(found, engine: engine) { return true }
            state = .idle
            return false
        case .ask:
            state = .idle
            return false
        case .unreadable, .unavailable:
            if let direct = OmnibarActionCatalog.directMailProposal(combined),
               presentCatalogOutcome(engine.build(OmnibarActionPlan(mail: [direct]), scope: scope, words: combined, now: now(), calendar: calendar),
                                     original: pending.original, turns: turns, engine: engine) {
                return true
            }
            state = .idle
            return false
        }
    }

    private func presentCatalogOutcome(_ outcome: OmnibarActionEngine.Outcome, original: String, turns: [OmnibarClarifyTurn],
                                       engine: OmnibarActionEngine) -> Bool {
        switch outcome {
        case .card(let card):
            card.onEmpty = { [weak self, weak card] in
                guard let self, let card, self.plan === card else { return }
                self.plan = nil
            }
            plan = card
            state = .idle
            return true
        case .line(let line):
            state = .failed(line)
            return true
        case .clarify(let c):
            if turns.count >= engine.maxClarifyTurns {
                state = .failed(OmnibarCardCopy.clarifyGaveUp)
                return true
            }
            pendingClarify = PendingClarify(original: original, turns: turns, question: c.question, options: c.options)
            state = .idle
            return true
        case .agenda, .ask, .unreadable, .unavailable:
            return false
        }
    }

    private func presentAgendaDirect(_ found: AgendaExtraction, engine: OmnibarActionEngine) -> Bool {
        let total = found.events.count + found.reminders.count
        if total == 1, let quick = services.quickAdd?(),
           let draft = ShellModel.quickDraft(found, now: now(), calendar: calendar) {
            state = .idle
            services.signal?(.reminderEvent)
            quickAddRequest += 1
            quick.present(draft)
            return true
        }
        if let review = engine.reviewAgenda {
            state = .idle
            services.signal?(.reminderEvent)
            review(found)
            return true
        }
        return false
    }

    /// Z in the empty bar: a remembered sentence first, else the last row a card ran.
    public func undoLast() -> Bool {
        if rememberedNow != nil {
            Task { await undoRemember() }
            return true
        }
        return plan?.undoLast() ?? false
    }
}

// MARK: - Executors on the writers that exist

/// Carries a result out of a chained mailbox task.
@MainActor final class OmnibarBox<T> {
    var value: T?
}

extension MailViewModel {
    /// A card's Archive: exactly these mails, still in the inbox and allowed, one at a time through the guarded writer,
    /// with the progress toast Archive all has. Z, or the receipt's Undo, brings exactly them back.
    func archiveFromPlan(_ targets: [MailItem]) async -> OmnibarExecution {
        let fixed = Set(targets.prefix(OmnibarActionCatalog.mailCap).map(\.id))
        let live = items.filter { fixed.contains($0.id) && $0.inbox && MailPresentation.archiveRefusal($0) == nil }
        guard !live.isEmpty else { return OmnibarExecution(line: "Nothing left to archive there", ok: false) }
        followUps?.dismissNotice()
        let cat = OmnibarCardCopy.bulkCategory(live)
        let total = live.count
        let change = MailChange.action(.archive)
        if let openID, live.contains(where: { $0.id == openID }) { advanceFrom = openID }
        for t in live { overlay.add(change, to: t.id) }
        lastBulk = nil
        showBulk(HeldBulk.progress(0, of: total), tone: .working, canUndo: false)
        let actions = actions, overlay = overlay
        let box = OmnibarBox<BulkArchiveOutcome>()
        await chained { [weak self] in
            let out = await actions.archiveAll(live) { [weak self] done in
                self?.showBulk(HeldBulk.progress(done, of: total), tone: .working, canUndo: false)
            }
            for t in live { overlay.remove(change, from: t.id) }
            box.value = out
            guard let self else { return }
            let undoable = !out.undo.isEmpty
            self.lastBulk = undoable ? .archive(tokens: out.undo, cat: cat) : nil
            self.showBulk(HeldBulk.archived(out, cat: cat), tone: out.archived.isEmpty ? .failed : .done, canUndo: undoable)
        }.value
        let out = box.value ?? BulkArchiveOutcome(failed: live.map(\.id))
        let line = HeldBulk.archived(out, cat: cat)
        guard !out.undo.isEmpty else { return OmnibarExecution(line: line, ok: !out.archived.isEmpty) }
        let batch = HeldBulkUndo.archive(tokens: out.undo, cat: cat)
        return OmnibarExecution(line: line, ok: true) { [weak self] in
            await self?.undoPlanBatch(batch) ?? OmnibarCardCopy.tooLateToUndo
        }
    }

    /// A card's Read later: each mail saved to the Reading list (`save` returns how to take that save back), then all
    /// of them set aside in Counterphase with one receipt; the mailbox is not touched. Undo takes the saves back and
    /// shows the mail again.
    func readLaterFromPlan(_ targets: [MailItem], save: @MainActor (MailItem) -> (@MainActor () -> Void)?) async -> OmnibarExecution {
        let fixed = Set(targets.prefix(OmnibarActionCatalog.mailCap).map(\.id))
        let live = items.filter { fixed.contains($0.id) && $0.inbox }
        var saved: [MailItem] = []
        var takeBack: [@MainActor () -> Void] = []
        for m in live {
            guard let undo = save(m) else { continue }
            saved.append(m)
            takeBack.append(undo)
        }
        guard !saved.isEmpty else { return OmnibarExecution(line: "Could not save them to the Reading list.", ok: false) }
        let line = OmnibarCardCopy.savedLine(saved.count)
        let undoSaves: @MainActor () -> String = {
            for u in takeBack { u() }
            return OmnibarCardCopy.savedBackLine(saved.count)
        }
        let ids = saved.map(\.id)
        followUps?.dismissNotice()
        if let openID, ids.contains(openID) { advanceFrom = openID }
        for id in ids { overlay.add(.hidden, to: id) }
        lastBulk = nil
        asideUndo = undoSaves
        let actions = actions, overlay = overlay
        let box = OmnibarBox<HideReceipt>()
        await chained { [weak self] in
            do {
                let receipt = try await actions.hide(ids)
                box.value = receipt
                guard let self else { return }
                self.lastBulk = .aside(receipt)
                self.showBulk(line, tone: .done, canUndo: true)
            } catch {
                // Hiding is not available (a preview): the saves stand and the mail stays.
                for id in ids { overlay.remove(.hidden, from: id) }
                self?.asideUndo = nil
                self?.status = line
            }
        }.value
        guard let receipt = box.value else {
            return OmnibarExecution(line: line, ok: true) { undoSaves() }
        }
        return OmnibarExecution(line: line, ok: true) { [weak self] in
            await self?.undoPlanBatch(.aside(receipt)) ?? OmnibarCardCopy.tooLateToUndo
        }
    }

    /// The receipt's Undo: only while that batch is still what Z would take back, so it is never undone twice.
    func undoPlanBatch(_ batch: HeldBulkUndo) async -> String {
        guard lastBulk == batch else { return OmnibarCardCopy.tooLateToUndo }
        undoBulk()
        await waitForMailWrites()
        return bulkNotice?.text ?? "Undone"
    }
}

extension FollowUpCenter {
    /// A card's Track: the chooser's own path for one conversation, committed with the asked check-in (or the
    /// chooser's first choice), which archives the mail as W does. Undo while the Track toast is still the latest.
    func trackFromPlan(_ item: MailItem, mode: MailFollowUpMode?, days: Int?) -> OmnibarExecution {
        guard store != nil else { return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false) }
        begin(for: item)
        guard let d = draft else { return OmnibarExecution(line: "Could not track it", ok: false) }
        if let mode, d.mode != mode { flip() }
        let due: Date? = days.map { n in
            let day = calendar.date(byAdding: .day, value: n, to: calendar.startOfDay(for: now())) ?? now()
            return calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
        } ?? choices.first?.date
        guard let due else { cancel(); return OmnibarExecution(line: "Could not track it", ok: false) }
        commit(due: due)
        guard let n = notice, n.kind == .tracked, n.tracker.msgID == item.mid else {
            return OmnibarExecution(line: status.isEmpty ? "Could not track it" : status, ok: false)
        }
        let serial = n.serial
        return OmnibarExecution(line: n.line, ok: true) { [weak self] in
            guard let self, self.notice?.serial == serial else { return OmnibarCardCopy.tooLateToUndo }
            self.undo()
            return self.status
        }
    }
}
