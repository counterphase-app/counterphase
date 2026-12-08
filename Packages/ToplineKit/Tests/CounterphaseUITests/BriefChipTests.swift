// The Brief's top bar chips: list editing and overflow, world clock day offsets across DST, countdown wording, each
// source's parser on synthetic recorded answers, the board's consent gating, caching and Retry-After, older saved
// preferences, and the one-off "+" hint. No real accounts, flights or people.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseUI

/// A recorded-answer HTTP fake: answers by URL substring, records every request.
final class FakeChipHTTP: ConnectionHTTP, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [(URL, [String: String])] = []
    var answers: [String: ConnectionHTTPResponse] = [:]
    var failure: (any Error)?

    var requests: [(URL, [String: String])] { lock.withLock { _requests } }

    func get(_ url: URL, headers: [String: String]) async throws -> ConnectionHTTPResponse {
        lock.withLock { _requests.append((url, headers)) }
        if let failure { throw failure }
        let hit = lock.withLock { answers.first { url.absoluteString.contains($0.key) }?.value }
        return hit ?? ConnectionHTTPResponse(status: 404, data: Data())
    }
}

enum ChipFixtures {
    static let frankfurter = #"{"amount":1.0,"base":"GBP","date":"2026-12-01","rates":{"EUR":1.1834}}"#
    static let frankfurterSeries = #"{"amount":1.0,"base":"GBP","start_date":"2026-11-25","end_date":"2026-12-01","rates":{"2026-11-27":{"CHF":1.0950},"2026-11-30":{"CHF":1.0987},"2026-12-01":{"CHF":1.1016}}}"#
    static let coinGecko = #"{"bitcoin":{"gbp":45210.5,"gbp_24h_change":-1.74,"last_updated_at":1796200000}}"#
    static let yahoo = #"""
        {"chart":{"result":[{"meta":{"currency":"USD","symbol":"EXMP","exchangeName":"NMS","fullExchangeName":"NasdaqGS",
        "exchangeTimezoneName":"America/New_York","regularMarketPrice":210.0,"chartPreviousClose":200.0,"regularMarketTime":1796158800,
        "longName":"Example Holdings Inc."}}],"error":null}}
        """#
    static let yahooPence = #"""
        {"chart":{"result":[{"meta":{"currency":"GBp","symbol":"EXMP.L","exchangeTimezoneName":"Europe/London",
        "regularMarketPrice":107.95,"chartPreviousClose":108.5,"regularMarketTime":1796212998,"shortName":"EXAMPLE PLC"}}],"error":null}}
        """#
    static let yahooMissing = #"{"chart":{"result":null,"error":{"code":"Not Found","description":"No data found, symbol may be delisted"}}}"#
    static let adsbAirborne = #"{"ac":[{"hex":"abc123","flight":"BAW117  ","r":"G-TEST","t":"A35K","alt_baro":36000,"gs":482.4,"seen":3.2}],"msg":"No error","total":1}"#
    static let adsbGround = #"{"ac":[{"hex":"abc123","flight":"BAW117  ","alt_baro":"ground","gs":3,"seen":12}],"total":1}"#
    static let adsbNone = #"{"ac":[],"msg":"No error","total":0}"#
    static let aeroDataBox = #"""
        [{"number":"BA 117","status":"Expected",
          "departure":{"airport":{"iata":"LHR"},"scheduledTime":{"local":"2026-12-02 08:25+00:00"},"revisedTime":{"local":"2026-12-02 08:55+00:00"},"terminal":"5"},
          "arrival":{"airport":{"iata":"JFK"},"scheduledTime":{"local":"2026-12-02 11:05-05:00"}}}]
        """#

    static func ok(_ body: String, etag: String? = nil) -> ConnectionHTTPResponse {
        ConnectionHTTPResponse(status: 200, data: Data(body.utf8), headers: etag.map { ["ETag": $0] } ?? [:])
    }
}

func london() -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "Europe/London")!
    c.locale = Locale(identifier: "en_GB")
    return c
}

func at(_ s: String, _ cal: Calendar = london()) -> Date {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = cal.timeZone
    f.dateFormat = "yyyy-MM-dd HH:mm"
    return f.date(from: s)!
}

// MARK: - List, registry, overflow

@Suite struct BriefChipListTests {
    @Test func addMoveRemoveReplace() {
        var list = BriefChipSpec.defaults
        let ny = BriefChipSpec(.worldClock, zone: "America/New_York")
        let hol = BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24")
        #expect(BriefChipList.add(ny, to: &list) && BriefChipList.add(hol, to: &list))
        #expect(!BriefChipList.add(ny, to: &list), "the same chip once")
        BriefChipList.move(hol.id, by: -1, in: &list)
        #expect(list.map(\.kind) == [.clock, .worldClock, .countdown], "a move stays within the chip's group")
        let tokyo = BriefChipSpec(.worldClock, zone: "Asia/Tokyo")
        BriefChipList.add(tokyo, to: &list)
        BriefChipList.move(tokyo.id, by: -1, in: &list)
        #expect(list.map(\.id) == [BriefChipSpec(.clock).id, tokyo.id, hol.id, ny.id], "it swaps with the clock before it in its group")
        #expect(!BriefChipList.canMove(tokyo.id, by: -1, in: list), "never past the local clock")
        BriefChipList.move(BriefChipSpec(.clock).id, by: 1, in: &list)
        #expect(list.first?.kind == .clock, "the local clock stays first")
        BriefChipList.remove(tokyo.id, from: &list)      // clock, Holiday, New York
        var edited = hol
        edited.date = "2026-12-25"
        BriefChipList.replace(hol.id, with: edited, in: &list)
        #expect(list[1].date == "2026-12-25")
        BriefChipList.remove(ny.id, from: &list)
        #expect(list.count == 2)
        // A second weather chip is another place for the side panel's Weather (the first stays the Brief's); the
        // same place twice is one. The clock comes back to the gallery once removed.
        BriefChipList.add(BriefChipSpec(.weather, place: "Testville"), to: &list)
        BriefChipList.add(BriefChipSpec(.weather, place: "Otherton"), to: &list)
        #expect(!BriefChipList.add(BriefChipSpec(.weather, label: "Again", place: "otherton"), to: &list))
        #expect(list.filter { $0.kind == .weather }.map(\.place) == ["Testville", "Otherton"])
        #expect(!BriefChipList.addable(given: list).contains(.weather) && !BriefChipList.addable(given: list).contains(.clock))
        BriefChipList.remove(BriefChipSpec(.clock).id, from: &list)
        #expect(BriefChipList.addable(given: list).first == .clock)
    }

    @Test func registryPicksLocalOrNetworked() {
        let cal = london()
        #expect(BriefChipRegistry.make(BriefChipSpec(.worldClock, zone: "Asia/Tokyo"), calendar: cal) is any LocalBriefChip)
        #expect(BriefChipRegistry.make(BriefChipSpec(.countdown, date: "2026-12-24"), calendar: cal) is any LocalBriefChip)
        #expect(BriefChipRegistry.make(BriefChipSpec(.currency, from: "GBP", to: "EUR"), calendar: cal) is any NetworkBriefChip)
        #expect(BriefChipRegistry.make(BriefChipSpec(.flight, flight: "BA117"), calendar: cal) is any LocalBriefChip, "no live source by default")
        #expect(BriefChipRegistry.make(BriefChipSpec(.flight, flight: "BA117", provider: "adsb"), calendar: cal) is AdsbFlightChip)
        #expect(BriefChipRegistry.make(BriefChipSpec(.flight, flight: "BA117", provider: "opensky"), calendar: cal) is FlightDateChip, "OpenSky stays off")
        #expect(BriefChipSpec(.flight, flight: "BA117").hosts.isEmpty && BriefChipSpec(.clock).hosts.isEmpty)
        #expect(OpenSkyFlightChip(spec: BriefChipSpec(.flight, flight: "BA117")).request(now: Date()) == nil)
    }

    @Test func clockAndWorldClocksDisplay() {
        let cal = london()
        let s = BriefSettings(chips: [BriefChipSpec(.clock)] + ["America/New_York", "Asia/Tokyo"].map { BriefChipSpec(.worldClock, zone: $0) })
        let all = ChipDisplays.compute(s, now: at("2026-12-02 10:43"), calendar: cal)
        #expect(all.count == 3 && all.first?.main == true && all.first?.value.text == "10:43")
    }

    @Test func displayStates() {
        let cal = london()
        let fx = BriefChipSpec(.currency, from: "GBP", to: "EUR")
        let now = at("2026-12-02 10:00")
        var s = BriefSettings(chips: [fx, BriefChipSpec(.weather, place: "Testville")])
        var d = ChipDisplays.compute(s, now: now, calendar: cal)
        #expect(d.count == 2 && d[0].state == .needsConsent && d[1].state == .needsConsent, "nothing without an OK")
        s.consented = [BriefChipHosts.currency, BriefChipHosts.weather]
        d = ChipDisplays.compute(s, now: now, calendar: cal)
        #expect(d.count == 1 && d[0].state == .loading, "weather hides until it has a reading")
        s.readings[fx.id] = ChipReading(value: ChipValue("1.1834", secondary: "1 Dec"), fetchedAt: now.addingTimeInterval(-600))
        d = ChipDisplays.compute(s, now: now, calendar: cal)
        #expect(d[0].state == .ready && d[0].help.contains("Updated 10 min ago"))
        s.readings[fx.id]?.failures = 2
        s.readings[fx.id]?.problem = "offline or the site did not answer"
        d = ChipDisplays.compute(s, now: now, calendar: cal)
        #expect(d[0].state == .stale && d[0].value.text == "1.1834" && d[0].help.contains("Could not refresh (offline"), "last good value, with its age")
        s.chips = [BriefChipSpec(.worldClock, zone: "Nowhere/Here")]
        #expect(ChipDisplays.compute(s, now: now, calendar: cal).first?.state == .problem)
    }
}

// MARK: - Local wording

@Suite struct BriefChipWordingTests {
    @Test func worldClockDayOffset() throws {
        let cal = london()
        let late = try #require(WorldClockText.reading(at("2026-12-02 03:10"), zone: "America/New_York", here: cal))
        #expect(late.time == "22:10" && late.offset == -1 && WorldClockText.offsetText(late.offset) == "−1")
        let tokyo = try #require(WorldClockText.reading(at("2026-12-02 18:30"), zone: "Asia/Tokyo", here: cal))
        #expect(tokyo.time == "03:30" && tokyo.offset == 1 && WorldClockText.offsetText(1) == "+1")
        let same = try #require(WorldClockText.reading(at("2026-12-02 12:00"), zone: "Europe/Paris", here: cal))
        #expect(same.time == "13:00" && same.offset == 0 && WorldClockText.offsetText(0) == nil)
        #expect(WorldClockText.shortName("America/New_York") == "NYC" && WorldClockText.city("America/Sao_Paulo") == "Sao Paulo")
        #expect(WorldClockText.gmtOffset("Asia/Kolkata", at: Date()) == "GMT+5:30")
    }

    @Test func worldClockAcrossDaylightSaving() throws {
        let cal = london()
        // 20 March 2026: New York is on summer time (from 8 March), London not yet (29 March): four hours apart.
        let march = try #require(WorldClockText.reading(at("2026-03-20 12:00"), zone: "America/New_York", here: cal))
        #expect(march.time == "08:00" && WorldClockText.gmtOffset("America/New_York", at: at("2026-03-20 12:00")) == "GMT−4")
        // 2 April: both on summer time, five hours apart again.
        #expect(WorldClockText.reading(at("2026-04-02 12:00"), zone: "America/New_York", here: cal)?.time == "07:00")
        // The night the clocks go forward in London: 00:30 GMT is 01:30 in Paris on the same day.
        #expect(WorldClockText.reading(at("2026-03-29 00:30"), zone: "Europe/Paris", here: cal)?.offset == 0)
        // Sydney, a day ahead and on summer time in December.
        let syd = try #require(WorldClockText.reading(at("2026-12-02 20:00"), zone: "Australia/Sydney", here: cal))
        #expect(syd.time == "07:00" && syd.offset == 1)
    }

    @Test func citySearch() {
        #expect(WorldClockText.search("new york").first?.zone == "America/New_York")
        #expect(WorldClockText.search("NYC").first?.zone == "America/New_York")
        #expect(WorldClockText.search("Geneva").first?.zone == "Europe/Zurich")
        #expect(WorldClockText.search("tok").contains { $0.zone == "Asia/Tokyo" })
        #expect(WorldClockText.search("").isEmpty)
    }

    @Test func countdownWording() {
        let cal = london()
        let now = at("2026-12-02 10:00")
        func v(_ date: String, _ time: String? = nil, since: Bool = false) -> String {
            let t = BriefChipDates.moment(date: date, time: time, calendar: cal)!
            return CountdownText.value(target: t, hasTime: time != nil, since: since, now: now, calendar: cal)
        }
        #expect(v("2026-12-14") == "12 days")
        #expect(v("2026-12-03") == "tomorrow")
        #expect(v("2026-12-02") == "today")
        #expect(v("2026-12-02", "12:00") == "2 h")
        #expect(v("2026-12-02", "10:40") == "40 min")
        #expect(v("2026-12-02", "09:30") == "now")
        #expect(v("2026-12-02", "08:00") == "today, passed")
        #expect(v("2026-12-03", "06:00") == "20 h", "under a day away, in hours")
        #expect(v("2026-11-30") == "2 days ago" && v("2026-12-01") == "yesterday")
        #expect(v("2029-12-02") == "1,096 days")
        #expect(v("2026-08-04", since: true) == "120 days")
        #expect(v("2026-12-01", since: true) == "1 day")
        #expect(v("2026-12-02", "07:00", since: true) == "3 h")
        #expect(v("2026-12-09", since: true) == "starts in 7 d")
    }

    @Test func countdownChipAndFlightWithoutFetch() throws {
        let cal = london()
        let now = at("2026-12-02 06:25")
        let cd = try #require(CountdownChip(spec: BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-14"), calendar: cal).value(now: now))
        #expect(cd.text == "12 days" && cd.help == "Counting down to Monday 14 December 2026.")
        let f = try #require(FlightDateChip(spec: BriefChipSpec(.flight, date: "2026-12-02", time: "08:25", flight: "BA117"), calendar: cal).value(now: now))
        #expect(f.text == "in 2 h" && f.link?.absoluteString == "https://www.flightradar24.com/data/flights/ba117")
        let later = FlightText.dateValue(BriefChipSpec(.flight, date: "2026-12-20", flight: "BA117"), now: now, calendar: cal)
        #expect(later.text == "in 18 days")
        #expect(FlightText.dateValue(BriefChipSpec(.flight, date: "2026-11-20", flight: "BA117"), now: now, calendar: cal).text == "flown")
    }

    @Test func flightNumbersAndSymbols() {
        #expect(FlightNumber("BA117")?.callsign == "BAW117" && FlightNumber("ba 117")?.display == "BA117")
        #expect(FlightNumber("U2 0123")?.callsign == "EZY123")
        #expect(FlightNumber("BAW117")?.display == "BA117" && FlightNumber("EZY65MV")?.callsign == "EZY65MV")
        #expect(FlightNumber("ZZ99")?.callsign == nil, "unknown airline: no callsign guessed")
        #expect(FlightNumber("hello") == nil)
        #expect(StockSymbol.normalise("aapl.us")?.yahoo == "AAPL" && StockSymbol.normalise("vod.uk")?.yahoo == "VOD.L")
        #expect(StockSymbol.normalise("SAP.DE")?.yahoo == "SAP.DE" && StockSymbol.normalise("^FTSE")?.yahoo == "^FTSE")
        #expect(StockSymbol.normalise("not a symbol") == nil)
        #expect(BriefChipSpec(.currency, from: "GBP", to: "GBP").problem != nil && BriefChipSpec(.currency, from: "GBP", to: "EUR").problem == nil)
    }
}

// MARK: - Parsers on recorded answers

@Suite struct BriefChipParserTests {
    let now = at("2026-12-02 10:00")

    @Test func frankfurter() throws {
        let chip = CurrencyChip(spec: BriefChipSpec(.currency, from: "GBP", to: "EUR"), calendar: london())
        let req = try #require(chip.request(now: now))
        #expect(req.url.absoluteString == "https://api.frankfurter.dev/v1/2026-11-25..?base=GBP&symbols=EUR", "the last week, same host")
        let v = try chip.parse(Data(ChipFixtures.frankfurter.utf8), now: now)
        #expect(v.text == "1.1834" && v.secondary == "1 Dec" && v.attribution == .frankfurter)
        #expect(v.help.contains("reference rate for Tuesday 1 December 2026"))
        // Next publication: Wednesday 2 December 16:30 Frankfurt time (15:30 in London).
        #expect(v.nextRefresh == at("2026-12-02 15:30"))
        // A Friday rate is next replaced on Monday.
        #expect(CurrencyChip.nextPublication(after: "2026-12-04", now: now) == at("2026-12-07 15:30"))
        #expect(throws: ChipFetchError.self) { try CurrencyChip(spec: BriefChipSpec(.currency, from: "GBP", to: "JPY"), calendar: london()).parse(Data(ChipFixtures.frankfurter.utf8), now: now) }
        #expect(CurrencyChip.rate(163.214) == "163.21")
        #expect(v.trend == nil, "one day: no up or down")
    }

    @Test func frankfurterSeriesSaysUpOrDown() throws {
        let chip = CurrencyChip(spec: BriefChipSpec(.currency, from: "GBP", to: "CHF"), calendar: london())
        let up = try chip.parse(Data(ChipFixtures.frankfurterSeries.utf8), now: now)
        #expect(up.text == "1.1016" && up.secondary == "1 Dec" && up.trend == .up && up.help.contains("Up from 1.0987 on 30 Nov"))
        let down = #"{"amount":1.0,"base":"GBP","start_date":"2026-11-25","end_date":"2026-12-01","rates":{"2026-11-30":{"CHF":1.1016},"2026-12-01":{"CHF":1.0987}}}"#
        #expect(try chip.parse(Data(down.utf8), now: now).trend == .down)
        let flat = #"{"amount":1.0,"base":"GBP","rates":{"2026-11-30":{"CHF":1.1016},"2026-12-01":{"CHF":1.10161}}}"#
        #expect(try chip.parse(Data(flat.utf8), now: now).trend == .flat)
        #expect(throws: ChipFetchError.self) { try CurrencyChip(spec: BriefChipSpec(.currency, from: "GBP", to: "JPY"), calendar: london()).parse(Data(ChipFixtures.frankfurterSeries.utf8), now: now) }
    }

    @Test func coinGecko() throws {
        let chip = CryptoChip(spec: BriefChipSpec(.crypto, coin: "bitcoin", vs: "gbp"), demoKey: "demo-key")
        let req = try #require(chip.request(now: now))
        #expect(req.url.host() == "api.coingecko.com" && req.url.query()?.contains("include_24hr_change=true") == true)
        #expect(req.headers["x-cg-demo-api-key"] == "demo-key")
        #expect(CryptoChip(spec: BriefChipSpec(.crypto), demoKey: nil).request(now: now)?.headers["x-cg-demo-api-key"] == nil)
        let v = try chip.parse(Data(ChipFixtures.coinGecko.utf8), now: now)
        #expect(v.text == "£45,210" && v.secondary == "▼ 1.7%" && v.tint == .down)
        #expect(v.attribution?.text == "Powered by CoinGecko" && v.attribution?.url.host() == "www.coingecko.com")
        #expect(throws: ChipFetchError.self) { try CryptoChip(spec: BriefChipSpec(.crypto, coin: "nocoin", vs: "gbp")).parse(Data("{}".utf8), now: now) }
        #expect(BriefChipSpec(.crypto).displayLabel == "BTC")
    }

    @Test func yahoo() throws {
        let chip = StockChip(spec: BriefChipSpec(.stock, symbol: "exmp.us"))
        #expect(chip.request(now: now)?.url.absoluteString == "https://query1.finance.yahoo.com/v8/finance/chart/EXMP?range=1d&interval=1d")
        let v = try chip.parse(Data(ChipFixtures.yahoo.utf8), now: now)
        #expect(v.text == "US$210.00" && v.secondary == "▲ 5.0%" && v.tint == .up)
        #expect(v.help.contains("Example Holdings Inc. (EXMP), NasdaqGS") && v.help.contains("unofficial source"))
        let p = try StockChip(spec: BriefChipSpec(.stock, symbol: "EXMP.L")).parse(Data(ChipFixtures.yahooPence.utf8), now: now)
        #expect(p.text == "107.95p" && p.secondary == "▼ 0.5%")
        #expect(throws: ChipFetchError.self) { try chip.parse(Data(ChipFixtures.yahooMissing.utf8), now: now) }
        #expect(BriefChipKind.stock.minimumRefresh == 86_400, "at most daily unless asked")
    }

    @Test func adsbLol() throws {
        let cal = london()
        let chip = AdsbFlightChip(spec: BriefChipSpec(.flight, date: "2026-12-02", flight: "BA117", provider: "adsb"), calendar: cal)
        #expect(chip.request(now: now)?.url.absoluteString == "https://api.adsb.lol/v2/callsign/BAW117")
        let up = try chip.parse(Data(ChipFixtures.adsbAirborne.utf8), now: now)
        #expect(up.text == "36,000 ft" && up.secondary == "482 kt" && up.help.contains("BAW117 airborne") && up.help.contains("A35K G-TEST"))
        #expect(up.attribution == .adsbLol)
        #expect(try chip.parse(Data(ChipFixtures.adsbGround.utf8), now: now).text == "on the ground")
        #expect(try chip.parse(Data(ChipFixtures.adsbNone.utf8), now: now).text == "not airborne")
        // Another day: nothing is asked; the countdown shows instead.
        let later = AdsbFlightChip(spec: BriefChipSpec(.flight, date: "2026-12-20", flight: "BA117", provider: "adsb"), calendar: cal)
        #expect(later.request(now: now) == nil && later.placeholder(now: now)?.text == "in 18 days")
        #expect(AdsbFlightChip(spec: BriefChipSpec(.flight, flight: "ZZ99", provider: "adsb"), calendar: cal).request(now: now) == nil)
    }

    @Test func aeroDataBoxNeedsYourKey() throws {
        let cal = london()
        let spec = BriefChipSpec(.flight, date: "2026-12-02", flight: "BA117", provider: "aerodatabox")
        #expect(AeroDataBoxFlightChip(spec: spec, calendar: cal, key: nil).request(now: now) == nil, "off without a key")
        let chip = AeroDataBoxFlightChip(spec: spec, calendar: cal, key: "test-key")
        let req = try #require(chip.request(now: now))
        #expect(req.url.absoluteString.hasPrefix("https://aerodatabox.p.rapidapi.com/flights/number/BA117/2026-12-02"))
        #expect(req.headers["X-RapidAPI-Key"] == "test-key")
        let v = try chip.parse(Data(ChipFixtures.aeroDataBox.utf8), now: now)
        #expect(v.text == "delayed" && v.secondary == "dep 08:55" && v.help.contains("LHR→JFK") && v.help.contains("scheduled 08:25, now 08:55"))
    }

    @Test func retryAfterBothForms() {
        let now = Date(timeIntervalSince1970: 1_796_000_000)
        #expect(RetryAfter.parse("120", now: now) == now.addingTimeInterval(120))
        let date = RetryAfter.parse("Wed, 21 Oct 2026 07:28:00 GMT", now: now)
        #expect(date == Date(timeIntervalSince1970: 1_792_567_680))
        #expect(RetryAfter.parse("soon", now: now) == nil && RetryAfter.parse(nil, now: now) == nil)
        #expect(RetryAfter.backoff(1) == 120 && RetryAfter.backoff(3) == 480 && RetryAfter.backoff(20) == 6 * 3600)
    }
}

// MARK: - The board

@MainActor @Suite struct ChipBoardTests {
    let fx = BriefChipSpec(.currency, from: "GBP", to: "EUR")

    func board(_ http: FakeChipHTTP, clock: @escaping @MainActor () -> Date = { at("2026-12-02 10:00") },
               cache: ChipCache = ChipCache(), saved: @escaping @MainActor (ChipCache) -> Void = { _ in }) -> ChipBoard {
        ChipBoard(http: http, calendar: london(), now: clock, cache: cache, save: saved, debounce: .zero)
    }

    @Test func noFetchBeforeConsent() async {
        let http = FakeChipHTTP()
        http.answers["frankfurter"] = ChipFixtures.ok(ChipFixtures.frankfurter)
        let b = board(http)
        b.update(specs: [fx], consented: [])
        b.refresh(force: [fx.id])
        await b.waitUntilIdle()
        #expect(http.requests.isEmpty, "not even Refresh now asks a site without your OK")
        b.update(specs: [fx], consented: [BriefChipHosts.currency])
        await b.waitUntilIdle()
        #expect(http.requests.count == 1 && b.readings[fx.id]?.value?.text == "1.1834")
        #expect(http.requests[0].1["User-Agent"] == nil, "the session sets the honest User-Agent")
    }

    @Test func localChipsNeverFetch() async {
        let http = FakeChipHTTP()
        let b = board(http)
        b.update(specs: [BriefChipSpec(.clock), BriefChipSpec(.worldClock, zone: "Asia/Tokyo"), BriefChipSpec(.flight, flight: "BA117")],
                 consented: [BriefChipHosts.flight])
        b.refresh(force: Set([BriefChipSpec(.clock).id]))
        await b.waitUntilIdle()
        #expect(http.requests.isEmpty)
    }

    @Test func cachesWithETagAndInterval() async {
        let http = FakeChipHTTP()
        http.answers["frankfurter"] = ChipFixtures.ok(ChipFixtures.frankfurter, etag: "\"r1\"")
        var now = at("2026-12-02 10:00")
        var saved: ChipCache?
        let b = board(http, clock: { now }, saved: { saved = $0 })
        b.update(specs: [fx], consented: [BriefChipHosts.currency])
        await b.waitUntilIdle()
        b.refresh()
        await b.waitUntilIdle()
        #expect(http.requests.count == 1, "not due until the next ECB publication")
        #expect(saved?.readings[fx.id]?.etag == "\"r1\"", "kept in the store for the next launch")
        now = at("2026-12-02 16:00")
        http.answers["frankfurter"] = ConnectionHTTPResponse(status: 304, data: Data())
        b.refresh()
        await b.waitUntilIdle()
        #expect(http.requests.count == 2 && http.requests[1].1["If-None-Match"] == "\"r1\"")
        #expect(b.readings[fx.id]?.value?.text == "1.1834" && b.readings[fx.id]?.fetchedAt == now, "304 keeps the value, renews its age")
    }

    @Test func offlineKeepsTheLastValueAndBacksOff() async {
        let http = FakeChipHTTP()
        http.answers["frankfurter"] = ChipFixtures.ok(ChipFixtures.frankfurter)
        var now = at("2026-12-02 10:00")
        let b = board(http, clock: { now })
        b.update(specs: [fx], consented: [BriefChipHosts.currency])
        await b.waitUntilIdle()
        http.failure = URLError(.notConnectedToInternet)
        now = at("2026-12-03 17:00")
        b.refresh()
        await b.waitUntilIdle()
        let r = b.readings[fx.id]
        #expect(r?.value?.text == "1.1834" && r?.failures == 1 && r?.retryAt == now.addingTimeInterval(120))
        b.refresh()
        await b.waitUntilIdle()
        #expect(http.requests.count == 2, "waits out its backoff")
        b.refresh(force: [fx.id])
        await b.waitUntilIdle()
        #expect(http.requests.count == 3, "Refresh now skips local backoff")
    }

    @Test func retryAfterIsKeptPerHostAndNeverShortened() async {
        let http = FakeChipHTTP()
        http.answers["coingecko"] = ConnectionHTTPResponse(status: 429, data: Data(), headers: ["Retry-After": "3600"])
        var now = at("2026-12-02 10:00")
        var saved = ChipCache()
        let btc = BriefChipSpec(.crypto, coin: "bitcoin", vs: "gbp")
        let b = board(http, clock: { now }, saved: { saved = $0 })
        b.update(specs: [btc], consented: [BriefChipHosts.crypto])
        await b.waitUntilIdle()
        #expect(saved.hostRetryAt[BriefChipHosts.crypto] == now.addingTimeInterval(3600))
        now = now.addingTimeInterval(600)
        b.refresh(force: [btc.id])
        await b.waitUntilIdle()
        #expect(http.requests.count == 1, "not even Refresh now shortens a server's delay")
        // After a relaunch the deadline still holds.
        let again = board(http, clock: { now }, cache: saved)
        again.update(specs: [btc], consented: [BriefChipHosts.crypto])
        await again.waitUntilIdle()
        #expect(http.requests.count == 1)
        now = now.addingTimeInterval(3600)
        http.answers["coingecko"] = ChipFixtures.ok(ChipFixtures.coinGecko)
        again.refresh(force: [btc.id])
        await again.waitUntilIdle()
        #expect(http.requests.count == 2 && again.readings[btc.id]?.value?.text == "£45,210")
    }

    @Test func dropsAnAnswerForAChipThatChanged() async {
        let http = FakeChipHTTP()
        http.answers["frankfurter"] = ChipFixtures.ok(ChipFixtures.frankfurter)
        let b = ChipBoard(http: http, calendar: london(), now: { at("2026-12-02 10:00") }, debounce: .milliseconds(50))
        b.update(specs: [fx], consented: [BriefChipHosts.currency])
        // Typing on: the chip becomes another before the pause is over.
        let usd = BriefChipSpec(.currency, from: "GBP", to: "USD")
        b.update(specs: [usd], consented: [BriefChipHosts.currency])
        await b.waitUntilIdle()
        #expect(b.readings[fx.id] == nil)
        #expect(http.requests.count == 1 && http.requests[0].0.absoluteString.contains("symbols=USD"))
    }

    @Test func noClientNoFetch() async {
        let b = ChipBoard(http: nil, calendar: london(), cache: ChipCache(readings: [fx.id: ChipReading(value: ChipValue("1.1"))]))
        b.update(specs: [fx], consented: [BriefChipHosts.currency])
        await b.waitUntilIdle()
        #expect(b.readings[fx.id]?.value?.text == "1.1", "cached values still show")
    }
}

// MARK: - Preferences and the nudge

@Suite struct BriefChipPreferenceTests {
    @Test func olderSavesBecomeChips() throws {
        let old = #"{"clocks":[{"name":"New York","timeZone":"America/New_York"}],"weatherOn":true,"weatherPlace":"Testville","sidePanel":true}"#
        let p = try JSONDecoder().decode(BriefPreferences.self, from: Data(old.utf8))
        #expect(p.chips.map(\.kind) == [.clock, .worldClock, .weather] && p.weatherPlace == "Testville" && p.weatherOn)
        #expect(p.consentedHosts == [BriefChipHosts.weather], "the weather switch was Open-Meteo's OK")
        let round = try JSONDecoder().decode(BriefPreferences.self, from: JSONEncoder().encode(p))
        #expect(round == p)
        let json = String(decoding: try JSONEncoder().encode(p), as: UTF8.self)
        #expect(!json.contains("\"clocks\"") && json.contains("\"chips\""))
    }

    @Test func weatherSwitchAddsAndRemovesTheChip() {
        var p = BriefPreferences()
        #expect(p.chips == BriefChipSpec.defaults && !p.weatherOn)
        p.weatherPlace = "Testville"
        p.weatherOn = true
        #expect(p.chips.last == BriefChipSpec(.weather, place: "Testville") && p.weatherWanted)
        p.weatherOn = false
        #expect(!p.chips.contains { $0.kind == .weather } && p.weatherPlace == "Testville", "the place is remembered")
    }

    @Test func fileChipsWinAndWeatherStillNeedsItsOK() {
        var p = BriefPreferences()
        let file = [BriefChipSpec(.clock), BriefChipSpec(.weather, place: "Fileton")]
        #expect(BriefChipResolution.chips(p, file: file) == file && BriefChipResolution.chips(p, file: []) == p.chips)
        #expect(BriefChipResolution.weatherPlace(p, file: file) == nil, "the file cannot switch weather on")
        p.chipConsents[BriefChipHosts.weather] = Date()
        #expect(BriefChipResolution.weatherPlace(p, file: file) == "Fileton")
    }

    @Test func nudgeShowsOnceOnDefaults() {
        #expect(ChipNudge.shows(done: false, chips: BriefChipSpec.defaults))
        #expect(ChipNudge.shows(done: false, chips: [BriefChipSpec(.clock), BriefChipSpec(.weather, place: "Testville")]))
        #expect(!ChipNudge.shows(done: false, chips: BriefChipSpec.defaults + [BriefChipSpec(.countdown, date: "2026-12-24")]))
        #expect(!ChipNudge.shows(done: true, chips: BriefChipSpec.defaults))
        let suite = "counterphase.tests.nudge.\(UUID().uuidString)"
        let store = DefaultsChipNudge(suite: suite)
        #expect(!store.done)
        store.markDone()
        #expect(DefaultsChipNudge(suite: suite).done, "remembered on this Mac")
        UserDefaults().removePersistentDomain(forName: suite)
    }

    @Test func privacyListsAllowedSites() {
        var p = BriefPreferences()
        p.chips.append(BriefChipSpec(.flight, flight: "BA117"))
        p.chipConsents = [BriefChipHosts.stock: Date(timeIntervalSince1970: 1_796_000_000), BriefChipHosts.crypto: Date(timeIntervalSince1970: 1_796_000_000)]
        let lines = PrivacyReport.lines(accounts: [], classifier: ClassifierSetting(), summaries: nil, brief: p, glinerInstalled: false)
        #expect(lines.contains { $0.title == "Side panel · Yahoo Finance (unofficial source)" && $0.kind == .leaves && $0.detail.contains("personal use only") })
        #expect(lines.contains { $0.title == "Side panel · CoinGecko" })
        #expect(lines.contains { $0.title == "Side panel · Flights" && $0.detail.contains("OpenSky Network is not used") && $0.kind == .stays })
    }
}
