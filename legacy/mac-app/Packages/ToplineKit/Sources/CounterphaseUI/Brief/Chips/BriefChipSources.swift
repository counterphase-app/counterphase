// The chips that ask a site, each behind `NetworkBriefChip` so a source can be swapped without touching the bar.
// Sources (checked 2 December 2026):
// - Currency: Frankfurter (api.frankfurter.dev/v1, ECB reference rates, keyless; api.frankfurter.app now 301s there, so
//   the chip asks .dev directly and never follows a redirect to a host you did not allow). Fetched once per ECB
//   publication (working days, about 16:00 CET); the rate's date is always shown. It asks for the last week's rates
//   (`/v1/<date>..`) so the chip can say up or down against the publication before.
// - Crypto: CoinGecko simple price (keyless, or your free Demo key from the Keychain), "Powered by CoinGecko" linked.
// - Stock: Yahoo Finance's chart endpoint (keyless, unofficial; no published terms for this use). Stooq's quote CSV
//   (`/q/l/`) answered 404 and its download path sits behind a JavaScript proof-of-work, so it cannot be used. Treated as
//   an unofficial source for personal use: at most once a day unless you choose Refresh now.
// - Flight: no live source by default (date, countdown, tracker link). Opt-in adsb.lol (open community API, ODbL,
//   filtered by callsign) or AeroDataBox with your own key. OpenSky is implemented but disabled: its terms need a
//   written agreement for operational REST use, and it cannot filter by callsign without a global query.

import Foundation
import CounterphaseCore

// MARK: - Currency (Frankfurter)

public struct CurrencyChip: NetworkBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar

    /// The last week of rates (one small answer, same host): the latest is the chip's value, the one before it says
    /// whether the rate went up or down since the previous publication.
    public func request(now: Date) -> ChipRequest? {
        guard let f = spec.from, let t = spec.to else { return nil }
        var berlin = Calendar(identifier: .gregorian)
        berlin.timeZone = TimeZone(identifier: "Europe/Berlin")!
        let start = BriefChipDates.iso(berlin.date(byAdding: .day, value: -7, to: now) ?? now, calendar: berlin)
        var c = URLComponents(string: "https://\(BriefChipHosts.currency)/v1/\(start)..")!
        c.queryItems = [URLQueryItem(name: "base", value: f), URLQueryItem(name: "symbols", value: t)]
        return ChipRequest(url: c.url!, headers: ["Accept": "application/json"])
    }

    /// `/latest` answers one date; a range answers rates by date.
    struct Answer: Decodable { var base: String; var date: String; var rates: [String: Double] }
    struct Series: Decodable { var base: String; var rates: [String: [String: Double]] }

    public func parse(_ data: Data, now: Date) throws -> ChipValue {
        guard let to = spec.to else { throw ChipFetchError.notFound(notFoundProblem) }
        let base: String, date: String, rate: Double
        var previous: (date: String, rate: Double)?
        if let series = try? JSONDecoder().decode(Series.self, from: data) {
            let days = series.rates.compactMap { d, r in r[to].map { (date: d, rate: $0) } }.sorted { $0.date < $1.date }
            guard let last = days.last else { throw ChipFetchError.notFound(notFoundProblem) }
            base = series.base; date = last.date; rate = last.rate
            previous = days.dropLast().last
        } else if let a = try? JSONDecoder().decode(Answer.self, from: data) {
            guard let r = a.rates[to] else { throw ChipFetchError.notFound(notFoundProblem) }
            base = a.base; date = a.date; rate = r
        } else {
            throw ChipFetchError.unreadable("Frankfurter's answer could not be read.")
        }
        var berlin = Calendar(identifier: .gregorian)
        berlin.timeZone = TimeZone(identifier: "Europe/Berlin")!
        let day = BriefChipDates.moment(date: date, time: nil, calendar: berlin)
        let shown = day.map { BriefChipText.shortDate($0, calendar: berlin) } ?? date
        let long = day.map { BriefChipText.longDate($0, time: false, calendar: berlin) } ?? date
        var help = "1 \(base) = \(Self.rate(rate)) \(to): the ECB reference rate for \(long)."
        var trend: ChipValue.Trend?
        if let p = previous {
            let was = Self.rate(p.rate)
            let pDay = BriefChipDates.moment(date: p.date, time: nil, calendar: berlin).map { BriefChipText.shortDate($0, calendar: berlin) } ?? p.date
            if Self.rate(rate) == was { trend = .flat; help += " Unchanged since \(pDay)." }
            else { trend = rate > p.rate ? .up : .down; help += " \(rate > p.rate ? "Up" : "Down") from \(was) on \(pDay)." }
        }
        help += " Published once each working day, around 16:00 CET."
        return ChipValue(Self.rate(rate), secondary: shown, tint: .faint, help: help,
                         link: URL(string: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html"),
                         linkTitle: "ECB reference rates", attribution: .frankfurter, asOf: day,
                         nextRefresh: Self.nextPublication(after: date, now: now), trend: trend)
    }

    public var notFoundProblem: String { "Frankfurter has no rate for \(spec.from ?? "")→\(spec.to ?? ""). It covers about 30 currencies." }

    /// "1.197", "0.8354", "163.21".
    static func rate(_ r: Double) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.numberStyle = .decimal
        f.minimumFractionDigits = 2
        f.maximumFractionDigits = r >= 100 ? 2 : 4
        return f.string(from: NSNumber(value: r)) ?? String(r)
    }

    /// The next working day after the rate's date, at 16:30 Frankfurt time; if that has passed already (a holiday), six
    /// hours from now.
    static func nextPublication(after date: String, now: Date) -> Date {
        var berlin = Calendar(identifier: .gregorian)
        berlin.timeZone = TimeZone(identifier: "Europe/Berlin")!
        guard var d = BriefChipDates.moment(date: date, time: "16:30", calendar: berlin) else { return now.addingTimeInterval(6 * 3600) }
        repeat { d = berlin.date(byAdding: .day, value: 1, to: d)! } while berlin.isDateInWeekend(d)
        return d > now ? d : now.addingTimeInterval(6 * 3600)
    }
}

