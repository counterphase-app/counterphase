// Bank holidays and widely observed occasions for Upcoming's day headers (owner's direction, 3 December 2026): public
// holidays come from Nager.Date (fetched yearly per country, cached; the app side is Upcoming/UpcomingExtras.swift),
// everything else is computed here with no network: Easter and its neighbours, Christmas, the Islamic, Hebrew and
// Chinese calendars through Foundation, Diwali from a short table, Mother's and Father's Day for the home country,
// and the home time zone's daylight-saving changes. Pure; the tests pin the dates.

import Foundation

/// A day as "yyyy-MM-dd" in the calendar it was taken from: stable across time zones and cheap to compare.
public struct DayKey: Sendable, Hashable, Codable, Comparable, CustomStringConvertible {
    public var text: String
    public init(_ text: String) { self.text = text }
    public init(year: Int, month: Int, day: Int) { text = String(format: "%04d-%02d-%02d", year, month, day) }

    public static func of(_ date: Date, calendar: Calendar) -> DayKey {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return DayKey(year: c.year ?? 0, month: c.month ?? 0, day: c.day ?? 0)
    }

    public var year: Int { Int(text.prefix(4)) ?? 0 }

    /// The day's start in `calendar`.
    public func date(in calendar: Calendar) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    public func adding(days: Int, calendar: Calendar) -> DayKey {
        guard let d = date(in: calendar), let n = calendar.date(byAdding: .day, value: days, to: d) else { return self }
        return .of(n, calendar: calendar)
    }

    public static func < (a: DayKey, b: DayKey) -> Bool { a.text < b.text }
    public var description: String { text }
}

/// What kind of day it is; each can be switched off in Settings → Upcoming.
public enum OccasionCategory: String, Sendable, Codable, CaseIterable, Hashable {
    /// Public and bank holidays of the chosen regions (from the web).
    case publicHoliday
    /// Religious and cultural festivals observed widely: Easter, Christmas, Eid, Diwali, Chinese New Year…
    case festival
    /// Mother's and Father's Day for the home country, Valentine's Day, Halloween, Thanksgiving, New Year's Eve.
    case occasion
    /// The home time zone's clock changes.
    case clocks

    public var label: String {
        switch self {
        case .publicHoliday: "Public holidays"
        case .festival: "Festivals"
        case .occasion: "Occasions"
        case .clocks: "Clock changes"
        }
    }

    public var help: String {
        switch self {
        case .publicHoliday: "Bank and public holidays for the regions you choose, from Nager.Date."
        case .festival: "Easter, Christmas, Ramadan and Eid, Diwali, Chinese New Year, Hanukkah and other widely observed festivals."
        case .occasion: "Mother's and Father's Day for your country, Valentine's Day, Halloween, Thanksgiving and New Year's Eve."
        case .clocks: "When the clocks go forward or back where you are."
        }
    }

    /// The SF Symbol on the day's chip.
    public var symbol: String {
        switch self {
        case .publicHoliday: "flag"
        case .festival: "sparkles"
        case .occasion: "gift"
        case .clocks: "clock.arrow.circlepath"
        }
    }
}

/// One holiday or occasion on one day.
public struct Occasion: Sendable, Hashable, Codable, Identifiable {
    public var day: DayKey
    public var name: String
    public var category: OccasionCategory
    /// The country it belongs to when that is not obvious ("ES" for a Spanish holiday shown to someone in England).
    public var country: String?
    /// Hover text: where it is observed, how the date is worked out.
    public var detail: String

    public var id: String { day.text + "|" + name }

    public init(day: DayKey, name: String, category: OccasionCategory, country: String? = nil, detail: String = "") {
        self.day = day; self.name = name; self.category = category; self.country = country; self.detail = detail
    }
}

// MARK: - Regions

/// A country, optionally narrowed to one of its regions ("GB-ENG"). Nager.Date's codes.
public struct HolidayRegion: Sendable, Hashable, Codable, Identifiable {
    public var country: String
    public var subdivision: String?
    public var id: String { code }

