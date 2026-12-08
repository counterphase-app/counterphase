// Focus reading (R2-C): the timer, the procedural sound, highlights in the store, the Markdown export, the shell's
// entry points, and image renders of the reader. All text is invented.

import Testing
import Foundation
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

// MARK: - Fixture

enum FocusFixture {
    static let html = """
    <div class="preheader" style="display:none">Three streets, one year later</div>
    <p><a href="#">View in browser</a></p>
    <h1>The quiet streets</h1>
    <p>Three neighbourhoods narrowed the streets around their schools last year. This essay follows what happened next, and what the shopkeepers on the way noticed before anyone else did.</p>
    <p>Within a year, more children walked to school alone. The change was not dramatic at first: a few older children in September, then their younger siblings by the spring half-term.</p>
    <h2>What changed</h2>
    <ul><li>Pavements widened by a metre on the approach roads</li><li>A single crossing with a patrol at the busiest corner</li><li>Benches outside the bakery and the library</li></ul>
    <p>The bakery owner put it simply. Children were walking past at the same time every morning, so the adults on the street started to look out for them without being asked.</p>
    <blockquote><p>We did not plan to be lookouts. We just knew their names by November.</p></blockquote>
    <p>None of the three neighbourhoods spent much. The paint and the benches cost less than a year of the old traffic wardens, and the councils have kept the changes.</p>
    <p>Next week: what happened to the traffic that used to cut through.</p>
    <hr><p>You are receiving this because you subscribed at letters.example.net. <a href="#">Unsubscribe</a></p>
    """

    static var item: MailItem { MailFixtures.items.first { $0.id == 5 }! }
}

// MARK: - Timer

@Suite struct FocusTimerTests {
    let t0 = Date(timeIntervalSince1970: 1_000_000)

    @Test func countUpRunsPausesAndResumes() {
        var t = FocusTimer(mode: .countUp)
        #expect(t.phase == .idle && t.label(at: t0) == "0:00")
        t.start(at: t0)
        #expect(t.isRunning)
        #expect(t.elapsed(at: t0 + 75) == 75)
        #expect(t.label(at: t0 + 75) == "1:15")
        t.pause(at: t0 + 75)
        #expect(t.elapsed(at: t0 + 500) == 75)
        t.start(at: t0 + 500)
        #expect(t.elapsed(at: t0 + 510) == 85)
        #expect(t.tick(at: t0 + 10_000) == false)   // counting up never ends
        #expect(t.remaining(at: t0) == nil && t.progress(at: t0) == nil)
        #expect(t.label(at: t0 + 500 + 3_600) == "1:01:15")
        t.reset()
        #expect(t.phase == .idle && t.elapsed(at: t0 + 600) == 0)
    }

    @Test func sessionEndsOnceAndCanRestart() {
        var t = FocusTimer(mode: .session(minutes: 25))
        #expect(t.label(at: t0) == "25:00")
        t.toggle(at: t0)
        #expect(t.remaining(at: t0 + 60) == 1440, "\(String(describing: t.remaining(at: t0 + 60))) \(t.phase)")
        #expect(t.label(at: t0 + 59.5) == "24:01")
        #expect(t.progress(at: t0 + 750) == 0.5)
        t.toggle(at: t0 + 750)   // pause halfway
        #expect(t.tick(at: t0 + 5_000) == false)
        t.toggle(at: t0 + 5_000)
        #expect(t.tick(at: t0 + 5_000 + 749) == false)
        #expect(t.tick(at: t0 + 5_000 + 750) == true)
        #expect(t.phase == .finished)
        #expect(t.tick(at: t0 + 9_999) == false)   // the chime sounds once
        #expect(t.elapsed(at: t0 + 9_999) == 1_500 && t.label(at: t0) == "Done")
        t.start(at: t0 + 10_000)
        #expect(t.isRunning && t.elapsed(at: t0 + 10_060) == 60)
    }

    @Test func changingModeStartsAgain() {
        var t = FocusTimer(mode: .countUp)
        t.start(at: t0)
        t.setMode(.session(minutes: 15))
        #expect(t.phase == .idle && t.duration == 900 && t.elapsed(at: t0 + 100) == 0)
    }
}

