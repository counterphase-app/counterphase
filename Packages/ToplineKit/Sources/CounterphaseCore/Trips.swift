// Trips in the calendar, for Upcoming's per-day weather (3 December 2026): a flight or train to somewhere, a hotel
// stay, or an event with an address in another town. Pure: this finds the town names and the days they cover; the app
// looks each town up (Open-Meteo's geocoder, only the town's name goes out) and keeps those far from home
// (Upcoming/UpcomingExtras.swift). Physical places come from `EventPlace.address` (Travel.swift), so a video link or a
// phone number is never a trip.

import Foundation

/// The parts of a calendar event a trip needs (EventRecord lives in CounterphaseMail).
public struct TripEvent: Sendable, Hashable {
    public var id: String
    public var title: String
    public var location: String
    public var start: Date
    public var end: Date
    public var allDay: Bool
    public init(id: String, title: String, location: String = "", start: Date, end: Date, allDay: Bool = false) {
        self.id = id; self.title = title; self.location = location; self.start = start; self.end = end; self.allDay = allDay
    }
}

public enum TripKind: String, Sendable, Hashable, Codable {
    case flight, train, stay, event

    public var symbol: String {
        switch self {
        case .flight: "airplane"
        case .train: "tram.fill"
        case .stay: "bed.double.fill"
        case .event: "mappin.and.ellipse"
        }
    }
}

/// One event that may take you elsewhere: the town, the days, why.
public struct TripSignal: Sendable, Hashable {
    public var kind: TripKind
    public var town: String
    /// ISO country code when the address named a country ("PT"), to steer the lookup.
    public var country: String?
    public var from: DayKey
    public var through: DayKey
    public var start: Date
    /// The event's title, for the hover ("Flight to Lisbon").
    public var reason: String

    public init(kind: TripKind, town: String, country: String? = nil, from: DayKey, through: DayKey, start: Date, reason: String) {
        self.kind = kind; self.town = town; self.country = country; self.from = from; self.through = through
        self.start = start; self.reason = reason
    }

    public var isTravel: Bool { kind == .flight || kind == .train }
}

/// Where you are on a day away: the town and why.
public struct TripStop: Sendable, Hashable {
    public var town: String
    public var country: String?
    public var kind: TripKind
    public var reason: String
    public init(town: String, country: String? = nil, kind: TripKind, reason: String) {
        self.town = town; self.country = country; self.kind = kind; self.reason = reason
    }
}

public enum Trips {
    /// A trip with no return in the calendar shows its destination on the travel day only; one with a return covers
    /// the days between, up to this long.
    public static let longestTrip = 21

    /// The trip signals in `events`, in start order.
    public static func signals(_ events: [TripEvent], calendar: Calendar) -> [TripSignal] {
        var out: [TripSignal] = []
        for e in events.sorted(by: { $0.start < $1.start }) {
            guard let (kind, town, country) = TripText.read(e) else { continue }
            let from = DayKey.of(e.start, calendar: calendar)
            // An all-day end is the midnight after; a timed event ends on its own day.
            var last = e.allDay ? e.end.addingTimeInterval(-1) : e.end
            if last < e.start { last = e.start }
            var through = DayKey.of(last, calendar: calendar)
            if kind == .flight || kind == .train { through = from }
            if let cap = calendar.date(byAdding: .day, value: longestTrip, to: e.start), last > cap { through = .of(cap, calendar: calendar) }
            out.append(TripSignal(kind: kind, town: town, country: country, from: from, through: through, start: e.start, reason: e.title))
        }
        return out
    }

