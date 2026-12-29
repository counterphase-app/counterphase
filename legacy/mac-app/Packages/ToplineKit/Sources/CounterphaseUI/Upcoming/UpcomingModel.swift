// State for the Upcoming tab (replaced the Reminders tab on 3 December 2026): the bucketed index, the focus, the
// selection within the focused day, the keys, lazy reading of later weeks, and the reference-list roles.
// Reminder actions (Done, Later, Undo, Open) go through `RemindersViewModel`, so they read back exactly as before.
// Budget (PROJECT.md §6, navigation instant): bucketing runs off the main thread; a focus move only picks slots from
// the ready index and summarises at most a few tiles (cached), well under 16 ms.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
#if os(macOS)
import AppKit
#endif

@MainActor @Observable
public final class UpcomingModel {
    public enum CalendarState: Equatable, Sendable {
        /// Not read yet.
        case unknown
        case ready
        /// Calendar cannot be read; the runway shows reminders and parcels, and this line says why.
        case unavailable(String)
    }

    public private(set) var index: UpcomingIndex
    /// Days from today of the focused (full-size) day.
    public private(set) var focus = 0
    public private(set) var slots: [RunwaySlot] = []
    /// A row of the focused day, or nil.
    public private(set) var selectedID: String?
    /// The row whose detail popover is open (a click on a reminder or event, or Space).
    public private(set) var detailID: String?
    public private(set) var calendarState: CalendarState = .unknown
    /// Lists the one-time card proposes to keep aside.
    public private(set) var suggestion: [String] = []
    public private(set) var keptAside: [String] = []
    public private(set) var shelf = NoDateShelf(visible: [], more: 0)
    /// Reading later weeks from Calendar.
    public private(set) var readingAhead = false
    /// This tab's own status line (the focused day); reminder actions show `RemindersViewModel.status` instead.
    public private(set) var ownStatus = ""
    /// Show completed (⇧H, the header's tick): ticked-off reminders struck through and today's ended events dimmed.
    /// Off by default; remembered on this Mac.
    public private(set) var showCompleted = false
    public private(set) var completedPlacement = CompletedPlacement.both
    /// The Completed section under the runway (Show completed, placement "section" or "both").
    public private(set) var completedSection = CompletedSection(groups: [], more: 0)
    /// "Show more" was pressed in the Completed section.
    public private(set) var completedExpanded = false

    /// The Brief's rules in force, best first: a weekday rule ("Only on Wednesdays", EventWeekdays.swift) leaves the other
    /// occurrences on Agenda, dimmed and "Not going". Set with the Brief's, in the same tick (ShellModel.pushRules).
    public private(set) var briefRules: [KnowledgeRecord] = []

    /// Shared Ask ("Ask about your agenda"): single field, single plain answer over calendar and agenda items only.
    public let ask = AskModel(scope: .agenda)
    /// The one bar at the top of Agenda: typing lists the matching events and reminders, ↩ asks (Ask/OmnibarPages.swift).
    @ObservationIgnored public private(set) lazy var omni = makeOmni()
    /// What the bar can find: the agenda's items as Ask knows them. Set by the shell.
    @ObservationIgnored public var omniItems: (@MainActor () -> [AskItem])?
    /// The matches under the bar, and the one ↑ and ↓ stepped to.
    public internal(set) var omniMatches: [AskItem] = []
    public internal(set) var omniPick: Int?
    /// Weather and holidays on each day (UpcomingExtras.swift); filled by `UpcomingExtrasService` in the app.
    public let extras = UpcomingExtras()
    /// Quick add at the top (Upcoming/QuickAddModel.swift): ⌘N or N, then plain words. Nil: no field (fixtures).
    public var quickAdd: QuickAddModel? {
        didSet { quickAdd?.changed = { [weak self] kind, day in await self?.showAdded(kind, on: day) } }
    }

    /// The review sheet for a screenshot (drop, paste or pick an image) or a brain-dump from any bar
    /// (Upcoming/AgendaReviewModel.swift). One for the window, presented at its root. Nil: no button (fixtures).
    public var agendaReview: AgendaReviewModel?

    /// Edit and Delete in the detail popover (E and ⌫ with a row selected). Its writer is set by the runtime; without
    /// one (fixtures) neither shows.
    let edit: ItemEditSession