    public init(country: String, subdivision: String? = nil) {
        self.country = country.uppercased()
        self.subdivision = subdivision.map { $0.uppercased() }.flatMap { $0.hasPrefix(self.country + "-") ? $0 : nil }
    }

    /// "GB" or "GB-ENG".
    public init?(code: String) {
        let c = code.trimmingCharacters(in: .whitespaces).uppercased()
        let parts = c.split(separator: "-", maxSplits: 1)
        guard let first = parts.first, first.count == 2, first.allSatisfy(\.isLetter) else { return nil }
        self.init(country: String(first), subdivision: parts.count == 2 ? c : nil)
    }

    public var code: String { subdivision ?? country }

    /// "England", "Spain", "Catalonia (Spain)".
    public func name(locale: Locale = .current) -> String {
        let country = locale.localizedString(forRegionCode: self.country) ?? self.country
        guard let s = subdivision else { return country }
        if let known = HolidayRegion.subdivisionNames[s] { return self.country == "GB" ? known : "\(known) (\(country))" }
        return "\(s) (\(country))"
    }

    /// The home region when nothing is chosen: the Mac's region; for the United Kingdom, England (by far the most
    /// people, and its bank holidays also hold in Wales).
    public static func guess(locale: Locale = .current) -> HolidayRegion? {
        guard let r = locale.region?.identifier, r.count == 2, NagerCountries.codes.contains(r) else { return nil }
        return r == "GB" ? HolidayRegion(country: "GB", subdivision: "GB-ENG") : HolidayRegion(country: r)
    }

    /// Names for the regions people most often need. Others show their code.
    public static let subdivisionNames: [String: String] = [
        "GB-ENG": "England", "GB-SCT": "Scotland", "GB-WLS": "Wales", "GB-NIR": "Northern Ireland",
        "ES-AN": "Andalusia", "ES-AR": "Aragon", "ES-AS": "Asturias", "ES-CB": "Cantabria", "ES-CL": "Castile and León",
        "ES-CM": "Castilla–La Mancha", "ES-CN": "Canary Islands", "ES-CT": "Catalonia", "ES-EX": "Extremadura", "ES-GA": "Galicia",
        "ES-IB": "Balearic Islands", "ES-MC": "Murcia", "ES-MD": "Madrid", "ES-NC": "Navarre", "ES-PV": "Basque Country",
        "ES-RI": "La Rioja", "ES-VC": "Valencia",
        "DE-BB": "Brandenburg", "DE-BE": "Berlin", "DE-BW": "Baden-Württemberg", "DE-BY": "Bavaria", "DE-HB": "Bremen",
        "DE-HE": "Hesse", "DE-HH": "Hamburg", "DE-MV": "Mecklenburg-Vorpommern", "DE-NI": "Lower Saxony",
        "DE-NW": "North Rhine-Westphalia", "DE-RP": "Rhineland-Palatinate", "DE-SH": "Schleswig-Holstein", "DE-SL": "Saarland",
        "DE-SN": "Saxony", "DE-ST": "Saxony-Anhalt", "DE-TH": "Thuringia",
        "CH-AG": "Aargau", "CH-AI": "Appenzell Innerrhoden", "CH-AR": "Appenzell Ausserrhoden", "CH-BE": "Bern",
        "CH-BL": "Basel-Landschaft", "CH-BS": "Basel-Stadt", "CH-FR": "Fribourg", "CH-GE": "Geneva", "CH-GL": "Glarus",
        "CH-GR": "Graubünden", "CH-JU": "Jura", "CH-LU": "Lucerne", "CH-NE": "Neuchâtel", "CH-NW": "Nidwalden",
        "CH-OW": "Obwalden", "CH-SG": "St. Gallen", "CH-SH": "Schaffhausen", "CH-SO": "Solothurn", "CH-SZ": "Schwyz",
        "CH-TG": "Thurgau", "CH-TI": "Ticino", "CH-UR": "Uri", "CH-VD": "Vaud", "CH-VS": "Valais", "CH-ZG": "Zug", "CH-ZH": "Zurich",
    ]
}

