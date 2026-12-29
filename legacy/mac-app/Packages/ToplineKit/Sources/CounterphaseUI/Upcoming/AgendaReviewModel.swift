// One review for events and reminders read from somewhere (0.1.2; generalised 9 December 2026). Two sources feed it:
//   - a screenshot dropped, pasted (⌘V) or picked in Agenda, read by a vision model (CounterphaseModels/
//     AgendaImageExtractor.swift). A batch of events goes to the Counterphase-only calendar by default, so a work week
//     never lands in a personal calendar; one event goes to Calendar's default calendar;
//   - a brain-dump typed or dictated into a bar ("dentist Thursday at 3, lunch with Sam on Friday, remind me to renew
//     the parking permit"; CounterphaseModels/AgendaTextExtractor.swift). These are the reader's own plans, so events go
//     to the calendar Quick Add uses and reminders to Quick Add's list. With no model, the words are read on this Mac.
// Every row waits here, ticked, for review. Nothing is added until Add is pressed, and Undo takes back what was added.
// One model is owned by the shell and its sheet hangs at the window's root, so a dump from Mail or the Brief and a
// screenshot on Agenda open the same sheet over whichever page is showing.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

/// Reads one image into events and reminders (the extractor in the app, a fake in tests).
public protocol AgendaImageReading: Sendable {
    func read(_ image: Data, now: Date, timeZone: TimeZone) async -> AgendaImageResult
}

/// Reads a brain-dump into events and reminders (the extractor in the app, a fake in tests).
public protocol AgendaTextReading: Sendable {
    func read(_ text: String, now: Date, timeZone: TimeZone, context: AgendaTextContext) async -> AgendaTextResult
}

/// No model: every dump is read on this Mac (`AgendaTextFallback`).
public struct NoAgendaTextReader: AgendaTextReading {
    public init() {}
    public func read(_ text: String, now: Date, timeZone: TimeZone, context: AgendaTextContext) async -> AgendaTextResult { .aiOff }
}

@MainActor @Observable
public final class AgendaReviewModel {
    /// Where the rows came from.
    public enum Source: Equatable, Sendable {
        case screenshot
        /// Words typed or dictated into a bar.
        case brainDump(String)

        public var isBrainDump: Bool { if case .brainDump = self { true } else { false } }
    }

    public enum Phase: Equatable, Sendable {
        case idle
        case reading
        case review
        /// A calm line: AI off, no vision model, nothing found, a failed read.
        case failed(String)
        /// What was added (or, after Undo, what was taken back).
        case added(String)
    }

    public enum EventDestination: Hashable, Sendable {
        case local
        case calendar(String)
    }

    public struct EventRow: Identifiable, Equatable, Sendable {
        public let id: Int
        public var include = true
        public var event: ExtractedEvent
        /// Alert for this event when added to Calendar (defaults from `QuickAddSettings.defaultEventAlert`).
        public var alert: EventAlertSetting = .calendarDefault
        /// A matching event is already on Agenda (same title, same start minute).
        public var duplicate = false
        /// A typed dump put this in the past or more than two years out: unticked until the reader checks it.
        public var checkDate = false
    }

    public struct ReminderRow: Identifiable, Equatable, Sendable {
        public let id: Int
        public var include = true
        public var reminder: ExtractedReminder
        public var checkDate = false
    }

    /// What Add put where, for Undo.
    enum AddedItem: Equatable, Sendable {
        case local(String)
        case event(String)
        case reminder(String)
    }

    public private(set) var phase = Phase.idle
    public private(set) var source = Source.screenshot
    public var events: [EventRow] = [] { didSet { if oldValue.map(\.event) != events.map(\.event) { markDuplicates() } } }
    public var reminders: [ReminderRow] = []
    public var eventDestination = EventDestination.local
    /// Nil: Reminders' default list.
    public var reminderListID: String?
    public private(set) var calendars: [CalendarChoice] = []
    public private(set) var lists: [ReminderListChoice] = []
    /// Loaded from `quickAddSettings` on review: rough times (Morning / Afternoon / Evening) and default event alert.
    public private(set) var roughTimes = QuickAddSettings()
    public private(set) var adding = false
    /// A quiet line over the rows: "Read without a model; check the dates".
    public private(set) var note: String?
    /// What the last Add put in place, until Undo or the sheet closes.
    private(set) var undoable: [AddedItem] = []
    public private(set) var undoing = false