    /// Reminder actions, access and the reminders themselves.
    @ObservationIgnored public let reminders: RemindersViewModel
    /// Later on an event (shared with the Brief; set by the shell). Nil: events have no Later here.
    @ObservationIgnored public weak var eventLater: EventLaterModel?
    /// Which Later Z undoes here: the reminders' or the events'.
    @ObservationIgnored private var undoesEvent = false
    @ObservationIgnored let roleStore: any ListRoleStore
    /// Reads events in a range (`EventsSource.range`). Nil: no Calendar (the runway shows reminders and parcels).
    @ObservationIgnored public var loadEvents: (@Sendable (Date, Date) async throws -> [EventRecord])?
    /// Counterphase's own (local) events (`EventsSource.localRange`), read when `loadEvents` says Calendar access is off.
    @ObservationIgnored public var loadLocalEvents: (@Sendable (Date, Date) async -> [EventRecord])?
    /// Parcels not yet received (Tracking).
    @ObservationIgnored public var parcels: @MainActor () -> [Tracker] = { [] }
    /// Travel times per Brief event id (the Brief's travel coordinator), for the leave-by line.
    @ObservationIgnored public var travel: @MainActor () -> [String: EventTravel] = { [:] }
    @ObservationIgnored public var openParcel: @MainActor (Tracker) -> Void = { _ in }
    /// Track (W): open trackers, each on its check-in day (FollowUp/FollowUpCenter.swift).
    @ObservationIgnored public var followUps: @MainActor () -> [MailFollowUp] = { [] }
    /// Opens a tracker's mail in one click.
    @ObservationIgnored public var openFollowUp: @MainActor (MailFollowUp) -> Void = { _ in }
    /// Done on a tracker's row (x).
    @ObservationIgnored public var finishFollowUp: @MainActor (MailFollowUp) -> Void = { _ in }
    /// The tracker a reminder belongs to (Open mail on reminder rows).
    @ObservationIgnored public var followUpForReminder: @MainActor (String) -> MailFollowUp? = { _ in nil }
    /// The events read changed (after each bucketing): trips for the weather may have too.
    @ObservationIgnored public var eventsRead: @MainActor ([EventRecord]) -> Void = { _ in }
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void
    /// Whether Shift is held: ⇧← and ⇧→ move a week. Tests replace it.
    @ObservationIgnored public var shiftDown: @MainActor () -> Bool = UpcomingModel.systemShift
    @ObservationIgnored public var now: @MainActor () -> Date
    @ObservationIgnored public let calendar: Calendar

    @ObservationIgnored private var events: [EventRecord] = []
    /// Event IDs hidden in Counterphase only (Calendar is untouched), persisted in UserDefaults.
    private static let hiddenEventsKey = "counterphase.agenda.hiddenEvents"
    @ObservationIgnored private var hiddenEventIDs: Set<String> = Set(UserDefaults.standard.stringArray(forKey: hiddenEventsKey) ?? [])
    @ObservationIgnored private var lastHiddenEventID: String?
    /// Days from today that `events` cover.
    @ObservationIgnored private var eventsThrough = 0
    @ObservationIgnored private var eventsToday: Date?
    @ObservationIgnored private var spanCache: [String: UpcomingSpan] = [:]
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var started = false
    /// The latest bucketing and the latest read ahead, so tests and snapshots can wait for them.
    @ObservationIgnored public private(set) var pending: Task<Void, Never>?
    @ObservationIgnored public private(set) var reading: Task<Void, Never>?

    /// Days read at first: five weeks.
    public static let initialDays = 7 * EventsSource.upcomingWeeks
    /// Days read per step as the focus moves forward.
    public static let stepDays = 7 * EventsSource.upcomingWeeks
    /// "Still due" rows shown on today; the rest are "+N more in Reminders".
    public static let stillDueCap = 3
    public static let remindersAppURL = URL(string: "x-apple-reminderkit://")!
    public static let calendarAppURL = URL(fileURLWithPath: "/System/Applications/Calendar.app")
    public static let calendarOffText = "Calendar access is off; allow it in System Settings → Privacy & Security → Calendars"

    public init(reminders: RemindersViewModel, roles: any ListRoleStore = MemoryListRoles(), calendar: Calendar = .current,
                now: @escaping @MainActor () -> Date = { Date() }, openURL: @escaping @MainActor (URL) -> Void = RemindersViewModel.openInSystem) {
        self.reminders = reminders; self.roleStore = roles; self.now = now; self.openURL = openURL
        self.calendar = UpcomingBuckets.calendar(calendar)
        edit = ItemEditSession(calendar: self.calendar)
        index = UpcomingIndex(today: self.calendar.startOfDay(for: now()))
        slots = UpcomingRunway.slots(focus: 0, today: index.today, calendar: self.calendar)
        showCompleted = roles.showCompleted
        completedPlacement = roles.completedPlacement
        reminders.wantsCompleted = showCompleted
        reminders.onItemsChanged = { [weak self] in self?.remindersChanged() }
        refreshLists()
        edit.announce = { [weak self] line in self?.ownStatus = line }
        edit.changed = { [weak self] isEvent in await self?.itemChanged(event: isEvent) }
    }

