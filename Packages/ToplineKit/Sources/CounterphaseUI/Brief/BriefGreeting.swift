// The Brief's greeting (owner, 3 December 2026: "warmer greetings with a tad of elegant whimsy and humanity", like
// "Back at it, Marc"). A varied set of short lines keyed by the time of day, the weekday and weekend, late night,
// the first look of the day or a return after a break, Monday and Friday, the season and a few fixed holidays, with
// the first name from Settings → You. Calm, British English, no exclamation marks or emoji.
//
// Deterministic: the line comes from a hash of the day, the day-part and when this visit began, so it never changes
// on a redraw; it changes only when the day-part changes or you come back after a long break. No model.
//
// Encouraging lines (owner, 3 December 2026: "Keep building", "You're cooking", "Simplify, simplify, simplify"…) are
// mixed in: about one greeting in four, never two in a row, fitting the hour (no "Ship it" at night, nothing late at
// night or on a holiday). Still no exclamation marks: the calm rule above stands.

import Foundation

public enum DayPart: String, CaseIterable, Sendable, Hashable {
    /// 00:00–04:59.
    case lateNight
    /// 05:00–11:59.
    case morning
    /// 12:00–16:59.
    case afternoon
    /// 17:00–21:59.
    case evening
    /// 22:00–23:59.
    case night

    public static func of(hour: Int) -> DayPart {
        switch hour {
        case ..<5: .lateNight
        case ..<12: .morning
        case ..<17: .afternoon
        case ..<22: .evening
        default: .night
        }
    }
}

/// One look at the Brief that started after a break.
public struct BriefVisit: Sendable, Hashable {
    /// When this visit began.
    public var started: Date
    /// When the Brief was last in front of you before it; nil the first time.
    public var previous: Date?

    public init(started: Date, previous: Date? = nil) { self.started = started; self.previous = previous }

    /// Away at least this long, and coming back starts a new visit (and may bring "Welcome back").
    public static let longBreak: TimeInterval = 2 * 3600

    /// The visit after a look at `now`, given when the Brief was last in front of you.
    public static func next(_ current: BriefVisit?, lastSeen: Date?, now: Date) -> BriefVisit {
        guard let current, let lastSeen else { return BriefVisit(started: now, previous: lastSeen) }
        return now.timeIntervalSince(lastSeen) >= longBreak ? BriefVisit(started: now, previous: lastSeen) : current
    }
}

public struct BriefGreetingContext: Sendable, Hashable {
    public var now: Date
    public var calendar: Calendar
    /// First name from Settings → You; nil or empty leaves the name out.
    public var name: String?
    public var visit: BriefVisit
    /// Seasons turn the other way round (Australia, New Zealand, South Africa…).
    public var southern = false
    /// Encouraging lines mixed in now and then (Settings → Brief); on by default.
    public var encouraging = true
    /// The greeting shown before this one was an encouraging line, so this one is not.
    public var afterCheer = false

    public init(now: Date, calendar: Calendar, name: String?, visit: BriefVisit, southern: Bool = false, encouraging: Bool = true) {
        self.now = now; self.calendar = calendar; self.name = name; self.visit = visit; self.southern = southern
        self.encouraging = encouraging
    }

    public var part: DayPart { DayPart.of(hour: calendar.component(.hour, from: now)) }

    /// Back the same day after a break, and the visit began in this day-part (so the line stays put until it changes).
    public var returning: Bool {
        guard let previous = visit.previous, calendar.isDate(previous, inSameDayAs: visit.started) else { return false }
        return DayPart.of(hour: calendar.component(.hour, from: visit.started)) == part && calendar.isDate(visit.started, inSameDayAs: now)
    }
}

public enum BriefGreeting {
    /// The greeting, with the name in place (or left out).
    public static func line(_ c: BriefGreetingContext) -> String {
        let pool = cheering(c) ? cheerPool(c.part) : candidates(c)
        let key = dayKey(c.now, c.calendar) + "|" + c.part.rawValue + "|" + String(Int64(c.visit.started.timeIntervalSince1970))
        let template = pool[Int(FeedTheme.fnv1a(key) % UInt64(pool.count))]
        return fill(template, name: c.name)
    }

