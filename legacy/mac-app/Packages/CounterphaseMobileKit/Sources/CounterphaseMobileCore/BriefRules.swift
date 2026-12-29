// The Brief's words and the sky's meaning, as pure rules (plan §3.1, UX spec §1.1 and §1.4): the greeting, the one
// sentence under it that counts down as cards are answered, which section the sky blooms for, and when the sky may move.

import Foundation

/// Part of the day for the greeting, by the clock (not the sun): morning 05–12, afternoon 12–18, evening otherwise.
public enum DayPart: String, Sendable, Equatable {
    case morning, afternoon, evening

    public init(_ date: Date, calendar: Calendar) {
        let h = calendar.component(.hour, from: date)
        self = (5..<12).contains(h) ? .morning : (12..<18).contains(h) ? .afternoon : .evening
    }
}

public enum Greeting {
    /// The Mac's own greeting while it is from the same part of the same day; otherwise the phone's plain one.
    public static func line(mac: String?, composed: Date?, name: String, now: Date, calendar: Calendar) -> String {
        if let mac, !mac.isEmpty, let composed, calendar.isDate(composed, inSameDayAs: now),
           DayPart(composed, calendar: calendar) == DayPart(now, calendar: calendar) {
            return mac
        }
        let base = "Good \(DayPart(now, calendar: calendar).rawValue)"
        let first = name.trimmingCharacters(in: .whitespaces)
        return first.isEmpty ? base : "\(base), \(first)"
    }
}

public enum Headline {
    /// "Three things need you." / "Nothing needs you. Two things worth a look." / "All clear."
    /// `needs`: Needs you mail plus waiting questions not yet answered. `cleared`: the owner answered the last one.
    public static func line(needs: Int, worthReading: Int, cleared: Bool = false) -> String {
        if needs > 0 { return "\(count(needs, capital: true)) \(needs == 1 ? "thing needs" : "things need") you." }
        if cleared || worthReading == 0 { return "All clear." }
        return "Nothing needs you. \(count(worthReading, capital: true)) \(worthReading == 1 ? "thing" : "things") worth a look."
    }

    static let words = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"]

    /// Words up to ten, digits after.
    public static func count(_ n: Int, capital: Bool) -> String {
        guard n >= 0, n < words.count else { return "\(n)" }
        return capital ? words[n] : words[n].lowercased()
    }
}

/// The section the sky blooms for (UX spec §1.1): the one that most needs you, or none when you are clear.
public enum Bloom: String, Sendable, Equatable {
    case agents, mail, today

    /// A waiting agent is blocked on you, so it comes first; then mail; then a calendar with something left today.
    public static func section(waitingAgents: Int, needsYouMail: Int, todayLeft: Int) -> Bloom? {
        if waitingAgents > 0 { return .agents }
        if needsYouMail > 0 { return .mail }
        if todayLeft > 0 { return .today }
        return nil
    }
}

/// How the sky is drawn (plan §5.2 rule 6, UX spec §1.1).
public enum CanvasMode: Sendable, Equatable {
    /// Reduce Transparency or Increase Contrast: no sky, the flat background.
    case flat
    /// Drawn once and left still.
    case still
    /// Drifting, at most 20 frames a second.
    case drifting
}

public struct CanvasConditions: Sendable, Equatable {
    public var appActive = true
    public var atTop = true
    public var lowPower = false
    public var reduceMotion = false
    public var reduceTransparency = false
    public var increaseContrast = false
    /// Snapshots and screenshots: deterministic, never moving.
    public var snapshot = false

    public init(appActive: Bool = true, atTop: Bool = true, lowPower: Bool = false, reduceMotion: Bool = false,
                reduceTransparency: Bool = false, increaseContrast: Bool = false, snapshot: Bool = false) {
        self.appActive = appActive; self.atTop = atTop; self.lowPower = lowPower; self.reduceMotion = reduceMotion
        self.reduceTransparency = reduceTransparency; self.increaseContrast = increaseContrast; self.snapshot = snapshot
    }

    /// The sky moves only while the app is active, the screen is at its top, Low Power Mode and Reduce Motion are off,
    /// and it is not a snapshot. Anything else draws it still, or not at all.
    public var mode: CanvasMode {
        if reduceTransparency || increaseContrast { return .flat }
        if snapshot || !appActive || !atTop || lowPower || reduceMotion { return .still }
        return .drifting
    }
}

/// A five-second Undo whose end is a fixed moment, not a running timer, so locking the phone, going to the background
/// or relaunching never stretches it (amendment 6).
public struct UndoWindow: Codable, Sendable, Equatable {
    public var label: String
    public var deadline: Date

    public init(label: String, from start: Date, length: TimeInterval = 5) {
        self.label = label
        deadline = start.addingTimeInterval(length)
    }

    public func isOpen(at now: Date) -> Bool { now < deadline }

    /// 1 at the start, 0 at the deadline, for the ring.
    public func remaining(at now: Date, length: TimeInterval = 5) -> Double {
        max(0, min(1, deadline.timeIntervalSince(now) / length))
    }
}
