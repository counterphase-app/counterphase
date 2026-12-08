// State for the Reminders tab: access, the rows, open groups, the selection and the keyboard. Reminders are
// read live through `RemindersSource`; complete, reopen and Later are written to Reminders and read back there. Later
// moves the real due date (8 December 2026), for Agenda and the Brief alike: the row moves at once, Undo puts it back.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
#if os(macOS)
import AppKit
#endif

@MainActor @Observable
public final class RemindersViewModel {
    public enum Phase: Equatable, Sendable {
        case loading
        /// Reminders access is not granted (denied, restricted or write-only).
        case denied
        case failed(String)
        case ready
    }

    /// The last change Z reverses.
    public enum UndoStep: Equatable, Sendable {
        case reopen(id: String)
        /// Later moved the due date; Z puts back the exact date it had.
        case unmove(ReminderMove)
        /// A completed reminder was marked not done (Upcoming's "Show completed"); Z ticks it off again.
        case recomplete(id: String)
    }

    public private(set) var phase: Phase = .loading
    public private(set) var items: [ReminderItem] = []
    /// Open reminders with an alert (a time or a place), from the last read. Someday leaves them out.
    public private(set) var alarmed: Set<String> = []
    /// Reminders completed in the last 14 days, newest first. Read only while `wantsCompleted` (Upcoming's "Show
    /// completed"); never part of `items`, so the Brief and the badge never count them.
    public private(set) var completed: [CompletedReminder] = []
    /// Upcoming shows completed items: every read of Reminders also reads the completed ones.
    @ObservationIgnored public var wantsCompleted = false
    public private(set) var rows: [ReminderRow] = []
    public private(set) var expanded: Set<String> = []
    public private(set) var selectedID: String?
    /// Waiting for 1–4 (or Pick…) after L.
    public private(set) var choosingLater = false
    /// Pick…: the day picker is open over the chooser.
    public var pickingDay = false
    /// The reminder Later acts on, fixed when it was asked.
    public private(set) var laterTarget: ReminderItem?
    /// What the last Later did, shown as a toast: moved (with Undo) or a repeating reminder to move in Reminders.
    public private(set) var laterNotice: ReminderLaterNotice?
    /// The Brief listens when Later was asked there: the row leaves at once, then the outcome line.
    @ObservationIgnored public var laterRelay: ReminderLaterRelay?
    @ObservationIgnored private var relaying = false
    public private(set) var undoStep: UndoStep?
    /// The status bar line.
    public var status = ""
    /// The reminder selected in Upcoming (the tab that replaced this list on 3 December 2026): Summarise, ⇧T and
    /// Later's 1–4 act on it.
    public var upcomingSelection: ReminderItem?
    /// Called after every read of Reminders; Upcoming re-buckets.
    @ObservationIgnored public var onItemsChanged: (@MainActor () -> Void)?

    @ObservationIgnored private let source: RemindersSource
    @ObservationIgnored private let now: @Sendable () -> Date
    @ObservationIgnored private let calendar: Calendar
    @ObservationIgnored private let openURL: @MainActor (URL) -> Void
    @ObservationIgnored private var watching: Task<Void, Never>?
    /// The last action task, so tests can wait for it.
    @ObservationIgnored public private(set) var pending: Task<Void, Never>?

    public static let deniedText = "Reminders access is not granted. Allow Counterphase in System Settings → Privacy & Security → Reminders."
    public static let settingsURL = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders")!

    public init(source: RemindersSource, now: @escaping @Sendable () -> Date = { Date() }, calendar: Calendar = .current,
                openURL: @escaping @MainActor (URL) -> Void = RemindersViewModel.openInSystem) {
        self.source = source; self.now = now; self.calendar = calendar; self.openURL = openURL
        settle(keeping: nil)
    }

    /// Times for "until …" and the Later choices.
    public var clock: MailClock { MailClock(now: now(), calendar: calendar) }

    public var selectedRow: ReminderRow? { rows.first { $0.id == selectedID } }
    public var current: ReminderItem? { upcomingSelection ?? selectedRow?.item }

    // MARK: Loading

