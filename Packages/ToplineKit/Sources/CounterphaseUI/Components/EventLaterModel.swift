// Later on a calendar event, shared by the Brief and Agenda (Marc, 7 December 2026). One chooser (1 an hour later ·
// 2 this evening · 3 the next day · 4 next week, same time · 5 Pick…), then the move goes to Calendar through EventKit
// (`ItemEditing.moveEvent`, this occurrence only, its length kept) and is read back. The row moves at once on both
// surfaces (`onChange`); Calendar's refusal brings it back. Z, or Undo on the toast, puts the exact old times back. An
// event the owner organised with guests asks first, since Calendar sends them the change. The rules are pure in
// CounterphaseMail/EventKit/EventLater.swift. Nothing moves without the owner's choice.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail

/// One move, kept for the rows and for Undo.
public struct EventMove: Equatable, Sendable {
    /// EventKit's id.
    public var eventID: String
    public var title: String
    public var from: EventTime
    public var to: EventTime

    /// The event's id before the move, "<EventKit id>:<start seconds>" (as Calendar is read; `EventDetailKey.normal`).
    public var fromID: String { eventID + ":" + String(Int(from.start.timeIntervalSince1970)) }
    /// Its id once it has moved.
    public var movedID: String { eventID + ":" + String(Int(to.start.timeIntervalSince1970)) }

    /// The same move, back.
    var reversed: EventMove { EventMove(eventID: eventID, title: title, from: to, to: from) }
}

/// What the surfaces hear: a row to move now, a move Calendar kept, or one to put back.
public enum EventLaterChange: Equatable, Sendable {
    /// Move the row now (before Calendar answers). Undo is a move too, the other way.
    case moving(EventMove)
    /// Calendar has it: read Calendar again.
    case moved(EventMove)
    /// Calendar refused: the row goes back where it was.
    case failed(EventMove)
}

/// The toast after a move: "Moved to tomorrow 11:45" with Undo.
public struct EventLaterNotice: Equatable, Sendable {
    public var text: String
    public var title: String
}

@MainActor @Observable
public final class EventLaterModel {
    /// The chooser shows.
    public private(set) var choosing = false
    /// Pick…: the date and time picker is open over the chooser.
    public var picking = false
    /// The move waiting for "Move it and send the update to 3 people?".
    public private(set) var confirming: EventMove?
    public private(set) var confirmPeople = 0
    /// The event the chooser is for.
    public private(set) var target: BriefEvent?
    public private(set) var notice: EventLaterNotice?
    /// One line for the status bar; each new line goes to the tab in front (`say`).
    public private(set) var status = "" { didSet { if !status.isEmpty { say(status) } } }
    /// Per event ("<EventKit id>:<start>"), whether Later may move it (read from Calendar when its row first shows).
    public private(set) var movability: [String: EventMovability] = [:]

    /// The writer (EventKit in the app, a fake in tests). Nil: no Later on events.
    @ObservationIgnored public var editor: (any ItemEditing)? {
        didSet { movability = [:] }
    }
    /// The Brief and Agenda: move the row, keep it, or put it back.
    @ObservationIgnored public var onChange: @MainActor (EventLaterChange) -> Void = { _ in }
    /// The status bar of the tab in front (the Brief or Agenda).
    @ObservationIgnored public var say: @MainActor (String) -> Void = { _ in }
    /// Something else's Later toast should go (a reminder's), so only one shows.
    @ObservationIgnored public var willShowNotice: @MainActor () -> Void = {}
    @ObservationIgnored public let now: @MainActor () -> Date
    @ObservationIgnored public let calendar: Calendar
    /// The last move, which Z puts back.
    @ObservationIgnored public private(set) var lastMove: EventMove?
    /// The move or undo in flight, so tests can wait for it.
    @ObservationIgnored public private(set) var pending: Task<Void, Never>?

    public init(calendar: Calendar = .current, now: @escaping @MainActor () -> Date = { Date() }) {
        var c = calendar
        c.locale = Locale(identifier: "en_GB")
        self.calendar = c
        self.now = now
    }

    /// The chooser, the picker or the confirm is open: the keys are Later's.
    public var isActive: Bool { choosing || confirming != nil }
    public var canUndo: Bool { lastMove != nil }

