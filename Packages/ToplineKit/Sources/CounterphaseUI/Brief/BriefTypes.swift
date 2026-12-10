// The Brief's inputs and view types. The Brief takes what the tabs already decided (mail items, reminder
// items, calendar events, delivery mail) and picks a few of each with CounterphaseCore.BriefPicks.

import Foundation
import CounterphaseCore

/// One timed calendar event as the Brief shows it. EventKit (M7) fills these; the picks run on the
/// prototype's `ical` JSON shape, so `ical` converts back for `BriefPicks.events`.
public struct BriefEvent: Identifiable, Sendable, Hashable {
    public var id: String
    public var title: String
    public var start: Timestamp
    public var end: Timestamp
    public var location: String
    public var calendar: String
    /// A join link; only https links survive the picks.
    public var url: String
    /// The calendar's colour as `#RRGGBB`, or empty.
    public var color: String
    public var allDay: Bool
    /// A repeating event: the weekdays its series falls on (1 Sunday … 7 Saturday), Monday first. Empty when it does
    /// not repeat. Two or more offer "Only some days…" on its thumbs down (EventWeekdays.swift).
    public var repeatDays: [Int]

    public init(id: String, title: String, start: Timestamp, end: Timestamp, location: String = "", calendar: String = "",
                url: String = "", color: String = "", allDay: Bool = false, repeatDays: [Int] = []) {
        self.id = id; self.title = title; self.start = start; self.end = end; self.location = location
        self.calendar = calendar; self.url = url; self.color = color; self.allDay = allDay; self.repeatDays = repeatDays
    }

    /// A picked event. Its id already carries the start (`id:start`), as the prototype's.
    public init(_ e: BriefPicks.Event) {
        self.init(id: e.id, title: e.title, start: e.start, end: e.end, location: e.location, calendar: e.calendar,
                  url: e.url, color: e.color, repeatDays: e.repeatDays ?? [])
    }

    /// The event as `ical upcoming -o json` prints it, which `BriefPicks.events` reads.
    public var ical: JSONValue {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = TimeZone(identifier: "UTC")
        func iso(_ t: Timestamp) -> JSONValue { .string(f.string(from: Date(timeIntervalSince1970: TimeInterval(t)))) }
        var o: [String: JSONValue] = [
            "id": .string(id), "title": .string(title), "start_date": iso(start), "end_date": iso(end), "location": .string(location),
            "calendar": .string(calendar), "url": .string(url), "color": .string(color), "all_day": .bool(allDay),
        ]
        if !repeatDays.isEmpty { o["repeat_days"] = .array(repeatDays.map { .number(Double($0)) }) }
        return .object(o)
    }

    /// The colour as an RGB integer, when it is a valid `#RRGGBB`.
    var rgb: UInt32? {
        guard color.count == 7, color.hasPrefix("#") else { return nil }
        return UInt32(color.dropFirst(), radix: 16)
    }
}

/// Where the Brief's calendar comes from.
public enum BriefCalendar: Sendable, Hashable {
    /// Events from EventKit.
    case events([BriefEvent])
    /// The prototype's `ical` JSON (golden files, imports).
    case raw(JSONValue)
    /// Calendar could not be read; the reason shows as a quiet line under Today.
    case unavailable(String)
}

/// A world clock on the hero strip.
public struct BriefWorldClock: Sendable, Hashable {
    public var name: String
    public var timeZone: String
    public init(name: String, timeZone: String) { self.name = name; self.timeZone = timeZone }
}

/// Today's weather, already fetched (weather is opt-in and the only network call; off by default).
public struct BriefWeather: Sendable, Hashable {
    public var place: String
    public var temperature: Int
    public var sky: String
    /// The current WMO code and whether it is day there (the chip's symbol); nil from older fetchers.
    public var code: Int?
    public var isDay: Bool?
    /// Today's hours at the place, for the chip's Morning / Midday / Afternoon / Evening.
    public var hours: [WeatherHour]
    /// Wind speed in km/h, from the same reading; nil when it did not say. The bonsai sways more in wind (Bonsai/).
    public var wind: Double?
    public init(place: String, temperature: Int, sky: String, code: Int? = nil, isDay: Bool? = nil, hours: [WeatherHour] = [],
                wind: Double? = nil) {
        self.place = place; self.temperature = temperature; self.sky = sky; self.code = code; self.isDay = isDay; self.hours = hours
        self.wind = wind
    }
}

/// The Brief's top bar: the chips in force (counterphase.toml > Settings > the local clock), weather's reading, the last
/// readings of networked chips and the hosts you allowed. Weather shows only once it has a reading.
public struct BriefSettings: Sendable, Hashable {
    public var chips: [BriefChipSpec]
    public var weather: BriefWeather?
    public var readings: [String: ChipReading]
    /// Hosts with your OK (a weather chip set up in Settings counts for Open-Meteo).
    public var consented: Set<String>
    /// The chips come from counterphase.toml: the bar's edit commands point there instead.
    public var fromFile: Bool
    /// The "+" chip's one-off "Customise" hint. Unused since the top bar moved to the side panel (4 December 2026).
    public var nudge: Bool
    /// Today's forecast for the side panel's other weather places, by folded town name (Upcoming's daily forecasts,
    /// under the same Open-Meteo OK).
    public var elsewhere: [String: DayForecast] = [:]
    /// The days' weather Agenda knows, home and a trip's destination: the Brief's chip shows the destination on a
    /// travel day.
    public var days: [DayKey: DayWeather] = [:]
    /// The one-time "Your clocks and rates are in the side panel now." line, while it is due.
    public var movedLine: String?
    /// Kinds of day row switched off (Settings → Brief → On the Brief, or "Not on the Brief").
    public var dayRowsOff: Set<BriefDayRowKind> = []

