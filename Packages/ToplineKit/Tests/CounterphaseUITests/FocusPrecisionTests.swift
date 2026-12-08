// Focus reading precision: the text view hit-tests the line the pointer is over, a selection becomes exactly the
// highlight it shows, images keep offsets and wait for consent before anything is fetched. All text is invented.

import Testing
import Foundation
import AppKit
import SwiftUI
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

enum FocusPrecisionFixture {
    /// Headings, paragraphs at 1.5× line height, a list, a quote, an inline image, a remote figure with a caption.
    static let html = """
    <h1>The quiet streets</h1>
    <p>Three neighbourhoods narrowed the streets around their schools last year. This essay follows what happened next, and what the shopkeepers on the way noticed before anyone else did.</p>
    <p>Within a year, more children walked to school alone. The change was not dramatic at first. A few older children went in September, then their younger siblings by the spring half-term.</p>
    <img src="\(pngDataURI)" alt="A chalk map of the route" width="120" height="60">
    <h2>What changed</h2>
    <ul><li>Pavements widened by a metre on the approach roads</li><li>A single crossing with a patrol at the busiest corner</li></ul>
    <figure><img src="https://images.example.net/bakery-front.jpg" width="800" height="500" alt="The bakery on the corner"><figcaption>The bakery on the corner, in March.</figcaption></figure>
    <p>The bakery owner put it simply. Children were walking past at the same time every morning, so the adults on the street started to look out for them without being asked.</p>
    <blockquote><p>We did not plan to be lookouts. We just knew their names by November.</p></blockquote>
    <p>None of the three neighbourhoods spent much. The paint and the benches cost less than a year of the old traffic wardens, and the councils have kept the changes.</p>
    """

    static let png: Data = {
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 120, pixelsHigh: 60, bitsPerSample: 8, samplesPerPixel: 4,
                                   hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor(calibratedRed: 0.85, green: 0.6, blue: 0.3, alpha: 1).setFill()
        NSRect(x: 0, y: 0, width: 120, height: 60).fill()
        NSGraphicsContext.restoreGraphicsState()
        return rep.representation(using: .png, properties: [:])!
    }()

    static var pngDataURI: String { "data:image/png;base64," + png.base64EncodedString() }
}

/// Serves the fixture PNG for any address and counts the requests.
final class FakeImageFetcher: FocusImageFetching, @unchecked Sendable {
    private let lock = NSLock()
    private var _requests: [URL] = []
    var requests: [URL] { lock.withLock { _requests } }
    func data(for url: URL) async throws -> Data {
        lock.withLock { _requests.append(url) }
        return FocusPrecisionFixture.png
    }
}

@MainActor @Suite(.serialized) struct FocusPrecisionTests {
    static let meta = "Corner Letters · Tuesday 1 December · 2 min read"

    @MainActor struct Stack {
        let model: FocusReaderModel
        let coordinator: FocusTextView.Coordinator
        let scroll: NSScrollView
        var tv: FocusNSTextView { coordinator.textView! }
        var layout: FocusLayoutManager { tv.layoutManager as! FocusLayoutManager }
    }

    func stack(centred: Bool = true, fetcher: FakeImageFetcher = FakeImageFetcher(), fontSize: Double = 19) -> Stack {
        let services = MemoryFocusServices()
        services.prefs.fontSize = fontSize
        let m = FocusReaderModel(item: FocusFixture.item, html: FocusPrecisionFixture.html, services: services,
                                 player: SilentAmbientPlayer(), now: MailFixtures.now)
        let c = FocusTextView.Coordinator(model: m)
        c.images = FocusImageStore(fetcher: fetcher, folder: nil)
        let scroll = FocusTextView.makeScrollView(coordinator: c)
        scroll.frame = NSRect(x: 0, y: 0, width: 1100, height: 760)
        let s = Stack(model: m, coordinator: c, scroll: scroll)
        s.layout.centresLeading = centred
        s.tv.setFrameSize(NSSize(width: 1100, height: 760))
        rebuild(s)
        return s
    }

    func rebuild(_ s: Stack) {
        FocusTextView.update(s.coordinator, model: s.model, palette: .light, meta: Self.meta, closeAction: nil)
        s.layout.ensureLayout(for: s.tv.textContainer!)
    }

    struct Line { var chars: NSRange; var used: NSRect; var inkTop: CGFloat; var inkBottom: CGFloat; var isImage = false }

