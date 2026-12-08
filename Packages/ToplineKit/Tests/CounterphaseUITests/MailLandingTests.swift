// MailLanding (RuntimeLanding.swift): when mail that lands during a sync is shown, and how often.

import Foundation
import Testing
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct MailLandingTests {
    static func progress(firstPull: Bool = true, recorded: Int = 60, total: Int = 600) -> MailSyncProgress {
        MailSyncProgress(account: "icloud", folder: "INBOX", firstPull: firstPull, recorded: recorded, total: total)
    }

    /// Lets the passes that are due run.
    static func settle(_ landing: MailLanding, until passes: Int) async throws {
        for _ in 0..<1000 where landing.passes < passes { try await Task.sleep(for: .milliseconds(2)) }
    }

    @MainActor final class Counter {
        var shown = 0
        var starts: [ContinuousClock.Instant] = []
    }

    @Test func onlyAFirstPullOrALargeCatchUpIsShownEarly() {
        #expect(MailLanding.shows(Self.progress(firstPull: true, recorded: 1, total: 1)))
        #expect(MailLanding.shows(Self.progress(firstPull: false, recorded: 60, total: MailArrivals.bulk + 1)))
        #expect(!MailLanding.shows(Self.progress(firstPull: false, recorded: 3, total: 3)), "ordinary new mail waits for its decision")
        #expect(!MailLanding.shows(Self.progress(firstPull: false, recorded: 50, total: MailArrivals.bulk)))
    }

    @Test func theFirstBatchShowsAtOnceAndLaterOnesMergeIntoOnePassAfterTheGap() async throws {
        let landing = MailLanding()
        landing.gap = .milliseconds(150)
        let c = Counter()
        landing.begin()
        landing.landed(Self.progress(recorded: 60)) { c.shown += 1 }
        try await Self.settle(landing, until: 1)
        #expect(c.shown == 1, "the first batch does not wait")

        // Ten more batches inside the gap: one pass, not ten.
        for n in 2...11 { landing.landed(Self.progress(recorded: n * 60)) { c.shown += 1 } }
        try await Task.sleep(for: .milliseconds(30))
        #expect(c.shown == 1, "inside the gap nothing is rebuilt")
        try await Self.settle(landing, until: 2)
        #expect(c.shown == 2)
        try await Task.sleep(for: .milliseconds(200))
        #expect(c.shown == 2, "nothing new landed, nothing more is rebuilt")
        await landing.finish()
    }

    @Test func nothingStartsOnceTheSyncHasEnded() async throws {
        let landing = MailLanding()
        landing.gap = .milliseconds(100)
        let c = Counter()
        landing.begin()
        landing.landed(Self.progress()) { c.shown += 1 }
        try await Self.settle(landing, until: 1)
        landing.landed(Self.progress(recorded: 120)) { c.shown += 1 }      // due after the gap
        await landing.finish()                                             // the sync ends first
        landing.landed(Self.progress(recorded: 180)) { c.shown += 1 }      // a late call from the sync
        try await Task.sleep(for: .milliseconds(180))
        #expect(c.shown == 1 && landing.passes == 1, "the cycle's own full pass covers the rest")

        // The next sync starts fresh: its first batch shows at once.
        landing.begin()
        landing.landed(Self.progress()) { c.shown += 1 }
        try await Self.settle(landing, until: 2)
        #expect(c.shown == 2)
        await landing.finish()
    }

    @Test func aSlowPassWidensTheWaitBeforeTheNext() async throws {
        let landing = MailLanding()
        landing.gap = .milliseconds(10)
        let c = Counter()
        let show: @MainActor () async -> Void = {
            c.starts.append(ContinuousClock.now)
            try? await Task.sleep(for: .milliseconds(60))
        }
        landing.begin()
        landing.landed(Self.progress(), show: show)
        try await Task.sleep(for: .milliseconds(20))
        landing.landed(Self.progress(recorded: 120), show: show)
        try await Self.settle(landing, until: 2)
        await landing.finish()
        #expect(c.starts.count == 2)
        // The first pass took about 60 ms, so the second waits about four times that after it, not the 10 ms gap.
        if c.starts.count == 2 { #expect(c.starts[1] - c.starts[0] >= .milliseconds(60 + 200)) }
    }
}
