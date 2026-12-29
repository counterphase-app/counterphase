// The Today strip's state (plan §3.1, amendment 6): the phone's own Calendar and Reminders, authoritative and live while
// the Mac sleeps, merged with what only the Mac knows. It never asks for access by itself: the strip offers, the owner
// taps. Denied access is respected (the strip shows the Mac's copy with its age and links to Settings). It refreshes when
// Calendar or Reminders change on the phone, so an event added in Calendar appears without the Mac.

import Foundation
import Observation
import CounterphaseSync
import CounterphaseMobileCore
import CounterphaseMobileServices

@MainActor @Observable
public final class TodayModel {
    public private(set) var access: CalendarAccessState = .unknown
    /// nil until read, and while there is no access.
    public private(set) var phoneEvents: [EventCard]?
    public private(set) var phoneReminders: [ReminderCard]?
    /// Reminders ticked on the phone (ids and external ids): hidden at once, and against any older snapshot.
    public private(set) var ticked: Set<String> = []
    /// True once access has been read; until then the strip shows nothing rather than a wrong offer.
    public private(set) var ready = false
    /// When the last read failed, the one quiet line saying so.
    public private(set) var problem: String?

    @ObservationIgnored private(set) var service: any CalendarService
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored let now: @MainActor () -> Date
    @ObservationIgnored let calendar: Calendar

    public init(service: any CalendarService, calendar: Calendar, now: @escaping @MainActor () -> Date) {
        self.service = service
        self.calendar = calendar
        self.now = now
    }

    /// Switches to another source (the demo's fake, or back to EventKit) and reads it.
    public func use(_ service: any CalendarService) async {
        watcher?.cancel()
        watcher = nil
        self.service = service
        ticked = []
        phoneEvents = nil
        phoneReminders = nil
        ready = false
        await start()
    }

    /// Reads access and today's items, then follows changes for as long as the model lives.
    public func start() async {
        access = await service.access()
        await reload()
        ready = true
        guard watcher == nil else { return }
        let stream = service.changes()
        watcher = Task { [weak self] in
            for await _ in stream {
                await self?.reload()
            }
        }
    }

    /// The owner tapped "Show today's calendar": the system asks, once.
    public func requestAccess() async {
        access = await service.requestAccess()
        await reload()
    }

    public func reload() async {
        let t = now()
        let start = calendar.startOfDay(for: t)
        let end = calendar.date(byAdding: .day, value: 1, to: start) ?? t.addingTimeInterval(86_400)
        do {
            phoneEvents = access.events.canRead ? try await service.events(from: start, to: end) : nil
            phoneReminders = access.reminders.canRead ? try await service.reminders(dueBefore: end) : nil
            problem = nil
        } catch {
            problem = "Calendar could not be read just now."
        }
    }

    /// The strip's content: the phone's copy first, the Mac's notes added, ticked reminders gone.
    public func content(mac: BriefSnapshot?) -> TodayStripContent {
        let events = TodayMerge.events(phone: phoneEvents, mac: mac?.events ?? [])
        let reminders = TodayMerge.reminders(phone: phoneReminders, mac: mac?.reminders ?? [], ticked: ticked)
        return TodayStripContent(events: events, reminders: reminders, now: now(), calendar: calendar)
    }

    /// Whether the events on the strip are the Mac's copy (no access on the phone).
    public var eventsFromMac: Bool { !access.events.canRead }

    /// Ticks a reminder off in Reminders on the phone. Hidden at once; returns false (and shows it again) on failure.
    public func tick(_ r: ReminderCard) async -> Bool {
        let keys: Set<String> = r.externalID.isEmpty ? [r.id] : [r.id, r.externalID]
        ticked.formUnion(keys)
        do {
            try await service.setCompleted(r.id, true)
            return true
        } catch {
            ticked.subtract(keys)
            problem = "That reminder could not be ticked off."
            return false
        }
    }

    /// Undo for a tick.
    public func untick(_ r: ReminderCard) async {
        try? await service.setCompleted(r.id, false)
        ticked.subtract([r.id, r.externalID])
        await reload()
    }

    /// Adds an event or reminder on the phone, asking for access first if it has never been asked. Returns the new id.
    public func add(_ draft: PhoneAdd) async throws -> String {
        let need = draft.kind == .event ? access.events : access.reminders
        if need == .notDetermined { access = await service.requestAccess() }
        let id = try await service.add(draft)
        await reload()
        return id
    }

    public func remove(_ id: String) async {
        try? await service.remove(id)
        await reload()
    }
}