    /// Asks for access the first time (the system prompt), then reads, then follows changes made in Reminders.
    public func start() async {
        await refresh(requestAccess: true)
        await watchIfReady()
    }

    /// Reads Reminders again without asking, and starts following its changes once access is granted: after
    /// onboarding or System Settings allowed it while the app was running (sources changed, 3 December 2026).
    public func follow() async {
        await refresh(requestAccess: false)
        await watchIfReady()
    }

    private func watchIfReady() async {
        guard watching == nil, phase == .ready else { return }
        let stream = await source.changes()
        guard watching == nil else { return }
        watching = Task { [weak self] in
            for await _ in stream { await self?.refresh(requestAccess: false) }
        }
    }

    public func refresh(requestAccess: Bool = false) async {
        let permission = requestAccess ? await source.requestAccess() : await source.permission()
        guard permission == .granted else {
            phase = permission == .notDetermined && !requestAccess ? .loading : .denied
            items = []
            completed = []
            settle(keeping: nil)
            onItemsChanged?()
            return
        }
        do {
            items = try await source.items()
            alarmed = await source.alarmed
            phase = .ready
            completed = wantsCompleted ? ((try? await source.completed(calendar: calendar)) ?? completed) : []
        } catch RemindersError.notGranted {
            phase = .denied
            items = []
            completed = []
        } catch {
            phase = .failed((error as? LocalizedError)?.errorDescription ?? "Reminders could not be read.")
        }
        settle(keeping: selectedID)
        if let s = upcomingSelection { upcomingSelection = items.first { $0.id == s.id } }
        onItemsChanged?()
    }

    private func settle(keeping key: String?) {
        let at = rows.firstIndex { $0.id == selectedID } ?? 0
        switch phase {
        case .loading: rows = RemindersFeed.notice("Reading Reminders…")
        case .denied: rows = RemindersFeed.notice(Self.deniedText)
        case .failed(let why): rows = RemindersFeed.notice(why)
        case .ready: rows = RemindersFeed.build(items: items, expanded: expanded)
        }
        guard !rows.isEmpty else { selectedID = nil; return }
        var i = key.flatMap { k in rows.firstIndex { $0.id == k } } ?? min(max(at, 0), rows.count - 1)
        while i < rows.count, !rows[i].isSelectable { i += 1 }
        if i >= rows.count {
            i = rows.count - 1
            while i >= 0, !rows[i].isSelectable { i -= 1 }
        }
        selectedID = i >= 0 ? rows[i].id : nil
    }

    // MARK: Selection and groups

    public func select(_ id: String) {
        guard let row = rows.first(where: { $0.id == id }), row.isSelectable else { return }
        selectedID = id
    }

    public func move(_ delta: Int) {
        guard var n = rows.firstIndex(where: { $0.id == selectedID }) else {
            if let first = rows.first(where: \.isSelectable) { select(first.id) }
            return
        }
        n += delta
        while n >= 0, n < rows.count, !rows[n].isSelectable { n += delta }
        guard n >= 0, n < rows.count else { return }
        select(rows[n].id)
    }

    public func toggleGroup(_ cat: String, open want: Bool? = nil) {
        let open = want ?? !expanded.contains(cat)
        guard open != expanded.contains(cat) else { return }
        if open { expanded.insert(cat) } else { expanded.remove(cat) }
        settle(keeping: "g:" + cat)
    }

    /// Return: a group opens or closes; a reminder opens in Reminders.
    public func activate(_ id: String? = nil) {
        if let id { select(id) }
        guard let row = selectedRow else { return }
        if let g = row.group { toggleGroup(g.cat) } else if let item = row.item { openInReminders(item) }
    }

    private func target(_ item: ReminderItem?) -> ReminderItem? {
        if let item, let row = rows.first(where: { $0.item?.id == item.id }) { selectedID = row.id }
        return item ?? current
    }

    // MARK: Actions

    public func complete(_ item: ReminderItem? = nil) {
        guard let it = target(item) else { return }
        status = "Completing…"
        run { s in
            switch try await s.source.complete(it.id) {
            case .completed:
                s.undoStep = .reopen(id: it.id)
                return "Completed · Z to undo"
            case .nextOccurrence:
                s.undoStep = nil
                return "Done; it repeats, so the next one is on the list"
            case .alreadyDone:
                return "Already completed"
            }
        }
    }

