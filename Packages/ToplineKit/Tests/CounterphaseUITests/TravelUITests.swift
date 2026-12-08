// Travel times in the app: precedence and consent, saved preferences, Privacy and data, the coordinator on a fake
// estimator and the card's leave-by text. Invented places only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseConfig
import CounterphaseStore
@testable import CounterphaseUI

actor StubTravelEstimator: TravelEstimator {
    var points: [String: TravelPoint]
    private(set) var locates: [String] = []
    private(set) var routes = 0
    init(points: [String: TravelPoint]) { self.points = points }
    func locate(_ address: String, near: TravelPoint?) async throws -> TravelPoint? { locates.append(address); return points[address] }
    func travelTime(from: TravelPoint, to: TravelPoint, mode: TravelMode, arrivingBy: Date) async throws -> TimeInterval? {
        routes += 1
        return mode == .transit ? nil : 25 * 60       // no transit data here
    }
}

struct FixedLocator: TravelLocating {
    var point: TravelPoint?
    func currentLocation() async -> TravelPoint? { point }
    @MainActor func requestAccess() {}
    @MainActor var accessDenied: Bool { false }
}

@Suite struct TravelSettingsTests {
    func file(_ toml: String) -> ConfigValues { ConfigValidator.evaluate(toml).snapshot!.values }

    @Test func offByDefault() {
        let s = TravelSettings.resolve(BriefPreferences())
        #expect(!s.enabled && !s.waitingForConsent && s.modes == [.driving, .transit] && s.origin == .current)
    }

    @Test func settingsSwitchWithConsent() {
        var p = BriefPreferences()
        p.travelOn = true
        #expect(!TravelSettings.resolve(p).enabled)            // never on without the consent stamp
        p.travelConsentAt = Date(timeIntervalSince1970: 1_764_000_000)
        p.travelModes = ["walking", "cycling"]
        p.travelFromHome = true
        p.travelHome = "1 Cloudmoth Road, Testville"
        let s = TravelSettings.resolve(p)
        #expect(s.enabled && s.modes == [.walking, .cycling] && s.origin == .address("1 Cloudmoth Road, Testville"))
    }

    @Test func fileWinsButNeedsConsentOnce() {
        var p = BriefPreferences()
        let values = file("[travel]\nenabled = true\nmodes = [\"cycling\"]\nfrom = \"2 Kettle Comet Road\"\n")
        let waiting = TravelSettings.resolve(p, file: values)
        #expect(!waiting.enabled && waiting.waitingForConsent)
        p.travelConsentAt = Date()
        let on = TravelSettings.resolve(p, file: values)
        #expect(on.enabled && on.modes == [.cycling] && on.origin == .address("2 Kettle Comet Road"))
        p.travelOn = true
        #expect(!TravelSettings.resolve(p, file: file("[travel]\nenabled = false\n")).enabled)     // the file switches it off
        #expect(TravelSettings.resolve(p, file: file("[travel]\nfrom = \"current\"\n")).origin == .current)
    }

    @Test func oldSavedPreferencesStillDecode() throws {
        let old = #"{"clocks":[],"weatherOn":false,"weatherPlace":"","sidePanel":true}"#
        let p = try JSONDecoder().decode(BriefPreferences.self, from: Data(old.utf8))
        #expect(!p.travelOn && p.travelConsentAt == nil && p.travelModes == ["driving", "transit"] && !p.travelFromHome)
        var q = p
        q.travelOn = true; q.travelConsentAt = Date(timeIntervalSince1970: 1_764_000_000)
        let round = try JSONDecoder().decode(BriefPreferences.self, from: JSONEncoder().encode(q))
        #expect(round == q)
    }

    @Test func privacyLineSaysWhatLeaves() {
        let off = PrivacyReport.lines(accounts: [], classifier: ClassifierSetting(), summaries: nil, brief: BriefPreferences(), glinerInstalled: false)
        #expect(off.first { $0.title == "Travel times" }?.kind == .stays)
        var p = BriefPreferences()
        p.travelOn = true; p.travelConsentAt = Date()
        let on = PrivacyReport.lines(accounts: [], classifier: ClassifierSetting(), summaries: nil, brief: p, glinerInstalled: false)
        let line = on.first { $0.title == "Travel times" }
        #expect(line?.kind == .leaves)
        #expect(line?.detail.contains("Apple Maps") == true && line?.detail.contains("this Mac's location") == true)
    }

