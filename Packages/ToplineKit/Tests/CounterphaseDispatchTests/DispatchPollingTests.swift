// How often a sent request's run is checked: 15 s at first, backing off to two minutes, never past the 24-hour key
// window, and a finished run's output fetched once. Fake Hermes, synthetic requests.

import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseDispatch

@Suite struct DispatchPollingTests {
    @Test func intervalsBackOffAndStopAfterADay() {
        #expect(DispatchPolling.interval(age: 0) == 15)
        #expect(DispatchPolling.interval(age: 119) == 15)
        #expect(DispatchPolling.interval(age: 120) == 60)
        #expect(DispatchPolling.interval(age: 599) == 60)
        #expect(DispatchPolling.interval(age: 600) == 120)
        #expect(DispatchPolling.interval(age: 23 * 3600) == 120)
        #expect(DispatchPolling.interval(age: DispatchLimits.replayWindow) == nil)
    }

    @Test func nextCheckFollowsTheScheduleAndEndsWithTheRun() {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        var s = DispatchSend(id: "a", agent: "hermes", origin: "https://h.example", title: "x", body: Data(), status: .sent, created: t0,
                             firstSent: t0, runID: "run_1")
        #expect(DispatchPolling.nextCheck(s) == t0.addingTimeInterval(15))
        s.checked = t0.addingTimeInterval(150)
        #expect(DispatchPolling.nextCheck(s) == t0.addingTimeInterval(210))
        s.checked = t0.addingTimeInterval(3600)
        #expect(DispatchPolling.nextCheck(s) == t0.addingTimeInterval(3720))
        s.checked = t0.addingTimeInterval(DispatchLimits.replayWindow - 60)
        #expect(DispatchPolling.nextCheck(s) == nil, "never past the 24-hour window")
        s.checked = t0.addingTimeInterval(30)
        for done in ["completed", "failed", "cancelled", "interrupted", "unknown"] {
            s.runStatus = done
            #expect(DispatchPolling.nextCheck(s) == nil, "\(done)")
        }
        s.runStatus = nil
        s.status = .queued
        #expect(DispatchPolling.nextCheck(s) == nil, "nothing to ask before the agent took it")
    }

    @Test func checkRecentAsksOnlyWhenDueAndFetchesTheAnswerOnce() async throws {
        let h = try Harness()
        let saved = try await h.engine.enqueue(agent: "hermes", prompt: "Read the synthetic paper")
        _ = await h.engine.send(saved.id)
        func gets() -> Int { h.server.received.filter { $0.method == "GET" && $0.path.contains("/v1/runs/") }.count }

        #expect(await h.engine.nextCheck() == h.clock.now.addingTimeInterval(15))
        h.clock.advance(10)
        await h.engine.checkRecent()
        #expect(gets() == 0, "not due yet")
        h.clock.advance(5)
        await h.engine.checkRecent()
        #expect(gets() == 1)
        h.clock.advance(14)
        await h.engine.checkRecent()
        #expect(gets() == 1, "15 s between checks at first")
        h.clock.advance(1)
        await h.engine.checkRecent()
        #expect(gets() == 2)

        // Past two minutes: once a minute.
        h.clock.advance(120)
        await h.engine.checkRecent()
        #expect(gets() == 3)
        h.clock.advance(30)
        await h.engine.checkRecent()
        #expect(gets() == 3)
        h.clock.advance(30)
        h.server.finish("run_1", status: "completed", output: "Synthetic answer")
        await h.engine.checkRecent()
        #expect(gets() == 4)
        #expect(try h.store.dispatchSend(saved.id)?.reply == "Synthetic answer")

        // Finished: never asked again, by the schedule or a direct check.
        #expect(await h.engine.nextCheck() == nil)
        h.clock.advance(600)
        await h.engine.checkRecent()
        _ = await h.engine.checkStatus(saved.id)
        #expect(gets() == 4)
        #expect(try h.store.dispatchSend(saved.id)?.reply == "Synthetic answer")
    }
}
