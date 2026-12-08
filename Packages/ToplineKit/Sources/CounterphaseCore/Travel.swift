// Travel time to upcoming events with a physical address: the pure parts. Which locations are places (not a video
// call or a link), which ways to travel the user chose (at most two), when to leave, the cache key, and the planner
// that asks a `TravelEstimator` (Apple Maps in the app, a fake in tests) and keeps answers for ten minutes.
// Opt-in: nothing here runs unless travel times are switched on in Settings → Brief.

import Foundation

/// A way to travel. Raw values are the words counterphase.toml uses.
public enum TravelMode: String, Sendable, CaseIterable, Codable, Hashable {
    case driving, transit, walking, cycling

    /// Driving and public transport.
    public static let defaults: [TravelMode] = [.driving, .transit]
    /// The card has room for two.
    public static let maxChosen = 2

    public var label: String {
        switch self {
        case .driving: "Driving"
        case .transit: "Public transport"
        case .walking: "Walking"
        case .cycling: "Cycling"
        }
    }

    /// The SF Symbol on the card.
    public var symbol: String {
        switch self {
        case .driving: "car.fill"
        case .transit: "tram.fill"
        case .walking: "figure.walk"
        case .cycling: "bicycle"
        }
    }

    /// Known words, in the order given, without repeats, at most two. Unknown words are dropped.
    public static func select(_ raw: [String]) -> [TravelMode] {
        var out: [TravelMode] = []
        for word in raw {
            guard let m = TravelMode(rawValue: word.trimmingCharacters(in: .whitespaces).lowercased()), !out.contains(m) else { continue }
            out.append(m)
            if out.count == maxChosen { break }
        }
        return out
    }

    /// Settings' chips: a chosen mode is switched off (the last one stays); a new one is added, and when two are
    /// already chosen the older choice makes way.
    public static func toggled(_ mode: TravelMode, in chosen: [TravelMode]) -> [TravelMode] {
        var list = select(chosen.map(\.rawValue))
        if let i = list.firstIndex(of: mode) {
            if list.count > 1 { list.remove(at: i) }
            return list
        }
        if list.count >= maxChosen { list.removeFirst(list.count - maxChosen + 1) }
        list.append(mode)
        return list
    }
}

/// A point on the map.
public struct TravelPoint: Sendable, Hashable, Codable {
    public var latitude: Double
    public var longitude: Double
    public init(latitude: Double, longitude: Double) { self.latitude = latitude; self.longitude = longitude }

    /// Great-circle distance in metres.
    public func distance(to o: TravelPoint) -> Double {
        let r = 6_371_000.0, rad = Double.pi / 180
        let dφ = (o.latitude - latitude) * rad, dλ = (o.longitude - longitude) * rad
        let a = sin(dφ / 2) * sin(dφ / 2) + cos(latitude * rad) * cos(o.latitude * rad) * sin(dλ / 2) * sin(dλ / 2)
        return 2 * r * atan2(sqrt(a), sqrt(1 - a))
    }

    /// The cell of a ~500 m grid (0.005°) this point falls in: a cache key that survives small location jitter.
    public var cell: TravelCell {
        TravelCell(lat: Int((latitude / TravelCell.step).rounded()), lon: Int((longitude / TravelCell.step).rounded()))
    }
}

public struct TravelCell: Sendable, Hashable {
    public static let step = 0.005
    public var lat: Int
    public var lon: Int
}

/// Whether an event's location is somewhere to travel to.
public enum EventPlace {
    /// Words that mean the meeting happens online or by phone. Matched as whole words.
    static let online = ["zoom", "teams", "microsoft teams", "teams meeting", "google meet", "hangouts", "webex", "facetime",
                         "skype", "whereby", "slack huddle", "discord", "online", "virtual", "remote", "video call", "phone",
                         "phone call", "dial in", "dial-in", "conference call", "tbc", "tbd", "n/a"]

    static let meetingHosts = ["zoom.us", "meet.google.com", "teams.microsoft.com", "teams.live.com", "webex.com", "whereby.com",
                               "facetime.apple.com"]