    /// An event with this title (case and spacing ignored) starting in this minute was read for Agenda; the review
    /// sheet's "Already on your calendar".
    public func hasEvent(title: String, start: Date) -> Bool {
        let key = LocalCalendarStore.titleKey(title)
        let minute = floor(start.timeIntervalSince1970 / 60)
        return events.contains { floor($0.start.timeIntervalSince1970 / 60) == minute && LocalCalendarStore.titleKey($0.title) == key }
    }

    /// The writer for Edit and Delete (EventKit in the app, a fake in tests).
    public func setEditor(_ editor: (any ItemEditing)?) { edit.editor = editor }

    // MARK: Not going

    /// The rules changed (taught, edited, undone): the rows dim or brighten at once.
    public func setRules(_ all: [KnowledgeRecord]) {
        let next = RuleResolver.ordered(all, destination: .brief, now: Timestamp(now().timeIntervalSince1970))
        guard next != briefRules else { return }
        briefRules = next
    }

    /// "Not going · Swimming class · only on Wednesdays" for an occurrence a weekday rule keeps off the Brief; nil
    /// otherwise. Agenda lists it anyway, dimmed, so nothing is lost.
    public func notGoing(_ item: UpcomingItem) -> String? {
        guard item.kind == .event, let e = item.event, !e.repeatDays.isEmpty,
              briefRules.contains(where: { $0.keptDays != nil }) else { return nil }
        let s = BriefRuleSubjects.event(e, calendar: calendar)
        guard let w = RuleResolver.winner(s, ordered: briefRules), w.effect != .more, let days = RuleCopy.days(w.record) else { return nil }
        return "Not going · " + days
    }

    /// The Brief rule keeping this event off the Brief (Less or Never on it, its series or its calendar), for "Why is
    /// this hidden?" (7 December 2026). Agenda still lists it: the calendar is the truth. Nil when the Brief would show it.
    public func hiddenRule(_ item: UpcomingItem) -> KnowledgeRecord? {
        guard !briefRules.isEmpty, item.kind == .event, let e = item.event else { return nil }
        guard let w = RuleResolver.winner(BriefRuleSubjects.event(e, calendar: calendar), ordered: briefRules), w.effect != .more else { return nil }
        return w.record
    }

    /// "Hidden from the Brief: Family is left out of the Brief. You chose this on 7 Dec." Nil when not hidden.
    public func hiddenWhy(_ item: UpcomingItem) -> String? { hiddenRule(item).map(LearnedCopy.why) }

    /// Opens Settings → What Counterphase learnt at a rule (the shell's).
    @ObservationIgnored public var showRule: (@MainActor (String) -> Void)?

    /// "Why is this hidden?": the rule that hides it, on the learned page.
    public func showWhy(_ item: UpcomingItem) {
        guard let r = hiddenRule(item) else { return }
        showRule?(r.id)
    }

    // MARK: Reading

    /// The first time the tab shows (and on later visits): read five weeks of Calendar, bucket, follow the focus.
    public func start() async {
        let today = calendar.startOfDay(for: now())
        if !started || eventsToday != today {
            started = true
            await readEvents(reset: true)
        }
        await rebuild()?.value
        ensureLoaded()
    }

    /// Calendar changed outside the app: read the covered range again.
    public func calendarChanged() async {
        guard started else { return }
        await readEvents(reset: true)
        await rebuild()?.value
    }

    /// Reminders were read again (an action, a change in Reminders).
    func remindersChanged() {
        refreshLists()
        guard started else { return }
        rebuild()
    }

    /// Trackers changed (Track): rebuilt like parcels.
    public func followUpsChanged() {
        guard started else { return }
        rebuild()
    }

    /// Parcels changed (Tracking).
    public func parcelsChanged() {
        guard started else { return }
        rebuild()
    }

    /// Waits for the read ahead and the bucketing in flight.
    public func settle() async {
        await reading?.value
        var last: Task<Void, Never>?
        while let p = pending, p != last {           // a toggle's read starts a bucketing of its own
            last = p
            await p.value
        }
    }