    /// Every text line with where its glyphs are actually drawn (from the baseline and the font), in view coordinates.
    func lines(_ s: Stack) -> [Line] {
        let lm = s.layout, tc = s.tv.textContainer!, storage = s.tv.textStorage!
        let origin = s.tv.textContainerOrigin
        var out: [Line] = []
        lm.enumerateLineFragments(forGlyphRange: lm.glyphRange(for: tc)) { rect, used, _, glyphs, _ in
            let chars = lm.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
            if storage.attribute(.attachment, at: chars.location, effectiveRange: nil) != nil {
                out.append(Line(chars: chars, used: used, inkTop: 0, inkBottom: 0, isImage: true))
                return
            }
            guard let font = storage.attribute(.font, at: chars.location, effectiveRange: nil) as? NSFont else { return }
            let baseline = rect.minY + lm.location(forGlyphAt: glyphs.location).y + origin.y
            out.append(Line(chars: chars, used: used.offsetBy(dx: origin.x, dy: origin.y),
                            inkTop: baseline - font.ascender, inkBottom: baseline - font.descender))
        }
        return out
    }

    /// Points over each line's words, and in the gap between two lines on either side of halfway: the pointer belongs
    /// to the nearer line. Returns how many points hit-tested to a different line.
    func misses(_ s: Stack) -> (checked: Int, missed: [String]) {
        let ls = lines(s)
        let text = s.tv.string as NSString
        var checked = 0
        var missed: [String] = []
        func probe(_ y: CGFloat, x: CGFloat, expect line: Line, _ label: String) {
            checked += 1
            guard let i = s.tv.characterIndex(atViewPoint: NSPoint(x: x, y: y)), NSLocationInRange(i, line.chars) else {
                missed.append("\(label) “\(text.substring(with: NSRange(location: line.chars.location, length: min(24, line.chars.length))))”")
                return
            }
        }
        for (a, b) in zip(ls, ls.dropFirst()) where !a.isImage && !b.isImage {
            let x = max(a.used.minX, b.used.minX) + min(a.used.width, b.used.width) * 0.4
            probe((a.inkTop + a.inkBottom) / 2, x: x, expect: a, "middle of")
            let gap = b.inkTop - a.inkBottom
            guard gap > 0 else { continue }
            probe(a.inkBottom + gap * 0.45, x: x, expect: a, "just under")
            probe(b.inkTop - gap * 0.45, x: x, expect: b, "just over")
        }
        return (checked, missed)
    }

    // MARK: Hit-testing

    @Test(arguments: [15.0, 19.0, 24.0])
    func pointerHitsTheLineItIsOver(_ size: Double) {
        let s = stack(fontSize: size)
        let (checked, missed) = misses(s)
        #expect(checked > 40)
        #expect(missed.isEmpty, "\(missed.count) of \(checked) missed: \(missed.prefix(4))")
    }

    /// The old layout (all extra leading above each line) sends the space under a line to the line below: the bug.
    @Test func uncentredLeadingSendsTheGapToTheNextLine() {
        let s = stack(centred: false)
        let (checked, missed) = misses(s)
        #expect(missed.filter { $0.hasPrefix("just under") }.count > checked / 5, "the control should reproduce the reported offset")
    }

    // MARK: Selection to highlight

    @Test func viewTextIsHeaderPlusDocumentText() {
        let s = stack()
        let view = s.tv.string as NSString
        #expect(view.substring(from: s.coordinator.prefix) == s.model.document.text)
        #expect(s.model.document.text.filter { $0 == "\u{FFFC}" }.count == 2, "one U+FFFC per image")
    }

    @Test func selectingSentenceNStoresSentenceN() {
        let s = stack()
        let sentences = ["Within a year, more children walked to school alone.", "The change was not dramatic at first.",
                         "Pavements widened by a metre on the approach roads", "The bakery on the corner, in March.",
                         "We did not plan to be lookouts.", "None of the three neighbourhoods spent much."]
        for sentence in sentences {
            let view = s.tv.string as NSString
            let r = view.range(of: sentence)
            #expect(r.location != NSNotFound, "\(sentence)")
            s.tv.setSelectedRange(r)                         // the delegate maps it into the model
            s.model.highlightSelection()
            #expect(s.model.highlights.contains { $0.text == sentence }, "\(sentence)")
            rebuild(s)
            // The shading sits exactly on what was selected.
            var effective = NSRange()
            let shade = s.tv.textStorage!.attribute(.backgroundColor, at: r.location, effectiveRange: &effective)
            #expect(shade != nil && effective == r, "\(sentence): shaded \(effective) selected \(r)")
        }
        #expect(s.model.highlights.count == sentences.count)
    }