// MARK: - Crypto (CoinGecko)

public struct CryptoChip: NetworkBriefChip {
    public var spec: BriefChipSpec
    /// Optional free Demo API key, from the Keychain.
    var demoKey: String?

    var coin: String { spec.coin ?? "bitcoin" }
    var vs: String { spec.vs ?? Self.localCurrency }

    static var localCurrency: String { (Locale.current.currency?.identifier ?? "GBP").lowercased() }

    public func request(now: Date) -> ChipRequest? {
        var c = URLComponents(string: "https://\(BriefChipHosts.crypto)/api/v3/simple/price")!
        c.queryItems = [URLQueryItem(name: "ids", value: coin), URLQueryItem(name: "vs_currencies", value: vs),
                        URLQueryItem(name: "include_24hr_change", value: "true"), URLQueryItem(name: "include_last_updated_at", value: "true")]
        var headers = ["Accept": "application/json"]
        if let k = demoKey, !k.isEmpty { headers["x-cg-demo-api-key"] = k }
        return ChipRequest(url: c.url!, headers: headers)
    }

    public func parse(_ data: Data, now: Date) throws -> ChipValue {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw ChipFetchError.unreadable("CoinGecko's answer could not be read.") }
        guard let entry = root[coin] as? [String: Any], let price = (entry[vs] as? NSNumber)?.doubleValue else { throw ChipFetchError.notFound(notFoundProblem) }
        let change = (entry["\(vs)_24h_change"] as? NSNumber)?.doubleValue
        let updated = (entry["last_updated_at"] as? NSNumber).map { Date(timeIntervalSince1970: $0.doubleValue) }
        let name = coin.prefix(1).uppercased() + coin.dropFirst()
        var help = "\(name) in \(vs.uppercased()): \(Money.format(price, currency: vs.uppercased()))"
        if let change { help += ", \(Change.text(change, long: true)) over 24 h" }
        help += "."
        return ChipValue(Money.format(price, currency: vs.uppercased()), secondary: change.map { Change.text($0) },
                         tint: change.map(Change.tint) ?? .plain, help: help,
                         link: URL(string: "https://www.coingecko.com/en/coins/\(coin)"), linkTitle: "Open on CoinGecko",
                         attribution: .coinGecko, asOf: updated)
    }

    public var notFoundProblem: String { "CoinGecko has no coin \"\(coin)\" priced in \(vs.uppercased()). Use its id, such as bitcoin." }
}