    /// The side panel's Someday: open reminders with no date and no alert, not hidden with Later.
    public var someday: [ReminderItem] { items.filter { $0.due == nil && $0.later == nil && !alarmed.contains($0.id) } }

    /// Someday's "Give it a day": the reminder gets that day (no time, no alert) and moves to Upcoming.
    public func giveDay(_ item: ReminderItem, day: Date) {
        status = "Giving it a day…"
        let calendar = calendar
        run { s in
            try await s.source.giveDay(item.id, day: day, calendar: calendar)
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_GB")
            f.calendar = calendar
            f.timeZone = calendar.timeZone
            f.dateFormat = "EEE d MMM"
            return "“\(item.title)” is on \(f.string(from: day)) in Agenda"
        }
    }

    /// Reads the completed reminders now (Show completed was switched on), or forgets them (switched off).
    public func refreshCompleted() async {
        if wantsCompleted, phase == .ready {
            completed = (try? await source.completed(calendar: calendar)) ?? completed
        } else {
            completed = []
        }
        onItemsChanged?()
    }

    /// Un-tick: a completed reminder is open again (the undo of complete, run forwards); Z ticks it off again.
    public func reopen(_ item: ReminderItem) {
        status = "Marking not done…"
        run { s in
            try await s.source.reopen(item.id)
            s.undoStep = .recomplete(id: item.id)
            return "Not done any more · Z to undo"
        }
    }

    /// L, the clock on a row, or Later… in a menu: the chooser (1 this evening · 2 tomorrow · 3 weekend · 4 next week ·
    /// Pick…). `fromBrief`: the Brief hears what happened (`laterRelay`).
    public func beginLater(for item: ReminderItem? = nil, fromBrief: Bool = false) {
        guard let it = target(item) else { return }
        laterTarget = it
        relaying = fromBrief
        choosingLater = true
        pickingDay = false
        status = LaterChoice.reminderKeysHint
    }

    /// Later's choices for the reminder in hand, with the date and time it would move to (its time of day kept).
    /// After 17:30 the list starts at tomorrow.
    public var laterChoices: [LaterChoice] {
        let now = now()
        let from = laterTarget.flatMap { Self.due($0, calendar: calendar) }
        return ReminderLaterPlan.choices(now: now, calendar: calendar).map { choice in
            let to = ReminderLaterPlan.target(choice, from: from, now: now, calendar: calendar)
            return LaterChoice(number: choice.number ?? 0, title: Self.choiceTitle(choice), until: Timestamp(to.date.timeIntervalSince1970),
                               when: Self.whenText(to, now: now, calendar: calendar))
        }
    }

    /// The reminder the chooser is for, as its subtitle.
    public var laterTitle: String? { laterTarget?.title ?? target(nil)?.title }

    public func cancelLater() {
        if relaying { laterRelay?.finished("", false) }     // the Brief's hint goes too
        relaying = false
        choosingLater = false
        pickingDay = false
        laterTarget = nil
        status = ""
    }

    /// Pick…: the day picker. The first day it offers is today.
    public func beginPickDay() {
        guard choosingLater else { return }
        pickingDay = true
    }

    /// A key or click in the chooser: 1–4. A choice not offered now (this evening after 17:30) does nothing.
    public func later(_ choice: Int, item: ReminderItem? = nil) {
        guard let c = ReminderLater(number: choice),
              ReminderLaterPlan.choices(now: now(), calendar: calendar).contains(c) else { return }
        later(c, item: item)
    }

    /// Pick…'s day.
    public func later(on day: Date, item: ReminderItem? = nil) { later(.day(day), item: item) }