    /// Now and then (about one greeting in three, steady with the line), a small emoji that fits the moment: a coffee in
    /// the morning, a cup of tea in the afternoon, a moon at night, a tree at Christmas (Marc, 3 December 2026). Never two,
    /// never on the late-night lines, and VoiceOver reads the plain greeting.
    public static func emoji(_ c: BriefGreetingContext) -> String? {
        let key = dayKey(c.now, c.calendar) + "|" + c.part.rawValue + "|" + String(Int64(c.visit.started.timeIntervalSince1970)) + "|e"
        let roll = FeedTheme.fnv1a(key)
        guard roll % 3 == 0 else { return nil }
        let pool = emojiPool(c)
        guard !pool.isEmpty else { return nil }
        return pool[Int((roll / 3) % UInt64(pool.count))]
    }

    static func emojiPool(_ c: BriefGreetingContext) -> [String] {
        let month = c.calendar.component(.month, from: c.now), day = c.calendar.component(.day, from: c.now)
        if month == 12, (24...26).contains(day) { return ["🎄", "✨"] }
        if (month == 12 && day == 31) || (month == 1 && day == 1) { return ["🥂", "✨"] }
        if month == 10, day == 31 { return ["🎃"] }
        let weekday = c.calendar.component(.weekday, from: c.now)
        var seasonal: [String] {
            let m = c.southern ? (month + 5) % 12 + 1 : month
            switch m {
            case 12, 1, 2: return ["❄️", "🧣"]
            case 3, 4, 5: return ["🌷", "🌱"]
            case 6, 7, 8: return ["🌿", "🍓"]
            default: return ["🍂", "🍁"]
            }
        }
        switch c.part {
        case .lateNight: return []
        case .morning: return ["☕️", "🥐", "🌤️"] + (weekday == 2 ? ["💪"] : []) + seasonal
        case .afternoon: return ["🫖", "🍵", "🌿"] + seasonal
        case .evening: return ["🌇", "🍷", "🕯️"] + (weekday == 6 ? ["🎉"] : []) + seasonal
        case .night: return ["🌙", "✨", "📖"]
        }
    }

    /// The title as shown: the line, with its emoji when today has one.
    public static func display(_ c: BriefGreetingContext) -> String {
        let text = line(c)
        return emoji(c).map { text + " " + $0 } ?? text
    }

    /// "Back at it, {name}" → "Back at it, Ada", or "Back at it" with no name.
    public static func fill(_ template: String, name: String?) -> String {
        let n = name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !n.isEmpty { return template.replacingOccurrences(of: "{name}", with: n) }
        return template.replacingOccurrences(of: ", {name}", with: "").replacingOccurrences(of: " {name}", with: "")
            .replacingOccurrences(of: "{name}", with: "")
    }

    // MARK: Encouraging lines

    /// What a greeting is steady for: the day, the day-part and the visit.
    public static func slotKey(_ c: BriefGreetingContext) -> String {
        dayKey(c.now, c.calendar) + "|" + c.part.rawValue + "|" + String(Int64(c.visit.started.timeIntervalSince1970))
    }

    /// Whether this greeting is an encouraging one: one slot in three by the hash, never right after one that was
    /// (`afterCheer`, which the Brief remembers), so about one greeting in four over time and never two in a row.
    /// Not late at night or on a holiday; a return after a break may cheer too ("Back at it" or "Keep building").
    public static func cheering(_ c: BriefGreetingContext) -> Bool {
        guard c.encouraging, !c.afterCheer, holiday(c.now, c.calendar) == nil, !cheerPool(c.part).isEmpty else { return false }
        return (FeedTheme.fnv1a(slotKey(c) + "|cheer") >> 32) % 3 == 0     // high bits: FNV's low bits mix poorly
    }

