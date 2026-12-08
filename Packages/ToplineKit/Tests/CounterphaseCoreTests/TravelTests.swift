// Travel times: which locations are places, mode choice, leave-by, cache keys and the planner on a fake estimator.
// Invented places only.

import Testing
import Foundation
@testable import CounterphaseCore

/// Answers from a table; counts calls.
actor FakeTravelEstimator: TravelEstimator {
    var points: [String: TravelPoint]
    var times: [TravelMode: TimeInterval]
    var failing: Set<TravelMode> = []
    private(set) var locateCalls: [String] = []
    private(set) var routeCalls: [TravelMode] = []

    init(points: [String: TravelPoint], times: [TravelMode: TimeInterval], failing: Set<TravelMode> = []) {
        self.points = points; self.times = times; self.failing = failing
    }

    func locate(_ address: String, near: TravelPoint?) async throws -> TravelPoint? {
        locateCalls.append(address)
        return points[address]
    }

    func travelTime(from: TravelPoint, to: TravelPoint, mode: TravelMode, arrivingBy: Date) async throws -> TimeInterval? {
        routeCalls.append(mode)
        if failing.contains(mode) { throw URLError(.notConnectedToInternet) }
        return times[mode]
    }
}

@Suite struct TravelPlaceTests {
    @Test func videoLinksAndServicesAreNotPlaces() {
        for s in ["Microsoft Teams Meeting", "https://zoom.us/j/123456", "Zoom", "Google Meet", "meet.google.com/abc-defg-hij",
                  "FaceTime", "Online", "Phone call", "+1 202-555-0104", "Webex Personal Room", "", "   ", "TBC", "www.example.org",
                  "someone@example.org"] {
            #expect(EventPlace.address(s) == nil, "\(s)")
        }
    }

    @Test func addressesArePlaces() {
        #expect(EventPlace.address("Riverside Climbing, Unit 17, 12 Copper Starlight Road, Testville TE1 2ST")
                == "Riverside Climbing, Unit 17, 12 Copper Starlight Road, Testville TE1 2ST")
        #expect(EventPlace.address("Callow Road Surgery") == "Callow Road Surgery")       // "call" inside a word is fine
        #expect(EventPlace.address("Meeting room 3, 1 Mooncrumpet Lane") == "Meeting room 3, 1 Mooncrumpet Lane")
    }

    @Test func linesJoinAndMixedLocationsKeepThePlace() {
        #expect(EventPlace.address("Riverside Climbing\nUnit 17, Example Road\n") == "Riverside Climbing, Unit 17, Example Road")
        #expect(EventPlace.address("Microsoft Teams Meeting; Room 2, 1 Mooncrumpet Lane") == "Room 2, 1 Mooncrumpet Lane")
        #expect(EventPlace.address("1 Mooncrumpet Lane | https://zoom.us/j/1") == "1 Mooncrumpet Lane")
    }

    @Test func normalisedIgnoresCaseAndSpacing() {
        #expect(EventPlace.normalised("  1   Mooncrumpet Lane\nTestville ") == "1 mooncrumpet lane testville")
    }
}

@Suite struct TravelModeTests {
    @Test func selectKeepsOrderDropsRepeatsAndUnknownAndCapsAtTwo() {
        #expect(TravelMode.select(["walking", "driving", "transit"]) == [.walking, .driving])
        #expect(TravelMode.select(["Driving", "driving", "boat", "cycling"]) == [.driving, .cycling])
        #expect(TravelMode.select([]) == [])
        #expect(TravelMode.defaults == [.driving, .transit])
    }

    @Test func toggling() {
        #expect(TravelMode.toggled(.walking, in: [.driving]) == [.driving, .walking])
        #expect(TravelMode.toggled(.walking, in: [.driving, .transit]) == [.transit, .walking])   // the older makes way
        #expect(TravelMode.toggled(.transit, in: [.driving, .transit]) == [.driving])
        #expect(TravelMode.toggled(.driving, in: [.driving]) == [.driving])                   // the last one stays
    }

    @Test func symbolsAreSFSymbols() {
        #expect(TravelMode.allCases.map(\.symbol) == ["car.fill", "tram.fill", "figure.walk", "bicycle"])
    }
}

@Suite struct LeaveByTests {
    let start: Timestamp = 1_764_604_800        // 16:00 UTC

    @Test func startMinusTravelRoundedDownToFiveMinutes() {
        #expect(LeaveBy.time(start: start, travel: 40 * 60) == start - 40 * 60)
        #expect(LeaveBy.time(start: start, travel: 37 * 60) == start - 40 * 60)
        #expect(LeaveBy.time(start: start, travel: 36.5 * 60) == start - 40 * 60)
    }

    @Test func adviceOnlyWhenSoon() {
        let travel: TimeInterval = 25 * 60     // leave 15:35
        let leave = LeaveBy.time(start: start, travel: travel)
        #expect(LeaveBy.advice(start: start, travel: travel, now: leave - 3 * 3600) == .later)
        #expect(LeaveBy.advice(start: start, travel: travel, now: leave - 60 * 60) == .at(leave))
        #expect(LeaveBy.advice(start: start, travel: travel, now: leave) == .now)
        #expect(LeaveBy.advice(start: start, travel: travel, now: start + 60) == .later)   // already started
    }

    @Test func fastestModeDecides() {
        let t = EventTravel(estimates: [TravelEstimate(mode: .driving, seconds: 25 * 60), TravelEstimate(mode: .transit, seconds: 40 * 60)])
        #expect(t.fastest?.mode == .driving)
        #expect(t.leaveBy(start: start) == start - 25 * 60)     // 15:35
    }