    @Test func leaveText() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        #expect(TravelLine.leaveText(.later, calendar: cal) == nil)
        #expect(TravelLine.leaveText(.now, calendar: cal) == "Leave now")
        #expect(TravelLine.leaveText(.at(1_764_603_600), calendar: cal) == "Leave by 15:40")
    }
}

@MainActor @Suite struct TravelCoordinatorTests {
    let now = Date(timeIntervalSince1970: 1_764_590_400)      // 12:00 UTC
    let place = "Riverside Climbing, Unit 17, Example Road"

    func id(_ b: BriefModel, _ title: String) -> String {
        b.cards.compactMap { if case .event(let e) = $0, e.title == title { e.id } else { nil } }.first ?? "missing"
    }

    func brief() -> BriefModel {
        let start = Timestamp(now.timeIntervalSince1970) + 2 * 3600
        let events = [BriefEvent(id: "e1", title: "Climbing", start: start, end: start + 3600, location: place, calendar: "Family"),
                      BriefEvent(id: "e2", title: "Stand-up", start: start + 600, end: start + 1200, location: "Microsoft Teams Meeting")]
        let now = now
        return BriefModel(inputs: BriefInputs(calendar: .events(events)), mailActions: PreviewMailActions(), now: { now })
    }

    @Test func fillsTheBriefOnlyWhileOn() async throws {
        let store = try CounterphaseStore.inMemory()
        let b = brief()
        let fake = StubTravelEstimator(points: [place: TravelPoint(latitude: 51.55, longitude: -0.05)])
        let now = now
        let c = TravelCoordinator(store: store, brief: b, estimator: fake,
                                  locator: FixedLocator(point: TravelPoint(latitude: 51.50, longitude: -0.12)), now: { now })
        c.briefRefreshed()
        #expect(c.pending == nil && b.travel.isEmpty)        // off: nothing runs

        c.apply(TravelSettings(enabled: true))
        await c.pending?.value
        #expect(b.travel[id(b, "Climbing")]?.estimates.map(\.mode) == [.driving])      // transit unavailable: omitted
        #expect(b.travel[id(b, "Stand-up")] == nil)
        #expect(b.travel.count == 1)
        let routes = await fake.routes

        c.briefRefreshed()                                   // within a minute, same events: no new pass
        await c.pending?.value
        #expect(await fake.routes == routes)

        c.apply(.off)
        #expect(b.travel.isEmpty)
    }

    @Test func homeAddressIsLookedUpOnce() async throws {
        let store = try CounterphaseStore.inMemory()
        let b = brief()
        let home = "1 Cloudmoth Road, Testville"
        let fake = StubTravelEstimator(points: [place: TravelPoint(latitude: 51.55, longitude: -0.05),
                                                home: TravelPoint(latitude: 51.50, longitude: -0.12)])
        let now = now
        let c = TravelCoordinator(store: store, brief: b, estimator: fake, locator: FixedLocator(point: nil), now: { now })
        c.apply(TravelSettings(enabled: true, modes: [.driving], origin: .address(home)))
        await c.pending?.value
        #expect(b.travel[id(b, "Climbing")] != nil)
        #expect(TravelHomeFix.load(home, from: store) == TravelPoint(latitude: 51.50, longitude: -0.12))

        let c2 = TravelCoordinator(store: store, brief: b, estimator: fake, locator: FixedLocator(point: nil), now: { now })
        c2.apply(TravelSettings(enabled: true, modes: [.walking], origin: .address(home)))
        await c2.pending?.value
        #expect(await fake.locates.filter { $0 == home }.count == 1)
    }

    @Test func noLocationNoLines() async throws {
        let store = try CounterphaseStore.inMemory()
        let b = brief()
        let fake = StubTravelEstimator(points: [place: TravelPoint(latitude: 51.55, longitude: -0.05)])
        let now = now
        let c = TravelCoordinator(store: store, brief: b, estimator: fake, locator: FixedLocator(point: nil), now: { now })
        c.apply(TravelSettings(enabled: true))
        await c.pending?.value
        #expect(b.travel.isEmpty)
        #expect(await fake.routes == 0)
    }
}
