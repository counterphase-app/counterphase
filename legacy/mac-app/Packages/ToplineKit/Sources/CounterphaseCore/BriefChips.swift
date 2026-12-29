// The Brief's top bar chips: what each kind is, its settings, and the wording that needs no network (world clock,
// countdown). Fetching, caching and drawing live in CounterphaseUI; counterphase.toml's `[[brief.chips]]` parses into the
// same `BriefChipSpec`. Nothing here holds a key: a "bring your own key" provider keeps its key in the Keychain.

import Foundation

/// The chip kinds, in gallery order. Raw values are the words counterphase.toml uses.
public enum BriefChipKind: String, Sendable, Hashable, Codable, CaseIterable, Identifiable {
    case clock, weather
    case worldClock = "world_clock"
    case countdown, currency, crypto, stock, flight

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .clock: "Clock"
        case .weather: "Weather"
        case .worldClock: "World clock"
        case .countdown: "Countdown"
        case .currency: "Currency"
        case .crypto: "Crypto"
        case .stock: "Stock"
        case .flight: "Flight"
        }
    }

    /// One line for the gallery.
    public var blurb: String {
        switch self {
        case .clock: "The time here."
        case .weather: "Today's weather for a place, from Open-Meteo."
        case .worldClock: "The time in another city, with +1 when it is tomorrow there."
        case .countdown: "Days to a date, or days since one."
        case .currency: "A daily exchange rate from the European Central Bank."
        case .crypto: "Bitcoin or another coin in your currency, with the 24 h change."
        case .stock: "A share price and today's change, delayed (unofficial source)."
        case .flight: "A flight and the time to departure; live position if you allow it."
        }
    }

    /// SF Symbol.
    public var symbol: String {
        switch self {
        case .clock: "clock"
        case .weather: "cloud.sun"
        case .worldClock: "globe"
        case .countdown: "hourglass"
        case .currency: "arrow.left.arrow.right"
        case .crypto: "bitcoinsign.circle"
        case .stock: "chart.line.uptrend.xyaxis"
        case .flight: "airplane"
        }
    }

    /// Kinds the gallery offers (the local clock is always there once).
    public static let addable: [BriefChipKind] = [.worldClock, .countdown, .weather, .currency, .crypto, .stock, .flight]

    /// The settings a kind takes, in form order.
    public var fields: [BriefChipField] {
        switch self {
        case .clock: []
        case .weather: [.place]
        case .worldClock: [.zone, .label]
        case .countdown: [.label, .date, .time, .since]
        case .currency: [.from, .to, .label]
        case .crypto: [.coin, .vs, .label]
        case .stock: [.symbol, .label]
        case .flight: [.flight, .date, .time, .provider, .label]
        }
    }

    /// Shortest time between fetches, in seconds; nil for kinds that never fetch.
    public var minimumRefresh: TimeInterval? {
        switch self {
        case .clock, .worldClock, .countdown: nil
        case .weather: 3600
        case .currency: 24 * 3600     // ECB reference rates change once a working day; Frankfurter caches a day
        case .crypto: 5 * 60           // CoinGecko's keyless tier: well under its limit
        case .stock: 24 * 3600        // unofficial source, personal use: at most daily unless you ask (Refresh now)
        case .flight: 5 * 60           // live sources only, and only on the flight's day
        }
    }
}

/// One setting of a chip. Raw values are counterphase.toml's keys.
public enum BriefChipField: String, Sendable, Hashable, CaseIterable {
    case label, zone, place, date, time, since, from, to, coin, vs, symbol, flight, provider

    public var title: String {
        switch self {
        case .label: "Label"
        case .zone: "City"
        case .place: "Place"
        case .date: "Date"
        case .time: "Time"
        case .since: "Count up"
        case .from: "From"
        case .to: "To"
        case .coin: "Coin"
        case .vs: "In"
        case .symbol: "Company or symbol"
        case .flight: "Flight"
        case .provider: "Source"
        }
    }

    public var placeholder: String {
        switch self {
        case .label: "Optional"
        case .zone: "New York"
        case .place: "Your town"
        case .date: "2026-12-24"
        case .time: "Optional, 09:30"
        case .since: ""
        case .from: "GBP"
        case .to: "EUR"
        case .coin: "bitcoin"
        case .vs: "gbp"
        case .symbol: "Nvidia, AAPL, VOD.L…"
        case .flight: "BA117"
        case .provider: ""
        }
    }