// MARK: - Sound

@Suite struct NoiseGeneratorTests {
    @Test(arguments: [AmbientKind.white, .pink, .brown, .rain])
    func boundedAndNotSilent(_ kind: AmbientKind) {
        var g = NoiseGenerator(kind: kind, sampleRate: 44_100, seed: 42)
        var buffer = [Float](repeating: 0, count: 44_100 * 2)
        buffer.withUnsafeMutableBufferPointer { g.fill($0) }
        #expect(buffer.allSatisfy { $0.isFinite && $0 >= -1 && $0 <= 1 })
        let rms = (buffer.reduce(0) { $0 + Double($1 * $1) } / Double(buffer.count)).squareRoot()
        #expect(rms > 0.02, "\(kind) rms \(rms)")
        #expect(rms < 0.6, "\(kind) rms \(rms)")
        let mean = buffer.reduce(0) { $0 + Double($1) } / Double(buffer.count)
        #expect(abs(mean) < 0.2, "\(kind) drifts: \(mean)")
    }

    @Test func offIsSilentAndSeedsRepeat() {
        var off = NoiseGenerator(kind: .off)
        #expect((0..<1000).allSatisfy { _ in off.next() == 0 })
        var a = NoiseGenerator(kind: .pink, seed: 7), b = NoiseGenerator(kind: .pink, seed: 7)
        #expect((0..<1000).map { _ in a.next() } == (0..<1000).map { _ in b.next() })
    }

    @Test func brownIsDarkerThanWhite() {
        func zeroCrossings(_ kind: AmbientKind) -> Int {
            var g = NoiseGenerator(kind: kind, seed: 3)
            var last = g.next(), n = 0
            for _ in 0..<44_100 { let x = g.next(); if (x < 0) != (last < 0) { n += 1 }; last = x }
            return n
        }
        #expect(zeroCrossings(.brown) * 3 < zeroCrossings(.white))
        #expect(zeroCrossings(.pink) < zeroCrossings(.white))
    }

    @Test func renderStateFadesInAndChimes() {
        let s = AmbientRenderState(sampleRate: 44_100, fade: 0.5)
        s.pendingKind = .pink
        s.target = 0.5
        var buf = [Float](repeating: 0, count: 44_100)
        buf.withUnsafeMutableBufferPointer { s.render($0) }
        #expect(abs(buf[0]) < 0.01)            // starts from silence
        #expect(abs(s.gain - 0.5) < 0.001)     // reached the volume within the fade
        let quiet = AmbientRenderState(sampleRate: 44_100, fade: 0.5)
        quiet.chimeRequested = true
        var chime = [Float](repeating: 0, count: 22_050)
        chime.withUnsafeMutableBufferPointer { quiet.render($0) }
        #expect(chime.map(abs).max()! > 0.1 && chime.allSatisfy { abs($0) <= 1 })
    }
}

// MARK: - Highlights and export

@MainActor @Suite struct FocusHighlightTests {
    func session(_ services: any FocusStoring, player: any AmbientPlaying = SilentAmbientPlayer()) -> FocusReaderModel {
        FocusReaderModel(item: FocusFixture.item, html: FocusFixture.html, services: services, player: player, now: MailFixtures.now)
    }

    func select(_ m: FocusReaderModel, _ phrase: String) {
        m.selection = (m.document.text as NSString).range(of: phrase)
        #expect(m.selection.location != NSNotFound)
    }