    /// The address to route to, or nil for a video link, a meeting service, a phone number or nothing useful. A
    /// location that mixes both ("Microsoft Teams Meeting; Room 4, 1 Mooncrumpet Lane") keeps its physical part.
    /// Lines are joined with commas ("London Grapple\nUnit 17…" → "London Grapple, Unit 17…").
    public static func address(_ location: String) -> String? {
        let parts = location.split(whereSeparator: { $0 == "\n" || $0 == ";" || $0 == "|" })
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ","))) }
            .filter { !$0.isEmpty && isPlace($0) }
        let out = parts.joined(separator: ", ")
        return out.isEmpty ? nil : out
    }

    static func isPlace(_ part: String) -> Bool {
        let lower = part.lowercased()
        if lower.contains("://") || lower.hasPrefix("www.") || lower.contains(" www.") || lower.contains("@") { return false }
        // A bare link ("meet.google.com/abc-defg-hij", "zoom.us/j/1"): a word with a dot and a slash, or a meeting host.
        let tokens = lower.split(whereSeparator: { $0.isWhitespace })
        if tokens.contains(where: { $0.contains(".") && $0.contains("/") }) { return false }
        if meetingHosts.contains(where: { lower.contains($0) }) { return false }
        // A phone number or a meeting id: mostly digits and punctuation.
        let letters = lower.unicodeScalars.filter { CharacterSet.letters.contains($0) }.count
        let digits = lower.unicodeScalars.filter { CharacterSet.decimalDigits.contains($0) }.count
        if letters < 3 || digits > letters * 2 { return false }
        let words = " " + lower.components(separatedBy: CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "/-")).inverted)
            .filter { !$0.isEmpty }.joined(separator: " ") + " "
        return !online.contains { words.contains(" " + $0 + " ") }
    }

    /// Trimmed, lower-cased, inner whitespace collapsed: one key per place however it is typed.
    public static func normalised(_ address: String) -> String {
        address.lowercased().split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }
}

/// One way to get there and how long it takes.
public struct TravelEstimate: Sendable, Hashable {
    public var mode: TravelMode
    public var seconds: TimeInterval
    public init(mode: TravelMode, seconds: TimeInterval) { self.mode = mode; self.seconds = seconds }

    /// "25 min", "1 h 5 min": whole minutes, rounded up, at least one.
    public var text: String { TravelText.duration(seconds) }
}

/// What the card shows for one event: the chosen modes Apple Maps could route (in the chosen order).
public struct EventTravel: Sendable, Hashable {
    public var estimates: [TravelEstimate]
    public init(estimates: [TravelEstimate]) { self.estimates = estimates }

    public var fastest: TravelEstimate? { estimates.min { $0.seconds < $1.seconds } }

    /// When to leave for an event at `start` by the fastest mode, or nil when nothing could be routed.
    public func leaveBy(start: Timestamp) -> Timestamp? { fastest.map { LeaveBy.time(start: start, travel: $0.seconds) } }
}

public enum LeaveBy {
    /// "Leave by" shows once the leave time is this close.
    public static let soon: Timestamp = 90 * 60

    public enum Advice: Sendable, Hashable {
        /// Not soon enough to say.
        case later
        case at(Timestamp)
        /// The leave time has passed and the event has not started.
        case now
    }

    /// The start minus the travel time, rounded down to five minutes.
    public static func time(start: Timestamp, travel: TimeInterval) -> Timestamp {
        let raw = start - Timestamp(travel.rounded(.up))
        return Timestamp((Double(raw) / 300).rounded(.down)) * 300
    }

    public static func advice(start: Timestamp, travel: TimeInterval, now: Timestamp) -> Advice {
        guard start > now else { return .later }
        let leave = time(start: start, travel: travel)
        if leave <= now { return .now }
        return leave - now <= soon ? .at(leave) : .later
    }
}

public enum TravelText {
    public static func duration(_ seconds: TimeInterval) -> String {
        let m = max(1, Int((seconds / 60).rounded(.up)))
        if m < 60 { return "\(m) min" }
        return m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min"
    }
}

/// The cache key for one route: the event, its location as typed, the mode and the starting cell (~500 m).
public struct TravelCacheKey: Sendable, Hashable {
    public var eventID: String
    public var location: String
    public var mode: TravelMode
    public var origin: TravelCell

    public init(eventID: String, location: String, mode: TravelMode, origin: TravelPoint) {
        self.eventID = eventID; self.location = EventPlace.normalised(location); self.mode = mode; self.origin = origin.cell
    }
}

