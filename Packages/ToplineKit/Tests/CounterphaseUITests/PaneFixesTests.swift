// The pane performance fixes (3 December 2026, docs/reviews/2026-12-03-performance-fixes.md): the choosers that
// replaced `ViewThatFits` at their threshold widths, the width maths against the drawn rows, Mail's hysteresis,
// Settings' staged reload and the sorting model's background check, and the Extras panel's memoised summaries.
// Synthetic values only; nothing opens a window.

import Testing
import SwiftUI
import AppKit
import CryptoKit
import CounterphaseCore
@testable import CounterphaseModels
@testable import CounterphaseUI

@MainActor @Suite struct FirstFitChooserTests {
    @Test func firstFitTakesTheFirstThatFitsAtItsExactWidth() {
        let w: [CGFloat] = [300, 250, 200]
        #expect(FirstFit.index(w, available: 300) == 0, "exactly the width fits")
        #expect(FirstFit.index(w, available: 299.5) == 1)
        #expect(FirstFit.index(w, available: 250) == 1)
        #expect(FirstFit.index(w, available: 249.9) == 2)
        #expect(FirstFit.index(w, available: 200) == 2)
        #expect(FirstFit.index(w, available: 10) == 2, "nothing fits: the last, as ViewThatFits")
        #expect(FirstFit.index(w, available: nil) == 0, "the ideal size")
        #expect(FirstFit.index(w, available: .infinity) == 0)
        #expect(FirstFit.index([], available: 100) == 0)
    }

    @Test func actionBarFitAtThresholds() {
        let stages = ActionBarFit.stages(items: 3, counterphase: 2, hasKeys: true)
        let widths: [CGFloat] = stages.indices.map { CGFloat(400 - $0 * 40) }
        let width: (ActionBarFit.Stage) -> CGFloat = { s in widths[stages.firstIndex(of: s)!] }
        for (i, w) in widths.enumerated() {
            #expect(ActionBarFit.choose(stages, available: w, width: width) == stages[i], "at \(w)")
            #expect(ActionBarFit.choose(stages, available: w - 0.5, width: width) == stages[min(i + 1, stages.count - 1)], "just under \(w)")
            #expect(FirstFit.index(widths, available: w) == i, "FirstFit agrees with ActionBarFit")
        }
    }

    @Test func pillFitAtThresholds() {
        // Two pills, 80 and 90 with keys, 60 and 70 without; `…` is 30; 6 between.
        let choose = { (a: CGFloat) in
            PillFit.choose(withKeys: [80, 90], withoutKeys: [60, 70], overflowWidth: 30, spacing: 6, available: a)
        }
        #expect(choose(176) == PillFit.Variant(visible: 2, keys: true, overflow: false))
        #expect(choose(175.5) == PillFit.Variant(visible: 2, keys: false, overflow: false))
        #expect(choose(136) == PillFit.Variant(visible: 2, keys: false, overflow: false))
        #expect(choose(135.5) == PillFit.Variant(visible: 1, keys: false, overflow: true))
        #expect(choose(96) == PillFit.Variant(visible: 1, keys: false, overflow: true))
        #expect(choose(95.5) == PillFit.Variant(visible: 0, keys: false, overflow: true))
        #expect(choose(5) == PillFit.Variant(visible: 0, keys: false, overflow: true), "the last")
    }
}

/// The row in a window (never shown): the drawn width tells it which candidate fits, and only that one is built.
@MainActor @Suite(.serialized) struct FirstFitRowTests {
    @MainActor final class Built { var last: Int?; var all: Set<Int> = [] }

    func settle(_ view: NSView) {
        for _ in 0..<5 {
            RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.01))
            view.layoutSubtreeIfNeeded()
        }
    }

    @Test func choosesWhatFitsAndFollowsTheWidth() {
        let widths: [CGFloat] = [300, 200, 100]
        let built = Built()
        let row = FirstFitRow(widths: widths) { i in
            let _ = { built.last = i; built.all.insert(i) }()
            Color.clear.frame(width: widths[i], height: 10)
        }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 250, height: 40), styleMask: [.borderless], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: AnyView(row.frame(maxWidth: .infinity, alignment: .leading)))
        window.contentView = host
        settle(host)
        #expect(built.last == 1, "250 pt: the 200 pt candidate")
        #expect(!built.all.contains(2), "the others are never built")
        window.setContentSize(CGSize(width: 320, height: 40)); settle(host)
        #expect(built.last == 0)
        window.setContentSize(CGSize(width: 60, height: 40)); settle(host)
        #expect(built.last == 2, "nothing fits: the last")
        window.close()
    }

    /// The Brief hero measures its candidates in a hidden, fixed-size copy: hidden views must still report widths.
    @Test func aHiddenFixedSizeCopyReportsItsWidth() {
        let built = Built()
        let probe = Color.clear.frame(width: 40, height: 10)
            .background(alignment: .topLeading) {
                ZStack(alignment: .topLeading) {
                    Color.clear.frame(width: 517, height: 3).fixedSize()
                        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { built.last = Int($0) }
                }
                .hidden()
            }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 40), styleMask: [.borderless], backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: AnyView(probe))
        window.contentView = host
        settle(host)
        #expect(built.last == 517)
        window.close()
    }
}