    @Test func highlightsPersistInTheStore() throws {
        let store = try CounterphaseStore.inMemory()
        let services = StoreFocusServices(store: store)
        let m = session(services)
        #expect(m.document.text.hasPrefix("The quiet streets"))
        #expect(!m.document.text.contains("Unsubscribe") && !m.document.text.contains("View in browser"))
        select(m, "more children walked to school alone")
        #expect(m.canHighlight)
        m.highlightSelection()
        select(m, "We just knew their names by November.")
        m.selection = NSRange(location: m.selection.location - 1, length: m.selection.length + 1)   // the line break is trimmed
        m.highlightSelection()
        #expect(m.highlights.map(\.text) == ["more children walked to school alone", "We just knew their names by November."])

        // Reopened: the same highlights, from the store, in reading order.
        let again = session(services)
        #expect(again.highlights.map(\.text) == m.highlights.map(\.text))
        let rows = try store.highlights(mid: FocusFixture.item.mid)
        #expect(rows.count == 2 && rows[0].start < rows[1].start)
        let text = again.document.text as NSString
        #expect(text.substring(with: rows[0].range) == rows[0].text)

        again.removeHighlight(again.highlights[0])
        #expect(try store.highlights(mid: FocusFixture.item.mid).map(\.text) == ["We just knew their names by November."])
    }

    @Test func overlappingSelectionsMerge() {
        let services = MemoryFocusServices()
        let m = session(services)
        select(m, "The bakery owner put it simply")
        m.highlightSelection()
        select(m, "put it simply. Children were walking")
        m.highlightSelection()
        #expect(m.highlights.map(\.text) == ["The bakery owner put it simply. Children were walking"])
        #expect(services.rows.count == 1)
    }

    @Test func highlightsFollowTheTextWhenOffsetsShift() {
        let services = MemoryFocusServices()
        _ = services.addHighlight(mid: FocusFixture.item.mid, start: 3, length: 9, text: "the shopkeepers on the way", now: MailFixtures.now)
        let m = session(services)
        let text = m.document.text as NSString
        #expect(text.substring(with: m.highlights[0].range) == "the shopkeepers on the way")
    }