    @Test func selectionTrimsWhitespaceAndSnapsToWords() {
        let s = stack()
        let text = s.model.document.text as NSString
        let full = text.range(of: "more children walked to school")
        // Starts mid-word and ends mid-word, with a stray space and line break.
        s.model.selection = NSRange(location: full.location + 2, length: full.length - 4)
        s.model.highlightSelection()
        #expect(s.model.highlights.last?.text == "more children walked to school")
        let quote = text.range(of: "We just knew their names by November.")
        s.model.selection = NSRange(location: quote.location - 1, length: quote.length + 1)
        s.model.highlightSelection()
        #expect(s.model.highlights.last?.text == "We just knew their names by November.")
    }

    @Test func clickingAHighlightOffersCopyAndRemove() throws {
        let s = stack()
        let sentence = "The change was not dramatic at first."
        s.model.selection = (s.model.document.text as NSString).range(of: sentence)
        s.model.highlightSelection()
        rebuild(s)
        let inside = (s.tv.string as NSString).range(of: "dramatic").location
        let menu = try #require(s.coordinator.menu(at: inside))
        #expect(menu.items.map(\.title) == ["Copy Highlight", "Remove Highlight"])
        #expect(s.coordinator.menu(at: (s.tv.string as NSString).range(of: "Three neighbourhoods").location) == nil)
        let remove = menu.items[1]
        _ = (remove.target as? FocusMenuAction)?.fire(nil)
        #expect(s.model.highlights.isEmpty)
    }

    @Test func floatingHighlightButtonSitsOverTheSelection() throws {
        let s = stack()
        let r = (s.tv.string as NSString).range(of: "The bakery owner put it simply.")
        s.tv.setSelectedRange(r)
        s.tv.updateFloat()
        let first = try #require(s.tv.selectionRects().first)
        let button = try #require(s.tv.subviews.first { String(describing: type(of: $0)).contains("HostingView") })
        #expect(!button.isHidden)
        let column = NSRect(x: s.tv.textContainerOrigin.x, y: 0, width: s.tv.measure, height: s.tv.bounds.height)
        let clear = button.frame.minX >= column.maxX || button.frame.maxY <= first.minY + 1 || button.frame.minY >= first.maxY - 1
        #expect(clear, "beside, above or below the words, never over them")
        #expect(abs(button.frame.midY - first.midY) < 120)
        s.tv.setSelectedRange(NSRange(location: r.location, length: 0))
        s.tv.updateFloat()
        #expect(button.isHidden)
    }

    // MARK: Images

    func cells(_ s: Stack) -> [FocusImageCell] {
        var out: [FocusImageCell] = []
        let storage = s.tv.textStorage!
        storage.enumerateAttribute(.attachment, in: NSRange(location: 0, length: storage.length)) { v, _, _ in
            if let c = (v as? NSTextAttachment)?.attachmentCell as? FocusImageCell { out.append(c) }
        }
        return out
    }