    /// The town away from home on each day. `isAway` says whether a town is far from home (the app measures it);
    /// travel home ends a trip. On one day: arriving by flight or train beats a stay or an event, which beat the
    /// days between an outbound and a return.
    public static func days(_ signals: [TripSignal], isAway: (String) -> Bool, calendar: Calendar) -> [DayKey: TripStop] {
        var out: [DayKey: (TripStop, Int)] = [:]
        func mark(_ from: DayKey, _ through: DayKey, _ stop: TripStop, _ priority: Int) {
            var d = from
            var n = 0
            while d <= through, n <= longestTrip {
                if let have = out[d], have.1 >= priority { } else { out[d] = (stop, priority) }
                d = d.adding(days: 1, calendar: calendar)
                n += 1
            }
        }
        let sorted = signals.sorted { $0.start < $1.start }
        for (i, s) in sorted.enumerated() where isAway(s.town) {
            let stop = TripStop(town: s.town, country: s.country, kind: s.kind, reason: s.reason)
            if s.isTravel {
                mark(s.from, s.from, stop, 3)
                // The days until the next flight or train (the return, or the next leg), when that comes soon enough.
                if let next = sorted[(i + 1)...].first(where: { $0.isTravel }),
                   let limit = calendar.date(byAdding: .day, value: longestTrip, to: s.start), next.start <= limit,
                   next.from > s.from {
                    mark(s.from.adding(days: 1, calendar: calendar), next.from, stop, 1)
                }
            } else {
                mark(s.from, s.through, stop, 2)
            }
        }
        return out.mapValues(\.0)
    }
}

// MARK: - Reading the town

public enum TripText {
    static let flightWords = ["flight", "fly to", "flying to", "✈", "flights to", "plane to"]
    static let trainWords = ["train", "eurostar", "tgv", "ferry", "rail to", "coach to"]
    static let stayWords = ["hotel", "stay", "airbnb", "check-in", "check in", "accommodation", "hostel", "b&b", "booking.com",
                            "holiday in", "vacation in"]
    /// Parts of an address that are never a town.
    static let streetWords: Set<String> = ["street", "st", "st.", "road", "rd", "rd.", "avenue", "ave", "av.", "av", "lane", "ln",
                                           "way", "drive", "dr", "square", "sq", "place", "pl", "rua", "calle", "c/", "avenida",
                                           "strasse", "straße", "str.", "via", "rue", "boulevard", "blvd", "plaza", "praça", "floor",
                                           "suite", "unit", "building", "room", "hotel", "terminal", "station", "airport", "gate",
                                           "court", "close", "crescent", "gardens", "park", "house", "office", "centre", "center",
                                           "hall", "level", "piso", "planta", "carrer", "paseo", "largo", "travessa", "quai"]
    /// Single words that are places in a diary, not towns.
    static let notTowns: Set<String> = ["home", "work", "office", "gym", "school", "kitchen", "garden", "online", "tbc", "tbd",
                                        "here", "there", "hq", "the office", "my place", "your place", "town", "city", "airport"]

    /// What kind of trip an event is and where to, or nil.
    public static func read(_ e: TripEvent) -> (TripKind, String, String?)? {
        let title = e.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = " " + title.lowercased() + " "
        let routed = lower.contains(" to ") || ["→", "->", "⟶", "✈"].contains { title.contains($0) }
        let flight = flightWords.contains { lower.contains($0) } || (flightNumber(title) && routed) || iataPair(title) != nil
        let train = !flight && trainWords.contains { lower.contains($0) }
        if flight || train {
            guard let town = destination(title) else { return nil }
            return (flight ? .flight : .train, town, nil)
        }
        let stay = stayWords.contains { lower.contains($0) }
        if let address = EventPlace.address(e.location), let (town, country) = town(fromAddress: address, single: stay) {
            return (stay ? .stay : .event, town, country)
        }
        if stay, let town = after(" in ", title) ?? after(" to ", title), town.first?.isUppercase == true { return (.stay, town, nil) }
        return nil
    }

    /// The destination in a travel title: "Flight to Lisbon (TP1351)", "BA117 LHR → JFK", "London – Paris by Eurostar".
    public static func destination(_ title: String) -> String? {
        if let (_, to) = iataPair(title) { return Airports.city[to] ?? to }
        for arrow in ["→", "->", "⟶", "✈", " – ", " — ", " - "] where title.contains(arrow) {
            if let last = title.components(separatedBy: arrow).last, let town = clean(last), town.first?.isUppercase == true {
                return Airports.city[town] ?? town
            }
        }
        if let town = after(" to ", title), town.first?.isUppercase == true { return Airports.city[town] ?? town }
        return nil
    }