    /// What it means, for hover help and the generated docs.
    public var help: String {
        switch self {
        case .label: "A short name shown on the chip; unset, the chip picks one."
        case .zone: "An IANA time zone such as America/New_York (Settings and the + chip search by city)."
        case .place: "A town or city name; only this name goes to Open-Meteo."
        case .date: "A day as YYYY-MM-DD. Countdown: the day counted to (or from). Flight: the day it flies; fetched only around then."
        case .time: "A time as HH:MM on that day, local time; unset, the whole day. Flight: departure time, for the countdown."
        case .since: "true counts up from the date (\"120 days\") instead of down to it."
        case .from: "Currency code to convert from, e.g. GBP."
        case .to: "Currency code to convert to, e.g. EUR."
        case .coin: "A CoinGecko coin id, e.g. bitcoin or ethereum."
        case .vs: "Currency to price it in, e.g. gbp, usd or eur."
        case .symbol: "A Yahoo Finance symbol: AAPL (US), VOD.L (London), SAP.DE (Xetra). Stooq-style aapl.us and vod.uk also work."
        case .flight: "Flight number (BA117) or the radio callsign (BAW117)."
        case .provider: "Flight source: none (date only, the default), adsb (live position from adsb.lol, no key) or aerodatabox (schedule and times; your own key, kept in the Keychain)."
        }
    }
}

/// One chip as stored in Settings or written in counterphase.toml. Settings are flat optionals so the TOML stays simple.
public struct BriefChipSpec: Sendable, Hashable, Codable, Identifiable {
    public var kind: BriefChipKind
    public var label: String?
    public var zone: String?
    public var place: String?
    public var date: String?
    public var time: String?
    public var since: Bool?
    public var from: String?
    public var to: String?
    public var coin: String?
    public var vs: String?
    public var symbol: String?
    public var flight: String?
    public var provider: String?

    public init(_ kind: BriefChipKind, label: String? = nil, zone: String? = nil, place: String? = nil, date: String? = nil,
                time: String? = nil, since: Bool? = nil, from: String? = nil, to: String? = nil, coin: String? = nil, vs: String? = nil,
                symbol: String? = nil, flight: String? = nil, provider: String? = nil) {
        self.kind = kind; self.label = label; self.zone = zone; self.place = place; self.date = date; self.time = time
        self.since = since; self.from = from; self.to = to; self.coin = coin; self.vs = vs; self.symbol = symbol
        self.flight = flight; self.provider = provider
    }

    /// Stable identity from what the chip shows: editing a chip's settings makes it a new chip (and drops a cached value
    /// for the old ones). Two identical chips are one.
    public var id: String {
        let parts: [String?] = [label, zone, place, date, time, since == true ? "since" : nil, from, to, coin, vs, symbol, flight, provider]
        return kind.rawValue + ":" + parts.map { $0 ?? "" }.joined(separator: "|")
    }

    public func value(_ field: BriefChipField) -> String? {
        switch field {
        case .label: label
        case .zone: zone
        case .place: place
        case .date: date
        case .time: time
        case .since: since == true ? "true" : nil
        case .from: from
        case .to: to
        case .coin: coin
        case .vs: vs
        case .symbol: symbol
        case .flight: flight
        case .provider: provider
        }
    }

    /// Sets a field from form text; empty clears it.
    public mutating func set(_ field: BriefChipField, _ text: String?) {
        let v = text?.trimmingCharacters(in: .whitespacesAndNewlines)
        let s = (v?.isEmpty ?? true) ? nil : v
        switch field {
        case .label: label = s
        case .zone: zone = s
        case .place: place = s
        case .date: date = s
        case .time: time = s
        case .since: since = s.map { $0 == "true" } ?? nil
        case .from: from = s?.uppercased()
        case .to: to = s?.uppercased()
        case .coin: coin = s?.lowercased()
        case .vs: vs = s?.lowercased()
        case .symbol: symbol = s?.uppercased()
        case .flight: flight = s.map { $0.uppercased().replacingOccurrences(of: " ", with: "") }
        case .provider: provider = s?.lowercased()
        }
    }

