// The Today strip's merge (plan §3.1, amendment 6). The phone's own Calendar and Reminders are authoritative: they
// decide whether an event exists and when, and they stay right while the Mac sleeps. The Mac's copy only adds what the
// phone cannot know (prep notes), and only when exactly one Mac event matches; an ambiguous note is left out. With no
// access on the phone, the strip shows the Mac's copy and says how old it is.

import Foundation
import CounterphaseSync

public enum TodayMerge {
    /// Two copies are the same occurrence when they share EventKit's external identifier and start within a minute.
    public static let sameStart: TimeInterval = 60

    static func matches(_ a: EventCard, _ b: EventCard) -> Bool {
        !a.externalID.isEmpty && a.externalID == b.externalID && abs(a.start.timeIntervalSince(b.start)) < sameStart
    }

    /// `phone` is nil when the phone has no access to Calendar; then the Mac's events stand as they are.
    public static func events(phone: [EventCard]?, mac: [EventCard]) -> [EventCard] {
        guard let phone else { return mac.sorted(by: order) }
        return phone.map { event in
            var e = event
            let fromMac = mac.filter { matches($0, event) }
            let twins = phone.filter { matches($0, event) }
            // One Mac event for one phone event: take its note. More on either side: no note rather than a wrong one.
            if fromMac.count == 1, twins.count == 1, e.prep.isEmpty { e.prep = fromMac[0].prep }
            return e
        }
        .sorted(by: order)
    }

    /// `phone` is nil when the phone has no access to Reminders. A reminder ticked on the phone stays hidden, even when an
    /// older snapshot (or a slow EventKit refresh) still lists it; `ticked` holds ids and external ids.
    public static func reminders(phone: [ReminderCard]?, mac: [ReminderCard], ticked: Set<String>) -> [ReminderCard] {
        let source = phone ?? mac
        return source.filter { r in !ticked.contains(r.id) && (r.externalID.isEmpty || !ticked.contains(r.externalID)) }
            .sorted { ($0.due ?? .distantFuture, $0.title) < ($1.due ?? .distantFuture, $1.title) }
    }

    static func order(_ a: EventCard, _ b: EventCard) -> Bool { (a.start, a.title) < (b.start, b.title) }
}

/// What the strip shows now: events not yet over today, then reminders due by the end of today (overdue first).
public struct TodayStripContent: Sendable, Equatable {
    public var events: [EventCard]
    public var reminders: [ReminderCard]
    /// The next event to start, for its live countdown.
    public var next: EventCard?

    public init(events: [EventCard], reminders: [ReminderCard], now: Date, calendar: Calendar) {
        let endOfDay = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now.addingTimeInterval(86_400)
        self.events = events.filter { $0.end > now && $0.start < endOfDay }
        self.reminders = reminders.filter { ($0.due ?? .distantPast) < endOfDay }
        next = self.events.first { $0.start > now }
    }

    public var isEmpty: Bool { events.isEmpty && reminders.isEmpty }
    public var count: Int { events.count + reminders.count }

    /// "in 24 min" while the next event is under three hours away; nil otherwise.
    public static func countdown(to start: Date, now: Date) -> String? {
        let minutes = Int((start.timeIntervalSince(now) / 60).rounded(.up))
        guard minutes > 0, minutes < 180 else { return nil }
        if minutes < 60 { return "in \(minutes) min" }
        let h = minutes / 60, m = minutes % 60
        return m == 0 ? "in \(h) h" : "in \(h) h \(m) min"
    }
}