    /// Lines to keep going by, chosen for the hour: the pushier ones ("Ship it", "Keep building") only in working
    /// hours, gentler ones in the evening, two quiet ones before bed and none in the small hours.
    static func cheerPool(_ part: DayPart) -> [String] {
        switch part {
        case .lateNight: []
        case .morning: ["Keep building, {name}", "One thing at a time", "Small steps, every day", "Make it simple, make it good",
                        "Simplify, simplify, simplify", "Ship it, {name}", "Do the next small thing"]
        case .afternoon: ["Keep building, {name}", "You're cooking, {name}", "Ship it, {name}", "One thing at a time",
                          "Simplify, simplify, simplify", "Make it simple, make it good", "Keep going, {name}"]
        case .evening: ["You're cooking, {name}", "Small steps, every day", "One thing at a time", "Simplify, simplify, simplify",
                        "Steady does it, {name}"]
        case .night: ["Small steps, every day", "Enough for today, {name}"]
        }
    }

    // MARK: The pools

    /// Every line that fits this moment, as templates. Lines particular to the day (Monday, Friday, the weekend, the
    /// first of the month) count twice, so they come up more often than the plain ones.
    public static func candidates(_ c: BriefGreetingContext) -> [String] {
        let part = c.part
        if part == .lateNight { return lateNight }
        if let h = holiday(c.now, c.calendar) { return h }
        let weekday = c.calendar.component(.weekday, from: c.now)      // 1 Sunday … 7 Saturday
        let hour = c.calendar.component(.hour, from: c.now)
        if c.returning {
            var pool = returning
            if part == .afternoon && (13..<15).contains(hour) { pool += ["Back from lunch, {name}?", "Fed and watered, {name}?"] }
            if part == .evening || part == .night { pool += ["Back for the evening, {name}", "One more look, {name}?"] }
            if weekday == 1 || weekday == 7 { pool += ["Back again on a weekend, {name}?"] }
            return pool
        }
        var plain = parts[part] ?? []
        var special: [String] = []
        if part == .morning && hour < 7 { special += ["Early start, {name}", "Up with the larks, {name}", "Bright and early, {name}"] }
        special += days(weekday: weekday, part: part)
        if part == .morning, c.calendar.component(.day, from: c.now) == 1 {
            special.append("Hello, " + BriefText.formatter("MMMM", c.calendar).string(from: c.now))
        }
        plain += seasonal(c)
        return plain + special + special
    }

    static let lateNight = [
        "Still up, {name}?",
        "The quiet hours, {name}",
        "Burning the midnight oil",
        "Hello, night owl",
        "A small-hours visit, {name}",
        "The world's asleep, {name}",
        "Late one, {name}",
        "Just us and the stars",
    ]

    static let returning = [
        "Back at it, {name}",
        "Welcome back, {name}",
        "Hello again, {name}",
        "There you are, {name}",
        "Where were we, {name}?",
        "Good to see you again",
        "Round two, {name}",
        "Pick up where you left off",
    ]

    static let parts: [DayPart: [String]] = [
        .morning: [
            "Good morning, {name}",
            "Morning, {name}",
            "A fresh start, {name}",
            "Here's your morning, {name}",
            "A new day, {name}",
            "Morning. Kettle on?",
            "Coffee first, {name}",
            "The day awaits, {name}",
        ],
        .afternoon: [
            "Good afternoon, {name}",
            "Afternoon, {name}",
            "Hello, {name}",
            "Here's your afternoon",
            "The afternoon stretch, {name}",
            "Time for tea, {name}?",
            "Halfway there, {name}",
        ],
        .evening: [
            "Good evening, {name}",
            "Evening, {name}",
            "Winding down, {name}?",
            "The day's nearly done",
            "A calm evening, {name}",
            "Evening. Feet up soon",
        ],
        .night: [
            "Nearly bedtime, {name}",
            "One last look, {name}?",
            "Quiet night, {name}",
            "A late evening, {name}",
            "Lights low, {name}",
        ],
    ]