    /// Hosts this chip fetches from. Empty: it never leaves the Mac.
    public var hosts: [String] {
        switch kind {
        case .clock, .worldClock, .countdown: []
        case .weather: [BriefChipHosts.weather]
        case .currency: [BriefChipHosts.currency]
        case .crypto: [BriefChipHosts.crypto]
        case .stock: [BriefChipHosts.stock]
        case .flight:
            switch flightProvider {
            case .none, .openSky: []
            case .adsb: [BriefChipHosts.flight]
            case .aeroDataBox: [BriefChipHosts.flightKeyed]
            }
        }
    }

    public var flightProvider: FlightProvider { FlightProvider(rawValue: provider ?? "").flatMap { $0.selectable ? $0 : nil } ?? .none }

    /// What is missing or wrong, in a sentence; nil when the chip can be shown.
    public var problem: String? {
        switch kind {
        case .clock: return nil
        case .weather: return (place ?? "").isEmpty ? "Name a place." : nil
        case .worldClock:
            guard let z = zone, TimeZone(identifier: z) != nil else { return "Pick a city." }
            return nil
        case .countdown:
            guard let d = date, BriefChipDates.day(d) != nil else { return "Pick a date (YYYY-MM-DD)." }
            if let t = time, BriefChipDates.minutes(t) == nil { return "The time is HH:MM." }
            return nil
        case .currency:
            guard let f = from, let t = to, BriefChipCodes.isCurrency(f), BriefChipCodes.isCurrency(t) else {
                return "Two currency codes, such as GBP and EUR."
            }
            return f == t ? "Pick two different currencies." : nil
        case .crypto:
            if let c = coin, c.range(of: #"^[a-z0-9-]{2,60}$"#, options: .regularExpression) == nil { return "A CoinGecko id, such as bitcoin." }
            if let v = vs, v.range(of: #"^[a-z]{3,4}$"#, options: .regularExpression) == nil { return "A currency such as gbp." }
            return nil
        case .stock:
            guard let s = symbol, StockSymbol.normalise(s) != nil else { return "A symbol such as AAPL or VOD.L." }
            return nil
        case .flight:
            guard let f = flight, FlightNumber(f) != nil else { return "A flight number such as BA117." }
            if let d = date, BriefChipDates.day(d) == nil { return "The date is YYYY-MM-DD." }
            if let p = provider, FlightProvider(rawValue: p)?.selectable != true { return "The source is none, adsb or aerodatabox." }
            if let t = time, BriefChipDates.minutes(t) == nil { return "The time is HH:MM." }
            return nil
        }
    }

    /// The chip's name when no label is set.
    public var defaultLabel: String {
        switch kind {
        case .clock: return ""
        case .weather: return place ?? "Weather"
        case .worldClock: return zone.map(WorldClockText.shortName) ?? "Clock"
        case .countdown: return "Countdown"
        case .currency: return "\(from ?? "?")→\(to ?? "?")"
        case .crypto: return CryptoNames.ticker(coin ?? "bitcoin")
        case .stock: return StockSymbol.normalise(symbol ?? "")?.display ?? (symbol ?? "Stock")
        case .flight: return FlightNumber(flight ?? "")?.display ?? (flight ?? "Flight")
        }
    }

    public var displayLabel: String { (label?.isEmpty == false ? label! : defaultLabel) }

    /// The bar a new install shows: the local clock only (weather is opt-in).
    public static let defaults: [BriefChipSpec] = [BriefChipSpec(.clock)]
}

public enum FlightProvider: String, Sendable, CaseIterable {
    /// No fetch: the flight number, the date and a countdown to departure; a click opens a public tracker page.
    case none
    /// adsb.lol: a community ADS-B network with an open API (ODbL data), keyless. Live position by callsign while the
    /// aircraft is transmitting; no schedule. Opt-in, with its own consent.
    case adsb
    /// OpenSky Network. Implemented behind the protocol but not offered: its terms need a written agreement for
    /// operational use of the REST API, including personal live products. `selectable` keeps it out of forms and the file.
    case openSky = "opensky"
    /// AeroDataBox (through RapidAPI): schedule, status and times. Only with your own key (free tier), kept in the Keychain.
    case aeroDataBox = "aerodatabox"

    public var title: String {
        switch self {
        case .none: "Date only (no fetch)"
        case .adsb: "Live position (adsb.lol, no key)"
        case .openSky: "OpenSky (not available)"
        case .aeroDataBox: "Schedule and times (AeroDataBox, your key)"
        }
    }

    public var selectable: Bool { self != .openSky }
    public static let offered: [FlightProvider] = allCases.filter(\.selectable)
}

public enum BriefChipHosts {
    public static let weather = "open-meteo.com"
    public static let currency = "api.frankfurter.dev"   // api.frankfurter.app redirects here
    public static let crypto = "api.coingecko.com"
    public static let stock = "query1.finance.yahoo.com"
    public static let flight = "api.adsb.lol"
    public static let flightKeyed = "aerodatabox.p.rapidapi.com"
    /// The Keychain account for the AeroDataBox (RapidAPI) key.
    public static let aeroDataBoxKeyAccount = "brief-chip.aerodatabox"
    /// The Keychain account for an optional CoinGecko Demo API key.
    public static let coinGeckoKeyAccount = "brief-chip.coingecko"

    /// What goes to a host, for the consent box and Privacy and data.
    public static func disclosure(_ host: String) -> String {
        switch host {
        case weather: "The place name goes to Open-Meteo (geocoding and forecast), about once an hour."
        case currency: "The two currency codes go to Frankfurter (api.frankfurter.dev), about once a day. Nothing about you."
        case crypto: "The coin and currency go to CoinGecko (api.coingecko.com), about every 5 minutes. Nothing about you."
        case stock: "The symbol goes to Yahoo Finance (query1.finance.yahoo.com, an unofficial source), once a day, or when you choose Refresh now. Nothing about you."
        case flight: "The flight's callsign goes to adsb.lol, every 5 minutes on the flight's day only. Nothing about you."
        case flightKeyed: "The flight number and date go to AeroDataBox through RapidAPI with your key, every half hour on the day."
        default: "Only what the chip needs goes to \(host)."
        }
    }
}

public enum BriefChipCodes {
    public static func isCurrency(_ s: String) -> Bool { s.range(of: #"^[A-Z]{3}$"#, options: .regularExpression) != nil }
}

public enum CryptoNames {
    static let tickers = ["bitcoin": "BTC", "ethereum": "ETH", "solana": "SOL", "cardano": "ADA", "ripple": "XRP", "dogecoin": "DOGE",
                          "litecoin": "LTC", "polkadot": "DOT", "tether": "USDT", "usd-coin": "USDC"]
    public static func ticker(_ id: String) -> String { tickers[id] ?? id.prefix(1).uppercased() + id.dropFirst() }
}

// MARK: - Dates

public enum BriefChipDates {
    /// "2026-12-24" → (y, m, d).
    public static func day(_ s: String) -> DateComponents? {
        let parts = s.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, s.count == 10, (1...12).contains(parts[1]), (1...31).contains(parts[2]), parts[0] > 1900 else { return nil }
        var c = DateComponents(year: parts[0], month: parts[1], day: parts[2])
        c.calendar = Calendar(identifier: .gregorian)
        guard c.isValidDate else { return nil }
        return c
    }

    /// "09:30" → 570.
    public static func minutes(_ s: String) -> Int? {
        let p = s.split(separator: ":").compactMap { Int($0) }
        guard p.count == 2, s.count == 5, (0...23).contains(p[0]), (0...59).contains(p[1]) else { return nil }
        return p[0] * 60 + p[1]
    }

    /// The moment a date (and optional time) names, in `calendar`'s time zone.
    public static func moment(date: String, time: String?, calendar: Calendar) -> Date? {
        guard var c = day(date) else { return nil }
        c.calendar = nil
        if let t = time, let m = minutes(t) { c.hour = m / 60; c.minute = m % 60 }
        return calendar.date(from: c)
    }

    public static func iso(_ date: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

// MARK: - World clock

public enum WorldClockText {
    /// Short names for the cities people abbreviate.
    static let short: [String: String] = ["New York": "NYC", "Los Angeles": "LA", "San Francisco": "SF", "Hong Kong": "HK",
                                          "Mexico City": "CDMX", "Buenos Aires": "BA", "Sao Paulo": "São Paulo"]

    /// "America/New_York" → "New York".
    public static func city(_ zone: String) -> String {
        if zone == "GMT" || zone == "UTC" { return zone }
        return (zone.split(separator: "/").last.map(String.init) ?? zone).replacingOccurrences(of: "_", with: " ")
    }

    /// "America/New_York" → "NYC"; most cities keep their name.
    public static func shortName(_ zone: String) -> String {
        let c = city(zone)
        return short[c] ?? c
    }

    /// The time there as HH:MM and the day offset from here (+1 tomorrow there, −1 yesterday).
    public static func reading(_ now: Date, zone: String, here: Calendar) -> (time: String, offset: Int)? {
        guard let tz = TimeZone(identifier: zone) else { return nil }
        var there = Calendar(identifier: .gregorian)
        there.timeZone = tz
        let t = there.dateComponents([.year, .month, .day, .hour, .minute], from: now)
        let h = here.dateComponents([.year, .month, .day], from: now)
        var g = Calendar(identifier: .gregorian)
        g.timeZone = TimeZone(identifier: "UTC")!
        guard let dThere = g.date(from: DateComponents(year: t.year, month: t.month, day: t.day)),
              let dHere = g.date(from: DateComponents(year: h.year, month: h.month, day: h.day)) else { return nil }
        let offset = g.dateComponents([.day], from: dHere, to: dThere).day ?? 0
        return (String(format: "%02d:%02d", t.hour ?? 0, t.minute ?? 0), offset)
    }

    /// "+1", "−1" or nil.
    public static func offsetText(_ n: Int) -> String? { n == 0 ? nil : (n > 0 ? "+\(n)" : "−\(-n)") }

    /// "GMT−5", "GMT+5:30".
    public static func gmtOffset(_ zone: String, at now: Date) -> String {
        guard let tz = TimeZone(identifier: zone) else { return "" }
        let s = tz.secondsFromGMT(for: now)
        let sign = s < 0 ? "−" : "+"
        let h = abs(s) / 3600, m = (abs(s) % 3600) / 60
        return s == 0 ? "GMT" : "GMT\(sign)\(h)" + (m > 0 ? String(format: ":%02d", m) : "")
    }

    /// A few names people type that are not the zone's city.
    static let aliases: [String: String] = [
        "nyc": "America/New_York", "la": "America/Los_Angeles", "san francisco": "America/Los_Angeles", "sf": "America/Los_Angeles",
        "seattle": "America/Los_Angeles", "boston": "America/New_York", "washington": "America/New_York", "miami": "America/New_York",
        "dallas": "America/Chicago", "houston": "America/Chicago", "montreal": "America/Toronto", "beijing": "Asia/Shanghai",
        "mumbai": "Asia/Kolkata", "bombay": "Asia/Kolkata", "delhi": "Asia/Kolkata", "new delhi": "Asia/Kolkata", "bangalore": "Asia/Kolkata",
        "geneva": "Europe/Zurich", "lausanne": "Europe/Zurich", "bilbao": "Europe/Madrid", "barcelona": "Europe/Madrid",
        "milan": "Europe/Rome", "munich": "Europe/Berlin", "frankfurt": "Europe/Berlin", "edinburgh": "Europe/London",
        "manchester": "Europe/London", "osaka": "Asia/Tokyo", "kyoto": "Asia/Tokyo", "abu dhabi": "Asia/Dubai", "utc": "UTC",
    ]

    /// Cities matching what was typed, best first: (name shown, zone).
    public static func search(_ query: String, limit: Int = 8) -> [(name: String, zone: String)] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return [] }
        var out: [(String, String)] = []
        var seen = Set<String>()
        func add(_ name: String, _ zone: String) { if seen.insert(name + zone).inserted { out.append((name, zone)) } }
        for (alias, zone) in aliases.sorted(by: { $0.key < $1.key }) where alias == q { add(alias.count <= 3 ? city(zone) : alias.capitalized, zone) }
        let zones = TimeZone.knownTimeZoneIdentifiers.filter { $0.contains("/") || $0 == "UTC" }
        for z in zones where city(z).lowercased().hasPrefix(q) { add(city(z), z) }
        for (alias, zone) in aliases.sorted(by: { $0.key < $1.key }) where alias.hasPrefix(q) && alias.count > 3 { add(alias.capitalized, zone) }
        for z in zones where !city(z).lowercased().hasPrefix(q) && city(z).lowercased().contains(q) { add(city(z), z) }
        return Array(out.prefix(limit))
    }
}

// MARK: - Countdown

public enum CountdownText {
    /// The chip's value: "12 days", "tomorrow", "today", "2 h", "40 min"; counting up: "120 days".
    public static func value(target: Date, hasTime: Bool, since: Bool, now: Date, calendar: Calendar) -> String {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: target)).day ?? 0
        if since {
            let up = -days
            if up <= 0 {
                if hasTime, target <= now { return short(now.timeIntervalSince(target)) }
                return up < 0 ? "starts in \(-up) d" : "today"
            }
            return up == 1 ? "1 day" : "\(grouped(up)) days"
        }
        if hasTime {
            let left = target.timeIntervalSince(now)
            if left <= 0 && left > -3600 { return "now" }
            if left > 0 && left < 86_400 && days <= 1 { return short(left) }
        }
        switch days {
        case 0: return target < now && hasTime ? "today, passed" : "today"
        case 1: return "tomorrow"
        case 2...: return "\(grouped(days)) days"
        default: return days == -1 ? "yesterday" : "\(grouped(-days)) days ago"
        }
    }

    /// "2 h", "40 min", "1 min".
    static func short(_ s: TimeInterval) -> String {
        let m = Int((s / 60).rounded(.up))
        return m < 60 ? "\(max(m, 1)) min" : "\(Int((s / 3600).rounded(.down))) h"
    }

    static func grouped(_ n: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "en_GB")
        return f.string(from: NSNumber(value: n)) ?? "\(n)"
    }
}

// MARK: - Stock symbols

public struct StockSymbol: Sendable, Hashable {
    /// Yahoo Finance's symbol: AAPL, VOD.L, SAP.DE.
    public var yahoo: String
    /// Shown on the chip: AAPL, VOD.
    public var display: String