    /// The text after the last `word`, cut at the first bracket, comma, dash, "on", "at" or "via".
    static func after(_ word: String, _ title: String) -> String? {
        let padded = " " + title + " "
        guard let r = padded.range(of: word, options: [.caseInsensitive, .backwards]) else { return nil }
        return clean(String(padded[r.upperBound...]))
    }

    /// A town name from a fragment, or nil: no digits, no street words, at most four words.
    static func clean(_ fragment: String) -> String? {
        var s = fragment
        for stop in ["(", "[", ",", ";", "|", ":", " - ", " – ", " — ", " / ", " on ", " at ", " via ", " by ", " for ", " from ", " with "] {
            if let r = s.range(of: stop, options: .caseInsensitive) { s = String(s[..<r.lowerBound]) }
        }
        let words = s.split(whereSeparator: { $0.isWhitespace }).map(String.init)
            .filter { !$0.contains(where: \.isNumber) }
            .filter { w in !(w.count == 2 && w == w.uppercased() && w.allSatisfy(\.isLetter)) }    // a state code ("CA")
        let town = words.joined(separator: " ").trimmingCharacters(in: CharacterSet.punctuationCharacters.union(.whitespaces))
        if town.count == 3, town == town.uppercased(), Airports.city[town] != nil { return town }
        guard town.unicodeScalars.filter({ CharacterSet.letters.contains($0) }).count >= 3, words.count <= 4,
              !notTowns.contains(town.lowercased()),
              !words.contains(where: { streetWords.contains($0.lowercased()) }) else { return nil }
        return town
    }

    /// "Rua Augusta 1, 1100-048 Lisboa, Portugal" → ("Lisboa", "PT"). The town is the part nearest the end that is not
    /// a country, a postcode or a street. With `single`, a one-part location ("Lisbon") counts as a town.
    public static func town(fromAddress address: String, single: Bool = false) -> (String, String?)? {
        var parts = address.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        var country: String?
        if let last = parts.last, let code = Countries.code(last) {
            country = code
            parts.removeLast()
        }
        guard parts.count >= 2 || (parts.count == 1 && (single || country != nil)) else { return nil }
        for part in parts.reversed() {
            if let town = clean(part) { return (town, country) }
        }
        return nil
    }

