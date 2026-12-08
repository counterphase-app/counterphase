// System frameworks behind protocols (docs/proposals/2026-12-06-iphone-architecture.md §1.1), each with a fake for tests
// and previews. Slice 2: the phone's own Calendar and Reminders, which are authoritative for the Today strip (plan §3.1,
// amendment 6). Nothing read here leaves the phone through Counterphase.

import Foundation
import CounterphaseSync
import CounterphaseCore
import CounterphaseMobileCore

/// What the owner allowed for one of Calendar or Reminders.
public enum CalendarAccess: String, Sendable, Equatable {
    /// Never asked: the strip offers to ask.
    case notDetermined
    case granted
    /// Turned off in Settings: the strip says so and links there.
    case denied
    /// Blocked by a device policy; nothing the owner can change here.
    case restricted
    /// Add only: Counterphase can add events but not show them.
    case writeOnly

    public var canRead: Bool { self == .granted }
    public var canWrite: Bool { self == .granted || self == .writeOnly }
}

public struct CalendarAccessState: Sendable, Equatable {
    public var events: CalendarAccess
    public var reminders: CalendarAccess

    public init(events: CalendarAccess, reminders: CalendarAccess) { self.events = events; self.reminders = reminders }

    public static let granted = CalendarAccessState(events: .granted, reminders: .granted)
    public static let unknown = CalendarAccessState(events: .notDetermined, reminders: .notDetermined)
}

public protocol CalendarService: Sendable {
    func access() async -> CalendarAccessState
    /// Asks for full access to whichever of the two has never been asked. Never asks twice.
    func requestAccess() async -> CalendarAccessState
    func events(from: Date, to: Date) async throws -> [EventCard]
    /// Incomplete reminders due before `dueBefore`, overdue ones included.
    func reminders(dueBefore: Date) async throws -> [ReminderCard]
    /// Ticks a reminder off, or back on for Undo.
    func setCompleted(_ id: String, _ done: Bool) async throws
    /// Adds an event or reminder; returns its id, for Undo.
    func add(_ draft: PhoneAdd) async throws -> String
    /// Removes what `add` made (Undo).
    func remove(_ id: String) async throws
    /// Fires when Calendar or Reminders change on the phone (an event added in Calendar, a sync from iCloud).
    func changes() -> AsyncStream<Void>
}

public enum CalendarServiceError: Error, Equatable {
    case noAccess
    case notFound
}

/// Fixed data for tests, previews and the demo; never asks the system for anything and never touches the real Calendar.
public actor FakeCalendarService: CalendarService {
    public private(set) var state: CalendarAccessState
    public private(set) var allEvents: [EventCard]
    public private(set) var allReminders: [ReminderCard]
    public private(set) var completed: Set<String> = []
    /// What a request for access turns `notDetermined` into.
    private let answer: CalendarAccess
    private var serial = 0
    private let stream: AsyncStream<Void>
    private let continuation: AsyncStream<Void>.Continuation

    public init(access: CalendarAccessState = .granted, answer: CalendarAccess = .granted,
                events: [EventCard] = [], reminders: [ReminderCard] = []) {
        state = access; self.answer = answer; allEvents = events; allReminders = reminders
        (stream, continuation) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
    }

    public init(granted: (events: Bool, reminders: Bool), events: [EventCard] = [], reminders: [ReminderCard] = []) {
        self.init(access: CalendarAccessState(events: granted.events ? .granted : .denied,
                                              reminders: granted.reminders ? .granted : .denied),
                  events: events, reminders: reminders)
    }

    public func access() async -> CalendarAccessState { state }

    public func requestAccess() async -> CalendarAccessState {
        if state.events == .notDetermined { state.events = answer }
        if state.reminders == .notDetermined { state.reminders = answer }
        return state
    }

    public func events(from: Date, to: Date) async throws -> [EventCard] {
        state.events.canRead ? allEvents.filter { $0.end > from && $0.start < to } : []
    }

    public func reminders(dueBefore: Date) async throws -> [ReminderCard] {
        state.reminders.canRead
            ? allReminders.filter { !completed.contains($0.id) && ($0.due ?? .distantPast) < dueBefore }
            : []
    }

    public func setCompleted(_ id: String, _ done: Bool) async throws {
        guard state.reminders.canRead else { throw CalendarServiceError.noAccess }
        guard allReminders.contains(where: { $0.id == id }) else { throw CalendarServiceError.notFound }
        if done { completed.insert(id) } else { completed.remove(id) }
        continuation.yield()
    }

    public func add(_ draft: PhoneAdd) async throws -> String {
        serial += 1
        let id = "added-\(serial)"
        switch draft.kind {
        case .event:
            guard state.events.canWrite else { throw CalendarServiceError.noAccess }
            allEvents.append(EventCard(id: id, title: draft.title, start: draft.start, end: draft.end))
        case .reminder:
            guard state.reminders.canWrite else { throw CalendarServiceError.noAccess }
            allReminders.append(ReminderCard(id: id, title: draft.title, list: "Reminders", due: draft.start))
        }
        continuation.yield()
        return id
    }

    public func remove(_ id: String) async throws {
        let before = allEvents.count + allReminders.count
        allEvents.removeAll { $0.id == id }
        allReminders.removeAll { $0.id == id }
        guard allEvents.count + allReminders.count < before else { throw CalendarServiceError.notFound }
        continuation.yield()
    }

    public nonisolated func changes() -> AsyncStream<Void> { stream }
}