    /// Stooq-style suffixes map to Yahoo's exchange suffixes.
    static let stooqSuffixes = ["US": "", "UK": "L", "DE": "DE", "FR": "PA", "JP": "T", "HK": "HK", "NL": "AS", "ES": "MC",
                                "IT": "MI", "CH": "SW", "CA": "TO"]

    public static func normalise(_ raw: String) -> StockSymbol? {
        let trimmed = raw.trimmingCharacters(in: .whitespaces)
        if let exact = StockLookup.exact(trimmed) {
            return StockSymbol(yahoo: exact.symbol, display: exact.symbol.split(separator: ".").first.map(String.init) ?? exact.symbol)
        }
        let s = trimmed.uppercased()
        guard s.range(of: #"^\^?[A-Z0-9][A-Z0-9\-=]{0,11}(\.[A-Z]{1,3})?$"#, options: .regularExpression) != nil else { return nil }
        let parts = s.split(separator: ".", maxSplits: 1).map(String.init)
        var yahoo = s
        if parts.count == 2, let mapped = stooqSuffixes[parts[1]] {
            yahoo = mapped.isEmpty ? parts[0] : parts[0] + "." + mapped
        }
        return StockSymbol(yahoo: yahoo, display: parts[0])
    }
}

/// Offline catalog of popular companies, ETFs and indices for instant name → symbol lookup before or alongside Yahoo search.
public enum StockLookup {
    public struct Hit: Sendable, Hashable, Identifiable {
        public var id: String { symbol }
        public var symbol: String
        public var name: String
        public var exchange: String
        public init(symbol: String, name: String, exchange: String = "") {
            self.symbol = symbol; self.name = name; self.exchange = exchange
        }
    }