    /// Monday and Friday, midweek and the weekend.
    static func days(weekday: Int, part: DayPart) -> [String] {
        switch (weekday, part) {
        case (2, .morning): ["A fresh week, {name}", "Monday, gently", "New week, clean slate"]
        case (2, .afternoon): ["Monday afternoon, {name}"]
        case (2, _): ["One Monday down, {name}"]
        case (4, .morning), (4, .afternoon): ["Midweek already, {name}"]
        case (6, .morning), (6, .afternoon): ["Happy Friday, {name}", "Nearly the weekend, {name}", "Friday at last"]
        case (6, _): ["The weekend's here, {name}", "Friday evening, {name}"]
        case (7, .morning): ["Slow Saturday, {name}?", "No rush today, {name}", "A Saturday look, {name}"]
        case (7, .afternoon): ["Weekend afternoon, {name}", "Saturday, unhurried"]
        case (7, _): ["Saturday evening, {name}"]
        case (1, .morning): ["Sunday morning, {name}", "No rush today, {name}", "A slow start, {name}"]
        case (1, .afternoon): ["Lazy Sunday, {name}?", "Sunday afternoon, {name}"]
        case (1, _): ["Sunday evening, {name}", "Ready for the week, {name}?"]
        default: []
        }
    }

    /// A line for the season, northern by default.
    static func seasonal(_ c: BriefGreetingContext) -> [String] {
        var month = c.calendar.component(.month, from: c.now)
        if c.southern { month = (month + 5) % 12 + 1 }
        let season: String
        switch month {
        case 12, 1, 2: season = "winter"
        case 3, 4, 5: season = "spring"
        case 6, 7, 8: season = "summer"
        default: season = "autumn"
        }
        switch (season, c.part) {
        case ("winter", .morning): return ["A winter morning, {name}"]
        case ("winter", .evening), ("winter", .night): return ["Dark outside, cosy in here", "A winter evening, {name}"]
        case ("spring", .morning): return ["A spring morning, {name}"]
        case ("spring", .evening): return ["Lighter evenings now, {name}"]
        case ("summer", .morning): return ["A summer morning, {name}"]
        case ("summer", .evening): return ["Long light tonight, {name}"]
        case ("autumn", .morning): return ["An autumn morning, {name}"]
        case ("autumn", .evening), ("autumn", .night): return ["An autumn evening, {name}"]
        default: return []
        }
    }

    /// The holidays it knows, which replace the rest of the day's lines (not late at night).
    static func holiday(_ date: Date, _ calendar: Calendar) -> [String]? {
        let month = calendar.component(.month, from: date), day = calendar.component(.day, from: date)
        switch (month, day) {
        case (12, 24): return ["Christmas Eve, {name}", "Nearly Christmas, {name}"]
        case (12, 25): return ["Happy Christmas, {name}", "Merry Christmas, {name}"]
        case (12, 26): return ["Happy Boxing Day, {name}", "Boxing Day, gently"]
        case (12, 27...30): return ["Between the years, {name}", "The quiet week, {name}"]
        case (12, 31): return ["The last day of the year, {name}", "New Year's Eve, {name}"]
        case (1, 1): return ["Happy New Year, {name}", "A new year, {name}"]
        default: break
        }
        if let easter = easterSunday(year: calendar.component(.year, from: date), calendar: calendar),
           calendar.isDate(date, inSameDayAs: easter) {
            return ["Happy Easter, {name}", "Easter Sunday, {name}"]
        }
        return nil
    }

    /// Western Easter Sunday (the anonymous Gregorian computus).
    static func easterSunday(year y: Int, calendar: Calendar) -> Date? {
        let a = y % 19, b = y / 100, c = y % 100, d = b / 4, e = b % 4, f = (b + 8) / 25, g = (b - f + 1) / 3
        let h = (19 * a + b - d - g + 15) % 30, i = c / 4, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7
        let m = (a + 11 * h + 22 * l) / 451
        let month = (h + l - 7 * m + 114) / 31, day = (h + l - 7 * m + 114) % 31 + 1
        return calendar.date(from: DateComponents(year: y, month: month, day: day, hour: 12))
    }

    static func dayKey(_ date: Date, _ calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return "\(c.year ?? 0)-\(c.month ?? 0)-\(c.day ?? 0)"
    }

    /// Regions whose seasons run the other way round.
    public static let southernRegions: Set<String> = ["AU", "NZ", "ZA", "AR", "CL", "UY", "PY", "BR", "PE", "BO"]
}
