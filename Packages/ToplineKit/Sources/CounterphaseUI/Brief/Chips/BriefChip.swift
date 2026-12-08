// The Brief's top bar chips: the plug-in protocol, the chips that never leave the Mac (clock, world clock, countdown,
// a flight without a live source, weather's already-fetched reading), the registry, and how a chip's spec, its last
// reading and the time become what the bar draws. Networked chips (BriefChipSources.swift) are fetched by `ChipBoard`.

import Foundation
import CounterphaseCore

/// What a chip shows. `text` is the value; `secondary` follows it, tinted (a change, a day offset, a date).
public struct ChipValue: Codable, Sendable, Hashable {
    public enum Tint: String, Codable, Sendable { case plain, up, down, faint }
    public var text: String
    public var secondary: String?
    public var tint: Tint
    /// Hover help: what this is and where it comes from.
    public var help: String
    /// Opens in the browser from the chip's popover (a tracker page, a quote page).
    public var link: URL?
    public var linkTitle: String?
    /// Linked credit the source asks for ("Powered by CoinGecko").
    public var attribution: ChipAttribution?
    /// The data's own time (the rate's date, the quote's time).
    public var asOf: Date?
    /// The source's own next useful fetch (Frankfurter: after the next publication). Nil: the kind's interval.
    public var nextRefresh: Date?
    /// The chip's own leading symbol (weather's sky); nil: the kind's (ChipStyles).
    public var glyph: String?
    /// Up or down against the previous reading (a rate against yesterday's), when the source says.
    public var trend: Trend?
    /// A few small steps after the value when there is room (weather's parts of the day); the popover lists them.
    public var steps: [ChipStep]?

    public enum Trend: String, Codable, Sendable { case up, down, flat }

    public init(_ text: String, secondary: String? = nil, tint: Tint = .plain, help: String = "", link: URL? = nil, linkTitle: String? = nil,
                attribution: ChipAttribution? = nil, asOf: Date? = nil, nextRefresh: Date? = nil, glyph: String? = nil,
                trend: Trend? = nil, steps: [ChipStep]? = nil) {
        self.text = text; self.secondary = secondary; self.tint = tint; self.help = help; self.link = link; self.linkTitle = linkTitle
        self.attribution = attribution; self.asOf = asOf; self.nextRefresh = nextRefresh
        self.glyph = glyph; self.trend = trend; self.steps = steps
    }
}

/// One small step on a chip: "Morning", a symbol, "9°".
public struct ChipStep: Codable, Sendable, Hashable {
    public var label: String
    public var symbol: String
    public var text: String
    /// Spoken and shown on hover: "Morning cloudy 9°".
    public var detail: String
    public init(label: String, symbol: String, text: String, detail: String) {
        self.label = label; self.symbol = symbol; self.text = text; self.detail = detail
    }
}

public struct ChipAttribution: Codable, Sendable, Hashable {
    public var text: String
    public var url: URL
    public init(_ text: String, _ url: String) { self.text = text; self.url = URL(string: url)! }

    public static let openMeteo = ChipAttribution("Weather data by Open-Meteo.com", "https://open-meteo.com/")
    public static let coinGecko = ChipAttribution("Powered by CoinGecko", "https://www.coingecko.com/")
    public static let frankfurter = ChipAttribution("ECB reference rates via Frankfurter", "https://frankfurter.dev/")
    public static let yahoo = ChipAttribution("Quotes from Yahoo Finance (unofficial source)", "https://finance.yahoo.com/")
    public static let adsbLol = ChipAttribution("Data: adsb.lol (ODbL)", "https://adsb.lol/")
    public static let aeroDataBox = ChipAttribution("Data: AeroDataBox", "https://aerodatabox.com/")
    public static let openSky = ChipAttribution("Data: OpenSky Network", "https://opensky-network.org/")
}

/// The last fetch of one networked chip, kept in the store so the bar shows the last good value at launch and offline.
public struct ChipReading: Codable, Sendable, Hashable {
    public var value: ChipValue?
    /// When `value` was last confirmed (fetched, or a 304).
    public var fetchedAt: Date?
    public var etag: String?
    /// Failures since the last success; local backoff grows with it.
    public var failures: Int
    /// No automatic fetch before this (local backoff). A server's Retry-After is kept per host in `ChipBoard`.
    public var retryAt: Date?
    /// The last failure, in a sentence.
    public var problem: String?