/// The widths worked out in code must be the widths drawn, or the chosen row would differ from `ViewThatFits`'s.
@MainActor @Suite struct PillMetricsTests {
    func drawn(_ view: some View) -> CGFloat {
        let host = NSHostingView(rootView: AnyView(view.fixedSize().counterphaseTheme().environment(\.apStaticRendering, true)))
        return host.fittingSize.width
    }

    var items: [PillSpec] {
        [ActionCommand.reply.spec(primary: .blue) {}, PillSpec("Yes, I can come on Thursday") {}, ActionCommand.archive.spec {},
         ActionCommand.pin.spec {}, ActionCommand.later.spec {}]
    }
    var counterphase: [PillSpec] { [ActionCommand.focus.spec {}, ActionCommand.summarise.spec {}, ActionCommand.handOver.spec {}] }

    @Test func actionBarStagesMeasureAsDrawn() {
        let bars = [
            ActionBar(items: items, counterphase: counterphase),
            ActionBar(items: items, counterphase: counterphase, extras: [ActionCommand.focus.spec {}], spacing: 10, leadMayFold: true),
            ActionBar(items: Array(items.prefix(4)), compact: true, showKeys: false, spacing: 4),
            ActionBar(items: [], counterphase: counterphase),
        ]
        for bar in bars {
            for stage in bar.stages {
                let computed = bar.width(stage), real = drawn(bar.row(stage))
                #expect(abs(computed - real) <= 0.5, "stage \(stage): computed \(computed), drawn \(real)")
            }
        }
    }

    @Test func pillRowVariantsMeasureAsDrawn() {
        for compact in [false, true] {
            let row = AdaptivePillRow([PillSpec("Save", symbol: "checkmark", key: "⌘S") {}, PillSpec("Open in Mail", icon: .mail, key: "O") {},
                                       PillSpec("Discard") {}], compact: compact)
            for v in PillFit.variants(count: 3, hasKeys: !compact) {
                let computed = row.width(v), real = drawn(row.row(v))
                #expect(abs(computed - real) <= 0.5, "\(v) compact \(compact): computed \(computed), drawn \(real)")
            }
        }
    }
}

@Suite struct MailHysteresisTests {
    @Test func theLayoutHoldsBetweenTheMargins() {
        #expect(MailSplitLayout.mode(width: 870, current: .split) == .split, "two panes hold down to 860")
        #expect(MailSplitLayout.mode(width: 860, current: .split) == .split)
        #expect(MailSplitLayout.mode(width: 859.5, current: .split) == .single)
        #expect(MailSplitLayout.mode(width: 890, current: .single) == .single, "one column holds up to 900")
        #expect(MailSplitLayout.mode(width: 900, current: .single) == .split)
        #expect(MailSplitLayout.mode(width: 0, current: .single) == .split, "unmeasured counts as wide")
        // A drag back and forth across 880 never flips it.
        var layout = MailLayout.split
        for w in Array(stride(from: 870.0, through: 895, by: 5)) + Array(stride(from: 895.0, through: 865, by: -5)) {
            layout = MailSplitLayout.mode(width: w, current: layout)
            #expect(layout == .split)
        }
    }

    /// Tracking steps aside while one column shows a mail. That room used to open two panes, which brought Tracking
    /// back, which closed them again: a flip on every frame (seen in the Release harness at a 1,250 pt window).
    @MainActor @Test func trackingSteppingAsideDoesNotReopenTwoPanes() throws {
        let shell = ShellModel.fixtures()
        shell.tab = .mail
        shell.widths.window = 1250
        shell.mail.setLayout(.single)
        #expect(shell.mailAside == 0, "nothing open: Tracking stays beside the list")
        let item = try #require(shell.mail.rows.first { $0.item != nil }?.item)
        shell.mail.open(item)
        #expect(!shell.trackingAllowedHere)
        let aside = shell.mailAside
        #expect(aside > ResizablePanel.tracking.limits.min)

        let beside: CGFloat = 764                       // the tab with Tracking beside it: one column
        #expect(MailSplitLayout.mode(width: beside, current: .split) == .single)
        let freed = beside + aside                      // Tracking stepped aside
        #expect(MailSplitLayout.mode(width: freed, current: .single) == .split, "without the aside it flips back")
        #expect(MailSplitLayout.mode(width: freed - aside, current: .single) == .single)

        shell.mail.closeReader()
        #expect(shell.mailAside == 0)
    }
}