    public init(chips: [BriefChipSpec] = BriefChipSpec.defaults, weather: BriefWeather? = nil, readings: [String: ChipReading] = [:],
                consented: Set<String> = [], fromFile: Bool = false, nudge: Bool = false) {
        self.chips = chips; self.weather = weather; self.readings = readings; self.consented = consented
        self.fromFile = fromFile; self.nudge = nudge
    }

    /// The bar before chips: the clock, world clocks and weather (shown once it has a reading).
    public init(clocks: [BriefWorldClock], weather: BriefWeather? = nil) {
        var chips = BriefChipSpec.defaults
        chips += clocks.prefix(4).map { BriefChipSpec(.worldClock, label: $0.name, zone: $0.timeZone) }
        chips.append(BriefChipSpec(.weather, place: weather?.place ?? "Weather"))
        self.init(chips: chips, weather: weather, consented: [BriefChipHosts.weather])
    }

    /// World clocks on the bar.
    public var clocks: [BriefWorldClock] {
        chips.compactMap { c in c.kind == .worldClock ? c.zone.map { BriefWorldClock(name: c.displayLabel, timeZone: $0) } : nil }
    }
}

/// Everything the Brief is computed from. The store, EventKit and the tracker query fill it.
public struct BriefInputs: Sendable, Hashable {
    public var mail: [MailItem]
    public var reminders: [ReminderItem]
    /// Set when Reminders could not be read; the reason shows as a quiet line under Today.
    public var remindersError: String?
    public var calendar: BriefCalendar
    /// A quiet line under Today beside the events shown, e.g. "Calendar access is off" while Counterphase's own
    /// (local) events still show.
    public var calendarNote: String?
    /// Delivery and receipt mail for the side panel's trackers.
    public var trackerMail: [TrackerMail]

    public init(mail: [MailItem] = [], reminders: [ReminderItem] = [], remindersError: String? = nil,
                calendar: BriefCalendar = .events([]), calendarNote: String? = nil, trackerMail: [TrackerMail] = []) {
        self.mail = mail; self.reminders = reminders; self.remindersError = remindersError; self.calendar = calendar
        self.calendarNote = calendarNote; self.trackerMail = trackerMail
    }
}

/// One selectable card on the Brief, in screen order.
public enum BriefCard: Identifiable, Sendable, Hashable {
    case event(BriefEvent)
    case reminder(ReminderItem)
    case mail(MailItem)

    /// The prototype's card keys: `e:`, `r:`, `m:`.
    public var id: String {
        switch self {
        case .event(let e): "e:" + e.id
        case .reminder(let r): "r:" + r.id
        case .mail(let m): "m:\(m.id)"
        }
    }

    public var mail: MailItem? { if case .mail(let m) = self { m } else { nil } }
    public var reminder: ReminderItem? { if case .reminder(let r) = self { r } else { nil } }

    /// What the Tune field is about: the placeholder's words and the stored scope key.
    public var tuneScope: (label: String, key: String) {
        switch self {
        case .mail(let m):
            let label = MailPresentation.categoryLabel(m)
            return (label == "writer" ? "mail from writers" : "mail like this", "mail:" + label)
        case .event(let e): return ("events like this", "event:" + e.calendar)
        case .reminder(let r): return ("reminders like this", "reminder:" + r.list)
        }
    }
}

/// Where a card sends you. The shell carries it out; the Brief never changes the mailbox to get there.
public enum BriefNavigation: Equatable, Sendable {
    /// Open this mail in the Mail tab's reader. Opening never marks it read.
    case mail(MailItem)
    /// Reply from the Brief: the same reply box as Mail's reader, with the answer choices; `choice` (1-based) previews one.
    case reply(MailItem, choice: Int?)
    case mailTab
    /// Mail at Held back, with the groups that hold new mail open (the held-back line).
    case heldBack
    case reminder(ReminderItem)
    case remindersTab
    case url(URL)
    /// An app-built system or companion-app link (System Settings, Calendar, Reminders, Telegram).
    case appURL(URL)
    /// R3-A: the Agents tab, from the Brief's agents panel.
    case agentsTab
    /// From your feeds: this feed item in the Feeds reader.
    case feed(Int64)
    /// From your favourites: a mail by its id in Mail's reader (when the Brief's inputs no longer hold it).
    case mailID(Int64)
    /// From your favourites' Ask more: the mail in Mail's reader with Ask about this item open and focused.
    case askMail(Int64)
    /// From your favourites' Ask more: the feed item in Feeds' reader with Ask about this item open and focused.
    case askFeed(Int64)
    /// A parcel tracker: opens the email it came from in Mail's reader.
    case tracker(Tracker)
    /// The side panel, open and scrolled to this section (a day row, or "Show" on the "moved" line).
    case sidePanel(ExtrasSection)
}
