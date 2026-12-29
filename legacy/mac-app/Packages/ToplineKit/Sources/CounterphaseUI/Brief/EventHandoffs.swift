// R2-A event hand-offs on the Brief's tiles: "Remind me…" (an Apple Reminders reminder with an alert, 15 min before
// by default, in the list the user picks; it reaches the iPhone through Reminders) and "Run shortcut…" (opens a
// user-named Shortcut with the event's title and start, so people can make it set an alarm on their side).
// Also the tiles' heading: "Next up" when none of the shown tiles is today, with the day said once above them.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// The reminder "Remind me…" adds for an event.
public struct EventReminderRequest: Equatable, Sendable {
    public static let defaultLead = 15

    public var title: String
    public var notes: String
    /// When the event starts; the reminder is due then.
    public var due: Date
    /// Minutes before `due` that the alert rings.
    public var leadMinutes: Int
    public var listID: String?

    public var alarm: Date { due.addingTimeInterval(TimeInterval(-leadMinutes * 60)) }

    public static func from(_ e: BriefEvent, leadMinutes: Int = defaultLead, listID: String? = nil, calendar: Calendar) -> EventReminderRequest {
        let start = Date(timeIntervalSince1970: TimeInterval(e.start))
        let detail = [e.calendar, e.location].filter { !$0.isEmpty } + ["starts " + BriefText.hm(e.start, calendar: calendar)]
        return EventReminderRequest(title: e.title, notes: detail.joined(separator: " · "), due: start,
                                    leadMinutes: max(0, leadMinutes), listID: listID)
    }
}

public enum ShortcutHandoff {
    public static let settingKey = "handoff.shortcut"

    /// `shortcuts://run-shortcut?name=<name>&input=text&text=<title · yyyy-MM-dd HH:mm>`; nil without a name.
    public static func url(name: String, event e: BriefEvent, calendar: Calendar) -> URL? {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty else { return nil }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "yyyy-MM-dd HH:mm"
        var c = URLComponents()
        c.scheme = "shortcuts"
        c.host = "run-shortcut"
        c.queryItems = [URLQueryItem(name: "name", value: n), URLQueryItem(name: "input", value: "text"),
                        URLQueryItem(name: "text", value: e.title + " · " + f.string(from: Date(timeIntervalSince1970: TimeInterval(e.start))))]
        return c.url
    }
}

/// What the tiles' heading says.
public struct TileHeading: Equatable, Sendable {
    public var title: String
    public var subtitle: String
    /// The day, said once above the tiles when they all fall on it and it is not today.
    public var day: String?

    /// "Today" when anything shown is today (reminders always are); else "Next up", with the day above the tiles when
    /// every event shares it.
    public static func compute(events: [BriefEvent], reminders: Int, now: Timestamp, calendar: Calendar) -> TileHeading {
        let today = Date(timeIntervalSince1970: TimeInterval(now))
        let days = events.map { Date(timeIntervalSince1970: TimeInterval($0.start)) }
        if reminders > 0 || days.isEmpty || days.contains(where: { calendar.isDate($0, inSameDayAs: today) }) {
            return TileHeading(title: "Today", subtitle: "Coming up next", day: nil)
        }
        let first = days.min()!
        guard days.allSatisfy({ calendar.isDate($0, inSameDayAs: first) }) else {
            return TileHeading(title: "Next up", subtitle: "Nothing more today", day: nil)
        }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "EEEE d MMMM"
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: today).map { calendar.isDate(first, inSameDayAs: $0) } ?? false
        return TileHeading(title: "Next up", subtitle: "Nothing more today",
                           day: (tomorrow ? "Tomorrow · " : "") + f.string(from: first))
    }
}

/// The two hand-offs, behind a protocol so fixtures and tests never touch EventKit or open URLs.
@MainActor public protocol EventHandoffs: AnyObject {
    func reminderLists() async -> [ReminderListChoice]
    /// Adds the reminder; returns the status line.
    func remind(_ request: EventReminderRequest) async throws -> String
    var shortcutName: String? { get set }
    /// The list chosen last time, so it is preselected.
    var reminderListID: String? { get set }
    func open(_ url: URL)
}

@MainActor public final class LiveEventHandoffs: EventHandoffs {
    let writer: any ReminderWriting
    let store: CounterphaseStore
    static let listKey = "handoff.reminderList"

    public init(writer: any ReminderWriting = EventKitReminderWriter(), store: CounterphaseStore) {
        self.writer = writer
        self.store = store
    }

    public func reminderLists() async -> [ReminderListChoice] { (try? await writer.lists()) ?? [] }

    public func remind(_ r: EventReminderRequest) async throws -> String {
        _ = try await writer.addReminder(title: r.title, notes: r.notes, due: r.due, alarmMinutesBefore: r.leadMinutes, listID: r.listID)
        reminderListID = r.listID
        return "Reminder added · rings \(r.leadMinutes) min before, on your iPhone too"
    }

    public var shortcutName: String? {
        get { (try? store.setting(ShortcutHandoff.settingKey)).flatMap { $0.isEmpty ? nil : $0 } }
        set { try? store.setSetting(ShortcutHandoff.settingKey, newValue) }
    }

    public var reminderListID: String? {
        get { try? store.setting(Self.listKey) }
        set { try? store.setSetting(Self.listKey, newValue) }
    }

    public func open(_ url: URL) { SafeOpen.open(url, provenance: .appBuilt) }
}

/// Records what was asked. Fixtures, previews and tests.
@MainActor public final class PreviewEventHandoffs: EventHandoffs {
    public private(set) var reminders: [EventReminderRequest] = []
    public private(set) var opened: [URL] = []
    public var lists: [ReminderListChoice]
    public var shortcutName: String?
    public var reminderListID: String?

    public init(lists: [ReminderListChoice] = [ReminderListChoice(id: "home", title: "Home"), ReminderListChoice(id: "work", title: "Work")],
                shortcutName: String? = nil) {
        self.lists = lists
        self.shortcutName = shortcutName
    }

    public func reminderLists() async -> [ReminderListChoice] { lists }

    public func remind(_ r: EventReminderRequest) async throws -> String {
        reminders.append(r)
        reminderListID = r.listID
        return "Preview only: no reminder was added"
    }

    public func open(_ url: URL) { opened.append(url) }
}
