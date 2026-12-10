// Quick add in Upcoming (owner, 3 December 2026): type "remind me to call mum on Friday" or "lunch with Mike on
// Wednesday" in the field at the top (⌘N). The model reads it (QuickAddEngine, on the summaries route); when something
// essential is missing it asks one short question at a time with quick-pick chips, inline; for an event it first looks
// in mail on this Mac for a booking or invitation that day and offers its time and place, citing it. Nothing is added
// until the card's Add; then it goes to the default calendar, Reminders list or task app (Settings → Upcoming), shows
// in Upcoming at once, and Undo (Z) removes it again.

import Foundation
import Observation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

// MARK: - Services

/// Reads the request with the model. The app's goes to the summaries route; tests answer with fixed JSON.
public protocol QuickAddInterpreting: Sendable {
    func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation
}

public struct NoQuickAddInterpreter: QuickAddInterpreting {
    public init() {}
    public func interpret(_ text: String, now: Date, calendar: Calendar) async -> QuickAddInterpretation { .unavailable }
}

/// Mail (and notes) on this Mac that might hold a booking or invitation for the request. Matched locally; never sent
/// to a model.
public protocol QuickAddContextSearching: Sendable {
    func hits(for intent: QuickAddIntent) async -> [QuickAddContextHit]
}

public struct NoQuickAddContext: QuickAddContextSearching {
    public init() {}
    public func hits(for intent: QuickAddIntent) async -> [QuickAddContextHit] { [] }
}

/// The store's mail through the search index (Mail/MailSearch.swift): the people named, the title's words and booking
/// words, in the last 60 days, newest first.
public struct StoreQuickAddContext: QuickAddContextSearching {
    let store: CounterphaseStore
    let now: @Sendable () -> Date
    public static let days = 60
    public static let limit = 40

    public init(store: CounterphaseStore, now: @escaping @Sendable () -> Date = { Date() }) { self.store = store; self.now = now }