/// The countries Nager.Date covers (its AvailableCountries list, December 2026). Others are not offered.
public enum NagerCountries {
    public static let codes: Set<String> = Set("""
    AD AG AI AL AM AO AR AT AU AW AX BA BB BD BE BF BG BH BI BJ BL BM BO BQ BR BS BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO \
    CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG ER ES ET FI FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GW GY \
    HK HN HR HT HU ID IE IM IQ IS IT JE JM JP KE KH KI KM KN KR KY KZ LC LI LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MN MP \
    MQ MR MS MT MW MX MZ NA NC NE NF NG NI NL NO NR NU NZ PA PE PF PG PH PL PM PN PR PT PW PY RO RS RU RW SB SC SD SE SG SH SI \
    SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TK TN TO TR TT TV TZ UA UG US UY VA VC VE VG VI VN VU WF WS YE ZA ZM ZW
    """.split(whereSeparator: { $0.isWhitespace }).map(String.init))
}

// MARK: - Public holidays (Nager.Date)

/// One row of `https://date.nager.at/api/v3/PublicHolidays/{year}/{country}`.
public struct NagerHoliday: Sendable, Hashable, Codable {
    public var date: String
    public var localName: String?
    public var name: String
    public var countryCode: String
    public var global: Bool?
    public var counties: [String]?
    public var types: [String]?

    public init(date: String, localName: String? = nil, name: String, countryCode: String, global: Bool? = true,
                counties: [String]? = nil, types: [String]? = ["Public"]) {
        self.date = date; self.localName = localName; self.name = name; self.countryCode = countryCode
        self.global = global; self.counties = counties; self.types = types
    }
}

public enum PublicHolidays {
    /// Days off for most people: Nager's "Public" and "Bank" types. Observances, school and optional days stay out.
    static let kept: Set<String> = ["Public", "Bank"]

    public static func decode(_ data: Data) throws -> [NagerHoliday] { try JSONDecoder().decode([NagerHoliday].self, from: data) }

    /// The holidays that hold in `region`. A whole country (no region chosen) keeps the nationwide ones and those
    /// observed in at least half of its regions (Easter Monday in the UK, not St Patrick's Day).
    public static func select(_ rows: [NagerHoliday], region: HolidayRegion, home: Bool) -> [Occasion] {
        let all = Set(rows.flatMap { $0.counties ?? [] })
        var out: [Occasion] = []
        var seen = Set<String>()
        for r in rows where r.countryCode.uppercased() == region.country {
            guard (r.types ?? ["Public"]).contains(where: kept.contains), r.date.count == 10 else { continue }
            let counties = r.counties ?? []
            let holds: Bool
            if counties.isEmpty { holds = true }
            else if let s = region.subdivision { holds = counties.contains(s) }
            else { holds = !all.isEmpty && Double(counties.count) >= Double(all.count) / 2 }
            guard holds, seen.insert(r.date + r.name).inserted else { continue }
            let country = Locale.current.localizedString(forRegionCode: region.country) ?? region.country
            var detail = home ? "Public holiday" : "Public holiday in \(region.name())"
            if let local = r.localName, local != r.name, !local.isEmpty { detail += " · \(local)" }
            if !counties.isEmpty, region.subdivision == nil { detail += " · not in every part of \(country)" }
            out.append(Occasion(day: DayKey(r.date), name: r.name, category: .publicHoliday, country: home ? nil : region.country,
                                detail: detail))
        }
        return out
    }
}

// MARK: - Computed occasions

public enum BuiltInOccasions {
    /// Diwali (Lakshmi Puja) by year: lunisolar, not in Foundation.
    static let diwali: [Int: (Int, Int)] = [2025: (10, 20), 2026: (11, 8), 2027: (10, 29), 2028: (10, 17), 2029: (11, 5),
                                            2030: (10, 26), 2031: (11, 14), 2032: (11, 2)]