    static func time(_ e: BriefEvent) -> EventTime {
        EventTime(start: Date(timeIntervalSince1970: TimeInterval(e.start)), end: Date(timeIntervalSince1970: TimeInterval(e.end)),
                  allDay: e.allDay)
    }

    // MARK: Who may move it

    /// Whether the row offers Later: only once Calendar said the event is the owner's to move.
    public func offers(_ e: BriefEvent) -> Bool {
        guard editor != nil, let k = EventDetailKey.normal(e.id) else { return false }
        return movability[k]?.canMove == true
    }

    /// What is known about it, by its one id form.
    func known(_ e: BriefEvent) -> EventMovability? { EventDetailKey.normal(e.id).flatMap { movability[$0] } }

    /// Reads the event from Calendar once, for its row's Later. `fresh`: again, even when known.
    public func check(_ e: BriefEvent, fresh: Bool = false) async {
        guard let editor, let k = EventDetailKey.normal(e.id), fresh || movability[k] == nil, let key = EventDetailKey.split(e.id) else { return }
        guard let found = await editor.event(id: key.id, occurrence: key.start) else {
            movability[k] = .fixed("Calendar could not find it.")
            return
        }
        movability[k] = EventLaterPlan.movability(found)
    }

    // MARK: The chooser

    /// L, the clock on a row, or Later… in a menu. A row not yet read is read first; one that is not the owner's to
    /// move says why in the status line and nothing opens.
    public func begin(_ e: BriefEvent) {
        guard editor != nil else { return }
        cancel()
        if let m = known(e) {
            open(e, m)
            // Read it again while the chooser shows: guests added or an invitation since the row was read change the answer.
            pending = Task { [weak self] in
                await self?.check(e, fresh: true)
                guard let self, self.target?.id == e.id, let now = self.known(e), now != m else { return }
                if case .fixed(let why) = now { self.cancel(); self.status = why }
            }
            return
        }
        status = "Reading Calendar…"
        pending = Task { [weak self] in
            await self?.check(e)
            guard let self else { return }
            self.open(e, self.known(e) ?? .fixed("Calendar could not find it."))
        }
    }

    private func open(_ e: BriefEvent, _ m: EventMovability) {
        if case .fixed(let why) = m { status = why; return }
        target = e
        choosing = true
        picking = false
        status = Self.keysHint
    }

    /// The numbered choices with the time each would move it to.
    public var choices: [LaterChoice] {
        guard let e = target else { return [] }
        let t = Self.time(e), now = now()
        return EventLaterPlan.choices(t, now: now, calendar: calendar).map { c in
            let to = EventLaterPlan.target(c, from: t, now: now, calendar: calendar)
            return LaterChoice(number: c.number ?? 0, title: EventLaterPlan.title(c, from: t, now: now, calendar: calendar),
                               until: Timestamp(to.start.timeIntervalSince1970), when: Self.chipTime(to, now: now, calendar: calendar))
        }
    }

    /// The chip's second line: "12:45" today, "Wed 9 Dec, 11:45", or a day for an all-day event.
    static func chipTime(_ t: EventTime, now: Date, calendar c: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = c
        f.timeZone = c.timeZone
        f.dateFormat = t.allDay ? "EEE d MMM" : c.isDate(t.start, inSameDayAs: now) ? "HH:mm" : "EEE d MMM, HH:mm"
        return f.string(from: t.start)
    }

    /// Pick…'s first value: the event's own start (a day for an all-day event).
    public var pickStart: Date { target.map { Self.time($0).start } ?? now() }
    public var pickAllDay: Bool { target?.allDay ?? false }

    public func cancel() {
        choosing = false
        picking = false
        confirming = nil
        target = nil
        if status == Self.keysHint || status == "Reading Calendar…" { status = ""; say("") }
    }

    /// 1–4 from a key or a chip. A choice not offered for this event does nothing.
    public func choose(_ n: Int) {
        guard let e = target, let c = EventLater(number: n),
              EventLaterPlan.choices(Self.time(e), now: now(), calendar: calendar).contains(c) else { return }
        choose(c)
    }

    /// Pick…'s date and time.
    public func pick(_ date: Date) { choose(.at(date)) }