    public func hits(for intent: QuickAddIntent) async -> [QuickAddContextHit] {
        let terms = QuickAddContext.searchTerms(intent).compactMap(StoreMailSearchIndex.ftsQuery)
        guard !terms.isEmpty else { return [] }
        let since = Int(now().timeIntervalSince1970) - Self.days * 86_400
        let match = terms.joined(separator: " OR ")
        return (try? await store.db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.id, m.mid, m.ts, COALESCE(m.from_name, '') AS name, COALESCE(m.from_addr, '') AS addr,
                       COALESCE(m.subject, '') AS subject, COALESCE(substr(b.text, 1, 6000), m.snippet, '') AS text
                FROM search_fts f JOIN message m ON m.id = f.rowid LEFT JOIN body b ON b.msg_id = m.id
                WHERE search_fts MATCH ? AND m.ts >= ?
                ORDER BY m.ts DESC LIMIT ?
                """, arguments: [match, since, Self.limit]).map { r in
                let name: String = r["name"], addr: String = r["addr"]
                return QuickAddContextHit(id: r["mid"], sender: name.isEmpty ? addr : name, subject: r["subject"], text: r["text"],
                                          date: Date(timeIntervalSince1970: TimeInterval(r["ts"] as Int)))
            }
        }) ?? []
    }
}

/// Settings → Upcoming, kept in the store (`QuickAddSettings.key`); tests keep them in memory.
@MainActor public protocol QuickAddSettingsStoring: AnyObject {
    func load() -> QuickAddSettings
    func save(_ settings: QuickAddSettings)
}

@MainActor public final class MemoryQuickAddSettings: QuickAddSettingsStoring {
    public var settings: QuickAddSettings
    public init(_ settings: QuickAddSettings = QuickAddSettings()) { self.settings = settings }
    public func load() -> QuickAddSettings { settings }
    public func save(_ settings: QuickAddSettings) { self.settings = settings }
}

@MainActor public final class StoreQuickAddSettings: QuickAddSettingsStoring {
    let store: CounterphaseStore
    public init(store: CounterphaseStore) { self.store = store }
    public func load() -> QuickAddSettings { (try? store.setting(QuickAddSettings.key, as: QuickAddSettings.self)) ?? QuickAddSettings() }
    public func save(_ settings: QuickAddSettings) { try? store.setSetting(QuickAddSettings.key, json: settings) }
}

/// Where Add puts the card's item.
public enum QuickAddDestination: Sendable, Hashable {
    /// A calendar; nil is Calendar's default.
    case calendar(String?)
    /// A Reminders list; nil is Reminders' default.
    case reminders(String?)
    /// A connected task app (Things, Todoist), through Task apps.
    case task(TaskAppKind)
}

// MARK: - The model

@MainActor @Observable
public final class QuickAddModel {
    public enum Phase: Equatable, Sendable {
        case idle
        /// The model is reading the request (WorkingDots).
        case thinking
        /// Looking in mail for a booking or invitation.
        case looking
        case asking(QuickAddQuestion)
        /// The confirmation card.
        case confirming
        case adding
        case added(Added)
    }

    public struct Added: Equatable, Sendable {
        public var title: String
        public var line: String
        /// The new item's identifier when Undo can remove it (Calendar and Reminders); nil for a task app.
        public var undoID: String?
        public var kind: QuickAddKind
        public var day: Date?
    }

    /// One line of the mini-conversation: what was asked, what was answered.
    public struct Turn: Equatable, Sendable, Identifiable {
        public var id: Int
        public var text: String
        public var mine: Bool
    }

    /// The field at the top of Upcoming.
    public var text = ""
    /// The follow-up's answer field.
    public var answer = ""
    public private(set) var phase: Phase = .idle
    /// The request as typed (the field clears once it is read).
    public private(set) var request = ""
    public private(set) var intent: QuickAddIntent?
    /// A booking or invitation found in mail for an event.
    public private(set) var suggestion: QuickAddSuggestion?
    public private(set) var turns: [Turn] = []
    /// The confirmation card; its fields are edited in place.
    public var draft: QuickAddDraft?
    /// The mail or article the request is about, when it came from that item's Ask.
    @ObservationIgnored public private(set) var itemContext: QuickAddItemContext?
    public var destination: QuickAddDestination = .calendar(nil)
    public private(set) var settings: QuickAddSettings
    public private(set) var calendars: [CalendarChoice] = []
    public private(set) var lists: [ReminderListChoice] = []
    /// A short line under the field: what happened, or why not.
    public private(set) var note = ""
    /// Bumped to put the keyboard in the field (⌘N) or in the answer field ("A time…").
    public private(set) var focusRequest = 0
    public private(set) var answerFocusRequest = 0

    @ObservationIgnored let interpreter: any QuickAddInterpreting
    @ObservationIgnored let context: any QuickAddContextSearching
    @ObservationIgnored let writer: (any QuickAddWriting)?
    @ObservationIgnored let settingsStore: any QuickAddSettingsStoring
    /// Connected task apps (Task apps), for a reminder's destination.
    @ObservationIgnored public var taskApps: @MainActor () -> [TaskAppKind] = { [] }
    /// Adds a confirmed to-do to a task app; returns its line ("Added to Things."). Set by the runtime.
    @ObservationIgnored public var addTask: (@MainActor (TaskDraft) async throws -> String)?
    /// Something was added or undone: Upcoming reads again and shows the day.
    @ObservationIgnored public var changed: @MainActor (QuickAddKind, Date?) async -> Void = { _, _ in }
    @ObservationIgnored public var now: @MainActor () -> Date
    @ObservationIgnored public let calendar: Calendar
    @ObservationIgnored private var asked: Set<QuickAddField> = []
    @ObservationIgnored private var lookedUp = false
    @ObservationIgnored private var usedContext = false
    @ObservationIgnored private var turnSerial = 0
    @ObservationIgnored private var loadedDestinations = false
    @ObservationIgnored private var generation = 0
    /// The step in flight, so tests can wait for it.
    @ObservationIgnored public private(set) var pending: Task<Void, Never>?

    public init(interpreter: any QuickAddInterpreting, context: any QuickAddContextSearching = NoQuickAddContext(),
                writer: (any QuickAddWriting)?, settings: any QuickAddSettingsStoring, calendar: Calendar = .current,
                now: @escaping @MainActor () -> Date = { Date() }) {
        self.interpreter = interpreter; self.context = context; self.writer = writer; self.settingsStore = settings
        self.calendar = calendar; self.now = now
        self.settings = settings.load()
    }

    public var isActive: Bool { phase != .idle }
    public var canUndo: Bool { if case .added(let a) = phase { a.undoID != nil } else { false } }
    public var question: QuickAddQuestion? { if case .asking(let q) = phase { q } else { nil } }

    /// ⌘N: the keyboard goes to the field.
    public func focus() { focusRequest += 1 }

    /// Waits for the step in flight (and any it started).
    public func settle() async {
        var last: Task<Void, Never>?
        while let p = pending, p != last { last = p; await p.value }
    }

    // MARK: Reading the request

    /// ↵ in the field. `item` is the mail or article the request was made about (Ask about this item): it titles the
    /// card when the words name nothing, stands in for "this" and gives the notes their source line. It is applied on
    /// this Mac once the request is read; none of the item goes to the model for it.
    public func submit(about item: QuickAddItemContext? = nil) {
        let typed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return }
        reset()
        itemContext = item
        note = ""
        request = typed
        text = ""
        record(typed, mine: true)
        phase = .thinking
        loadDestinations()
        let g = generation, now = now(), calendar = calendar, interpreter = interpreter
        pending = Task { [weak self] in
            let result = await interpreter.interpret(typed, now: now, calendar: calendar)
            guard let self, g == self.generation else { return }
            switch result {
            case .intent(let i): self.intent = i
            case .unavailable, .refused, .failed:
                self.intent = QuickAddFallback.intent(typed, now: now, calendar: calendar)
                if case .failed(let why) = result { self.note = "\(why); read it without the model" }
                else if result == .unavailable { self.note = "No assistant model is set up; read it without one" }
            }
            guard self.intent != nil else { self.phase = .idle; self.note = "Could not read that"; return }
            if let item, let read = self.intent { self.intent = item.apply(read) }
            self.advance()
        }
    }

    /// Esc, ✕ or Cancel: back to the empty field. Nothing is added.
    public func cancel() {
        reset()
        note = ""
    }

    private func reset() {
        generation += 1
        pending = nil
        phase = .idle
        request = ""; answer = ""
        intent = nil; suggestion = nil; draft = nil
        turns = []
        asked = []; lookedUp = false; usedContext = false
        itemContext = nil
    }

    private func record(_ line: String, mine: Bool) {
        turnSerial += 1
        turns.append(Turn(id: turnSerial, text: line, mine: mine))
    }

    /// The next step: look in mail (events), ask (something essential missing), or show the card.
    func advance() {
        guard let intent else { return }
        if intent.kind == .event, intent.day != nil, !lookedUp, intent.time == nil || intent.place.isEmpty {
            lookedUp = true
            phase = .looking
            let g = generation, context = context, calendar = calendar
            pending = Task { [weak self] in
                let hits = await context.hits(for: intent)
                guard let self, g == self.generation else { return }
                if let s = QuickAddContext.match(intent, hits: hits, calendar: calendar) {
                    self.suggestion = s
                    self.phase = .asking(QuickAddQuestion(field: .context, text: s.line + ". Use it?", chips: [
                        QuickAddChip("Use it", .useContext, help: "Fill the time and place from it"),
                        QuickAddChip("No", .ignoreContext, help: "Ask me instead"),
                    ]))
                } else {
                    self.advance()
                }
            }
            return
        }
        if let q = QuickAddPlanner.next(intent, asked: asked, settings: settings, now: now(), calendar: calendar) {
            phase = .asking(q)
            return
        }
        showCard()
    }

    // MARK: Answers

    /// A chip.
    public func choose(_ chip: QuickAddChip) {
        guard let q = question else { return }
        if chip.answer == .typeIt { answerFocusRequest += 1; return }
        apply(chip.answer, to: q, label: chip.label)
    }

    /// ↵ in the answer field: read on this Mac first ("12:30", "Tuesday", a place); otherwise the model reads the
    /// request again with the answer, and only what was missing is taken from it.
    public func submitAnswer() {
        guard let q = question else { return }
        let typed = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return }
        let local: QuickAddAnswer? = switch q.field {
        case .day: QuickAddTyped.day(typed, now: now(), calendar: calendar).map { .day($0) }
        case .time: QuickAddTyped.time(typed)
        case .place: .place(QuickAddPrompt.oneLine(typed, max: 120))
        case .context: ["yes", "y", "ok", "sure", "use it"].contains(typed.lowercased()) ? .useContext : .ignoreContext
        }
        answer = ""
        if let local { apply(local, to: q, label: typed); return }
        record(q.text, mine: false)
        record(typed, mine: true)
        phase = .thinking
        let g = generation, now = now(), calendar = calendar, interpreter = interpreter
        let combined = "\(request). \(q.text) \(typed)"
        pending = Task { [weak self] in
            let result = await interpreter.interpret(combined, now: now, calendar: calendar)
            guard let self, g == self.generation, var intent = self.intent else { return }
            if case .intent(let more) = result {
                intent = intent.filling(from: more)
                self.intent = intent
                self.asked.insert(q.field)
                self.note = ""
            } else {
                self.note = q.field == .time ? "Could not read that time; try 12:30 or 7pm" : "Could not read that"
            }
            self.advance()
        }
    }

    private func apply(_ a: QuickAddAnswer, to q: QuickAddQuestion, label: String) {
        guard var intent else { return }
        switch a {
        case .day(let d): intent.day = d
        case .time(let t): intent.time = t; intent.moment = nil
        case .moment(let m): intent.moment = m; intent.time = nil
        case .allDay: intent.allDay = true
        case .place(let p): intent.place = p
        case .skip: break
        case .typeIt: return
        case .useContext:
            if let s = suggestion {
                if intent.time == nil, let t = s.time { intent.time = t; intent.moment = nil }
                if intent.place.isEmpty, !s.place.isEmpty { intent.place = s.place }
                usedContext = true
            }
        case .ignoreContext: suggestion = nil
        }
        record(q.text, mine: false)
        record(label, mine: true)
        asked.insert(q.field)
        self.intent = intent
        note = ""
        advance()
    }

    // MARK: The card

    private func showCard() {
        guard let intent else { return }
        let notes = [usedContext ? (suggestion?.line ?? "") : "", itemContext?.notes ?? ""].filter { !$0.isEmpty }.joined(separator: "\n")
        draft = QuickAddDraft.make(intent, settings: settings, now: now(), calendar: calendar, notes: notes)
        destination = defaultDestination(for: intent.kind)
        phase = .confirming
    }

    /// A card prefilled from elsewhere (an action under an Ask answer), shown for checking exactly like one that was
    /// typed: every field can be edited, and nothing is added until Add.
    public func present(_ prefilled: QuickAddDraft) {
        reset()
        note = ""
        loadDestinations()
        var d = prefilled
        if d.alert == .calendarDefault { d.alert = settings.defaultEventAlert }
        draft = d
        destination = defaultDestination(for: d.kind)
        phase = .confirming
    }

    /// Sets a time on the current draft (enabling `hasDate` and `hasTime` so Reminders gets an `EKAlarm`).
    public func setDraftTime(_ clock: ClockTime) {
        guard var d = draft else { return }
        let base = d.hasDate ? d.start : now()
        d.hasDate = true
        d.hasTime = true
        d.start = clock.on(TaskDay(base, calendar: calendar), calendar: calendar) ?? base
        draft = d
    }

    /// The card's Reminder | Event switch.
    public func setKind(_ kind: QuickAddKind) {
        guard var d = draft, d.kind != kind else { return }
        d.kind = kind
        if kind == .event, !d.hasDate { d.hasDate = true; d.start = calendar.startOfDay(for: now()) }
        draft = d
        destination = defaultDestination(for: kind)
    }

    public func defaultDestination(for kind: QuickAddKind) -> QuickAddDestination {
        if kind == .event { return .calendar(settings.calendarID) }
        if let app = settings.taskApp, taskApps().contains(app) { return .task(app) }
        return .reminders(settings.reminderListID)
    }

    /// The card's destination menu: calendars for an event; Reminders lists and connected task apps for a reminder.
    public func destinations(for kind: QuickAddKind) -> [(QuickAddDestination, String)] {
        if kind == .event {
            return [(.calendar(nil), "Default calendar")] + calendars.map { (.calendar($0.id), $0.title) }
        }
        return [(.reminders(nil), "Default list")] + lists.map { (.reminders($0.id), $0.title) }
            + taskApps().map { (.task($0), $0.title) }
    }

    /// The card's menu rows: each destination, whether the card has it now, and whether it is the default chosen in
    /// Settings → Upcoming (named so, since the card starts there).
    public func destinationChoices(for kind: QuickAddKind) -> [(destination: QuickAddDestination, title: String, chosen: Bool)] {
        let standard = defaultDestination(for: kind)
        return destinations(for: kind).map { d, title in
            (d, d == standard && d != .reminders(nil) && d != .calendar(nil) ? title + " (your default)" : title, d == destination)
        }
    }

    public func destinationTitle(_ d: QuickAddDestination) -> String {
        switch d {
        case .calendar(nil): calendars.first.map { "\($0.title) (default)" } ?? "Calendar"
        case .calendar(let id?): calendars.first { $0.id == id }?.title ?? "Calendar"
        case .reminders(nil): lists.first.map { "\($0.title) (default)" } ?? "Reminders"
        case .reminders(let id?): lists.first { $0.id == id }?.title ?? "Reminders"
        case .task(let app): app.title
        }
    }

    public var canAdd: Bool { phase == .confirming && (draft?.isValid ?? false) }

    /// The only way anything is created: the card's Add or ⌘↩, once.
    public func add() {
        guard canAdd, let d = draft else { return }
        let dest = destination, calendar = calendar, writer = writer, addTask = addTask
        let title = d.cleanTitle
        phase = .adding
        note = ""
        let g = generation
        pending = Task { [weak self] in
            do {
                var undoID: String?
                let place: String
                switch dest {
                case .calendar(let id):
                    guard let writer else { throw QuickAddWriteError.notAccepted("Calendar is not available here.") }
                    let start = d.hasTime ? d.start : calendar.startOfDay(for: d.start)
                    let end = d.hasTime ? d.end : (calendar.date(byAdding: .day, value: 1, to: start) ?? start)
                    undoID = try await writer.addEvent(NewEvent(title: title, start: start, end: end, allDay: !d.hasTime, location: d.place,
                                                                notes: d.notes, calendarID: id, alert: d.alert))
                    place = self?.destinationTitle(dest) ?? "Calendar"
                case .reminders(let id):
                    guard let writer else { throw QuickAddWriteError.notAccepted("Reminders is not available here.") }
                    undoID = try await writer.addReminder(NewReminder(title: title, due: d.hasDate ? d.start : nil, timed: d.hasDate && d.hasTime,
                                                                      notes: d.notes, listID: id))
                    place = self?.destinationTitle(dest) ?? "Reminders"
                case .task(let app):
                    guard let addTask else { throw QuickAddWriteError.notAccepted("\(app.title) is not connected.") }
                    let at = d.hasTime ? "At " + QuickAddPrompt.formatter("HH:mm", calendar).string(from: d.start) : ""
                    let note = [at, d.notes].filter { !$0.isEmpty }.joined(separator: ". ")
                    _ = try await addTask(TaskDraft(app: app, title: title, due: d.hasDate ? TaskDay(d.start, calendar: calendar) : nil, note: note))
                    place = app.title
                }
                guard let self, g == self.generation else { return }
                let line = "Added “\(title)” to \(place) · \(d.whenText(calendar: calendar))"
                self.phase = .added(Added(title: title, line: line, undoID: undoID, kind: d.kind, day: d.hasDate ? d.start : nil))
                self.draft = nil
                self.turns = []
                await self.changed(d.kind, d.hasDate ? d.start : nil)
            } catch {
                guard let self, g == self.generation else { return }
                self.phase = .confirming
                self.note = (error as? LocalizedError)?.errorDescription ?? "It could not be added"
            }
        }
    }

    /// Z or the Undo button: removes what was just added.
    public func undo() {
        guard case .added(let a) = phase, let id = a.undoID, let writer else { return }
        let g = generation
        pending = Task { [weak self] in
            do {
                try await writer.remove(id: id)
                guard let self, g == self.generation else { return }
                self.phase = .idle
                self.note = "Removed “\(a.title)”"
                await self.changed(a.kind, nil)
            } catch {
                guard let self, g == self.generation else { return }
                self.note = (error as? LocalizedError)?.errorDescription ?? "It could not be removed"
            }
        }
    }

    /// The ✕ on the "Added" line.
    public func dismissAdded() {
        if case .added = phase { phase = .idle }
    }

    // MARK: Settings → Upcoming

    /// Calendars and Reminders lists, read once (Settings → Upcoming and the card's menu).
    public func loadDestinations(force: Bool = false) {
        guard let writer, force || !loadedDestinations else { return }
        loadedDestinations = true
        Task { [weak self] in
            let cals = (try? await writer.calendars()) ?? []
            let lists = (try? await writer.reminderLists()) ?? []
            self?.calendars = cals
            self?.lists = lists
        }
    }

    public func update(_ change: (inout QuickAddSettings) -> Void) {
        var s = settings
        change(&s)
        guard s != settings else { return }
        settings = s
        settingsStore.save(s)
    }

    public func setCalendar(_ id: String?) { update { $0.calendarID = id } }

    public func setDefaultEventAlert(_ alert: EventAlertSetting) { update { $0.defaultEventAlert = alert } }

    /// A reminder's default: a Reminders list, or a connected task app.
    public func setReminderDestination(_ d: QuickAddDestination) {
        update { s in
            switch d {
            case .reminders(let id): s.reminderListID = id; s.taskApp = nil
            case .task(let app): s.taskApp = app
            case .calendar: break
            }
        }
    }

    public var reminderDestination: QuickAddDestination {
        if let app = settings.taskApp, taskApps().contains(app) { return .task(app) }
        return .reminders(settings.reminderListID)
    }

    public func setTime(_ time: ClockTime, for moment: QuickAddMoment) {
        update { s in
            switch moment {
            case .morning: s.morning = time
            case .afternoon: s.afternoon = time
            case .evening: s.evening = time
            }
        }
    }
}