    /// Every computed occasion in `year`. `country` decides Mother's and Father's Day and Thanksgiving; `timeZone`
    /// the clock changes.
    public static func year(_ year: Int, country: String?, timeZone: TimeZone) -> [Occasion] {
        var g = Calendar(identifier: .gregorian)
        g.timeZone = TimeZone(identifier: "UTC") ?? timeZone
        var out: [Occasion] = []
        func add(_ key: DayKey?, _ name: String, _ category: OccasionCategory, _ detail: String) {
            if let key { out.append(Occasion(day: key, name: name, category: category, detail: detail)) }
        }
        func on(_ m: Int, _ d: Int) -> DayKey { DayKey(year: year, month: m, day: d) }
        let easter = Self.easter(year)

        // Festivals
        add(easter.adding(days: -46, calendar: g), "Ash Wednesday", .festival, "Lent begins")
        add(easter.adding(days: -2, calendar: g), "Good Friday", .festival, "Christian")
        add(easter, "Easter Sunday", .festival, "Christian (Western date)")
        add(on(12, 24), "Christmas Eve", .festival, "Christian")
        add(on(12, 25), "Christmas Day", .festival, "Christian")
        add(lunar(.chinese, year: year, month: 1, day: 1), "Lunar New Year", .festival, "Chinese New Year and Spring Festival")
        let islamic = "Dates follow the Umm al-Qura calendar; local observance can differ by a day"
        add(lunar(.islamicUmmAlQura, year: year, month: 9, day: 1), "Ramadan begins", .festival, islamic)
        add(lunar(.islamicUmmAlQura, year: year, month: 10, day: 1), "Eid al-Fitr", .festival, islamic)
        add(lunar(.islamicUmmAlQura, year: year, month: 12, day: 10), "Eid al-Adha", .festival, islamic)
        let jewish = "Jewish; begins at sundown the evening before"
        add(lunar(.hebrew, year: year, month: 8, day: 15), "Passover", .festival, jewish)
        add(lunar(.hebrew, year: year, month: 1, day: 1), "Rosh Hashanah", .festival, jewish)
        add(lunar(.hebrew, year: year, month: 1, day: 10), "Yom Kippur", .festival, jewish)
        add(lunar(.hebrew, year: year, month: 3, day: 25), "Hanukkah begins", .festival, jewish)
        if let (m, d) = diwali[year] { add(on(m, d), "Diwali", .festival, "Hindu, Sikh and Jain festival of lights") }

        // Occasions
        add(on(2, 14), "Valentine's Day", .occasion, "")
        add(on(10, 31), "Halloween", .occasion, "")
        add(on(12, 31), "New Year's Eve", .occasion, "")
        add(nth(4, weekday: 5, month: 11, year: year, g), "Thanksgiving", .occasion,
            country == "US" ? "Fourth Thursday of November" : "United States, fourth Thursday of November")
        if country == "CA" { add(nth(2, weekday: 2, month: 10, year: year, g), "Thanksgiving (Canada)", .occasion, "Second Monday of October") }
        if let (key, rule) = mothersDay(year: year, country: country, easter: easter, g) { add(key, "Mother's Day", .occasion, rule) }
        if let (key, rule) = fathersDay(year: year, country: country, easter: easter, g) { add(key, "Father's Day", .occasion, rule) }

        // Clocks
        out += clockChanges(year: year, timeZone: timeZone)
        return out
    }

    /// Western Easter Sunday (the anonymous Gregorian computus).
    public static func easter(_ y: Int) -> DayKey {
        let a = y % 19, b = y / 100, c = y % 100, d = b / 4, e = b % 4, f = (b + 8) / 25, g = (b - f + 1) / 3
        let h = (19 * a + b - d - g + 15) % 30, i = c / 4, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7
        let m = (a + 11 * h + 22 * l) / 451
        let month = (h + l - 7 * m + 114) / 31, day = (h + l - 7 * m + 114) % 31 + 1
        return DayKey(year: y, month: month, day: day)
    }

