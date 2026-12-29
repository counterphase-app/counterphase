// Resizing, hiding and opening panes (3 December 2026: "spinning wheels when resizing, hiding or opening side panes").
// The method of the final review (docs/reviews/2026-12-03-final-review-fable.md §1): the shell hosted in an NSWindow
// that is never shown, Release build, synthetic content, main-thread milliseconds per step. Measurement only: it runs
// when COUNTERPHASE_PERF is set and prints names and milliseconds, never content.
// `COUNTERPHASE_PERF=1 swift test -c release -Xswiftc -enable-testing --filter PanePerformanceTests`.

import Testing
import SwiftUI
import AppKit
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["COUNTERPHASE_PERF"] != nil))
struct PanePerformanceTests {
    static func ms(_ d: Duration) -> Double {
        let c = d.components
        return Double(c.seconds) * 1000 + Double(c.attoseconds) / 1e15
    }

    static func report(_ name: String, _ values: [Double]) {
        guard !values.isEmpty else { return }
        let s = values.sorted()
        let p90 = s[min(s.count - 1, Int(Double(s.count) * 0.9))]
        print(String(format: "PERF %@: median %.1f ms, p90 %.1f ms, max %.1f ms (n=%d)", name, s[s.count / 2], p90, s.last ?? 0, s.count))
    }

    /// One window, never shown, holding `view`.
    @MainActor final class Host {
        let window: NSWindow
        let view: NSView
        init(_ root: some View, size: CGSize) {
            view = NSHostingView(rootView: AnyView(root))
            window = NSWindow(contentRect: NSRect(origin: CGPoint(x: 80, y: 80), size: size), styleMask: [.titled, .resizable],
                              backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = view
        }
    }

    private func spin(_ seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
    }

    /// Lets SwiftUI apply a change (state set from geometry lands a turn later) and lay the window out.
    private func settle(_ host: NSView) {
        for _ in 0..<3 {
            RunLoop.main.run(mode: .default, before: Date())
            host.layoutSubtreeIfNeeded()
            host.displayIfNeeded()
        }
    }

    /// The main thread's busy time over `seconds` of run loop: everything but the time spent waiting for work.
    private func busy(_ seconds: Double) -> Double {
        final class Box { var idle: Duration = .zero; var since: ContinuousClock.Instant? }
        let box = Box()
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue | CFRunLoopActivity.afterWaiting.rawValue,
                                                          true, 0) { _, activity in
            if activity == .beforeWaiting { box.since = .now }
            else if let s = box.since { box.idle += ContinuousClock.now - s; box.since = nil }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
        let start = ContinuousClock.now
        spin(seconds)
        let total = ContinuousClock.now - start
        CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes)
        return Self.ms(total - box.idle)
    }

    /// Width steps of 12 pt from 1,500 to 1,000 and back; a side-panel and a menu toggle ten times each.
    private func sweep(_ tag: String, _ model: ShellModel, height: CGFloat = 900) {
        let clock = ContinuousClock()
        let host = Host(ShellView(model: model).counterphaseTheme(), size: CGSize(width: 1500, height: height))
        spin(0.3); settle(host.view)
        capture(host, "\(tag)-1500")
        defer {
            for w in [1000.0, 1250] {
                host.window.setContentSize(CGSize(width: w, height: height)); settle(host.view); spin(0.4)
                capture(host, "\(tag)-\(Int(w))")
            }
            host.window.close()
        }

        var steps: [Double] = []
        let widths = Array(stride(from: 1500.0, through: 1000, by: -12)) + Array(stride(from: 1000.0, through: 1500, by: 12))
        for w in widths {
            let t = clock.now
            host.window.setContentSize(CGSize(width: w, height: height))
            settle(host.view)
            steps.append(Self.ms(clock.now - t))
        }
        Self.report("\(tag) width step", steps)

        var heights: [Double] = []
        for h in stride(from: height, through: height - 300, by: -20) {
            let t = clock.now
            host.window.setContentSize(CGSize(width: 1500, height: h))
            settle(host.view)
            heights.append(Self.ms(clock.now - t))
        }
        host.window.setContentSize(CGSize(width: 1500, height: height)); settle(host.view)
        Self.report("\(tag) height step", heights)

        for (name, toggle) in [("side panel", { model.toggleRightPanel() }), ("menu", { model.toggleMenu() })] {
            var first: [Double] = [], slide: [Double] = []
            for _ in 0..<10 {
                let t = clock.now
                toggle()
                settle(host.view)
                first.append(Self.ms(clock.now - t))
                slide.append(busy(0.3))
            }
            Self.report("\(tag) \(name) toggle, first frame", first)
            Self.report("\(tag) \(name) toggle, busy in the 300 ms after", slide)
        }
    }

    /// The window drawn to a PNG, only when COUNTERPHASE_PERF_SNAPSHOTS names a folder (to check what was measured).
    private func capture(_ host: Host, _ name: String) {
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_PERF_SNAPSHOTS"],
              let rep = host.view.bitmapImageRepForCachingDisplay(in: host.view.bounds) else { return }
        host.view.cacheDisplay(in: host.view.bounds, to: rep)
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let file = name.filter { $0.isLetter || $0.isNumber || $0 == "-" }
        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file + ".png"))
    }

    @Test func brief() {
        let hidden = UserDefaults.standard.bool(forKey: "CounterphaseMenuHidden")
        defer { UserDefaults.standard.set(hidden, forKey: "CounterphaseMenuHidden") }
        let model = ShellModel.fixtures(tab: .brief)
        model.menuHidden = false
        sweep("[brief]", model)
    }

    @Test func feeds() {
        let hidden = UserDefaults.standard.bool(forKey: "CounterphaseMenuHidden")
        defer { UserDefaults.standard.set(hidden, forKey: "CounterphaseMenuHidden") }
        let model = ShellModel.fixtures(tab: .social)
        model.menuHidden = false
        sweep("[feeds]", model)
    }

    /// Mail at 2,000 synthetic mails with the reader open: the list/reader split flips near 880 pt of pane width.
    @Test func mail() async throws {
        let hidden = UserDefaults.standard.bool(forKey: "CounterphaseMenuHidden")
        defer { UserDefaults.standard.set(hidden, forKey: "CounterphaseMenuHidden") }
        let store = try ArchiveFixture.store(2_000)
        let runtime = ArchiveFixture.runtime(store, actions: SlowMailbox(store: store))
        await runtime.reload()
        let model = runtime.shell
        model.select(.mail)
        model.menuHidden = false
        if let first = model.mail.items.first { model.mail.open(first) }
        await runtime.waitUntilIdle()
        sweep("[mail 2000, reader]", model)
    }
}