    static let catalog: [(symbol: String, name: String, exchange: String, aliases: [String])] = [
        ("NVDA", "NVIDIA", "NASDAQ", ["nvidia"]),
        ("AAPL", "Apple", "NASDAQ", ["apple"]),
        ("MSFT", "Microsoft", "NASDAQ", ["microsoft"]),
        ("GOOGL", "Alphabet (Google)", "NASDAQ", ["google", "alphabet"]),
        ("AMZN", "Amazon", "NASDAQ", ["amazon"]),
        ("META", "Meta Platforms", "NASDAQ", ["meta", "facebook"]),
        ("TSLA", "Tesla", "NASDAQ", ["tesla"]),
        ("AMD", "AMD", "NASDAQ", ["amd", "advanced micro devices"]),
        ("AVGO", "Broadcom", "NASDAQ", ["broadcom"]),
        ("TSM", "TSMC", "NYSE", ["tsmc", "taiwan semiconductor"]),
        ("NFLX", "Netflix", "NASDAQ", ["netflix"]),
        ("PLTR", "Palantir", "NASDAQ", ["palantir"]),
        ("ARM", "Arm Holdings", "NASDAQ", ["arm"]),
        ("ASML", "ASML", "NASDAQ", ["asml"]),
        ("ORCL", "Oracle", "NYSE", ["oracle"]),
        ("CRM", "Salesforce", "NYSE", ["salesforce"]),
        ("ADBE", "Adobe", "NASDAQ", ["adobe"]),
        ("INTC", "Intel", "NASDAQ", ["intel"]),
        ("QCOM", "Qualcomm", "NASDAQ", ["qualcomm"]),
        ("SPOT", "Spotify", "NYSE", ["spotify"]),
        ("UBER", "Uber", "NYSE", ["uber"]),
        ("ABNB", "Airbnb", "NASDAQ", ["airbnb"]),
        ("SHOP", "Shopify", "NYSE", ["shopify"]),
        ("COIN", "Coinbase", "NASDAQ", ["coinbase"]),
        ("SNOW", "Snowflake", "NYSE", ["snowflake"]),
        ("NET", "Cloudflare", "NYSE", ["cloudflare"]),
        ("DDOG", "Datadog", "NASDAQ", ["datadog"]),
        ("BRK-B", "Berkshire Hathaway", "NYSE", ["berkshire", "berkshire hathaway"]),
        ("JPM", "JPMorgan Chase", "NYSE", ["jpmorgan", "jp morgan"]),
        ("V", "Visa", "NYSE", ["visa"]),
        ("MA", "Mastercard", "NYSE", ["mastercard"]),
        ("COST", "Costco", "NASDAQ", ["costco"]),
        ("WMT", "Walmart", "NYSE", ["walmart"]),
        ("DIS", "Disney", "NYSE", ["disney"]),
        ("NKE", "Nike", "NYSE", ["nike"]),
        ("KO", "Coca-Cola", "NYSE", ["coca-cola", "coke"]),
        ("LLY", "Eli Lilly", "NYSE", ["eli lilly", "lilly"]),
        ("NVO", "Novo Nordisk", "NYSE", ["novo nordisk"]),
        ("MC.PA", "LVMH", "Paris", ["lvmh", "louis vuitton"]),
        ("SAP.DE", "SAP", "Xetra", ["sap"]),
        ("SIE.DE", "Siemens", "Xetra", ["siemens"]),
        ("SHEL.L", "Shell", "London", ["shell"]),
        ("AZN.L", "AstraZeneca", "London", ["astrazeneca"]),
        ("VOD.L", "Vodafone", "London", ["vodafone"]),
        ("HSBA.L", "HSBC", "London", ["hsbc"]),
        ("BARC.L", "Barclays", "London", ["barclays"]),
        ("RR.L", "Rolls-Royce", "London", ["rolls-royce", "rolls royce"]),
        ("SONY", "Sony", "NYSE", ["sony"]),
        ("TM", "Toyota", "NYSE", ["toyota"]),
        ("NTDOY", "Nintendo", "OTC", ["nintendo"]),
        ("^GSPC", "S&P 500", "Index", ["s&p", "s&p 500", "sp500"]),
        ("^IXIC", "Nasdaq Composite", "Index", ["nasdaq"]),
        ("^DJI", "Dow Jones", "Index", ["dow", "dow jones"]),
        ("^FTSE", "FTSE 100", "Index", ["ftse", "ftse 100"]),
        ("^GDAXI", "DAX", "Index", ["dax"]),
        ("^FCHI", "CAC 40", "Index", ["cac", "cac 40"]),
        ("VOO", "Vanguard S&P 500 ETF", "NYSE", ["vanguard s&p", "voo"]),
        ("SPY", "SPDR S&P 500 ETF", "NYSE", ["spy"]),
        ("QQQ", "Invesco QQQ", "NASDAQ", ["qqq"]),
        ("GC=F", "Gold Futures", "COMEX", ["gold"]),
    ]