    /// The Gregorian day in `year` that is `month`/`day` in another calendar (the first one, when a lunar year has two).
    static func lunar(_ id: Calendar.Identifier, year: Int, month: Int, day: Int) -> DayKey? {
        var g = Calendar(identifier: .gregorian)
        g.timeZone = TimeZone(identifier: "UTC")!
        var other = Calendar(identifier: id)
        other.timeZone = g.timeZone
        guard let jan1 = g.date(from: DateComponents(year: year, month: 1, day: 1)),
              let dec31 = g.date(from: DateComponents(year: year, month: 12, day: 31)) else { return nil }
        // The other calendar's years that touch this Gregorian year.
        let first = other.component(.year, from: jan1), last = other.component(.year, from: dec31)
        for oy in first...last {
            var c = DateComponents(year: oy, month: month, day: day)
            c.isLeapMonth = false
            if id == .chinese { c.era = other.component(.era, from: jan1) }
            guard let d = other.date(from: c) else { continue }
            let back = other.dateComponents([.month, .day], from: d)
            guard back.month == month, back.day == day, g.component(.year, from: d) == year else { continue }
            return DayKey.of(d, calendar: g)
        }
        return nil
    }

    /// The `n`th `weekday` (1 Sunday … 7 Saturday) of a month; n = -1 is the last.
    static func nth(_ n: Int, weekday: Int, month: Int, year: Int, _ g: Calendar) -> DayKey? {
        var c = DateComponents(year: year, month: month, weekday: weekday)
        c.weekdayOrdinal = n
        return g.date(from: c).map { DayKey.of($0, calendar: g) }
    }

    static func mothersDay(year: Int, country: String?, easter: DayKey, _ g: Calendar) -> (DayKey, String)? {
        switch country {
        case "GB", "IE", "IM", "JE", "GG", "NG":
            return (easter.adding(days: -21, calendar: g), "Mothering Sunday, three weeks before Easter")
        case "ES", "PT", "LT", "ZA", "HU", "RO":
            return pair(nth(1, weekday: 1, month: 5, year: year, g), "First Sunday of May")
        case "FR", "SE", "MA", "DZ", "TN":
            // The last Sunday of May, moved to the first Sunday of June when Pentecost falls on it (France).
            guard let last = nth(-1, weekday: 1, month: 5, year: year, g) else { return nil }
            if country == "FR", last == easter.adding(days: 49, calendar: g), let june = nth(1, weekday: 1, month: 6, year: year, g) {
                return (june, "First Sunday of June this year (Pentecost)")
            }
            return (last, "Last Sunday of May")
        case "MX", "SV", "GT": return (DayKey(year: year, month: 5, day: 10), "10 May")
        case "AR": return pair(nth(3, weekday: 1, month: 10, year: year, g), "Third Sunday of October")
        case "RU", "UA", "KZ", "BY", "TH": return nil
        case nil: return nil
        default: return pair(nth(2, weekday: 1, month: 5, year: year, g), "Second Sunday of May")
        }
    }

    static func fathersDay(year: Int, country: String?, easter: DayKey, _ g: Calendar) -> (DayKey, String)? {
        switch country {
        case "ES", "IT", "PT", "BE", "HR", "BO", "HN", "LI":
            return (DayKey(year: year, month: 3, day: 19), "19 March, Saint Joseph's Day")
        case "DE": return (easter.adding(days: 39, calendar: g), "Ascension Day")
        case "AU", "NZ", "PG", "FJ": return pair(nth(1, weekday: 1, month: 9, year: year, g), "First Sunday of September")
        case "CH", "AT": return pair(nth(country == "CH" ? 1 : 2, weekday: 1, month: 6, year: year, g),
                                 country == "CH" ? "First Sunday of June" : "Second Sunday of June")
        case "SE", "NO", "FI", "DK", "EE", "IS":
            return country == "DK" ? (DayKey(year: year, month: 6, day: 5), "5 June")
                : pair(nth(2, weekday: 1, month: 11, year: year, g), "Second Sunday of November")
        case "RU", "TH", "KR", "BR", nil: return nil
        default: return pair(nth(3, weekday: 1, month: 6, year: year, g), "Third Sunday of June")
        }
    }