// MARK: - Stock (Yahoo Finance, unofficial)

public struct StockChip: NetworkBriefChip {
    public var spec: BriefChipSpec

    var symbol: StockSymbol? { StockSymbol.normalise(spec.symbol ?? "") }

    public func request(now: Date) -> ChipRequest? {
        guard let s = symbol, let enc = s.yahoo.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return nil }
        return ChipRequest(url: URL(string: "https://\(BriefChipHosts.stock)/v8/finance/chart/\(enc)?range=1d&interval=1d")!,
                           headers: ["Accept": "application/json"])
    }

    struct Answer: Decodable {
        struct Chart: Decodable { var result: [Result]? }
        struct Result: Decodable { var meta: Meta }
        struct Meta: Decodable {
            var currency: String?
            var symbol: String
            var fullExchangeName: String?
            var exchangeName: String?
            var exchangeTimezoneName: String?
            var regularMarketPrice: Double?
            var chartPreviousClose: Double?
            var previousClose: Double?
            var regularMarketTime: Double?
            var longName: String?
            var shortName: String?
        }
        var chart: Chart
    }

    public func parse(_ data: Data, now: Date) throws -> ChipValue {
        guard let a = try? JSONDecoder().decode(Answer.self, from: data) else { throw ChipFetchError.unreadable("The quote could not be read.") }
        guard let m = a.chart.result?.first?.meta, let price = m.regularMarketPrice else { throw ChipFetchError.notFound(notFoundProblem) }
        let prev = m.chartPreviousClose ?? m.previousClose
        let change = prev.flatMap { $0 > 0 ? (price - $0) / $0 * 100 : nil }
        let at = m.regularMarketTime.map { Date(timeIntervalSince1970: $0) }
        var exchange = Calendar(identifier: .gregorian)
        exchange.timeZone = m.exchangeTimezoneName.flatMap(TimeZone.init(identifier:)) ?? .gmt
        let name = (m.longName ?? m.shortName ?? m.symbol).trimmingCharacters(in: .whitespaces)
        var help = "\(name) (\(m.symbol))" + ((m.fullExchangeName ?? m.exchangeName).map { ", \($0)" } ?? "")
        help += ": \(Money.format(price, currency: m.currency ?? ""))"
        if let change { help += ", \(Change.text(change, long: true)) today" }
        if let at { help += ", as of \(BriefChipText.longDate(at, time: true, calendar: exchange)) local time" }
        help += ".\nDelayed quotes from an unofficial source, for personal use. Refreshed once a day; right-click → Refresh now."
        return ChipValue(Money.format(price, currency: m.currency ?? ""), secondary: change.map { Change.text($0) },
                         tint: change.map(Change.tint) ?? .plain, help: help,
                         link: URL(string: "https://finance.yahoo.com/quote/\(m.symbol)"), linkTitle: "Open on Yahoo Finance",
                         attribution: .yahoo, asOf: at)
    }

    public var notFoundProblem: String { "No quote for \(spec.symbol ?? ""). Try the Yahoo symbol: AAPL, VOD.L, SAP.DE." }
}