    public init(value: ChipValue? = nil, fetchedAt: Date? = nil, etag: String? = nil, failures: Int = 0, retryAt: Date? = nil, problem: String? = nil) {
        self.value = value; self.fetchedAt = fetchedAt; self.etag = etag; self.failures = failures; self.retryAt = retryAt; self.problem = problem
    }
}

// MARK: - The plug-in protocol

/// A chip kind's implementation. Each has a spec (its settings), the hosts it needs (empty: it never leaves the Mac),
/// and how often it may refresh.
public protocol BriefChip: Sendable {
    var spec: BriefChipSpec { get }
    /// Hosts it fetches from. A chip never fetches before each has your OK.
    var hosts: [String] { get }
    /// Seconds between automatic fetches; nil for chips computed on the Mac.
    var refreshInterval: TimeInterval? { get }
}

extension BriefChip {
    public var hosts: [String] { spec.hosts }
    public var refreshInterval: TimeInterval? { spec.kind.minimumRefresh }
}

/// A chip computed on the Mac at every tick. Nil hides it (weather before its first reading).
public protocol LocalBriefChip: BriefChip {
    func value(now: Date) -> ChipValue?
}

/// A request a networked chip wants sent.
public struct ChipRequest: Sendable, Hashable {
    public var url: URL
    public var headers: [String: String]
    public init(url: URL, headers: [String: String] = [:]) { self.url = url; self.headers = headers }
}

public enum ChipFetchError: Error, Equatable, Sendable {
    case notFound(String)
    case unreadable(String)
    case missingKey
}

/// A chip that asks a site. `request` is nil when there is nothing to ask now (a flight on another day, a missing key);
/// `placeholder` is shown then. `parse` turns the answer into a value; it throws `ChipFetchError`.
public protocol NetworkBriefChip: BriefChip {
    func request(now: Date) -> ChipRequest?
    func parse(_ data: Data, now: Date) throws -> ChipValue
    func placeholder(now: Date) -> ChipValue?
    /// The sentence for a 404 or similar ("Frankfurter has no rate for that currency").
    var notFoundProblem: String { get }
}

extension NetworkBriefChip {
    public func placeholder(now: Date) -> ChipValue? { nil }
    public var notFoundProblem: String { "The site has nothing for these settings." }
}

/// Reads optional keys for keyed sources (AeroDataBox, a CoinGecko Demo key) from the Keychain. Never from the file.
public protocol ChipKeyReading: Sendable {
    func key(_ account: String) -> String?
}

public struct NoChipKeys: ChipKeyReading {
    public init() {}
    public func key(_ account: String) -> String? { nil }
}

// MARK: - Registry

public enum BriefChipRegistry {
    /// The implementation for a spec.
    public static func make(_ spec: BriefChipSpec, calendar: Calendar, weather: BriefWeather? = nil,
                            keys: any ChipKeyReading = NoChipKeys()) -> any BriefChip {
        switch spec.kind {
        case .clock: ClockChip(spec: spec, calendar: calendar)
        case .weather: WeatherChip(spec: spec, reading: weather)
        case .worldClock: WorldClockChip(spec: spec, calendar: calendar)
        case .countdown: CountdownChip(spec: spec, calendar: calendar)
        case .currency: CurrencyChip(spec: spec, calendar: calendar)
        case .crypto: CryptoChip(spec: spec, demoKey: keys.key(BriefChipHosts.coinGeckoKeyAccount))
        case .stock: StockChip(spec: spec)
        case .flight:
            switch spec.flightProvider {
            case .none, .openSky: FlightDateChip(spec: spec, calendar: calendar)
            case .adsb: AdsbFlightChip(spec: spec, calendar: calendar)
            case .aeroDataBox: AeroDataBoxFlightChip(spec: spec, calendar: calendar, key: keys.key(BriefChipHosts.aeroDataBoxKeyAccount))
            }
        }
    }
}

// MARK: - Local chips

public struct ClockChip: LocalBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar
    public func value(now: Date) -> ChipValue? {
        ChipValue(BriefText.hm(Timestamp(now.timeIntervalSince1970), calendar: calendar), help: "The time here, \(calendar.timeZone.identifier).")
    }
}