    /// "Clocks go forward" / "Clocks go back" on the days the home time zone changes in `year`.
    public static func clockChanges(year: Int, timeZone: TimeZone) -> [Occasion] {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        guard let start = cal.date(from: DateComponents(year: year, month: 1, day: 1)),
              let end = cal.date(from: DateComponents(year: year + 1, month: 1, day: 1)) else { return [] }
        var out: [Occasion] = []
        var t = start
        while let next = timeZone.nextDaylightSavingTimeTransition(after: t), next < end, out.count < 4 {
            let before = timeZone.secondsFromGMT(for: next.addingTimeInterval(-60))
            let after = timeZone.secondsFromGMT(for: next.addingTimeInterval(60))
            let shift = abs(after - before)
            let amount = shift == 3600 ? "an hour" : shift % 3600 == 0 ? "\(shift / 3600) hours" : "\(shift / 60) minutes"
            let local = next.addingTimeInterval(-60)
            // The time on the clock as it changes: 01:00 going forward in London, 02:00 going back.
            let f = DateFormatter()
            f.calendar = cal; f.timeZone = TimeZone(secondsFromGMT: before) ?? timeZone; f.locale = Locale(identifier: "en_GB")
            f.dateFormat = "HH:mm"
            let forward = after > before
            out.append(Occasion(day: .of(local, calendar: cal), name: forward ? "Clocks go forward" : "Clocks go back",
                                category: .clocks,
                                detail: "\(forward ? "Forward" : "Back") \(amount) at \(f.string(from: next)) (\(timeZone.identifier))"))
            t = next
        }
        return out
    }
}

/// A day and its rule, when the day exists.
private func pair(_ key: DayKey?, _ rule: String) -> (DayKey, String)? { key.map { ($0, rule) } }

// MARK: - Merging

public enum Occasions {
    /// Words that name the same day in a public holiday and a computed festival ("Christmas Day" / "Christmas").
    static let sameDayWords = ["christmas", "easter", "good friday", "new year", "thanksgiving", "diwali", "deepavali", "eid",
                               "lunar new year", "chinese new year", "spring festival", "rosh hashanah", "yom kippur", "passover",
                               "hanukkah", "mother", "father", "ash wednesday"]

    /// Everything shown, by day: public holidays first (home region first), then computed ones not already named by
    /// a public holiday that day. Categories switched off are left out.
    public static func byDay(public holidays: [Occasion], computed: [Occasion], enabled: Set<OccasionCategory>) -> [DayKey: [Occasion]] {
        var out: [DayKey: [Occasion]] = [:]
        if enabled.contains(.publicHoliday) {
            for h in holidays {
                var list = out[h.day, default: []]
                // The same holiday in two chosen regions shows once, with both in its hover.
                if let i = list.firstIndex(where: { $0.name.lowercased() == h.name.lowercased() }) {
                    if let c = h.country, list[i].country != nil, !(list[i].detail.contains(c)) { list[i].detail += " · also \(c)" }
                    continue
                }
                list.append(h)
                out[h.day] = list
            }
        }
        for o in computed where enabled.contains(o.category) {
            let list = out[o.day, default: []]
            let name = o.name.lowercased()
            let named = list.contains { h in
                let hn = h.name.lowercased()
                return sameDayWords.contains { name.contains($0) && hn.contains($0) }
            }
            guard !named, !list.contains(where: { $0.name == o.name }) else { continue }
            out[o.day] = list + [o]
        }
        return out
    }
}