    @Test func durationText() {
        #expect(TravelText.duration(25 * 60) == "25 min")
        #expect(TravelText.duration(24 * 60 + 1) == "25 min")
        #expect(TravelText.duration(10) == "1 min")
        #expect(TravelText.duration(65 * 60) == "1 h 5 min")
        #expect(TravelText.duration(120 * 60) == "2 h")
    }
}

@Suite struct TravelCacheKeyTests {
    let here = TravelPoint(latitude: 51.5007, longitude: -0.1246)

    @Test func nearbyOriginsShareAKey() {
        let a = TravelCacheKey(eventID: "e1", location: "1 Mooncrumpet Lane", mode: .driving, origin: here)
        let b = TravelCacheKey(eventID: "e1", location: " 1 mooncrumpet  lane", mode: .driving,
                               origin: TravelPoint(latitude: 51.5009, longitude: -0.1244))   // ~30 m away
        #expect(a == b)
    }

    @Test func modeEventPlaceAndFarOriginsDiffer() {
        let a = TravelCacheKey(eventID: "e1", location: "1 Mooncrumpet Lane", mode: .driving, origin: here)
        #expect(a != TravelCacheKey(eventID: "e1", location: "1 Mooncrumpet Lane", mode: .transit, origin: here))
        #expect(a != TravelCacheKey(eventID: "e2", location: "1 Mooncrumpet Lane", mode: .driving, origin: here))
        #expect(a != TravelCacheKey(eventID: "e1", location: "2 Cardboard Castle Court", mode: .driving, origin: here))
        #expect(a != TravelCacheKey(eventID: "e1", location: "1 Mooncrumpet Lane", mode: .driving,
                                    origin: TravelPoint(latitude: 51.52, longitude: -0.1246)))       // ~2 km away
    }
}

@Suite struct TravelPlannerTests {
    let now: Timestamp = 1_764_590_400       // 12:00 UTC
    let home = TravelPoint(latitude: 51.50, longitude: -0.12)
    let gym = TravelPoint(latitude: 51.55, longitude: -0.05)
    let address = "Riverside Climbing, Unit 17, Example Road"

    func estimator(failing: Set<TravelMode> = []) -> FakeTravelEstimator {
        FakeTravelEstimator(points: [address: gym], times: [.driving: 25 * 60, .transit: 40 * 60, .walking: 90 * 60], failing: failing)
    }

    @Test func routesEligibleEventsAndCachesForTenMinutes() async {
        let fake = estimator()
        let planner = TravelPlanner(estimator: fake)
        let events = [TravelRequest(eventID: "e1", location: address, start: now + 3 * 3600)]
        let first = await planner.plan(events, modes: [.driving, .transit], origin: home, now: now)
        #expect(first["e1"]?.estimates.map(\.mode) == [.driving, .transit])
        #expect(first["e1"]?.estimates.map(\.text) == ["25 min", "40 min"])
        let again = await planner.plan(events, modes: [.driving, .transit], origin: home, now: now + 300)
        #expect(again == first)
        #expect(await fake.routeCalls.count == 2)
        #expect(await fake.locateCalls == [address])
        _ = await planner.plan(events, modes: [.driving, .transit], origin: home, now: now + 601)
        #expect(await fake.routeCalls.count == 4)
        #expect(await fake.locateCalls.count == 1)      // places are kept for a day
    }

    @Test func skipsVideoCallsStartedAndDistantEvents() async {
        let fake = estimator()
        let planner = TravelPlanner(estimator: fake)
        let events = [
            TravelRequest(eventID: "video", location: "Microsoft Teams Meeting", start: now + 3600),
            TravelRequest(eventID: "started", location: address, start: now - 60),
            TravelRequest(eventID: "tomorrow", location: address, start: now + 13 * 3600),
        ]
        let plan = await planner.plan(events, modes: [.driving], origin: home, now: now)
        #expect(plan.isEmpty)
        #expect(await fake.routeCalls.isEmpty)
        #expect(await fake.locateCalls.isEmpty)
    }

    @Test func unavailableModeIsOmittedQuietly() async {
        let fake = FakeTravelEstimator(points: [address: gym], times: [.driving: 25 * 60])        // no transit answer
        let planner = TravelPlanner(estimator: fake)
        let plan = await planner.plan([TravelRequest(eventID: "e1", location: address, start: now + 3600)],
                                      modes: [.driving, .transit], origin: home, now: now)
        #expect(plan["e1"]?.estimates.map(\.mode) == [.driving])
        let failing = TravelPlanner(estimator: estimator(failing: [.driving, .transit]))
        let none = await failing.plan([TravelRequest(eventID: "e1", location: address, start: now + 3600)],
                                      modes: [.driving, .transit], origin: home, now: now)
        #expect(none.isEmpty)
    }

    @Test func alreadyThereOrUnknownPlaceShowsNothing() async {
        let fake = FakeTravelEstimator(points: [address: home], times: [.driving: 60])
        let planner = TravelPlanner(estimator: fake)
        let plan = await planner.plan([TravelRequest(eventID: "e1", location: address, start: now + 3600),
                                       TravelRequest(eventID: "e2", location: "Nowhere In Particular", start: now + 3600)],
                                      modes: [.driving], origin: home, now: now)
        #expect(plan.isEmpty)
        #expect(await fake.routeCalls.isEmpty)
    }
}