/// Weather: the temperature and sky now, and the rest of the day. A steady day says how long it holds ("all day"); a
/// changing one carries its parts as steps (the strip on the chip, the list in the popover) and, for a bar with no room
/// for the strip, a short note ("rain later").
public struct WeatherChip: LocalBriefChip {
    public var spec: BriefChipSpec
    var reading: BriefWeather?
    public func value(now: Date) -> ChipValue? {
        guard let w = reading else { return nil }
        let sky = w.code.map(WeatherSky.init(code:))
        let glyph = sky?.symbol(isDay: w.isDay ?? true)
        let head = "\(w.place): \(w.temperature)°C, \(w.sky) now."
        let tail = "Updated about once an hour."
        switch WeatherDayParts.summarise(w.hours, now: now) {
        case .steady(let s, let low, let high, let parts)?:
            let phrase = WeatherDayParts.steadyPhrase(parts)
            let range = low == high ? "\(low)°" : "\(low)–\(high)°"
            let rest = parts.count > 1 ? " \(s.word.prefix(1).uppercased() + s.word.dropFirst()) \(phrase), \(range)." : ""
            return ChipValue("\(w.temperature)° \(w.sky)", secondary: parts.count > 1 ? phrase : nil, tint: .faint,
                             help: head + rest + "\n" + tail, attribution: .openMeteo, glyph: glyph)
        case .changing(let parts)?:
            let steps = parts.map {
                ChipStep(label: $0.part.title, symbol: $0.symbol, text: "\($0.temperature)°",
                         detail: "\($0.part.title) \($0.sky.word) \($0.temperature)°")
            }
            return ChipValue("\(w.temperature)° \(w.sky)", secondary: WeatherDayParts.laterPhrase(now: sky ?? parts[0].sky, ahead: parts),
                             tint: .faint, help: head + " " + WeatherDayParts.sentence(parts) + "\n" + tail, attribution: .openMeteo,
                             glyph: glyph, steps: steps)
        case nil:
            return ChipValue("\(w.temperature)° \(w.sky)", help: head + " " + tail, attribution: .openMeteo, glyph: glyph)
        }
    }
}

public struct WorldClockChip: LocalBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar
    public func value(now: Date) -> ChipValue? {
        guard let zone = spec.zone, let r = WorldClockText.reading(now, zone: zone, here: calendar) else { return nil }
        let day = r.offset == 0 ? "today" : r.offset > 0 ? "tomorrow there" : "yesterday there"
        return ChipValue(r.time, secondary: WorldClockText.offsetText(r.offset), tint: .faint,
                         help: "\(WorldClockText.city(zone)): \(r.time), \(day) (\(WorldClockText.gmtOffset(zone, at: now))).")
    }
}

public struct CountdownChip: LocalBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar
    public func value(now: Date) -> ChipValue? {
        guard let d = spec.date, let target = BriefChipDates.moment(date: d, time: spec.time, calendar: calendar) else { return nil }
        let since = spec.since == true
        let text = CountdownText.value(target: target, hasTime: spec.time != nil, since: since, now: now, calendar: calendar)
        let when = BriefChipText.longDate(target, time: spec.time != nil, calendar: calendar)
        return ChipValue(text, help: since ? "Counting up since \(when)." : "Counting down to \(when).")
    }
}

/// A flight with no live source: the date, or the time to departure when a time is set. A click opens a tracker.
public struct FlightDateChip: LocalBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar
    public func value(now: Date) -> ChipValue? { FlightText.dateValue(spec, now: now, calendar: calendar) }
}

/// A weather place in the side panel: today's high and sky, the low as the note.
public enum ElsewhereWeather {
    public static func value(place: String, _ f: DayForecast) -> ChipValue {
        ChipValue("\(f.highText) \(f.condition.lowercased())", secondary: "\(Int(f.low.rounded()))°", tint: .faint,
                  help: "\(place) today: \(f.detail).", attribution: .openMeteo, glyph: f.symbol)
    }
}

// MARK: - Shared wording

public enum BriefChipText {
    /// "Thursday 24 December 2026" (+ ", 09:30").
    public static func longDate(_ d: Date, time: Bool, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = time ? "EEEE d MMMM yyyy, HH:mm" : "EEEE d MMMM yyyy"
        return f.string(from: d)
    }