    @Test func remoteImagesWaitForConsent() async throws {
        let fetcher = FakeImageFetcher()
        let s = stack(fetcher: fetcher)
        let all = cells(s)
        #expect(all.count == 2)
        let inline = try #require(all.first { !$0.picture.isRemote })
        let remote = try #require(all.first { $0.picture.isRemote })
        #expect(inline.isReady, "a data: image shows at once")
        #expect(inline.displaySize == NSSize(width: 120, height: 60))
        guard case .blocked = remote.phase else { Issue.record("remote image should wait: \(remote.phase)"); return }
        // The waiting card is quiet: column wide, capped in height.
        let column = s.tv.measure
        #expect(abs(remote.displaySize.width - min(800, column)) <= 1)
        #expect(remote.displaySize.height == FocusImageCell.blockedHeight)
        #expect(s.model.hasBlockedImages)
        try await Task.sleep(for: .milliseconds(50))
        #expect(fetcher.requests.isEmpty, "nothing is fetched before the reader asks")

        // Clicking the placeholder is the consent.
        s.coordinator.textView(s.tv, clickedOn: remote, in: .zero, at: remote.index)
        #expect(s.model.imagesAllowed && !s.model.hasBlockedImages)
        rebuild(s)
        // While loading, the card already holds the picture's shape, so its arrival moves nothing.
        let pending = try #require(cells(s).first { $0.picture.isRemote })
        let before = pending.displaySize
        #expect(abs(before.height - before.width * 500 / 800) <= 1)
        var loaded: FocusImageCell?
        for _ in 0..<200 {
            loaded = cells(s).first { $0.picture.isRemote && $0.isReady }
            if loaded != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let ready = try #require(loaded)
        #expect(fetcher.requests.map(\.absoluteString) == ["https://images.example.net/bakery-front.jpg"])
        #expect(ready.displaySize == before, "the reserved size holds when the picture arrives")
        #expect((s.tv.string as NSString).substring(from: s.coordinator.prefix) == s.model.document.text)

        // A loaded image opens large.
        s.coordinator.textView(s.tv, clickedOn: ready, in: .zero, at: ready.index)
        #expect(s.model.lightbox == ready.picture)
    }

    @Test func builderShowsPlaceholdersUntilAllowed() {
        let doc = ReaderDocument(blocks: [.paragraph("Before."), .image(ReaderImage(src: "https://images.example.net/a.jpg", alt: "A field")),
                                          .caption("A field in May."), .paragraph("After.")])
        let store = FocusImageStore(fetcher: FakeImageFetcher(), folder: nil)
        func phase(_ allowed: Bool) -> FocusImageCell.Phase? {
            let (text, prefix) = FocusType.attributed(doc, header: ("Title", "Meta"), prefs: FocusPreferences(), palette: .dark,
                                                      highlights: [], width: 600, imagesAllowed: allowed, images: store)
            #expect((text.string as NSString).substring(from: prefix) == doc.text)
            let cell = (text.attribute(.attachment, at: prefix + 8, effectiveRange: nil) as? NSTextAttachment)?.attachmentCell as? FocusImageCell
            return cell?.phase
        }
        if case .blocked = phase(false) {} else { Issue.record("blocked placeholder expected") }
        if case .loading = phase(true) {} else { Issue.record("loading expected once allowed") }
    }

    @Test func escapeClosesTheLightboxFirst() {
        let presenter = FocusPresenter(services: MemoryFocusServices(), player: SilentAmbientPlayer())
        presenter.open(FocusFixture.item, html: FocusPrecisionFixture.html)
        presenter.session?.lightbox = ReaderImage(src: FocusPrecisionFixture.pngDataURI)
        #expect(presenter.handle(.escape))
        #expect(presenter.isOpen && presenter.session?.lightbox == nil)
        #expect(presenter.handle(.escape))
        #expect(!presenter.isOpen)
    }

    @Test func rawDocumentReplacesTheSanitisedOne() async throws {
        let presenter = FocusPresenter(services: MemoryFocusServices(), player: SilentAmbientPlayer())
        presenter.documentLoader = { _ in ReaderExtract.extract(html: FocusPrecisionFixture.html) }
        // The sanitised document has no remote image; the raw one does.
        let sanitised = MessageRender.document(MailParts(html: FocusPrecisionFixture.html, plain: nil)).html
        presenter.open(FocusFixture.item, html: sanitised)
        let m = try #require(presenter.session)
        for _ in 0..<100 where !m.document.hasRemoteImages { try await Task.sleep(for: .milliseconds(5)) }
        #expect(m.document.hasRemoteImages)
        m.load(html: sanitised + " ")   // a later body does not undo it
        #expect(m.document.hasRemoteImages)
    }

    // MARK: Renders of the live AppKit text (written when COUNTERPHASE_SNAPSHOTS is set)

    @Test(arguments: [false, true])
    func liveTextRender(_ dark: Bool) async throws {
        let s = stack()
        let palette: APPalette = dark ? .dark : .light
        s.model.selection = (s.model.document.text as NSString).range(of: "The change was not dramatic at first.")
        s.model.highlightSelection()
        FocusTextView.update(s.coordinator, model: s.model, palette: palette, meta: Self.meta, closeAction: nil)
        let blocked = try render(s, palette: palette)
        s.model.allowImages()
        FocusTextView.update(s.coordinator, model: s.model, palette: palette, meta: Self.meta, closeAction: nil)
        for _ in 0..<200 where !cells(s).allSatisfy(\.isReady) { try await Task.sleep(for: .milliseconds(10)) }
        let selected = (s.tv.string as NSString).range(of: "the adults on the street started to look out")
        s.tv.setSelectedRange(selected)
        s.tv.updateFloat()
        let loaded = try render(s, palette: palette)
        #expect(blocked.width == loaded.width)
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        for (name, image) in [("blocked", blocked), ("loaded", loaded)] {
            let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("focus-live-\(name)-\(dark ? "dark" : "light").png"))
        }
    }

    func render(_ s: Stack, palette: APPalette) throws -> CGImage {
        let host = NSView(frame: NSRect(x: 0, y: 0, width: 1100, height: 1500))
        host.wantsLayer = true
        host.layer?.backgroundColor = NSColor(palette.background).cgColor
        host.appearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua)
        s.scroll.frame = host.bounds
        host.addSubview(s.scroll)
        s.tv.setFrameSize(NSSize(width: 1100, height: s.tv.frame.height))
        s.layout.ensureLayout(for: s.tv.textContainer!)
        s.tv.sizeToFit()
        s.tv.updateFloat()
        host.layoutSubtreeIfNeeded()
        let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        s.scroll.removeFromSuperview()
        return try #require(rep.cgImage)
    }
}