@Suite struct GLiNERBackgroundCheckTests {
    func store(_ text: String, marker: Bool) throws -> GLiNERModelStore {
        let root = FileManager.default.temporaryDirectory.appending(path: "gliner-check-\(UUID().uuidString)")
        let good = Data("{}".utf8)
        let spec = GLiNERModelSpec(repository: "test/model", revision: "abc", files: [
            .init(name: "config.json", sha256: SHA256.hash(data: good).map { String(format: "%02x", $0) }.joined(), size: good.count)])
        let s = GLiNERModelStore(root: root, spec: spec, appVersion: "1 (1)")
        try FileManager.default.createDirectory(at: s.directory, withIntermediateDirectories: true)
        try Data(text.utf8).write(to: s.directory.appending(path: "config.json"))
        if marker { try s.verify() }
        return s
    }

    @Test func readinessNeedsNoHash() async throws {
        let fresh = try store("{}", marker: true)
        #expect(fresh.readiness == .installed)
        let stale = try store("{}", marker: false)
        #expect(stale.readiness == .needsCheck, "sizes match, no marker: a check is due")
        #expect(await stale.checkInstalled())
        #expect(stale.readiness == .installed, "the check wrote the marker")
        let bad = try store("[]", marker: false)
        #expect(bad.readiness == .needsCheck)
        #expect(await !bad.checkInstalled())
        #expect(bad.readiness == .missing, "a failed check is remembered for the run")
        let none = GLiNERModelStore(root: FileManager.default.temporaryDirectory.appending(path: "gliner-none-\(UUID().uuidString)"))
        #expect(none.readiness == .missing)
    }

    @Test func callersAtTheSameTimeShareOneCheck() async throws {
        let s = try store("{}", marker: false)
        async let a = s.checkInstalled()
        async let b = s.checkInstalled()
        let (x, y) = await (a, b)
        #expect(x && y)
    }
}

@MainActor @Suite struct SettingsStagedReloadTests {
    @Test func theWindowGetsTheSameAnswersJustAfterItsFirstFrame() async throws {
        let route = ModelRoute(kind: .openAI, model: "gpt-test")
        let secrets = MemorySecrets([route.keychainAccount: "sk-test"])
        let h = try SettingsHarness(secrets: secrets)
        try ModelRouteSetting(route: route).save(to: h.store)
        let eager = SettingsModel(services: h.services)
        let staged = SettingsModel(services: h.services, staged: true)
        #expect(staged.accounts == eager.accounts && staged.mail == eager.mail, "preferences at once")
        for _ in 0..<400 where staged.summary.keySaved != eager.summary.keySaved {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(staged.writeLog.count == eager.writeLog.count)
        #expect(staged.summary.keySaved == eager.summary.keySaved && eager.summary.keySaved)
        #expect(staged.feeds == eager.feeds && staged.agentSources == eager.agentSources)
    }

    @Test func aNewSettingsWindowReadsTheStoreOnce() throws {
        let h = try SettingsHarness()
        var made = 0
        let first = CounterphaseSettingsScene.opened(nil, pane: .accounts, remember: { _ in }) { made += 1; return h.reopened() }
        #expect(made == 1 && first.pane == .accounts)
    }
}

@MainActor @Suite struct ExtrasMemoTests {
    @Test func spendingFollowsTheOrdersAndSomedayTheReminders() {
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/London")!
        let extras = ExtrasModel(calendar: calendar, now: { now })
        #expect(extras.spending.week.isEmpty)
        let order = SpendingOrder(msgId: 1, merchant: "Shop", subject: "Your order", ts: Timestamp(now.timeIntervalSince1970) - 3_600,
                                  amount: OrderAmount(minor: 1_250, currency: "GBP"))
        extras.orders = [order]
        #expect(!extras.spending.week.isEmpty, "a new order list is worked out again")

        let a = ReminderItem(id: "a", title: "Paint the shed", list: "Home")
        let b = ReminderItem(id: "b", title: "Learn a song", list: "Fun")
        #expect(extras.somedayGroups([a, b]).map(\.list) == ["Fun", "Home"])
        #expect(extras.somedayGroups([a]).map(\.list) == ["Home"], "a different list of reminders is grouped again")
    }
}