    /// "1 Dec".
    public static func shortDate(_ d: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "d MMM"
        return f.string(from: d)
    }

    /// "just now", "5 min ago", "2 h ago", "3 days ago".
    public static func age(_ seconds: TimeInterval) -> String {
        let s = max(0, seconds)
        if s < 90 { return "just now" }
        if s < 3600 { return "\(Int(s / 60)) min ago" }
        if s < 86_400 { return "\(Int(s / 3600)) h ago" }
        let d = Int(s / 86_400)
        return d == 1 ? "a day ago" : "\(d) days ago"
    }
}

public enum FlightText {
    /// Flightradar24's page for the flight number.
    public static func trackerURL(_ spec: BriefChipSpec) -> URL? {
        guard let f = FlightNumber(spec.flight ?? "") else { return nil }
        return URL(string: "https://www.flightradar24.com/data/flights/\(f.display.lowercased())")
    }

    /// The flight's day relative to today (nil without a date).
    static func dayOffset(_ spec: BriefChipSpec, now: Date, calendar: Calendar) -> Int? {
        guard let d = spec.date, let day = BriefChipDates.moment(date: d, time: nil, calendar: calendar) else { return nil }
        return calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: day).day
    }

    /// Without live data: "in 12 days", "tomorrow", "in 2 h", "today".
    public static func dateValue(_ spec: BriefChipSpec, now: Date, calendar: Calendar) -> ChipValue {
        let link = trackerURL(spec)
        let number = FlightNumber(spec.flight ?? "")?.display ?? (spec.flight ?? "")
        guard let d = spec.date, let target = BriefChipDates.moment(date: d, time: spec.time, calendar: calendar) else {
            return ChipValue("track", tint: .faint, help: "\(number). Click for its live status on Flightradar24.", link: link, linkTitle: "Open on Flightradar24")
        }
        var text = CountdownText.value(target: target, hasTime: spec.time != nil, since: false, now: now, calendar: calendar)
        if text.hasSuffix(" days") || text.hasSuffix(" h") || text.hasSuffix(" min") { text = "in " + text }
        if text.hasSuffix(" days ago") || text == "yesterday" { text = "flown" }
        let when = BriefChipText.longDate(target, time: spec.time != nil, calendar: calendar)
        return ChipValue(text, help: "\(number) on \(when). Click for its live status on Flightradar24.", link: link, linkTitle: "Open on Flightradar24")
    }
}

// MARK: - From specs to what the bar draws

/// One chip as the bar draws it.
public struct ChipDisplay: Sendable, Hashable, Identifiable {
    public enum State: Sendable, Hashable {
        case ready
        /// The last good value, older than it should be or after a failed refresh; `help` says how old.
        case stale
        /// Waiting for the first answer.
        case loading
        /// The site has not had your OK yet: nothing is fetched.
        case needsConsent
        /// No value: the settings are wrong or the site failed with nothing cached.
        case problem
    }
    public var spec: BriefChipSpec
    public var label: String?
    public var value: ChipValue
    public var state: State
    /// The local clock: bolder, never labelled.
    public var main: Bool
    public var networked: Bool
    public var id: String { spec.id }

    /// Hover text: the value's help plus its age and any problem.
    public var help: String { value.help }
}

public enum ChipDisplays {
    /// What the bar shows for `settings` at `now`, grouped by kind (clocks, weather, money, the rest) with your order
    /// kept within each group. Weather without a reading is hidden, as before.
    public static func compute(_ settings: BriefSettings, now: Date, calendar: Calendar) -> [ChipDisplay] {
        BriefChipOrder.arranged(settings.chips).compactMap { spec in
            display(spec, settings: settings, now: now, calendar: calendar)
        }
    }