    /// Moves the reminder's due date in Reminders. The row moves at once (to its new day in Agenda, out of the Brief's
    /// Today); Reminders confirms it, or it comes back with the reason. A repeating reminder waits for Reminders, which
    /// may say it must be moved there.
    public func later(_ choice: ReminderLater, item: ReminderItem? = nil) {
        let relay = relaying ? laterRelay : nil
        choosingLater = false
        pickingDay = false
        relaying = false
        let chosen = item ?? laterTarget
        laterTarget = nil
        guard let it = target(chosen) else { return }
        let now = now(), cal = calendar
        let to = ReminderLaterPlan.target(choice, from: Self.due(it, calendar: cal), now: now, calendar: cal)
        let when = Self.whenText(to, now: now, calendar: cal)
        if !it.repeats, let i = items.firstIndex(where: { $0.id == it.id }) {
            let moved = Self.redated(it, to: to, now: now, calendar: cal)
            items[i] = moved
            settle(keeping: selectedID)
            if let s = upcomingSelection, s.id == it.id { upcomingSelection = moved }
            onItemsChanged?()
            relay?.moved(moved)
        }
        status = "Moving…"
        laterNotice = nil
        let source = source
        run { s in
            do {
                let move = try await source.later(it.id, choice, calendar: cal)
                s.undoStep = .unmove(move)
                s.laterNotice = ReminderLaterNotice(kind: .moved, item: it, text: "Moved to \(when)")
                let line = "Moved to \(when) · Z to undo"
                relay?.finished(line, true)
                return line
            } catch {
                let line = (error as? LocalizedError)?.errorDescription ?? "That did not work; Reminders was not changed."
                if case RemindersError.repeatsMoveInReminders? = error as? RemindersError {
                    s.laterNotice = ReminderLaterNotice(kind: .repeats, item: it, text: line)
                }
                relay?.finished(line, false)
                throw error
            }
        }
    }

    public func dismissLaterNotice() { laterNotice = nil }

    /// The due date as Reminders holds it: midnight is a day only (the app's convention everywhere).
    static func due(_ it: ReminderItem, calendar: Calendar) -> ReminderDue? {
        guard let ts = it.due, ts != 0 else { return nil }
        let d = Date(timeIntervalSince1970: TimeInterval(ts))
        let c = calendar.dateComponents([.hour, .minute, .second], from: d)
        return ReminderDue(date: d, timed: !(c.hour == 0 && c.minute == 0 && c.second == 0))
    }

    /// The reminder as it reads after the move, before Reminders is read again.
    static func redated(_ it: ReminderItem, to: ReminderDue, now: Date, calendar: Calendar) -> ReminderItem {
        let ts = Timestamp(to.date.timeIntervalSince1970), n = Timestamp(now.timeIntervalSince1970)
        var r = it
        r.due = ts
        r.dueText = ReminderView.dateText(ts, now: n, timeZone: calendar.timeZone)
        r.later = nil
        let w = ReminderView.why(due: ts, created: it.created, priority: nil, now: n, timeZone: calendar.timeZone)
        r.matters = w != nil
        r.rank = w?.0 ?? 9
        r.why = w?.1 ?? ""
        r.tier = Freshness.reminder(r, now: n)
        return r
    }

    static func choiceTitle(_ c: ReminderLater) -> String {
        switch c {
        case .evening: "This evening"
        case .tomorrow: "Tomorrow"
        case .weekend: "This weekend"
        case .nextWeek: "Next week"
        case .day: "Pick…"
        }
    }

    /// "18:00" today, "Wed 9 Dec, 09:30", or "Wed 9 Dec" for a day without a time.
    static func whenText(_ due: ReminderDue, now: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        if calendar.isDate(due.date, inSameDayAs: now) {
            f.dateFormat = "HH:mm"
            return due.timed ? "today " + f.string(from: due.date) : "today"
        }
        f.dateFormat = due.timed ? "EEE d MMM, HH:mm" : "EEE d MMM"
        return f.string(from: due.date)
    }

    public func undo() {
        guard let step = undoStep else { status = "Nothing to undo"; return }
        undoStep = nil
        status = "Undoing…"
        run { s in
            switch step {
            case .reopen(let id): try await s.source.reopen(id)
            case .unmove(let move):
                try await s.source.undoLater(move)
                s.laterNotice = nil
            case .recomplete(let id): _ = try await s.source.complete(id)
            }
            return "Undone"
        }
    }