    public static func exact(_ raw: String) -> Hit? {
        let q = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return nil }
        for entry in catalog {
            if entry.name.lowercased() == q || entry.aliases.contains(q) {
                return Hit(symbol: entry.symbol, name: entry.name, exchange: entry.exchange)
            }
        }
        return nil
    }

    public static func search(_ raw: String, limit: Int = 5) -> [Hit] {
        let q = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return [] }
        var prefixHits: [Hit] = []
        var containsHits: [Hit] = []
        for entry in catalog {
            let sym = entry.symbol.lowercased()
            let name = entry.name.lowercased()
            let hit = Hit(symbol: entry.symbol, name: entry.name, exchange: entry.exchange)
            if sym == q || name.hasPrefix(q) || entry.aliases.contains(where: { $0.hasPrefix(q) }) {
                prefixHits.append(hit)
            } else if sym.hasPrefix(q) || name.contains(q) || entry.aliases.contains(where: { $0.contains(q) }) {
                containsHits.append(hit)
            }
        }
        return Array((prefixHits + containsHits).prefix(limit))
    }
}

// MARK: - Flight numbers

public struct FlightNumber: Sendable, Hashable {
    /// The airline's IATA code ("BA") or, when typed, the ICAO code ("BAW").
    public var airline: String
    public var number: String
    /// The ADS-B callsign: ICAO airline code + number ("BAW117"); nil when the airline is not in the table.
    public var callsign: String?
    /// For tracker links: IATA flight number when known ("BA117").
    public var display: String