    static func display(_ spec: BriefChipSpec, settings: BriefSettings, now: Date, calendar: Calendar) -> ChipDisplay? {
        let label: String? = spec.kind == .clock ? nil
            : spec.kind == .weather && spec.label == nil && BriefChipPlacement.briefWeather(settings.chips)?.id == spec.id ? (settings.weather?.place).flatMap { $0.isEmpty ? nil : $0 } ?? spec.displayLabel
            : spec.displayLabel
        let chip = BriefChipRegistry.make(spec, calendar: calendar, weather: settings.weather)
        func make(_ v: ChipValue, _ s: ChipDisplay.State, networked: Bool = false) -> ChipDisplay {
            ChipDisplay(spec: spec, label: label, value: v, state: s, main: spec.kind == .clock, networked: networked)
        }
        if let problem = spec.problem {
            return make(ChipValue("—", tint: .faint, help: problem + " Right-click to edit."), .problem)
        }
        let consented = spec.hosts.allSatisfy { settings.consented.contains($0) }
        if spec.kind == .weather, BriefChipPlacement.briefWeather(settings.chips)?.id != spec.id {
            // Another place, in the side panel's Weather section: today's forecast from Agenda's daily fetch.
            guard consented else { return make(needsConsent(spec), .needsConsent) }
            let place = spec.place ?? ""
            guard let f = settings.elsewhere[HomeTown.fold(place)] else {
                return make(ChipValue("…", tint: .faint, help: "Fetching \(place)'s forecast…"), .loading)
            }
            return make(ElsewhereWeather.value(place: place, f), .ready)
        }
        if let local = chip as? any LocalBriefChip {
            if spec.kind == .weather {
                guard consented else { return make(needsConsent(spec), .needsConsent) }
            }
            return local.value(now: now).map { make($0, .ready) }
        }
        guard let net = chip as? any NetworkBriefChip else { return nil }
        guard consented else { return make(needsConsent(spec), .needsConsent, networked: true) }
        if net.request(now: now) == nil, let p = net.placeholder(now: now) { return make(p, .ready, networked: true) }
        let reading = settings.readings[spec.id]
        guard var v = reading?.value else {
            if let r = reading, r.failures > 0 || r.problem != nil {
                return make(ChipValue("—", tint: .faint, help: (r.problem ?? "Could not be fetched.") + " Counterphase tries again later."), .problem, networked: true)
            }
            return make(ChipValue("…", tint: .faint, help: "Fetching…"), .loading, networked: true)
        }
        let age = reading?.fetchedAt.map { now.timeIntervalSince($0) } ?? 0
        let interval = net.refreshInterval ?? 3600
        let stale = (reading?.failures ?? 0) > 0 || age > max(interval * 3, 2 * 3600)
        var extra = "Updated \(BriefChipText.age(age))."
        if let r = reading, r.failures > 0 { extra = "Could not refresh (\(r.problem ?? "no answer")); showing the value from \(BriefChipText.age(age))." }
        v.help = v.help.isEmpty ? extra : v.help + "\n" + extra
        return make(v, stale ? .stale : .ready, networked: true)
    }

    static func needsConsent(_ spec: BriefChipSpec) -> ChipValue {
        ChipValue("Allow?", tint: .faint,
                  help: "Nothing is fetched until you allow \(spec.hosts.joined(separator: ", ")). Click to review. " + spec.hosts.map(BriefChipHosts.disclosure).joined(separator: " "))
    }
}

// MARK: - Editing the list

public enum BriefChipList {
    /// Adds a chip at the end (the local clock once). A second weather chip is another place in the side panel's
    /// Weather section (the first stays the Brief's). Returns false when it was already there.
    @discardableResult
    public static func add(_ spec: BriefChipSpec, to list: inout [BriefChipSpec]) -> Bool {
        if spec.kind == .clock, let i = list.firstIndex(where: { $0.kind == .clock }) {
            if list[i] == spec { return false }
            list[i] = spec
            return true
        }
        if spec.kind == .weather, let place = spec.place.map(HomeTown.fold),
           list.contains(where: { $0.kind == .weather && $0.place.map(HomeTown.fold) == place }) { return false }
        guard !list.contains(where: { $0.id == spec.id }) else { return false }
        list.append(spec)
        return true
    }

    public static func remove(_ id: String, from list: inout [BriefChipSpec]) { list.removeAll { $0.id == id } }

    /// Moves a chip one place left (-1) or right (+1) within its group on the bar (the bar groups chips by kind, so a
    /// move past a chip of another kind would show no change). The local clock stays first.
    public static func move(_ id: String, by delta: Int, in list: inout [BriefChipSpec]) {
        guard let i = list.firstIndex(where: { $0.id == id }), let j = BriefChipOrder.neighbour(of: id, by: delta, in: list) else { return }
        list.swapAt(i, j)
    }