    private func readEvents(reset: Bool) async {
        let today = calendar.startOfDay(for: now())
        guard let loadEvents else {
            calendarState = .unavailable("")
            events = []; eventsThrough = 0; eventsToday = today
            return
        }
        let days = reset ? max(Self.initialDays, eventsThrough) : eventsThrough
        let end = calendar.date(byAdding: .day, value: days, to: today) ?? today
        do {
            events = try await loadEvents(today, end)
            eventsThrough = days
            eventsToday = today
            calendarState = .ready
        } catch EventsError.notGranted {
            // Counterphase's own (local) events still show, with the "Calendar access is off" line above them.
            events = await loadLocalEvents?(today, end) ?? []
            eventsThrough = 0; eventsToday = today
            calendarState = .unavailable(Self.calendarOffText)
        } catch {
            events = []; eventsThrough = 0; eventsToday = today
            calendarState = .unavailable((error as? LocalizedError)?.errorDescription ?? "Calendar could not be read")
        }
    }

    /// Reads further ahead when the runway reaches past what is read: a five-week step at a time, off the main thread.
    func ensureLoaded() {
        let horizon = UpcomingRunway.horizon(slots)
        guard calendarState == .ready, horizon > eventsThrough, reading == nil, let loadEvents, let today = eventsToday else {
            if calendarState != .ready, horizon > index.loadedDays, started { rebuild() }      // reminders and parcels only
            return
        }
        var through = eventsThrough
        while through < horizon { through += Self.stepDays }
        let from = calendar.date(byAdding: .day, value: eventsThrough, to: today) ?? today
        let to = calendar.date(byAdding: .day, value: through, to: today) ?? today
        readingAhead = true
        reading = Task { [weak self] in
            let more = try? await loadEvents(from, to)
            guard let self else { return }
            self.readingAhead = false
            self.reading = nil
            guard self.eventsToday == today else { return }
            if let more {
                let known = Set(self.events.map { UpcomingBuckets.briefID($0) })
                self.events += more.filter { !known.contains(UpcomingBuckets.briefID($0)) }
                self.eventsThrough = through
            }
            await self.rebuild()?.value
            self.ensureLoaded()
        }
    }

    /// Buckets everything off the main thread, then swaps the index in. Older results are dropped.
    @discardableResult
    func rebuild() -> Task<Void, Never>? {
        generation += 1
        let g = generation
        let hidden = hiddenEventIDs
        let events = events.filter { !hidden.contains(UpcomingBuckets.briefID($0)) }
        let items = reminders.phase == .ready ? reminders.items : []
        let parcels = parcels(), now = now(), calendar = calendar, followUps = followUps()
        let days = calendarState == .ready ? eventsThrough : max(Self.initialDays, UpcomingRunway.horizon(slots))
        let inPlace = showCompleted && completedPlacement.showsInPlace
        let completed = inPlace && reminders.phase == .ready ? reminders.completed : []
        let task = Task { [weak self] in
            let index = await Task.detached(priority: .userInitiated) {
                UpcomingBuckets.build(events: events, reminders: items, parcels: parcels, now: now, days: days, calendar: calendar,
                                      completed: completed, showEnded: inPlace, followUps: followUps)
            }.value
            guard let self, g == self.generation else { return }
            self.apply(index)
        }
        pending = task
        return task
    }

    func apply(_ new: UpcomingIndex) {
        index = new
        eventsRead(events)
        spanCache = [:]
        focus = min(focus, UpcomingRunway.maxFocus)
        refreshSlots()
        if let id = selectedID, !rows.contains(where: { $0.id == id }) {
            // Ticked off or un-ticked in place: the same reminder under its other id keeps the selection.
            let twin = id.hasPrefix("r:") ? "c:" + id.dropFirst(2) : id.hasPrefix("c:") ? "r:" + id.dropFirst(2) : ""
            selectedID = rows.contains { $0.id == twin } ? twin : nil
        }
        syncReminderSelection()
    }

    private func refreshLists() {
        let items = reminders.phase == .ready ? reminders.items : []
        let roles = roleStore.roles
        suggestion = ReferenceLists.suggestion(items, roles: roles, done: roleStore.suggestionDone, now: Timestamp(now().timeIntervalSince1970))
        keptAside = ReferenceLists.keptAside(items, roles: roles)
        shelf = NoDateShelf.build(items, roles: roles)
        refreshCompletedSection()
    }

    private func refreshCompletedSection() {
        let done = showCompleted && completedPlacement.showsSection && reminders.phase == .ready ? reminders.completed : []
        completedSection = CompletedSection.build(done, now: now(), calendar: calendar, expanded: completedExpanded)
    }

    // MARK: Show completed

    /// ⇧H or the header's tick: shows or hides completed items. Completed reminders are read from Reminders only while
    /// this is on.
    public func setShowCompleted(_ on: Bool) {
        guard on != showCompleted else { return }
        showCompleted = on
        roleStore.showCompleted = on
        reminders.wantsCompleted = on
        completedExpanded = false
        ownStatus = on ? "Showing completed" : "Completed hidden"
        let task = Task { [weak self] in
            guard let self else { return }
            await self.reminders.refreshCompleted()          // re-buckets through `remindersChanged`
        }
        pending = task
    }

