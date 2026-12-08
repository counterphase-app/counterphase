// Mail shown while a sync is still running (5 December 2026).
//
// A large first pull used to show nothing until every folder of every account had been read: the cycle awaited the
// whole sync before its first rebuild, and the inbox's full bodies come four at a time. The sync now says when a batch
// of feed mail (headers and snippets) is in the store (`MailSyncProgress`), and the runtime sorts what is there by the
// rules and rebuilds Mail and the Brief: once straight after the first batch, then at most every `gap`. The classifier,
// the summaries and everything else still run once, when the sync ends, as before.
//
// Cost: a pass is the pipeline (off the main actor) and one rebuild. A pass that takes long widens the wait before the
// next to four times its own length, so early display takes at most about a fifth of the sync's time on any mailbox.
// Ordinary new mail (a few messages on a folder already pulled) is left to live mail's rule: it waits for its first
// decision (MailArrivals), so nothing here makes a row land in one lane and jump to another.

import Foundation
import CounterphaseMail

@MainActor
final class MailLanding {
    /// The shortest wait between two passes.
    var gap: Duration = .seconds(3)
    /// Passes run so far (tests count them).
    private(set) var passes = 0
    private var open = false
    private var wanted = false
    private var pass: Task<Void, Never>?
    private var notBefore: ContinuousClock.Instant?

    /// A first pull, or a catch-up larger than live mail's arrivals: worth showing before the sync ends.
    nonisolated static func shows(_ p: MailSyncProgress) -> Bool { p.firstPull || p.total > MailArrivals.bulk }

    /// A sync starts.
    func begin() {
        open = true
        notBefore = nil
    }

    /// A batch landed. The first starts a pass at once; later ones merge into the next pass, `gap` after the last.
    func landed(_ p: MailSyncProgress, show: @escaping @MainActor () async -> Void) {
        guard open, Self.shows(p) else { return }
        wanted = true
        guard pass == nil else { return }
        pass = Task { [weak self] in await self?.run(show) }
    }

    private func run(_ show: @MainActor () async -> Void) async {
        let clock = ContinuousClock()
        while wanted {
            if let at = notBefore { try? await clock.sleep(until: at) }
            guard !Task.isCancelled else { break }
            wanted = false
            let began = clock.now
            await show()
            passes += 1
            notBefore = clock.now + max(gap, (clock.now - began) * 4)
        }
        pass = nil
    }

    /// The sync ended: no further pass starts and a running one is awaited. The cycle's own full pass follows.
    func finish() async {
        open = false
        wanted = false
        pass?.cancel()
        await pass?.value
    }
}

extension CounterphaseRuntime {
    /// What the sync calls (off the main actor) as feed mail lands.
    func mailLanded() -> MailLanded {
        landing.begin()
        return { [weak self] progress in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.landing.landed(progress) { [weak self] in await self?.showLanded() }
            }
        }
    }

    /// The store's mail so far, sorted by the rules and shown. Tags and summaries follow when the sync ends.
    func showLanded() async {
        let data = data, now = nowStamp
        _ = try? await Task.detached { if try data.needsPipeline() { try data.runPipeline(now: now) } }.value
        await reload()
    }
}