    /// Whether `move` would do anything.
    public static func canMove(_ id: String, by delta: Int, in list: [BriefChipSpec]) -> Bool {
        BriefChipOrder.neighbour(of: id, by: delta, in: list) != nil
    }

    public static func replace(_ id: String, with spec: BriefChipSpec, in list: inout [BriefChipSpec]) {
        guard let i = list.firstIndex(where: { $0.id == id }) else { return }
        if list.contains(where: { $0.id == spec.id && $0.id != id }) { list.remove(at: i); return }
        list[i] = spec
    }

    /// Kinds the gallery offers given what is there: the clock and weather only while absent.
    public static func addable(given list: [BriefChipSpec]) -> [BriefChipKind] {
        var out = BriefChipKind.addable.filter { k in k != .weather || !list.contains { $0.kind == .weather } }
        if !list.contains(where: { $0.kind == .clock }) { out.insert(.clock, at: 0) }
        return out
    }
}

// MARK: - The one-off nudge

/// Remembers, on this Mac only, that the "+" chip's first-run hint was used or dismissed.
public protocol ChipNudgeStoring: Sendable {
    var done: Bool { get }
    func markDone()
}

public struct DefaultsChipNudge: ChipNudgeStoring {
    public static let key = "counterphase.brief.chipNudgeDone"
    /// The key before the rename, still read.
    public static let legacyKey = "antiphase.brief.chipNudgeDone"
    let suite: String?
    public init(suite: String? = nil) { self.suite = suite }
    var defaults: UserDefaults { suite.flatMap(UserDefaults.init(suiteName:)) ?? .standard }
    public var done: Bool { defaults.bool(forKey: Self.key) || defaults.bool(forKey: Self.legacyKey) }
    public func markDone() { defaults.set(true, forKey: Self.key) }
}

public enum ChipNudge {
    /// The "+" chip says "Customise" (with one gentle pulse) until it is used or dismissed, and only while the bar
    /// still has nothing but its defaults (the clock, and weather if it was on before chips existed).
    public static func shows(done: Bool, chips: [BriefChipSpec]) -> Bool {
        !done && chips.allSatisfy { $0.kind == .clock || $0.kind == .weather }
    }
}

// MARK: - "Moved to the side panel", told once

/// Remembers, on this Mac only, the one-time line for people whose top bar held more than the clock and weather when
/// it moved to the side panel (4 December 2026): when it was first due, and whether it was used or dismissed.
public protocol SideMoveStoring: AnyObject, Sendable {
    var shownAt: Date? { get }
    var done: Bool { get }
    /// The first look at the glance sections found chips to move: the line is due from `at`.
    func markDue(at: Date)
    func markDone()
}

public final class DefaultsSideMove: SideMoveStoring, @unchecked Sendable {
    public static let shownKey = "counterphase.brief.sideMoveShownAt"
    public static let doneKey = "counterphase.brief.sideMoveDone"
    let suite: String?
    public init(suite: String? = nil) { self.suite = suite }
    var defaults: UserDefaults { suite.flatMap(UserDefaults.init(suiteName:)) ?? .standard }
    public var shownAt: Date? { defaults.object(forKey: Self.shownKey) as? Date }
    public var done: Bool { defaults.bool(forKey: Self.doneKey) }
    public func markDue(at: Date) { if shownAt == nil { defaults.set(at, forKey: Self.shownKey) } }
    public func markDone() { defaults.set(true, forKey: Self.doneKey) }
}

public final class MemorySideMove: SideMoveStoring, @unchecked Sendable {
    public var shownAt: Date?
    public var done = false
    public init(shownAt: Date? = nil, done: Bool = false) { self.shownAt = shownAt; self.done = done }
    public func markDue(at: Date) { if shownAt == nil { shownAt = at } }
    public func markDone() { done = true }
}

public enum SideMoveNotice {
    /// The line retires by itself after this many days.
    public static let days = 7

    /// The line while it is due: only for someone whose chips moved, not yet dismissed, within seven days.
    public static func line(chips: [BriefChipSpec], shownAt: Date?, done: Bool, now: Date) -> String? {
        guard !done, let shownAt, now < shownAt.addingTimeInterval(TimeInterval(days) * 86_400) else { return nil }
        return BriefChipPlacement.movedLine(chips)
    }
}