/// Live Yahoo Finance company-name → symbol search (called only after the owner consented to `BriefChipHosts.stock`).
public enum StockSearch {
    struct Response: Decodable {
        struct Quote: Decodable {
            var symbol: String?
            var shortname: String?
            var longname: String?
            var exchDisp: String?
            var quoteType: String?
        }
        var quotes: [Quote]?
    }

    public static func search(_ raw: String, limit: Int = 5) async -> [StockLookup.Hit] {
        let q = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2, let enc = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "https://\(BriefChipHosts.stock)/v1/finance/search?q=\(enc)&quotesCount=\(limit)&newsCount=0") else {
            return []
        }
        var req = URLRequest(url: url)
        req.timeoutInterval = 5
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Counterphase/1.0", forHTTPHeaderField: "User-Agent")
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              let decoded = try? JSONDecoder().decode(Response.self, from: data) else {
            return []
        }
        return (decoded.quotes ?? []).compactMap { quote in
            guard let sym = quote.symbol?.trimmingCharacters(in: .whitespacesAndNewlines), !sym.isEmpty else { return nil }
            let name = (quote.shortname ?? quote.longname ?? sym).trimmingCharacters(in: .whitespacesAndNewlines)
            return StockLookup.Hit(symbol: sym, name: name, exchange: quote.exchDisp ?? "")
        }
    }
}

// MARK: - Flight: adsb.lol (opt-in, keyless)

public struct AdsbFlightChip: NetworkBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar

    var number: FlightNumber? { FlightNumber(spec.flight ?? "") }

    /// Only on the flight's day (or the day after, for overnight flights); never for a flight with no callsign.
    public func request(now: Date) -> ChipRequest? {
        guard let call = number?.callsign else { return nil }
        if let off = FlightText.dayOffset(spec, now: now, calendar: calendar), !(-1...0).contains(off) { return nil }
        return ChipRequest(url: URL(string: "https://\(BriefChipHosts.flight)/v2/callsign/\(call)")!, headers: ["Accept": "application/json"])
    }

    public func placeholder(now: Date) -> ChipValue? {
        var v = FlightText.dateValue(spec, now: now, calendar: calendar)
        if number?.callsign == nil { v.help += "\nFor a live position, type the radio callsign (e.g. BAW117) instead of the flight number." }
        return v
    }

    struct Answer: Decodable {
        struct Aircraft: Decodable {
            var flight: String?
            var t: String?
            var r: String?
            var gs: Double?
            var seen: Double?
            var altitude: Altitude?
            enum CodingKeys: String, CodingKey { case flight, t, r, gs, seen, altitude = "alt_baro" }
        }
        enum Altitude: Decodable {
            case feet(Int), ground
            init(from decoder: any Decoder) throws {
                let c = try decoder.singleValueContainer()
                if let i = try? c.decode(Double.self) { self = .feet(Int(i)) } else { self = .ground }
            }
        }
        var ac: [Aircraft]?
    }

    public func parse(_ data: Data, now: Date) throws -> ChipValue {
        guard let a = try? JSONDecoder().decode(Answer.self, from: data) else { throw ChipFetchError.unreadable("adsb.lol's answer could not be read.") }
        let call = number?.callsign ?? ""
        let link = FlightText.trackerURL(spec)
        guard let ac = a.ac?.first else {
            return ChipValue("not airborne", tint: .faint,
                             help: "No live position for \(call) right now. Positions show only while the aircraft transmits within range of adsb.lol's receivers.",
                             link: link, linkTitle: "Open on Flightradar24", attribution: .adsbLol)
        }
        let plane = [ac.t, ac.r].compactMap { $0 }.joined(separator: " ")
        let seen = ac.seen.map { $0 < 60 ? "seen \(Int($0)) s ago" : "seen \(Int($0 / 60)) min ago" }
        switch ac.altitude {
        case .feet(let ft)?:
            let alt = Self.feet(ft)
            let speed = ac.gs.map { "\(Int($0.rounded())) kt" }
            let parts = ["\(call) airborne", alt, speed.map { "\($0) ground speed" }, seen, plane.isEmpty ? nil : plane].compactMap { $0 }
            return ChipValue(alt, secondary: speed, tint: .faint, help: parts.joined(separator: " · ") + ".",
                             link: link, linkTitle: "Open on Flightradar24", attribution: .adsbLol)
        case .ground?, nil:
            let parts = ["\(call) on the ground", seen, plane.isEmpty ? nil : plane].compactMap { $0 }
            return ChipValue("on the ground", tint: .faint, help: parts.joined(separator: " · ") + ".",
                             link: link, linkTitle: "Open on Flightradar24", attribution: .adsbLol)
        }
    }

    static func feet(_ ft: Int) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "en_GB")
        return (f.string(from: NSNumber(value: ft)) ?? "\(ft)") + " ft"
    }
}