    public func toggleShowCompleted() { setShowCompleted(!showCompleted) }

    /// The header menu: "In place", "In a Completed section" or "Both". Choosing one also switches Show completed on.
    public func setCompletedPlacement(_ placement: CompletedPlacement) {
        completedPlacement = placement
        roleStore.completedPlacement = placement
        if showCompleted {
            refreshCompletedSection()
            if started { rebuild() }
        } else {
            setShowCompleted(true)
        }
    }

    /// "Show more" / "Show less" in the Completed section.
    public func toggleCompletedExpanded() {
        completedExpanded.toggle()
        refreshCompletedSection()
    }

    // MARK: The runway

    private func refreshSlots() {
        slots = UpcomingRunway.slots(focus: focus, today: index.today, calendar: calendar)
    }

    /// A tile's counts and milestone, cached until the next bucketing.
    public func span(_ slot: RunwaySlot) -> UpcomingSpan {
        let key = "\(slot.start)-\(slot.end)"
        if let s = spanCache[key] { return s }
        let s = UpcomingSpan.summarise(index, from: slot.start, to: slot.end)
        spanCache[key] = s
        return s
    }

    /// Public holidays in a week or month tile, distinct by name (Christmas in two regions shows once).
    public func holidays(in slot: RunwaySlot) -> [Occasion] {
        guard let start = calendar.date(byAdding: .day, value: slot.start, to: index.today) else { return [] }
        var seen = Set<String>()
        return extras.holidays(from: start, days: slot.end - slot.start, calendar: calendar).filter { seen.insert($0.name).inserted }
    }

    public func day(_ offset: Int) -> UpcomingDay {
        index.day(offset) ?? UpcomingDay(offset: offset, start: calendar.date(byAdding: .day, value: offset, to: index.today) ?? index.today)
    }

    /// Whether the day's events have been read (else the column says it is reading).
    public func isLoaded(_ offset: Int) -> Bool { offset < index.loadedDays }

    /// The focused day's rows in screen order: today's "Still due" first, then timed, then any time.
    public var rows: [UpcomingItem] { rows(for: focus) }

    public func rows(for offset: Int) -> [UpcomingItem] {
        (offset == 0 ? Array(index.stillDue.prefix(Self.stillDueCap)) + index.stillDueDone : []) + day(offset).timed + day(offset).anyTime
    }

    public var selected: UpcomingItem? { rows.first { $0.id == selectedID } }

    /// Moves the focus to day `offset` (today at the earliest, a year at the latest). The selection leaves the old day.
    public func setFocus(_ offset: Int) {
        let f = min(max(0, offset), UpcomingRunway.maxFocus)
        guard f != focus else { return }
        focus = f
        refreshSlots()
        selectedID = nil
        syncReminderSelection()
        ownStatus = statusLine(for: f)
        ensureLoaded()
    }

    public func moveFocus(by days: Int) { setFocus(focus + days) }

    /// Opening a week or month tile expands it: its first day takes the focus.
    public func openTile(_ slot: RunwaySlot) { setFocus(slot.start) }

    /// "Fri 4 Dec · 6 events · 1 clash".
    func statusLine(for offset: Int) -> String {
        let d = day(offset)
        var parts = [offset == 0 ? "Today" : UpcomingText.formatter("EEE d MMM", calendar).string(from: d.start)]
        if isLoaded(offset) || calendarState != .ready {
            parts.append(UpcomingSpan.summarise(index, from: offset, to: offset + 1).countText)
            if d.clashPairs > 0 { parts.append("\(d.clashPairs) \(d.clashPairs == 1 ? "clash" : "clashes")") }
        } else {
            parts.append("Reading Calendar…")
        }
        return parts.joined(separator: " · ")
    }

    // MARK: Selection

    public func select(_ id: String?) {
        guard id == nil || rows.contains(where: { $0.id == id }) else { return }
        if id != detailID { detailID = nil }
        selectedID = id
        syncReminderSelection()
    }

    /// Selects a row on another day: the focus moves there first.
    public func select(_ id: String, on offset: Int) {
        setFocus(offset)
        select(id)
    }

    public func moveSelection(_ delta: Int) {
        let list = rows
        guard !list.isEmpty else { return }
        guard let at = list.firstIndex(where: { $0.id == selectedID }) else {
            select(delta >= 0 ? list.first?.id : list.last?.id)
            return
        }
        select(list[min(max(0, at + delta), list.count - 1)].id)
    }