    public func openInReminders(_ item: ReminderItem? = nil) {
        guard let it = target(item), let url = RemindersSource.openURL(it.id) else { return }
        openURL(url)
        status = "Opened in Reminders"
    }

    public func openSettings() { openURL(Self.settingsURL) }

    /// One change at a time: do it, read the list again, say what happened.
    private func run(_ body: @escaping @MainActor (RemindersViewModel) async throws -> String) {
        let previous = pending
        pending = Task { [weak self] in
            await previous?.value
            guard let self else { return }
            do {
                let message = try await body(self)
                await self.refresh()
                self.status = message
            } catch {
                await self.refresh()
                self.status = (error as? LocalizedError)?.errorDescription ?? "That did not work."
            }
        }
    }

    // MARK: Keyboard

    /// Handles a key for the Reminders tab. Returns false when the key is not this tab's.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if choosingLater {
            if pickingDay {
                if key == .escape { pickingDay = false; return true }
                return false        // the day picker has the keyboard
            }
            if case .char(let c) = key, let n = Int(String(c)), (1...4).contains(n) { later(n) }
            else if case .char("5") = key { beginPickDay() }
            else { cancelLater() }
            return true
        }
        switch key {
        case .down, .char("j"): move(1)
        case .up, .char("k"): move(-1)
        case .enter, .char("o"): activate()
        case .right: if let g = selectedRow?.group { toggleGroup(g.cat, open: true) } else { return false }
        case .left: if let g = selectedRow?.group { toggleGroup(g.cat, open: false) } else { return false }
        case .char("x"), .char(" "): if current != nil { complete() } else { return false }
        case .char("l"): beginLater()
        case .char("z"): undo()
        default: return false
        }
        return true
    }

    public static let keyHints: [(String, String)] = [
        ("J K", "move"), ("X", "complete"), ("L", "later"), ("↵", "open in Reminders"), ("Z", "undo"),
    ]

    // MARK: Construction

    public static func openInSystem(_ url: URL) {
        SafeOpen.open(url, provenance: .appBuilt)
    }

    /// The real Reminders. The store is passed only so the snoozes kept by the old local Later can be cleared.
    public static func live() -> RemindersViewModel {
        let snoozes: any SnoozeStore = (try? CounterphaseStore(url: CounterphaseStore.defaultURL())) ?? MemorySnoozes()
        return RemindersViewModel(source: RemindersSource(store: EventKitReminderStore(), snoozes: snoozes))
    }

    /// Synthetic reminders around the fixtures' "now".
    public static func fixtures(permission: EventKitPermission = .granted,
                                records: [ReminderRecord] = ReminderFixtures.records) -> RemindersViewModel {
        let snoozes = MemorySnoozes()
        let clock = MailFixtures.clock
        let source = RemindersSource(store: InMemoryReminderStore(records, permission: permission, clock: { MailFixtures.now }),
                                     snoozes: snoozes, timeZone: clock.calendar.timeZone, clock: { MailFixtures.now })
        return RemindersViewModel(source: source, now: { MailFixtures.now }, calendar: clock.calendar, openURL: { _ in })
    }
}

/// The toast after Later on a reminder.
public struct ReminderLaterNotice: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// Moved in Reminders; Undo puts the old date back.
        case moved
        /// A repeating reminder Counterphase cannot move safely: Open in Reminders.
        case repeats
    }
    public var kind: Kind
    public var item: ReminderItem
    public var text: String
}

/// The Brief, told about a Later it asked for: the row as moved (at once), then the outcome line and whether Z undoes it.
public struct ReminderLaterRelay {
    public var moved: @MainActor (ReminderItem) -> Void
    public var finished: @MainActor (String, Bool) -> Void
    public init(moved: @escaping @MainActor (ReminderItem) -> Void, finished: @escaping @MainActor (String, Bool) -> Void) {
        self.moved = moved; self.finished = finished
    }
}

extension LaterChoice {
    /// The status bar while a reminder's chooser shows.
    public static let reminderKeysHint = "Later: pick a time, press 1–4, or 5 to pick a day · Esc cancels"
    /// The chooser's line for a reminder: Later moves its date in Reminders.
    public static let reminderPrompt = "Move it to…"
}