    public func choose(_ c: EventLater) {
        guard let e = target, let key = EventDetailKey.split(e.id) else { cancel(); return }
        let from = Self.time(e)
        let to = EventLaterPlan.target(c, from: from, now: now(), calendar: calendar)
        choosing = false
        picking = false
        target = nil
        guard to.start != from.start else { status = "It's already then"; return }
        let move = EventMove(eventID: key.id, title: e.title, from: from, to: to)
        if case .confirm(let people)? = known(e) {
            confirming = move
            confirmPeople = people
            status = EventLaterPlan.confirmLine(people: people)
            return
        }
        run(move, undo: false, confirmed: false)
    }

    /// "Move it and send the update to 3 people?": Move.
    public func confirm() {
        guard let move = confirming else { return }
        confirming = nil
        run(move, undo: false, confirmed: true)
    }

    // MARK: Moving

    /// Z or the toast's Undo: the exact old start and end.
    public func undo() {
        guard let move = lastMove else { status = "Nothing to undo"; return }
        lastMove = nil
        notice = nil
        run(move.reversed, undo: true, confirmed: true)
    }

    public func dismissNotice() { notice = nil }

    /// Moves the row now, writes the move, reads it back. On a refusal the row goes back and the line says why.
    private func run(_ move: EventMove, undo: Bool, confirmed: Bool) {
        guard let editor else { return }
        onChange(.moving(move))
        status = undo ? "Putting it back…" : "Moving…"
        let when = EventLaterPlan.whenText(move.to, now: now(), calendar: calendar)
        let previous = pending
        pending = Task { [weak self] in
            await previous?.value
            do {
                // The last word is Calendar's as it stands now: never write to guests without the owner's yes.
                if !confirmed {
                    guard let current = await editor.event(id: move.eventID, occurrence: move.from.start) else { throw ItemEditError.gone }
                    switch EventLaterPlan.movability(current) {
                    case .movable: break
                    case .fixed(let why): throw ItemEditError.notAccepted(why)
                    case .confirm(let people):
                        guard let self else { return }
                        self.movability[move.fromID] = .confirm(people: people)
                        self.onChange(.failed(move))
                        self.confirming = move
                        self.confirmPeople = people
                        self.status = EventLaterPlan.confirmLine(people: people)
                        return
                    }
                }
                try await editor.moveEvent(id: move.eventID, occurrence: move.from.start, start: move.to.start, end: move.to.end)
                let back = await editor.event(id: move.eventID, occurrence: move.to.start)
                guard let back, abs(back.values.start.timeIntervalSince(move.to.start)) < 1,
                      abs(back.values.end.timeIntervalSince(move.to.end)) < 1 else {
                    throw ItemEditError.notAccepted("Calendar did not keep the new time.")
                }
                guard let self else { return }
                // The row's id changes with its start: what is known about it stays.
                if let m = self.movability[move.fromID] { self.movability[move.movedID] = m }
                if undo {
                    self.status = "Back at its old time"
                } else {
                    self.lastMove = move
                    self.willShowNotice()
                    self.notice = EventLaterNotice(text: "Moved to \(when)", title: move.title)
                    self.status = "Moved to \(when) · Z to undo"
                }
                self.onChange(.moved(move))
            } catch {
                guard let self else { return }
                if undo { self.lastMove = move.reversed }
                self.status = (error as? LocalizedError)?.errorDescription ?? "That did not work; Calendar was not changed."
                self.onChange(.failed(move))
            }
        }
    }

    // MARK: Keys

    /// The keys while the chooser or the confirm shows. Returns true when it was Later's.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if confirming != nil {
            if key == .enter { confirm() } else { confirming = nil; status = "Not moved" }
            return true
        }
        guard choosing else { return false }
        if picking {
            if key == .escape { picking = false; return true }
            return false        // the picker has the keyboard
        }
        if case .char(let c) = key, let n = Int(String(c)), (1...4).contains(n) { choose(n) }
        else if case .char("5") = key { picking = true }
        else { cancel() }
        return true
    }

    public static let keysHint = LaterChoice.keysHint
    public static let prompt = "Move it to…"
    public static let help = "Move it in Calendar: an hour later, this evening, the next day or next week (same time), or a time you pick"
}