    /// Summarise, ⇧T and L's 1–4 act on the selected open reminder through `RemindersViewModel.current`.
    private func syncReminderSelection() { reminders.upcomingSelection = selected.flatMap { $0.isDone ? nil : $0.reminder } }

    /// The Brief's "show in Upcoming": the reminder's day takes the focus and the row is selected.
    public func reveal(reminderID id: String) {
        let key = "r:" + id
        if index.stillDue.contains(where: { $0.id == key }) { setFocus(0); select(key); return }
        if let d = index.days.first(where: { $0.items.contains { $0.id == key } }) { setFocus(d.offset); select(key); return }
        setFocus(0)
        ownStatus = shelf.visible.contains { $0.id == id } ? "No date yet: it is on the shelf below" : "Not on the runway"
    }

    /// Reveals any agenda item by its `UpcomingItem.id` (event, all-day event, reminder or parcel), focusing its day.
    public func reveal(itemID id: String) {
        if let match = index.stillDue.first(where: { $0.id == id }) {
            setFocus(0)
            if match.kind == .parcel, let parcel = match.parcel { openParcel(parcel) }
            else if let f = match.followUp { openFollowUp(f) } else { showDetail(match.id) }
            return
        }
        if let d = index.days.first(where: { $0.items.contains { $0.id == id } }),
           let match = d.items.first(where: { $0.id == id }) {
            setFocus(d.offset)
            if match.kind == .parcel, let parcel = match.parcel { openParcel(parcel) }
            else if let f = match.followUp { openFollowUp(f) } else { showDetail(match.id) }
            return
        }
        if id.hasPrefix("r:") {
            reveal(reminderID: String(id.dropFirst(2)))
        }
    }

    /// Agenda items for Ask retrieval: uses the bucketed runway when loaded, falling back to open reminders before start.
    public var askItems: [AskItem] {
        if index.loadedDays > 0 { return AgendaAsk.items(from: index, now: now(), calendar: calendar) }
        return AgendaAsk.items(events: [], reminders: reminders.items, parcels: parcels(), now: now(), calendar: calendar)
    }

    // MARK: Details

    /// A click on a reminder or event: it is selected and its details open beside it. Parcels have no popover.
    public func showDetail(_ id: String) {
        select(id)
        guard selectedID == id, let it = selected, it.kind != .parcel else { return }
        detailID = id
    }

    public func closeDetail() { detailID = nil }

    /// E: the selected event's or reminder's details open straight in the edit form. Only when it can be edited;
    /// a read-only one opens its details, where the lock says why.
    public func beginEdit() { openDetail(in: .edit) }

    /// ⌫: the selected event's or reminder's details open on the delete confirm.
    public func beginDelete() { openDetail(in: .confirmDelete) }

    /// "Delete from Calendar…" / "Delete from Reminders…" in a row's menus: that row's details open on the confirm.
    func beginDelete(_ item: UpcomingItem) {
        select(item.id)
        guard selectedID == item.id else { return }
        openDetail(in: .confirmDelete)
    }

    /// The row menus' Delete for a row: nil without a writer, or when it is known to be read-only.
    func deleteOffer(_ item: UpcomingItem) -> ItemEditSession.DeleteOffer? {
        item.detailSubject.flatMap { edit.deleteOffer(key: $0.key) }
    }

    private func openDetail(in mode: ItemEditSession.Mode) {
        guard let it = selected, let subject = it.detailSubject else { return }
        if detailID == it.id, edit.key == subject.key {
            // The popover is open: switch it in place.
            if mode == .edit { Task { await edit.beginEdit() } } else { edit.askDelete() }
            return
        }
        edit.prepare(key: subject.key, mode: mode)
        showDetail(it.id)
    }

    /// A save or delete went through: read Calendar or Reminders again so the Agenda shows it at once.
    func itemChanged(event: Bool) async {
        detailID = nil
        if event {
            if started { await calendarChanged() }
        } else {
            await reminders.refresh()
            await rebuild()?.value
        }
    }

    /// Space: the selected row's details, or closes them.
    public func toggleDetail() {
        if detailID != nil { detailID = nil } else if let id = selectedID { showDetail(id) }
    }

    /// The detail popover's buttons for a row.
    func detailActions(_ item: UpcomingItem) -> ItemDetailActions {
        if let r = item.reminder {
            return ItemDetailActions(complete: { [weak self] in self?.complete(r) }, reopen: { [weak self] in self?.uncomplete(r) },
                                     openInReminders: { [weak self] in self?.ownStatus = ""; self?.reminders.openInReminders(r) }, edit: edit,
                                     keys: true, handOver: true)
        }
        let now = Timestamp(now().timeIntervalSince1970)
        return ItemDetailActions(
            openInCalendar: { [weak self] in self?.openURL(Self.calendarAppURL); self?.ownStatus = "Opened Calendar" },
            join: { [weak self] in self?.openURL($0); self?.ownStatus = "Opened the meeting link" },
            travel: item.kind == .event && !item.isPast && (item.start ?? 0) > now ? item.event.flatMap { travel()[$0.id] } : nil,
            edit: edit, keys: true, handOver: true)
    }