/// Apple Maps in the app; a fake in tests.
public protocol TravelEstimator: Sendable {
    /// The point for an address, searched near `near` when given. Nil when nothing matches.
    func locate(_ address: String, near: TravelPoint?) async throws -> TravelPoint?
    /// Seconds from `from` to `to`, or nil when this mode cannot be routed here (no transit data, for example).
    func travelTime(from: TravelPoint, to: TravelPoint, mode: TravelMode, arrivingBy: Date) async throws -> TimeInterval?
}

/// One event the planner may route to.
public struct TravelRequest: Sendable, Hashable {
    public var eventID: String
    public var location: String
    public var start: Timestamp
    public init(eventID: String, location: String, start: Timestamp) { self.eventID = eventID; self.location = location; self.start = start }
}

/// Asks the estimator for events in the next twelve hours with an address; keeps routes ten minutes and places a day.
/// A failure or an unroutable mode is remembered as "none" for the same ten minutes, so it is not asked again at once.
public actor TravelPlanner {
    public static let window: Timestamp = 12 * 3600
    public static let ttl: Timestamp = 10 * 60
    public static let placeTTL: Timestamp = 24 * 3600
    /// Closer than this, you are already there.
    public static let nearby: Double = 150

    private let estimator: any TravelEstimator
    private var routes: [TravelCacheKey: (at: Timestamp, seconds: TimeInterval?)] = [:]
    private var places: [String: (at: Timestamp, point: TravelPoint?)] = [:]
    /// Calls made to the estimator, for tests.
    public private(set) var routeRequests = 0
    public private(set) var placeRequests = 0

    public init(estimator: any TravelEstimator) { self.estimator = estimator }

    /// The events worth routing: not started, starting within the window, with a physical address.
    public static func eligible(_ events: [TravelRequest], now: Timestamp) -> [(TravelRequest, String)] {
        events.compactMap { e in
            guard e.start > now, e.start - now <= window, let address = EventPlace.address(e.location) else { return nil }
            return (e, address)
        }
    }

    public func plan(_ events: [TravelRequest], modes: [TravelMode], origin: TravelPoint, now: Timestamp) async -> [String: EventTravel] {
        prune(now)
        var out: [String: EventTravel] = [:]
        let modes = TravelMode.select(modes.map(\.rawValue))
        guard !modes.isEmpty else { return out }
        for (event, address) in Self.eligible(events, now: now) {
            guard let destination = await place(address, near: origin, now: now),
                  origin.distance(to: destination) >= Self.nearby else { continue }
            var estimates: [TravelEstimate] = []
            for mode in modes {
                let key = TravelCacheKey(eventID: event.eventID, location: event.location, mode: mode, origin: origin)
                let seconds: TimeInterval?
                if let hit = routes[key], now - hit.at < Self.ttl, now >= hit.at {
                    seconds = hit.seconds
                } else {
                    routeRequests += 1
                    let arriving = Date(timeIntervalSince1970: TimeInterval(event.start))
                    let answer = try? await estimator.travelTime(from: origin, to: destination, mode: mode, arrivingBy: arriving)
                    seconds = answer.flatMap { $0 }.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
                    routes[key] = (now, seconds)
                }
                if let seconds { estimates.append(TravelEstimate(mode: mode, seconds: seconds)) }
            }
            if !estimates.isEmpty { out[event.eventID] = EventTravel(estimates: estimates) }
        }
        return out
    }

    private func place(_ address: String, near: TravelPoint, now: Timestamp) async -> TravelPoint? {
        let key = EventPlace.normalised(address)
        if let hit = places[key], now - hit.at < (hit.point == nil ? Self.ttl : Self.placeTTL), now >= hit.at { return hit.point }
        placeRequests += 1
        let point = (try? await estimator.locate(address, near: near)) ?? nil
        places[key] = (now, point)
        return point
    }

    private func prune(_ now: Timestamp) {
        routes = routes.filter { now - $0.value.at < 3600 }
        places = places.filter { now - $0.value.at < Self.placeTTL }
    }

    /// Forgets everything (travel switched off, data wiped).
    public func clear() { routes = [:]; places = [:] }
}