    /// "BA117", "TP 1351", "U2 8001" at the start of a title.
    static func flightNumber(_ title: String) -> Bool {
        title.range(of: #"^[A-Z][A-Z0-9]\s?\d{2,4}\b"#, options: .regularExpression) != nil
    }

    /// "LHR → LIS", "LHR-LIS", "LHR to LIS": two known airport codes.
    static func iataPair(_ title: String) -> (String, String)? {
        guard let r = title.range(of: #"\b([A-Z]{3})\s*(?:→|->|–|—|-|/|to|✈)\s*([A-Z]{3})\b"#, options: .regularExpression) else { return nil }
        let codes = title[r].split(whereSeparator: { !$0.isLetter || $0.isLowercase }).map(String.init).filter { $0.count == 3 }
        guard codes.count == 2, Airports.city[codes[0]] != nil || Airports.city[codes[1]] != nil else { return nil }
        return (codes[0], codes[1])
    }
}

/// Country names (English and the Mac's language) to ISO codes, with the usual short forms.
public enum Countries {
    static let aliases: [String: String] = ["uk": "GB", "u.k.": "GB", "england": "GB", "scotland": "GB", "wales": "GB",
                                            "northern ireland": "GB", "great britain": "GB", "usa": "US", "u.s.a.": "US",
                                            "us": "US", "u.s.": "US", "united states of america": "US", "españa": "ES",
                                            "deutschland": "DE", "schweiz": "CH", "suisse": "CH", "svizzera": "CH",
                                            "italia": "IT", "nederland": "NL", "österreich": "AT", "uae": "AE"]
    static let names: [String: String] = {
        var out: [String: String] = [:]
        let english = Locale(identifier: "en_GB")
        for region in Locale.Region.isoRegions where region.identifier.count == 2 {
            for locale in [english, Locale.current] {
                if let n = locale.localizedString(forRegionCode: region.identifier) { out[n.lowercased()] = region.identifier }
            }
        }
        return out
    }()

    public static func code(_ name: String) -> String? {
        let key = name.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased()
        return aliases[key] ?? names[key]
    }
}

/// Major airports by IATA code, for "LHR → LIS" titles.
public enum Airports {
    public static let city: [String: String] = [
        "LHR": "London", "LGW": "London", "STN": "London", "LTN": "London", "LCY": "London", "SEN": "London",
        "MAN": "Manchester", "BHX": "Birmingham", "EDI": "Edinburgh", "GLA": "Glasgow", "BRS": "Bristol", "NCL": "Newcastle",
        "BFS": "Belfast", "DUB": "Dublin", "CDG": "Paris", "ORY": "Paris", "NCE": "Nice", "LYS": "Lyon", "MRS": "Marseille",
        "GVA": "Geneva", "ZRH": "Zurich", "BSL": "Basel", "AMS": "Amsterdam", "BRU": "Brussels", "FRA": "Frankfurt",
        "MUC": "Munich", "BER": "Berlin", "HAM": "Hamburg", "DUS": "Düsseldorf", "CGN": "Cologne", "VIE": "Vienna",
        "CPH": "Copenhagen", "ARN": "Stockholm", "OSL": "Oslo", "HEL": "Helsinki", "KEF": "Reykjavik", "MAD": "Madrid",
        "BCN": "Barcelona", "BIO": "Bilbao", "SDR": "Santander", "AGP": "Málaga", "PMI": "Palma", "SVQ": "Seville",
        "VLC": "Valencia", "ALC": "Alicante", "IBZ": "Ibiza", "TFS": "Tenerife", "LPA": "Las Palmas", "LIS": "Lisbon",
        "OPO": "Porto", "FAO": "Faro", "FCO": "Rome", "CIA": "Rome", "MXP": "Milan", "LIN": "Milan", "VCE": "Venice",
        "NAP": "Naples", "FLR": "Florence", "ATH": "Athens", "IST": "Istanbul", "SAW": "Istanbul", "PRG": "Prague",
        "WAW": "Warsaw", "KRK": "Kraków", "BUD": "Budapest", "OTP": "Bucharest", "DXB": "Dubai", "AUH": "Abu Dhabi",
        "DOH": "Doha", "TLV": "Tel Aviv", "CAI": "Cairo", "RAK": "Marrakesh", "CMN": "Casablanca", "JNB": "Johannesburg",
        "CPT": "Cape Town", "NBO": "Nairobi", "JFK": "New York", "EWR": "New York", "LGA": "New York", "BOS": "Boston",
        "IAD": "Washington", "DCA": "Washington", "ORD": "Chicago", "ATL": "Atlanta", "MIA": "Miami", "DFW": "Dallas",
        "IAH": "Houston", "DEN": "Denver", "LAX": "Los Angeles", "SFO": "San Francisco", "SEA": "Seattle", "LAS": "Las Vegas",
        "YYZ": "Toronto", "YVR": "Vancouver", "YUL": "Montreal", "MEX": "Mexico City", "CUN": "Cancún", "GRU": "São Paulo",
        "GIG": "Rio de Janeiro", "EZE": "Buenos Aires", "SCL": "Santiago", "BOG": "Bogotá", "LIM": "Lima", "HND": "Tokyo",
        "NRT": "Tokyo", "KIX": "Osaka", "ICN": "Seoul", "PEK": "Beijing", "PVG": "Shanghai", "HKG": "Hong Kong",
        "TPE": "Taipei", "SIN": "Singapore", "BKK": "Bangkok", "KUL": "Kuala Lumpur", "DEL": "Delhi", "BOM": "Mumbai",
        "SYD": "Sydney", "MEL": "Melbourne", "BNE": "Brisbane", "PER": "Perth", "AKL": "Auckland",
    ]
}