    // MARK: Actions

    /// ↵: a reminder opens in Reminders, an event's join link in the browser (else Calendar), a parcel its mail.
    public func open(_ item: UpcomingItem? = nil) {
        if let item, rows.contains(where: { $0.id == item.id }) { select(item.id) }
        guard let it = item ?? selected else { moveSelection(1); return }
        switch it.kind {
        case .reminder:
            if let r = it.reminder { ownStatus = ""; reminders.openInReminders(r) }
        case .event, .allDay:
            if let link = it.event?.url, let url = URL(string: link), url.scheme == "https" {
                openURL(url); ownStatus = "Opened the meeting link"
            } else {
                openURL(Self.calendarAppURL); ownStatus = "Opened Calendar"
            }
        case .parcel:
            if let t = it.parcel { openParcel(t) }
        case .followUp:
            if let f = it.followUp { openFollowUp(f) }
        }
    }

    public func complete(_ item: ReminderItem? = nil) {
        guard let r = item ?? selected?.reminder else { return }
        if item == nil, selected?.isDone == true { uncomplete(r); return }
        ownStatus = ""
        reminders.complete(r)
    }

    /// Un-tick: a completed reminder is open again, with Z to tick it off again.
    public func uncomplete(_ item: ReminderItem? = nil) {
        guard let r = item ?? selected.flatMap({ $0.isDone ? $0.reminder : nil }) else { return }
        ownStatus = ""
        reminders.reopen(r)
    }

    public func beginLater(_ item: ReminderItem? = nil) {
        guard let r = item ?? selected?.reminder else { return }
        ownStatus = ""
        undoesEvent = false
        eventLater?.dismissNotice()
        reminders.upcomingSelection = r
        reminders.beginLater(for: r)
    }

    /// Hides a calendar event in Counterphase only (Calendar is untouched); Z / ⌘Z undoes.
    public func hideEvent(_ e: BriefEvent) {
        hiddenEventIDs.insert(e.id)
        lastHiddenEventID = e.id
        UserDefaults.standard.set(Array(hiddenEventIDs.prefix(400)), forKey: Self.hiddenEventsKey)
        if detailID == "e:" + e.id { detailID = nil }
        ownStatus = "Hidden in Counterphase · Z to undo"
        rebuild()
    }

    public func undo() {
        ownStatus = ""
        if let id = lastHiddenEventID {
            lastHiddenEventID = nil
            hiddenEventIDs.remove(id)
            UserDefaults.standard.set(Array(hiddenEventIDs.prefix(400)), forKey: Self.hiddenEventsKey)
            ownStatus = "Shown again"
            rebuild()
            return
        }
        if let quickAdd, quickAdd.canUndo { quickAdd.undo(); return }      // Z right after a quick add removes it
        if undoesEvent, let later = eventLater, later.canUndo { undoesEvent = false; later.undo(); return }
        reminders.undo()
    }

    // MARK: Later on events

    /// Whether an event row offers Later: not ended, and Calendar said it is the owner's to move.
    public func offersLater(_ item: UpcomingItem) -> Bool {
        guard let e = item.event, !item.isPast, let later = eventLater else { return false }
        return later.offers(e)
    }

    /// L, the clock or Later… on an event row.
    public func beginEventLater(_ item: UpcomingItem? = nil) {
        guard let it = item ?? selected, let e = it.event, !it.isPast, let later = eventLater else { return }
        if rows.contains(where: { $0.id == it.id }) { select(it.id) }
        reminders.dismissLaterNotice()
        later.begin(e)
    }

    /// The shared event model: the row moves at once, Calendar is read again once it has the move, a refusal puts it back.
    public func eventLaterChanged(_ change: EventLaterChange) {
        switch change {
        case .moving(let m): shiftEvent(m)
        case .failed(let m): shiftEvent(m.reversed)
        case .moved:
            undoesEvent = true
            Task { [weak self] in await self?.calendarChanged() }
        }
    }

    private func shiftEvent(_ m: EventMove) {
        guard let i = events.firstIndex(where: { UpcomingBuckets.briefID($0) == m.fromID }) else { return }
        events[i].start = m.to.start
        events[i].end = m.to.end
        if selectedID == "e:" + m.fromID { selectedID = "e:" + m.movedID }
        rebuild()
    }