    @ObservationIgnored let reader: any AgendaImageReading
    @ObservationIgnored let textReader: any AgendaTextReading
    @ObservationIgnored let writer: (any QuickAddWriting)?
    @ObservationIgnored let local: LocalCalendarStore?
    @ObservationIgnored let quickAddSettings: (any QuickAddSettingsStoring)?
    /// Whether an event with this title already starts at this minute (Agenda's events and the local calendar).
    @ObservationIgnored public var isOnCalendar: @MainActor (String, Date) -> Bool = { _, _ in false }
    /// Something was added or taken back: Agenda and the Brief read again.
    @ObservationIgnored public var onAdded: @MainActor () async -> Void = {}
    /// A dump that held no event or reminder after all: the words go back to the page's Ask as a question.
    @ObservationIgnored var onNothingFound: (@MainActor (String) -> Void)?
    @ObservationIgnored public var now: @MainActor () -> Date
    @ObservationIgnored public let timeZone: TimeZone
    @ObservationIgnored private var readTask: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    public init(reader: any AgendaImageReading, textReader: any AgendaTextReading = NoAgendaTextReader(),
                writer: (any QuickAddWriting)?, local: LocalCalendarStore?, quickAddSettings: (any QuickAddSettingsStoring)? = nil,
                timeZone: TimeZone = .current, now: @escaping @MainActor () -> Date = { Date() }) {
        self.reader = reader; self.textReader = textReader; self.writer = writer; self.local = local
        self.quickAddSettings = quickAddSettings; self.timeZone = timeZone; self.now = now
    }

    public var isPresented: Bool { phase != .idle }
    public var canUndo: Bool { !undoable.isEmpty && !undoing && !adding }

    public var title: String { source.isBrainDump ? "Review before adding" : "Review from screenshot" }
    public var readingLine: String { source.isBrainDump ? "Reading that…" : "Reading screenshot…" }

    // MARK: Reading a screenshot

    /// Reads the image; the sheet shows "Reading screenshot…" meanwhile. The data is dropped once read.
    public func read(_ image: Data) async {
        let g = begin(.screenshot)
        let result = await reader.read(image, now: now(), timeZone: timeZone)
        guard g == generation, phase == .reading else { return }     // closed while reading
        switch result {
        case .extracted(let found): await review(found)
        default: phase = .failed(result.message ?? "That image could not be read.")
        }
    }

    /// Starts a read without waiting (drop, paste, pick).
    public func start(_ image: Data) {
        readTask?.cancel()
        readTask = Task { [weak self] in await self?.read(image) }
    }

    // MARK: Reading a brain-dump

    /// Reads a dump typed or dictated into a bar; the sheet shows "Reading that…" meanwhile. Only the words, today's
    /// date and the names of the reader's calendars and lists go to the model. With no model the words are read on
    /// this Mac and the sheet says so. When nothing at all comes back, `fallback` gets the words to ask as a question.
    public func readDump(_ text: String, fallback: (@MainActor (String) -> Void)? = nil) async {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        let g = begin(.brainDump(words))
        onNothingFound = fallback
        await loadDestinations()
        guard g == generation, phase == .reading else { return }
        let context = AgendaTextContext(calendars: calendars.map(\.title), lists: lists.map(\.title))
        let result = await textReader.read(words, now: now(), timeZone: timeZone, context: context)
        guard g == generation, phase == .reading else { return }
        switch result {
        case .extracted(let found):
            await review(found)
        case .aiOff:
            let settings = quickAddSettings?.load() ?? QuickAddSettings()
            let found = AgendaTextFallback.read(words, now: now(), calendar: calendar, settings: settings)
            if found.isEmpty { nothingFound(words, line: AgendaTextResult.nothingFound.message ?? ""); return }
            await review(found)
            note = "Read without a model; check the dates."
        case .nothingFound:
            nothingFound(words, line: result.message ?? "")
        case .failed(let why):
            phase = .failed(why)
        }
    }

    /// Starts a dump's read without waiting (the bar's ↩).
    public func startDump(_ text: String, fallback: (@MainActor (String) -> Void)? = nil) {
        readTask?.cancel()
        readTask = Task { [weak self] in await self?.readDump(text, fallback: fallback) }
    }

    /// Presents events and reminders already extracted by the Omnibar router (no second model call).
    public func reviewDump(_ found: AgendaExtraction, words: String = "") async {
        _ = begin(.brainDump(words))
        await loadDestinations()
        await review(found)
    }

    /// Starts presenting an already-extracted dump (so tests can await `settle()`).
    public func startReviewDump(_ found: AgendaExtraction, words: String = "") {
        readTask?.cancel()
        readTask = Task { [weak self] in await self?.reviewDump(found, words: words) }
    }

    /// Waits for the read in flight (tests).
    public func settle() async { await readTask?.value }

    private func nothingFound(_ words: String, line: String) {
        if let fallback = onNothingFound {
            close()
            fallback(words)
        } else {
            phase = .failed(line)
        }
    }