    @Test func markdownExportFormat() throws {
        let source = HighlightExport.Source(title: "The quiet streets: \"what\" a city learns", sender: "Maya Chen",
                                            address: "maya@letters.example.net", date: MailFixtures.now)
        let zone = TimeZone(identifier: "Europe/London")!
        let md = HighlightExport.markdown(source, highlights: ["First passage.", "Two lines\nof text"],
                                          exported: MailFixtures.now.addingTimeInterval(86_400), timeZone: zone)
        #expect(md == """
        ---
        title: "The quiet streets: \\"what\\" a city learns"
        author: "Maya Chen"
        email: "maya@letters.example.net"
        kind: newsletter
        date: 2026-12-01
        created: 2026-12-02
        updated: 2026-12-02
        highlights: 2
        source: counterphase
        tags:
          - highlights
          - newsletter
        ---

        # The quiet streets: "what" a city learns

        From Maya Chen · 1 December 2026

        > First passage.

        > Two lines
        > of text

        """)
        #expect(HighlightExport.fileName(title: "Issue #214: birds/bees?", date: MailFixtures.now, timeZone: zone)
                == "Issue 214 birds bees 2026-12-01.md")
        #expect(HighlightExport.fileName(title: "  ", date: MailFixtures.now, timeZone: zone) == "Highlights 2026-12-01.md")
    }

    @Test func exportWritesToTheChosenFolderWithoutOverwriting() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-focus-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let services = MemoryFocusServices()
        let m = session(services)
        var asked = 0
        m.chooseFolder = { asked += 1; return dir }
        m.export()
        #expect(m.exportStatus == "Highlight something first.")
        #expect(asked == 0)
        select(m, "None of the three neighbourhoods spent much.")
        m.highlightSelection()
        m.export()
        m.export()
        #expect(asked >= 1)
        let files = try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted()
        #expect(files.count == 2)
        #expect(files.allSatisfy { $0.hasPrefix("The quiet streets") && $0.hasSuffix(".md") })
        let body = try String(contentsOf: dir.appendingPathComponent(files[0]), encoding: .utf8)
        #expect(body.hasPrefix("---\ntitle: \"The quiet streets"))
        #expect(body.contains("> None of the three neighbourhoods spent much."))
        #expect(m.exportStatus?.hasPrefix("Saved") == true)
    }
}

// MARK: - Shell

@MainActor @Suite struct FocusShellTests {
    @Test func openByMessageIDAndLeaveWithEscape() {
        let shell = ShellModel.fixtures(tab: .brief)
        let player = SilentAmbientPlayer()
        shell.focus.player = player
        let services = MemoryFocusServices()
        services.prefs.ambient = .rain
        shell.focus.services = services
        shell.openFocusReader(5)
        #expect(shell.tab == .mail && shell.mail.openItem?.id == 5)
        let session = try! #require(shell.focus.session)
        #expect(session.item.id == 5 && !session.document.isEmpty)
        #expect(player.playing == .rain)
        // Mail keys do not act behind the focus reader.
        #expect(shell.handle(.char("e")) && shell.mail.openItem?.id == 5)
        #expect(shell.handle(.char("+")) && session.preferences.fontSize == 20)
        #expect(services.prefs.fontSize == 20)
        #expect(shell.handle(.escape))
        #expect(shell.focus.session == nil && player.playing == .off)
        #expect(shell.mail.openItem?.id == 5)   // back to the reader underneath
        // F opens focus from the mail list or reader.
        #expect(shell.handle(.char("f")) && shell.focus.session?.item.id == 5)
        shell.closeFocusReader()
        shell.openFocusReader(9_999)   // unknown id: nothing opens
        #expect(shell.focus.session == nil)
    }

    @Test func sessionEndChimesOnce() {
        let player = SilentAmbientPlayer()
        let services = MemoryFocusServices()
        services.prefs.sessionMinutes = 15
        let m = FocusReaderModel(item: FocusFixture.item, html: FocusFixture.html, services: services, player: player, now: MailFixtures.now)
        let start = Date()
        m.toggleTimer()
        m.tick(start.addingTimeInterval(899))
        #expect(player.chimes == 0)
        m.tick(start.addingTimeInterval(901))
        m.tick(start.addingTimeInterval(905))
        #expect(player.chimes == 1 && m.timer.phase == .finished)
        m.preferences.sessionMinutes = 0
        #expect(m.timer.mode == .countUp && m.timer.phase == .idle)
    }
}

// MARK: - Renders

@MainActor @Suite struct FocusSnapshotTests {
    static let size = CGSize(width: 1320, height: 900)

    func write(_ view: some View, _ name: String, scheme: ColorScheme) throws {
        let v = view
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: Self.size.width, height: Self.size.height)
        let renderer = ImageRenderer(content: v)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(Self.size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }

    func model(_ configure: (MemoryFocusServices) -> Void = { _ in }) -> FocusReaderModel {
        let services = MemoryFocusServices()
        configure(services)
        let m = FocusReaderModel(item: FocusFixture.item, html: FocusFixture.html, services: services, player: SilentAmbientPlayer(),
                                 now: MailFixtures.now)
        return m
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func focusReader(_ scheme: ColorScheme) throws {
        let s = scheme == .dark ? "dark" : "light"
        let plain = model()
        plain.progress = 0.18
        try write(FocusReaderView(model: plain, html: FocusFixture.html) {}, "r2c-focus-\(s)", scheme: scheme)

        let rich = model { $0.prefs.sessionMinutes = 25; $0.prefs.ambient = .rain }
        rich.toggleTimer()
        rich.tick(Date().addingTimeInterval(7 * 60 + 12))
        for phrase in ["more children walked to school alone", "We just knew their names by November."] {
            rich.selection = (rich.document.text as NSString).range(of: phrase)
            rich.highlightSelection()
        }
        rich.selection = (rich.document.text as NSString).range(of: "the adults on the street started to look out for them")
        rich.drawerOpen = true
        rich.progress = 0.42
        try write(FocusReaderView(model: rich, html: FocusFixture.html) {}, "r2c-focus-highlights-\(s)", scheme: scheme)

        let sans = model { $0.prefs.serif = false; $0.prefs.fontSize = 17 }
        try write(FocusReaderView(model: sans, html: FocusFixture.html) {}, "r2c-focus-sans-\(s)", scheme: scheme)

        // The Focus pill in the mail reader's actions.
        let shell = ShellModel.fixtures(tab: .mail)
        shell.mail.activate("i:5")
        try write(ShellView(model: shell), "r2c-reader-focus-pill-\(s)", scheme: scheme)
    }
}