// MARK: - Flight: AeroDataBox (your key)

public struct AeroDataBoxFlightChip: NetworkBriefChip {
    public var spec: BriefChipSpec
    var calendar: Calendar
    var key: String?

    public var refreshInterval: TimeInterval? { 30 * 60 }   // free tier: a small monthly allowance

    public func request(now: Date) -> ChipRequest? {
        guard let key, !key.isEmpty, let f = FlightNumber(spec.flight ?? ""), true else { return nil }
        let date = spec.date ?? BriefChipDates.iso(now, calendar: calendar)
        if let off = FlightText.dayOffset(spec, now: now, calendar: calendar), !(-1...1).contains(off) { return nil }
        let host = BriefChipHosts.flightKeyed
        return ChipRequest(url: URL(string: "https://\(host)/flights/number/\(f.display)/\(date)?withAircraftImage=false&withLocation=false")!,
                           headers: ["X-RapidAPI-Key": key, "X-RapidAPI-Host": host, "Accept": "application/json"])
    }

    public func placeholder(now: Date) -> ChipValue? {
        var v = FlightText.dateValue(spec, now: now, calendar: calendar)
        if key?.isEmpty ?? true { v.help += "\nAdd your AeroDataBox key in the chip's form for its schedule and times." }
        return v
    }

    struct Flight: Decodable {
        struct Time: Decodable { var local: String? }
        struct Airport: Decodable { var iata: String?; var name: String? }
        struct End: Decodable {
            var airport: Airport?
            var scheduledTime: Time?
            var revisedTime: Time?
            var predictedTime: Time?
            var terminal: String?
            var gate: String?
        }
        var number: String?
        var status: String?
        var departure: End?
        var arrival: End?
    }

    public func parse(_ data: Data, now: Date) throws -> ChipValue {
        guard let list = try? JSONDecoder().decode([Flight].self, from: data) else { throw ChipFetchError.unreadable("AeroDataBox's answer could not be read.") }
        guard let f = list.first else { throw ChipFetchError.notFound(notFoundProblem) }
        func hm(_ t: Flight.Time?) -> String? { t?.local.flatMap { $0.count >= 16 ? String($0.dropFirst(11).prefix(5)) : nil } }
        let dep = f.departure, arr = f.arrival
        let depTime = hm(dep?.revisedTime) ?? hm(dep?.scheduledTime)
        let arrTime = hm(arr?.predictedTime) ?? hm(arr?.revisedTime) ?? hm(arr?.scheduledTime)
        let late = hm(dep?.revisedTime).map { $0 != hm(dep?.scheduledTime) } ?? false
        let status = (f.status ?? "Unknown").lowercased()
        let (word, tint, second): (String, ChipValue.Tint, String?) = switch status {
        case "canceled", "cancelled", "canceleduncertain": ("cancelled", .down, nil)
        case "enroute", "departed": ("in the air", .plain, arrTime.map { "lands \($0)" })
        case "arrived", "landed": ("landed", .plain, arrTime)
        case "boarding", "gateclosed": (status == "boarding" ? "boarding" : "gate closed", .plain, depTime)
        case "delayed": ("delayed", .down, depTime.map { "dep \($0)" })
        default: (late ? "delayed" : "on time", late ? .down : .up, depTime.map { "dep \($0)" })
        }
        let route = [dep?.airport?.iata, arr?.airport?.iata].compactMap { $0 }.joined(separator: "→")
        var help = "\(f.number ?? spec.flight ?? "")" + (route.isEmpty ? "" : " \(route)") + ": \(word)"
        if let d = hm(dep?.scheduledTime) { help += " · scheduled \(d)" }
        if let r = hm(dep?.revisedTime), late { help += ", now \(r)" }
        if let t = dep?.terminal { help += " · terminal \(t)" }
        if let g = dep?.gate { help += " · gate \(g)" }
        if let a = arrTime { help += " · arrives \(a)" }
        help += ". Times are local to each airport."
        return ChipValue(word, secondary: second, tint: tint, help: help, link: FlightText.trackerURL(spec), linkTitle: "Open on Flightradar24",
                         attribution: .aeroDataBox)
    }

