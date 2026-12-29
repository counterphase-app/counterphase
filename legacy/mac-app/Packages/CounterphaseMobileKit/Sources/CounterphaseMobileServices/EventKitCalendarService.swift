// The phone's own Calendar and Reminders through EventKit (plan §3.1). Full access is asked for only when the Today strip
// first appears and the owner taps to show it; denial is respected and never asked again (the strip links to Settings).
// Events carry EventKit's external identifier so the Mac's notes can be matched (TodayMerge).

#if os(iOS)
import Foundation
import EventKit
import CoreGraphics
import CounterphaseSync
import CounterphaseCore
import CounterphaseMobileCore

public final class EventKitCalendarService: CalendarService, @unchecked Sendable {
    // EKEventStore is safe to use from any thread; it is created once and never replaced.
    private let store = EKEventStore()

    public init() {}

    static func map(_ status: EKAuthorizationStatus) -> CalendarAccess {
        switch status {
        case .fullAccess: .granted
        case .writeOnly: .writeOnly
        case .denied: .denied
        case .restricted: .restricted
        case .notDetermined: .notDetermined
        @unknown default: .denied
        }
    }

    public func access() async -> CalendarAccessState {
        CalendarAccessState(events: Self.map(EKEventStore.authorizationStatus(for: .event)),
                            reminders: Self.map(EKEventStore.authorizationStatus(for: .reminder)))
    }

    public func requestAccess() async -> CalendarAccessState {
        let now = await access()
        if now.events == .notDetermined { _ = try? await store.requestFullAccessToEvents() }
        if now.reminders == .notDetermined { _ = try? await store.requestFullAccessToReminders() }
        return await access()
    }

    public func events(from: Date, to: Date) async throws -> [EventCard] {
        guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else { return [] }
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
        return store.events(matching: predicate).map { e in
            EventCard(id: "\(e.calendarItemIdentifier)|\(Int(e.startDate.timeIntervalSince1970))",
                      title: e.title ?? "", start: e.startDate, end: e.endDate, location: e.location ?? "",
                      color: Self.hex(e.calendar?.cgColor), externalID: e.calendarItemExternalIdentifier ?? "")
        }
    }

    public func reminders(dueBefore: Date) async throws -> [ReminderCard] {
        guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else { return [] }
        let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: dueBefore, calendars: nil)
        return await withCheckedContinuation { (done: CheckedContinuation<[ReminderCard], Never>) in
            store.fetchReminders(matching: predicate) { found in
                let cards = (found ?? []).map { r in
                    ReminderCard(id: r.calendarItemIdentifier, title: r.title ?? "", list: r.calendar?.title ?? "",
                                 due: r.dueDateComponents.flatMap { Calendar.current.date(from: $0) },
                                 externalID: r.calendarItemExternalIdentifier ?? "")
                }
                done.resume(returning: cards)
            }
        }
    }

    public func setCompleted(_ id: String, _ done: Bool) async throws {
        guard let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw CalendarServiceError.notFound }
        r.isCompleted = done
        try store.save(r, commit: true)
    }

    public func add(_ draft: PhoneAdd) async throws -> String {
        switch draft.kind {
        case .event:
            guard let calendar = store.defaultCalendarForNewEvents else { throw CalendarServiceError.noAccess }
            let e = EKEvent(eventStore: store)
            e.title = draft.title
            e.startDate = draft.start
            e.endDate = draft.end
            e.isAllDay = draft.allDay
            e.calendar = calendar
            try store.save(e, span: .thisEvent, commit: true)
            return e.calendarItemIdentifier
        case .reminder:
            guard let list = store.defaultCalendarForNewReminders() else { throw CalendarServiceError.noAccess }
            let r = EKReminder(eventStore: store)
            r.title = draft.title
            r.calendar = list
            let parts: Set<Calendar.Component> = draft.timed ? [.year, .month, .day, .hour, .minute] : [.year, .month, .day]
            r.dueDateComponents = Calendar.current.dateComponents(parts, from: draft.start)
            try store.save(r, commit: true)
            return r.calendarItemIdentifier
        }
    }

    public func remove(_ id: String) async throws {
        switch store.calendarItem(withIdentifier: id) {
        case let e as EKEvent: try store.remove(e, span: .thisEvent, commit: true)
        case let r as EKReminder: try store.remove(r, commit: true)
        default: throw CalendarServiceError.notFound
        }
    }

    public func changes() -> AsyncStream<Void> {
        // One store in this process, so any store's change notification is ours.
        AsyncStream { continuation in
            let task = Task {
                for await _ in NotificationCenter.default.notifications(named: .EKEventStoreChanged, object: nil) {
                    continuation.yield()
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    static func hex(_ color: CGColor?) -> String {
        guard let c = color?.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil),
              let parts = c.components, parts.count >= 3 else { return "" }
        let v = parts.prefix(3).map { Int((max(0, min(1, $0)) * 255).rounded()) }
        return String(format: "#%02X%02X%02X", v[0], v[1], v[2])
    }
}
#endif