    /// A line from the shared event model.
    public func say(_ line: String) { ownStatus = line }

    /// Quick add added (or undid) something: read Calendar or Reminders again at once and show its day.
    func showAdded(_ kind: QuickAddKind, on day: Date?) async {
        if kind == .event {
            if started { await calendarChanged() } else { await start() }
        } else {
            await reminders.refresh()
            await rebuild()?.value
        }
        guard let day else { return }
        let offset = calendar.dateComponents([.day], from: index.today, to: calendar.startOfDay(for: day)).day ?? 0
        if offset >= 0 { setFocus(offset) }
    }

    public func openRemindersApp() { openURL(Self.remindersAppURL); ownStatus = "Opened Reminders" }

    /// The status bar: what a reminder action says while it is fresh, else the focused day.
    public var status: String {
        if reminders.choosingLater || ownStatus.isEmpty { return reminders.status }
        return ownStatus
    }

    // MARK: Reference lists

    /// Keep aside: every suggested list (or the given ones) becomes a reference list. The card does not return.
    public func keepAside(_ lists: [String]? = nil) {
        let chosen = lists ?? suggestion
        for l in chosen { roleStore.setRole(.reference, for: l) }
        if lists == nil { roleStore.suggestionDone = true }
        refreshLists()
        ownStatus = chosen.count == 1 ? "\(chosen[0]) kept aside" : "\(chosen.count) lists kept aside"
    }

    /// Not this one: the list stays a task list and leaves the suggestion.
    public func notThisOne(_ list: String) {
        roleStore.setRole(.task, for: list)
        refreshLists()
    }

    public func dismissSuggestion() {
        roleStore.suggestionDone = true
        refreshLists()
    }

    /// Bring back: a kept-aside list is a task list again; its undated items return to the shelf.
    public func bringBack(_ list: String) {
        roleStore.setRole(.task, for: list)
        refreshLists()
        ownStatus = "\(list) is back on the shelf"
    }

    // MARK: Keyboard

    /// Handles a key for the Upcoming tab. Returns false when the key is not this tab's.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if reminders.choosingLater { return reminders.handle(key) }
        switch key {
        case .left: moveFocus(by: shiftDown() ? -7 : -1)
        case .right: moveFocus(by: shiftDown() ? 7 : 1)
        case .char("t"): setFocus(0)
        case .down, .char("j"): moveSelection(1)
        case .up, .char("k"): moveSelection(-1)
        case .enter where selected?.reminder != nil: complete()
        case .enter, .char("o"): open()
        case .char("x"):
            if selected?.reminder != nil { complete() }
            else if let f = selected?.followUp { finishFollowUp(f) } else { return false }
        // E edits, ⌫ deletes (with the confirm). The shell never sends them while a text field has the keyboard.
        case .char("e"): if selected?.detailSubject != nil { beginEdit() } else { return false }
        case .char("\u{7F}"), .char("\u{8}"): if selected?.detailSubject != nil { beginDelete() } else { return false }
        case .char(" "): if let s = selected, s.kind != .parcel { toggleDetail() } else { return false }
        case .char("l"):
            if let s = selected, s.reminder != nil, !s.isDone { beginLater() }
            else if let s = selected, s.event != nil, !s.isPast, eventLater?.editor != nil { beginEventLater() }
            else { return false }
        case .char("H"): toggleShowCompleted()
        case .char("z"): undo()
        case .char("n"): if let quickAdd { quickAdd.focus() } else { return false }
        case .escape:
            if ask.hasResult { ask.clear() }
            else if detailID != nil { closeDetail() }
            else if let quickAdd, quickAdd.isActive { quickAdd.cancel() }
            else if selectedID != nil { select(nil) } else { return false }
        default: return false
        }
        return true
    }

    /// Most useful first: a narrow window drops hints from the end (StatusBar).
    public static let keyHints: [(String, String)] = FooterHints.agenda

    public static func systemShift() -> Bool {
        #if os(macOS)
        NSEvent.modifierFlags.contains(.shift)
        #else
        false
        #endif
    }

    // MARK: The badge

    /// The sidebar badge: reminders due today or overdue, not snoozed.
    public var dueCount: Int { Self.dueCount(reminders.phase == .ready ? reminders.items : [], now: now(), calendar: calendar) }

    public static func dueCount(_ items: [ReminderItem], now: Date, calendar: Calendar) -> Int {
        guard let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) else { return 0 }
        let limit = Timestamp(end.timeIntervalSince1970)
        return items.filter { ($0.later ?? 0) == 0 && ($0.due ?? 0) != 0 && ($0.due ?? 0) < limit }.count
    }
}