    public var notFoundProblem: String { "AeroDataBox has no \(spec.flight ?? "flight") on that date." }
}

// MARK: - Flight: OpenSky (disabled)

/// OpenSky Network's `/states/all`. Disabled: its terms need a written agreement for operational use of the REST API
/// (including personal live products), and it cannot filter by callsign without a global query. Kept so the source can
/// be switched on if an agreement or a callsign endpoint arrives; `FlightProvider.openSky` is not selectable.
public struct OpenSkyFlightChip: NetworkBriefChip {
    public static let enabled = false
    public var spec: BriefChipSpec

    public func request(now: Date) -> ChipRequest? {
        guard Self.enabled else { return nil }
        return ChipRequest(url: URL(string: "https://opensky-network.org/api/states/all")!)
    }

    public func parse(_ data: Data, now: Date) throws -> ChipValue {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let states = root["states"] as? [[Any]] else {
            throw ChipFetchError.unreadable("OpenSky's answer could not be read.")
        }
        let call = FlightNumber(spec.flight ?? "")?.callsign ?? ""
        guard let s = states.first(where: { ($0[1] as? String)?.trimmingCharacters(in: .whitespaces) == call }) else {
            return ChipValue("not airborne", tint: .faint, help: "\(call) is not in OpenSky's live states.", attribution: .openSky)
        }
        let onGround = s[8] as? Bool ?? false
        let metres = (s[7] as? NSNumber)?.doubleValue
        return ChipValue(onGround ? "on the ground" : metres.map { AdsbFlightChip.feet(Int($0 * 3.28084)) } ?? "airborne",
                         tint: .faint, help: "\(call) from OpenSky's live states.", attribution: .openSky)
    }
}

// MARK: - Formatting

enum Money {
    /// "£46,046", "$351.19", "107.95p" (pence), "€0.4512".
    static func format(_ v: Double, currency: String) -> String {
        if currency == "GBp" || currency == "GBX" {
            return String(format: "%.2fp", v)
        }
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.numberStyle = currency.isEmpty ? .decimal : .currency
        if !currency.isEmpty { f.currencyCode = currency.uppercased() }
        let digits = v >= 1000 ? 0 : v >= 1 ? 2 : 4
        f.minimumFractionDigits = digits
        f.maximumFractionDigits = digits
        return f.string(from: NSNumber(value: v)) ?? String(v)
    }
}

enum Change {
    /// "▲ 2.1%", "▼ 1.7%"; long: "up 2.1%".
    static func text(_ pct: Double, long: Bool = false) -> String {
        let a = String(format: "%.1f%%", abs(pct))
        if long { return (pct >= 0 ? "up " : "down ") + a }
        return (pct >= 0 ? "▲ " : "▼ ") + a
    }
    static func tint(_ pct: Double) -> ChipValue.Tint { abs(pct) < 0.05 ? .faint : pct > 0 ? .up : .down }
}