    /// IATA → ICAO for airlines people fly most from Europe and North America. Callsigns can still differ from the flight
    /// number (easyJet's "EZY65MV"); typing the callsign works too.
    static let icao: [String: String] = [
        "BA": "BAW", "VS": "VIR", "U2": "EZY", "FR": "RYR", "W6": "WZZ", "LS": "EXS", "EI": "EIN", "AF": "AFR", "KL": "KLM",
        "LH": "DLH", "LX": "SWR", "OS": "AUA", "SN": "BEL", "IB": "IBE", "VY": "VLG", "UX": "AEA", "TP": "TAP", "AZ": "ITY",
        "SK": "SAS", "AY": "FIN", "DY": "NOZ", "LO": "LOT", "TK": "THY", "EK": "UAE", "QR": "QTR", "EY": "ETD", "AA": "AAL",
        "UA": "UAL", "DL": "DAL", "B6": "JBU", "WN": "SWA", "AS": "ASA", "AC": "ACA", "WS": "WJA", "QF": "QFA", "NZ": "ANZ",
        "SQ": "SIA", "CX": "CPA", "NH": "ANA", "JL": "JAL", "KE": "KAL", "AI": "AIC", "ET": "ETH", "LA": "LAN", "AM": "AMX",
    ]

    public init?(_ raw: String) {
        let s = raw.uppercased().replacingOccurrences(of: " ", with: "")
        // ICAO callsign: three letters then 1–4 alphanumerics ("BAW117", "EZY65MV").
        if s.range(of: #"^[A-Z]{3}[0-9][0-9A-Z]{0,3}$"#, options: .regularExpression) != nil {
            let code = String(s.prefix(3)), num = String(s.dropFirst(3))
            airline = code; number = num; callsign = s
            let iata = Self.icao.first { $0.value == code }?.key
            display = iata.map { $0 + num } ?? s
            return
        }
        // IATA flight number: two characters (letters, or a letter and a digit) then 1–4 digits and an optional letter.
        guard s.range(of: #"^([A-Z][A-Z0-9]|[0-9][A-Z])[0-9]{1,4}[A-Z]?$"#, options: .regularExpression) != nil else { return nil }
        let code = String(s.prefix(2)), num = String(s.dropFirst(2))
        airline = code; number = num
        let trimmed = num.drop { $0 == "0" }
        callsign = Self.icao[code].map { $0 + (trimmed.isEmpty ? num : String(trimmed)) }
        display = s
    }
}
