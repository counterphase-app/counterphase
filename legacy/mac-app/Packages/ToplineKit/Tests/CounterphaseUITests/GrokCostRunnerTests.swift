// Grok costs end to end (7 December 2026), on an in-memory store with a fake xAI: quiet accounts are asked about less
// often and each account from its own last check, a refresh waits while the reader is away (daily anyway, never for
// Refresh now), nobody due sends nothing, and Settings estimates the month from the recent refreshes' cost.
// Synthetic handles; no live calls.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
import CounterphaseModels
@testable import CounterphaseUI

@Suite(.serialized) struct GrokCostRunnerTests {
    typealias G = GrokResearchRunnerTests
    typealias F = GrokFavouritesTests
    static let t0 = G.t0 // 2026-12-02 08:00 UTC
    static let h: TimeInterval = 3600

    static func user(_ r: G.Rig, _ n: Int) -> String {
        ((r.http.sent[n].body["input"] as? [[String: Any]])?.first?["content"] as? String) ?? ""
    }

    /// `r` with xAI's cost figure added to its usage.
    static func priced(_ r: ConnectionHTTPResponse, dollars: Double) -> ConnectionHTTPResponse {
        var o = (try? JSONSerialization.jsonObject(with: r.data) as? [String: Any]) ?? [:]
        var usage = o["usage"] as? [String: Any] ?? [:]
        usage["cost_in_usd_ticks"] = Int64((dollars * 1e10).rounded())
        o["usage"] = usage
        return ConnectionHTTPResponse(status: 200, data: try! JSONSerialization.data(withJSONObject: o))
    }

    @Test func aQuietAccountIsAskedAboutLessOftenAndEachFromItsLastCheck() async throws {
        let r = try F.rig(people: 2, responses: [F.people([("person_0", ["11"])])])
        for hours in [0.0, 6, 12, 18] {
            #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(hours * Self.h), manual: false).ran, "at +\(hours) h")
        }
        #expect(F.handlesSent(r) == [["person_0", "person_1"], ["person_0", "person_1"], ["person_0"], ["person_0", "person_1"]],
                "person_1 was quiet twice, so it waits twice the interval")
        #expect(Self.user(r, 2).contains("@person_0 since 2026-12-02 13:00\n"), "from the 14:00 check, an hour of overlap")
        #expect(Self.user(r, 3).contains("@person_0 since 2026-12-02 19:00\n@person_1 since 2026-12-02 13:00\n"))
        let checks = try #require(GrokStateBox.state(r.store).favourites?.people)
        #expect(checks["person_0"]?.quietRuns == 0 && checks["person_1"]?.quietRuns == 3)
        #expect(r.http.sent.allSatisfy { $0.body["prompt_cache_key"] as? String == "counterphase-grok-people-v1" })
    }

    @Test func nobodyDueSendsNothingButRefreshNowAsksEveryone() async throws {
        // A topic-shaped answer has no people: everyone is quiet each time.
        let r = try F.rig(people: 2, responses: [G.answer()])
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: false).ran)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(6 * Self.h), manual: false).ran)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(12 * Self.h), manual: false) == .nobodyDue)
        #expect(r.http.count == 2)
        #expect(GrokStateBox.state(r.store).favourites?.status == GrokFavouritesOutcome.nobodyDue.message)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(13 * Self.h), manual: true).ran)
        #expect(F.handlesSent(r).last == ["person_0", "person_1"])
    }

    @Test func automaticRefreshesWaitWhileTheReaderIsAway() async throws {
        let r = try F.rig(people: 1, responses: [F.people([("person_0", ["11"])])])
        func active(_ at: Date) throws { try r.store.setMeta(FeedRetention.lastActiveKey, at.timeIntervalSince1970) }
        try active(Self.t0.addingTimeInterval(-60))
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: false).ran, "the first refresh runs")
        let six = Self.t0.addingTimeInterval(6 * Self.h)
        #expect(await r.runner.refreshFavourites(now: six, manual: false) == .waitingForReader)
        #expect(r.http.count == 1)
        // Back at the Mac: the next cycle runs it (the wait did not count as a run).
        try active(six.addingTimeInterval(60))
        #expect(await r.runner.refreshFavourites(now: six.addingTimeInterval(120), manual: false).ran)
        // Away again: waits, but not past a day; Refresh now never waits.
        #expect(await r.runner.refreshFavourites(now: six.addingTimeInterval(7 * Self.h), manual: false) == .waitingForReader)
        #expect(await r.runner.refreshFavourites(now: six.addingTimeInterval(8 * Self.h), manual: true).ran)
        #expect(await r.runner.refreshFavourites(now: six.addingTimeInterval(8 * Self.h + 32 * Self.h), manual: false).ran, "daily anyway")
        #expect(r.http.count == 4)
    }

    @MainActor @Test func settingsEstimatesTheMonthFromRecentRefreshes() async throws {
        let r = try F.rig(people: 2, responses: [Self.priced(F.people([("person_0", ["11"]), ("person_1", ["12"])]), dollars: 0.12)])
        let panel = GrokResearchPanel(store: r.store, secrets: r.secrets, http: r.http, now: { Self.t0 }, file: { nil }, changed: {})
        #expect(panel.favouritesScheduleLine == "Every 6 hours", "no cost yet")
        #expect(await r.runner.refreshFavourites(now: Self.t0, manual: false).ran)
        #expect(await r.runner.refreshFavourites(now: Self.t0.addingTimeInterval(6 * Self.h), manual: false).ran)
        panel.reload()
        #expect(GrokStateBox.state(r.store).favourites?.costs?.count == 2)
        #expect(panel.favouritesScheduleLine == "Every 6 hours · about $14 a month at your recent runs")
        panel.setFavourites(intervalHours: 12)
        #expect(panel.favouritesScheduleLine == "Every 12 hours · about $7 a month at your recent runs")
        // Usage is still recorded per run, so Settings → Usage shows the saving.
        #expect(GrokStateBox.state(r.store).tally.total.costUSD.map { abs($0 - 0.24) < 0.0001 } == true)
    }
}