    private func begin(_ source: Source) -> Int {
        generation += 1
        self.source = source
        note = nil
        undoable = []
        events = []
        reminders = []
        phase = .reading
        return generation
    }

    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = timeZone
        return c
    }

    private func loadDestinations() async {
        calendars = (try? await writer?.calendars()) ?? []
        lists = (try? await writer?.reminderLists()) ?? []
    }

    /// Fills the sheet: every row ticked (a typed date that looks wrong is not), duplicates marked, the destinations
    /// defaulted by source, and event rows initialised with `QuickAddSettings.defaultEventAlert`.
    public func review(_ found: AgendaExtraction) async {
        // A dump loaded them before its call; a screenshot reads them fresh.
        if !source.isBrainDump || (calendars.isEmpty && lists.isEmpty) { await loadDestinations() }
        let settings = quickAddSettings?.load() ?? QuickAddSettings()
        roughTimes = settings
        let dump = source.isBrainDump
        events = found.events.enumerated().map { n, e in
            let odd = dump && !Self.plausible(e.date, now: now(), calendar: calendar)
            return EventRow(id: n, include: !odd, event: e, alert: settings.defaultEventAlert, checkDate: odd)
        }
        reminders = found.reminders.enumerated().map { n, r in
            let odd = dump && r.dueDate.map { !Self.plausible($0, now: now(), calendar: calendar) } ?? false
            return ReminderRow(id: n, include: !odd, reminder: r, checkDate: odd)
        }
        if dump {
            // The reader's own plans: Quick Add's calendar and list (Settings → Upcoming), else the defaults.
            let calendarID = settings.calendarID.flatMap { id in calendars.contains { $0.id == id } ? id : nil } ?? calendars.first?.id
            eventDestination = calendarID.map { .calendar($0) } ?? .local
            reminderListID = settings.reminderListID.flatMap { id in lists.contains { $0.id == id } ? id : nil } ?? lists.first?.id
        } else {
            // Several events (a calendar week): Counterphase only. One: Calendar's default, when there is one.
            reminderListID = lists.first?.id
            eventDestination = found.events.count == 1 ? (calendars.first.map { .calendar($0.id) } ?? .local) : .local
        }
        markDuplicates()
        phase = .review
    }

    /// Sets or clears a reminder's due time (`HH:mm`). When adding a time to a dateless reminder, defaults its date to today.
    public func setReminderTime(_ hhmm: String?, at index: Int) {
        guard reminders.indices.contains(index) else { return }
        if hhmm != nil, reminders[index].reminder.dueDate == nil {
            let c = calendar.dateComponents([.year, .month, .day], from: now())
            reminders[index].reminder.dueDate = String(format: "%04d-%02d-%02d", c.year ?? 2026, c.month ?? 1, c.day ?? 1)
        }
        reminders[index].reminder.dueTime = hhmm
    }

    /// A typed date is today or later and within two years.
    static func plausible(_ date: String, now: Date, calendar: Calendar) -> Bool {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let day = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return false }
        let today = calendar.startOfDay(for: now)
        guard let limit = calendar.date(byAdding: .year, value: 2, to: today) else { return true }
        return day >= today && day <= limit
    }

    private func markDuplicates() {
        for i in events.indices {
            let dup = events[i].event.interval().map { isOnCalendar(events[i].event.title, $0.start) } ?? false
            if events[i].duplicate != dup { events[i].duplicate = dup }
        }
    }

    // MARK: Selection

    public var selectedEvents: Int { events.filter(\.include).count }
    public var selectedReminders: Int { reminders.filter(\.include).count }
    public var canAdd: Bool { !adding && phase == .review && selectedEvents + selectedReminders > 0 }

    public func setAllEvents(_ on: Bool) { for i in events.indices { events[i].include = on } }
    public func setAllReminders(_ on: Bool) { for i in reminders.indices { reminders[i].include = on } }

    /// "Add 5 events", "Add 2 reminders", "Add 5 events and 2 reminders"; "Add selected" with nothing ticked.
    public var addTitle: String {
        let e = selectedEvents, r = selectedReminders
        switch (e, r) {
        case (0, 0): return "Add selected"
        case (_, 0): return "Add " + Self.count(e, "event")
        case (0, _): return "Add " + Self.count(r, "reminder")
        default: return "Add " + Self.count(e, "event") + " and " + Self.count(r, "reminder")
        }
    }

    static func count(_ n: Int, _ noun: String) -> String { "\(n) \(noun)\(n == 1 ? "" : "s")" }

    public var destinationTitle: String {
        switch eventDestination {
        case .local: LocalCalendar.choice.title
        case .calendar(let id): calendars.first { $0.id == id }?.title ?? "Calendar"
        }
    }

    private var listTitle: String {
        reminderListID.flatMap { id in lists.first { $0.id == id }?.title } ?? "Reminders"
    }

    // MARK: Approval

    /// Adds the ticked rows, and only those. A row that cannot be added is named in the result line; the rest still go.
    public func approve() async {
        guard canAdd else { return }
        adding = true
        defer { adding = false }
        var addedEvents = 0, addedReminders = 0, failures: [String] = []
        var done: [AddedItem] = []
        let destination = eventDestination
        let sourceNote = source.isBrainDump ? "Added from a note" : "Added from a screenshot"
        for row in events where row.include {
            guard let span = row.event.interval() else { failures.append(row.event.title); continue }
            do {
                switch destination {
                case .local:
                    guard let local else { throw QuickAddWriteError.notAccepted("The Counterphase calendar is not available here.") }
                    let event = LocalEvent(title: row.event.title, start: span.start, end: span.end, allDay: row.event.allDay,
                                           timeZone: row.event.timeZone, location: row.event.location, notes: row.event.notes,
                                           callPlatform: row.event.callPlatform?.rawValue, sourceNote: sourceNote, createdAt: now())
                    try local.insert(event)
                    done.append(.local(event.id))
                case .calendar(let id):
                    guard let writer else { throw QuickAddWriteError.notAccepted("Calendar is not available here.") }
                    let notes = [row.event.callPlatform.map { $0.rawValue + " call" }, row.event.notes.isEmpty ? nil : row.event.notes]
                        .compactMap { $0 }.joined(separator: "\n")
                    let added = try await writer.addEvent(NewEvent(title: row.event.title, start: span.start, end: span.end, allDay: row.event.allDay,
                                                                   location: row.event.location, notes: notes, calendarID: id, alert: row.alert))
                    done.append(.event(added))
                }
                addedEvents += 1
            } catch {
                failures.append(row.event.title)
            }
        }
        for row in reminders where row.include {
            do {
                guard let writer else { throw QuickAddWriteError.notAccepted("Reminders is not available here.") }
                let r = row.reminder
                let added = try await writer.addReminder(NewReminder(title: r.title, due: r.due(zone: timeZone), timed: r.dueTime != nil,
                                                                     notes: r.notes, listID: reminderListID))
                done.append(.reminder(added))
                addedReminders += 1
            } catch {
                failures.append(row.reminder.title)
            }
        }
        undoable = done
        if addedEvents + addedReminders > 0 { await onAdded() }
        phase = .added(Self.summary(events: addedEvents, reminders: addedReminders,
                                    destination: destination == .local ? "Counterphase" : destinationTitle,
                                    list: source.isBrainDump ? listTitle : "Reminders", failures: failures))
    }

    static func summary(events: Int, reminders: Int, destination: String, list: String = "Reminders", failures: [String]) -> String {
        var parts: [String] = []
        if events > 0 { parts.append(count(events, "event") + " to " + destination) }
        if reminders > 0 { parts.append(count(reminders, "reminder") + " to " + list) }
        var line = parts.isEmpty ? "Nothing was added." : "Added " + parts.joined(separator: " and ") + "."
        if !failures.isEmpty {
            line += " Could not add " + failures.prefix(3).map { "“\($0)”" }.joined(separator: ", ")
                + (failures.count > 3 ? " and \(failures.count - 3) more" : "") + "."
        }
        return line
    }

    /// Undo: removes exactly what the last Add put in place. Anything that cannot be removed is named.
    public func undo() async {
        guard canUndo else { return }
        undoing = true
        defer { undoing = false }
        var left: [AddedItem] = []
        for item in undoable {
            do {
                switch item {
                case .local(let id):
                    guard let local else { throw QuickAddWriteError.notAccepted("") }
                    try local.delete(id: id)
                case .event(let id), .reminder(let id):
                    guard let writer else { throw QuickAddWriteError.notAccepted("") }
                    try await writer.remove(id: id)
                }
            } catch {
                left.append(item)
            }
        }
        let removed = undoable.count - left.count
        undoable = []
        if removed > 0 { await onAdded() }
        phase = .added(left.isEmpty ? "Taken back. Nothing was added."
                                    : "Took back \(removed) of \(removed + left.count); \(left.count) could not be removed.")
    }

    /// Closes the sheet; a read in flight is dropped. What was added stays (Undo is offered only while it shows).
    public func close() {
        generation += 1
        readTask?.cancel()
        readTask = nil
        phase = .idle
        events = []
        reminders = []
        undoable = []
        note = nil
        onNothingFound = nil
    }
}
