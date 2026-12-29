// Opening Settings, a long Feeds article and a full Extras panel (3 December 2026, final review §1 and Astra's review):
// main-thread milliseconds, the old path against the new one in the same binary where both still exist. Synthetic
// content, an in-memory store and in-memory secrets (the real Keychain is not exercised). Measurement only: runs when
// COUNTERPHASE_PERF is set. `COUNTERPHASE_PERF=1 swift test -c release -Xswiftc -enable-testing --filter PaneOpenPerformanceTests`.

import Testing
import SwiftUI
import AppKit
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_PERF"] != nil))
struct PaneOpenPerformanceTests {
    let clock = ContinuousClock()

    func time(_ n: Int = 15, _ body: () -> Void) -> [Double] {
        (0..<n).map { _ in let t = clock.now; body(); return PanePerformanceTests.ms(clock.now - t) }
    }

    /// The model Settings opens on, read the old way (initialiser, then a second full reload) and the new way (once,
    /// staged: the Keychain, histories and Out there after the first frame).
    @Test func settingsModelOnOpen() async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        for n in 0..<300 {
            try h.store.recordSyncRun(SyncRun(ts: 1_780_000_000 - n * 600, account: "icloud", folder: "INBOX", newMessages: n % 4))
        }
        let services = h.services
        let before = time { let m = SettingsModel(services: services); m.reload() }
        let after = time { _ = SettingsModel(services: services, staged: true) }
        PanePerformanceTests.report("[settings] model on open, before (read twice, all on main)", before)
        PanePerformanceTests.report("[settings] model on open, after (read once, staged)", after)
        try await Task.sleep(for: .milliseconds(200))
    }

    /// A long synthetic article: the main actor's share of the first selection, before (read and parsed in the
    /// reader's body) and after (handed off; the main actor only stores the result).
    @Test func feedArticleFirstSelection() async throws {
        let paragraph = "<p>Some <em>emphasis</em>, a <a href=\"https://example.org/x\">link</a> and plain words to fill a line of text.</p>"
        let html = String(repeating: paragraph, count: 3_000)          // about 390 KB, under the extractor's limit
        var items: [SocialItem] = []
        for n in 0..<20 {
            items.append(SocialItem(id: Int64(n + 1), feedID: 1, creator: "Notes", title: "Article \(n)", link: URL(string: "https://example.org/\(n)"),
                                    published: Date(timeIntervalSince1970: 1_780_000_000 - Double(n) * 60), text: "Some words.", kind: .blog))
        }
        let model = SocialModel(items: items, feeds: 1, now: { Date(timeIntervalSince1970: 1_780_000_000) })
        model.articleHTML = { _ in html }
        var before: [Double] = []
        for item in items.prefix(10) { let t = clock.now; _ = model.article(for: item); before.append(PanePerformanceTests.ms(clock.now - t)) }
        model.articleHTMLReader = { _ in html }
        var after: [Double] = []
        for item in items.suffix(10) {
            // The main actor's part: start the load, then store the parsed document when it lands.
            var onMain: Duration = .zero
            let t = clock.now
            let task = Task { await model.loadArticle(for: item) }
            onMain += clock.now - t
            _ = await task.value
            let t2 = clock.now
            _ = model.cachedArticle(for: item)
            onMain += clock.now - t2
            after.append(PanePerformanceTests.ms(onMain))
        }
        PanePerformanceTests.report("[feeds] long article, main actor, before (parsed in the body)", before)
        PanePerformanceTests.report("[feeds] long article, main actor, after (parsed off the main actor)", after)
    }
}
