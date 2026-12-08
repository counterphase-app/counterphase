// Reader dark mode tests (5 December 2026): global persistence, per-item overrides, WCAG 2.1 colour math,
// live WKWebView luminance remapping and automated WCAG AA contrast audits on synthetic light HTML (tables,
// inline styles, photos, logos, coloured buttons and dynamic web-page elements), plus offscreen PNG snapshots.
// Synthetic fixtures only; never opens a window or reaches the network.

#if os(macOS)
import AppKit
import Foundation
import SwiftUI
import Testing
import WebKit
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite(.serialized) struct ReaderDarkModeTests {
    // MARK: - Store & Persistence

    static func isolatedDefaults() -> UserDefaults {
        let suite = "counterphase.reader.dark.test.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: suite)!
        d.removePersistentDomain(forName: suite)
        return d
    }

    @Test func storeDefaultsToSystemAndPersistsGlobalChoice() {
        let defaults = Self.isolatedDefaults()
        let store = ReaderDarkModeStore(defaults: defaults)
        #expect(store.mode == .system)
        #expect(store.isDark(for: "mail:1", systemIsDark: true))
        #expect(!store.isDark(for: "mail:1", systemIsDark: false))

        // Toggling while dark switches global preference to light and persists across instances.
        store.toggleGlobal(for: "mail:1", systemIsDark: true)
        #expect(store.mode == .light)
        #expect(!store.isDark(for: "mail:1", systemIsDark: true))
        #expect(!store.isDark(for: "mail:2", systemIsDark: true))

        let reloaded = ReaderDarkModeStore(defaults: defaults)
        #expect(reloaded.mode == .light)
        #expect(!reloaded.isDark(for: "mail:99", systemIsDark: true))

        // Toggling again switches global preference to dark.
        reloaded.toggleGlobal(for: "mail:99", systemIsDark: false)
        #expect(reloaded.mode == .dark)
        #expect(reloaded.isDark(for: "mail:99", systemIsDark: false))
    }

    @Test func perItemOverrideSupersedesGlobalAndBoundsMemory() {
        let store = ReaderDarkModeStore(defaults: Self.isolatedDefaults())
        #expect(store.mode == .system)

        // Override mail:10 to light while system is dark; mail:11 still follows system.
        store.toggleOverride(for: "mail:10", systemIsDark: true)
        #expect(store.hasOverride(for: "mail:10"))
        #expect(!store.isDark(for: "mail:10", systemIsDark: true))
        #expect(store.isDark(for: "mail:11", systemIsDark: true))

        // Toggling override again returns it to the global default and clears the override entry.
        store.toggleOverride(for: "mail:10", systemIsDark: true)
        #expect(!store.hasOverride(for: "mail:10"))
        #expect(store.isDark(for: "mail:10", systemIsDark: true))

        // Normal global toggle clears any override on the current item.
        store.setOverride(false, for: "mail:10")
        store.toggleGlobal(for: "mail:10", systemIsDark: true)
        #expect(!store.hasOverride(for: "mail:10"))
        #expect(store.mode == .dark)

        // Evicts oldest overrides past maxOverrides.
        for i in 0..<(ReaderDarkModeStore.maxOverrides + 25) {
            store.setOverride(i % 2 == 0, for: "item:\(i)")
        }
        #expect(store.overrides.count == ReaderDarkModeStore.maxOverrides)
        #expect(store.overrides["item:0"] == nil)
        #expect(store.overrides["item:\(ReaderDarkModeStore.maxOverrides + 24)"] != nil)
    }

    // MARK: - WCAG 2.1 Colour Math & Palettes

    @Test func colorMathAndAllDarkPalettesMeetWCAGAA() {
        let black = ReaderDarkColorMath.RGB(hex: 0x000000)
        let white = ReaderDarkColorMath.RGB(hex: 0xFFFFFF)
        #expect(abs(ReaderDarkColorMath.contrastRatio(black, white) - 21.0) < 0.01)

        // #767676 on #FFFFFF is the canonical WCAG AA 4.54:1 boundary grey.
        let mid = ReaderDarkColorMath.RGB(hex: 0x767676)
        let cr = ReaderDarkColorMath.contrastRatio(mid, white)
        #expect(cr >= 4.5 && cr < 4.6)

        for style in DarkStyle.allCases {
            let p = ReaderDarkPalette.forStyle(style)
            let surfaces = [p.bg, p.card, p.card2].map(ReaderDarkColorMath.RGB.init(hex:))
            let inks = [p.ink, p.text, p.dim, p.link, p.visitedLink].map(ReaderDarkColorMath.RGB.init(hex:))
            for s in surfaces {
                #expect(ReaderDarkColorMath.relativeLuminance(s) < 0.08, "\(style) surface should be dark")
                for ink in inks {
                    let ratio = ReaderDarkColorMath.contrastRatio(ink, s)
                    #expect(ratio >= 4.5, "\(style) ink \(ink.cssHex) on \(s.cssHex) ratio \(ratio) < 4.5")
                }
            }
        }
    }

    // MARK: - Synthetic Data-URI Images (Zero Network, Zero Personal Data)

    /// Encodes a synthetic RGBA bitmap generated pixel-by-pixel into a `data:image/png;base64,...` URL.
    static func syntheticPNGDataURI(width: Int, height: Int, pixel: (Int, Int) -> (UInt8, UInt8, UInt8, UInt8)) throws -> String {
        let rep = try #require(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: width * 4, bitsPerPixel: 32
        ))
        guard let ptr = rep.bitmapData else { throw POSIXError(.ENOMEM) }
        for y in 0..<height {
            for x in 0..<width {
                let (r, g, b, a) = pixel(x, y)
                let off = y * rep.bytesPerRow + x * 4
                ptr[off] = r; ptr[off + 1] = g; ptr[off + 2] = b; ptr[off + 3] = a
            }
        }
        let png = try #require(rep.representation(using: .png, properties: [:]))
        return "data:image/png;base64," + png.base64EncodedString()
    }

    /// Opaque colourful synthetic photo: bright orange-red left half, vivid sky-blue right half.
    static func syntheticPhotoURI() throws -> String {
        try syntheticPNGDataURI(width: 80, height: 48) { x, _ in
            x < 40 ? (230, 82, 34, 255) : (42, 148, 224, 255)
        }
    }

    /// Transparent dark logo: dark charcoal emblem on transparent background (would vanish on dark without backing).
    static func syntheticDarkLogoURI() throws -> String {
        try syntheticPNGDataURI(width: 96, height: 32) { x, y in
            let inMark = (x >= 10 && x <= 86 && y >= 10 && y <= 22)
            return inMark ? (18, 20, 24, 255) : (0, 0, 0, 0)
        }
    }

    /// Transparent white logo: crisp white emblem on transparent background (must stay transparent on dark).
    static func syntheticWhiteLogoURI() throws -> String {
        try syntheticPNGDataURI(width: 96, height: 32) { x, y in
            let inMark = (x >= 10 && x <= 86 && y >= 10 && y <= 22)
            return inMark ? (248, 250, 252, 255) : (0, 0, 0, 0)
        }
    }

    static func syntheticLightEmailHTML(photo: String, darkLogo: String, whiteLogo: String) -> String {
        """
        <table id="outer" width="100%" bgcolor="#f4f5f7" cellpadding="16" cellspacing="0" style="background-color:#f4f5f7; font-family:-apple-system,sans-serif;">
          <tr><td align="center">
            <table id="card" width="600" bgcolor="#ffffff" cellpadding="20" cellspacing="0" style="background-color:#ffffff; border:1px solid #e5e7eb; border-radius:8px;">
              <tr>
                <td id="hdr" bgcolor="#f3f4f6" style="background-color:#f3f4f6; border-bottom:1px solid #d1d5db;">
                  <img id="dark-logo" src="\(darkLogo)" alt="Northwind Logo" width="96" height="32">
                  <img id="white-logo" src="\(whiteLogo)" alt="Northwind Light Mark" width="96" height="32">
                  <h1 id="title" style="color:#111111; font-size:20px; margin:8px 0 0 0;">Quarterly Dispatch</h1>
                </td>
              </tr>
              <tr>
                <td style="background-color:#ffffff; color:#222222;">
                  <p id="p-black" style="color:#000000 !important;">Primary body text with forced inline black.</p>
                  <p id="p-muted" style="color:#666666;">Secondary muted note in medium grey.</p>
                  <p id="p-faint" style="color:#888888;">Fine print footer grey text.</p>
                  <p id="p-alert" style="color:#991b1b;">Deadline reminder in dark crimson.</p>
                  <p id="p-ok" style="color:#166534;">Confirmed status in dark forest green.</p>
                  <p><font id="legacy-font" color="#1a1a1a">Legacy font tag text.</font></p>
                  <p><a id="inline-link" href="https://example.test/details" style="color:#0044aa;">Read full schedule</a></p>

                  <div id="callout-info" style="background-color:#eff6ff; border-left:4px solid #2563eb; padding:12px; margin:12px 0; color:#1e3a8a;">
                    Schedule update: check-in opens at 08:30.
                  </div>
                  <div id="callout-warn" style="background-color:#fef9c3; border:1px solid #fde047; padding:12px; margin:12px 0; color:#713f12;">
                    Weather advisory: bring a waterproof coat.
                  </div>

                  <p><img id="photo" src="\(photo)" alt="Harbour view" width="160" height="96"></p>

                  <table cellpadding="0" cellspacing="8" style="margin-top:12px;">
                    <tr>
                      <td id="cta-blue-cell" bgcolor="#2563eb" style="background-color:#2563eb; border-radius:6px; padding:10px 18px;">
                        <a id="cta-blue" href="https://example.test/confirm" style="color:#ffffff; text-decoration:none; font-weight:600;">Confirm booking</a>
                      </td>
                      <td id="cta-green-cell" bgcolor="#16a34a" style="background-color:#16a34a; border-radius:6px; padding:10px 18px;">
                        <a id="cta-green" href="https://example.test/approve" style="color:#ffffff; text-decoration:none; font-weight:600;">Approve order</a>
                      </td>
                      <td id="cta-red-cell" bgcolor="#dc2626" style="background-color:#dc2626; border-radius:6px; padding:10px 18px;">
                        <a id="cta-red" href="https://example.test/cancel" style="color:#ffffff; text-decoration:none; font-weight:600;">Cancel</a>
                      </td>
                      <td id="cta-yellow-cell" bgcolor="#facc15" style="background-color:#facc15; border-radius:6px; padding:10px 18px;">
                        <a id="cta-yellow" href="https://example.test/upgrade" style="color:#111111; text-decoration:none; font-weight:600;">Upgrade</a>
                      </td>
                      <td id="cta-grey-cell" bgcolor="#e5e7eb" style="background-color:#e5e7eb; border-radius:6px; padding:10px 18px;">
                        <a id="cta-grey" href="https://example.test/later" style="color:#111111; text-decoration:none;">Dismiss</a>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </td></tr>
        </table>
        """
    }

    // MARK: - Helpers

    struct AuditReport: Decodable {
        struct Sample: Decodable {
            var tag: String
            var id: String
            var fg: String
            var bg: String
            var fgLum: Double
            var bgLum: Double
            var contrast: Double
            var required: Double
        }
        var issues: [Sample]
        var samples: [Sample]
    }

    static func parseRGB(_ css: String) -> ReaderDarkColorMath.RGB? {
        let pattern = #"rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)"#
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: css, range: NSRange(css.startIndex..., in: css)),
              let rRange = Range(m.range(at: 1), in: css),
              let gRange = Range(m.range(at: 2), in: css),
              let bRange = Range(m.range(at: 3), in: css),
              let r = Double(css[rRange]), let g = Double(css[gRange]), let b = Double(css[bRange]) else { return nil }
        return ReaderDarkColorMath.RGB(r: r, g: g, b: b)
    }

    func eval(_ webView: WKWebView, _ js: String) async -> String? {
        var result: String?
        var done = false
        webView.evaluateJavaScript(js, in: nil, in: .defaultClient) { r in
            if let s = try? r.get() as? String {
                result = s
            } else if let n = try? r.get() as? NSNumber {
                result = n.stringValue
            }
            done = true
        }
        let deadline = Date().addingTimeInterval(10)
        while !done, Date() < deadline {
            ReaderWebViewTests.turnRunLoop()
            await Task.yield()
        }
        return result
    }

    func snapshot(_ webView: WKWebView) async -> NSImage? {
        let cfg = WKSnapshotConfiguration()
        cfg.rect = webView.bounds
        var captured: NSImage?
        var done = false
        webView.takeSnapshot(with: cfg) { img, _ in
            captured = img
            done = true
        }
        let deadline = Date().addingTimeInterval(10)
        while !done, Date() < deadline {
            ReaderWebViewTests.turnRunLoop()
            await Task.yield()
        }
        return captured
    }

    // MARK: - Live WKWebView Dark Mode, Contrast & Snapshot Tests

    @Test(arguments: DarkStyle.allCases)
    func syntheticLightEmailInDarkModeMeetsWCAGAAAndPreservesMediaAndButtons(_ style: DarkStyle) async throws {
        let photo = try Self.syntheticPhotoURI()
        let darkLogo = try Self.syntheticDarkLogoURI()
        let whiteLogo = try Self.syntheticWhiteLogoURI()
        let rawHTML = Self.syntheticLightEmailHTML(photo: photo, darkLogo: darkLogo, whiteLogo: whiteLogo)
        // Render through Counterphase's real mail sanitiser & document wrapper (allowsContentJavaScript stays false!).
        let doc = MessageRender.document(MailParts(html: rawHTML, plain: nil))
        let config = MessageBodyPolicy.configuration()
        #expect(!config.defaultWebpagePreferences.allowsContentJavaScript)

        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 720, height: 900), configuration: config)
        #expect(await ReaderWebView.prepare(webView, rules: BlockAllRules(store: try ReaderWebViewTests.temporaryStore())))
        let palette = ReaderDarkPalette.forStyle(style)
        ReaderDarkEngine.update(webView, dark: true, style: style, observeDynamic: false, evaluateNow: false)

        let helpers = ReaderWebViewTests()
        await helpers.load(doc.html, in: webView)

        let status = await eval(webView, ReaderDarkEngine.applyScript(palette: palette, observeDynamic: false))
        #expect(status?.hasPrefix("applied:") == true, "expected dark engine applied, got \(status ?? "nil")")

        // Give inline data: images a run-loop tick to settle if needed.
        for _ in 0..<5 { ReaderWebViewTests.turnRunLoop() }

        // 1. Automated WCAG AA contrast audit across EVERY text-bearing element in the document.
        let auditJSON = try #require(await eval(webView, "window.__cpReaderDark.auditContrast()"))
        let audit = try JSONDecoder().decode(AuditReport.self, from: Data(auditJSON.utf8))
        #expect(audit.samples.count >= 14, "expected all text elements audited, got \(audit.samples.count)")
        #expect(audit.issues.isEmpty, "WCAG AA contrast failures in \(style): \(audit.issues)")

        // No dark text left on a dark background anywhere.
        for s in audit.samples {
            #expect(!(s.fgLum < 0.20 && s.bgLum < 0.20), "dark text on dark bg: \(s)")
        }

        // 2. White/light tables and root became dark.
        let outerBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('outer')).backgroundColor") ?? ""))
        let cardBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('card')).backgroundColor") ?? ""))
        let hdrBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('hdr')).backgroundColor") ?? ""))
        #expect(ReaderDarkColorMath.relativeLuminance(outerBg) < 0.10, "outer table should be dark: \(outerBg)")
        #expect(ReaderDarkColorMath.relativeLuminance(cardBg) < 0.10, "white card table should be dark: \(cardBg)")
        #expect(ReaderDarkColorMath.relativeLuminance(hdrBg) < 0.10, "light grey header should be dark: \(hdrBg)")

        // 3. Coloured buttons kept their semantic hues and readable text.
        let blueBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('cta-blue-cell')).backgroundColor") ?? ""))
        #expect(blueBg.b > blueBg.r + 60 && blueBg.b > blueBg.g + 30, "blue CTA kept blue hue: \(blueBg)")

        let greenBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('cta-green-cell')).backgroundColor") ?? ""))
        #expect(greenBg.g > greenBg.r + 30 && greenBg.g > greenBg.b + 20, "green CTA kept green hue: \(greenBg)")

        let redBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('cta-red-cell')).backgroundColor") ?? ""))
        #expect(redBg.r > redBg.g + 70 && redBg.r > redBg.b + 70, "red CTA kept red hue: \(redBg)")

        let yellowBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('cta-yellow-cell')).backgroundColor") ?? ""))
        #expect(yellowBg.r > 200 && yellowBg.g > 160 && yellowBg.b < 80, "yellow CTA kept yellow hue: \(yellowBg)")

        // Neutral grey button darkened cleanly with light text.
        let greyBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('cta-grey-cell')).backgroundColor") ?? ""))
        #expect(ReaderDarkColorMath.relativeLuminance(greyBg) < 0.12, "neutral grey button should darken: \(greyBg)")

        // 4. Photo is NOT inverted and has no artificial backdrop.
        let photoFilter = await eval(webView, "getComputedStyle(document.getElementById('photo')).filter")
        let photoBg = await eval(webView, "getComputedStyle(document.getElementById('photo')).backgroundColor")
        #expect(photoFilter == "none", "photo must never be inverted: \(photoFilter ?? "nil")")
        #expect(photoBg == "rgba(0, 0, 0, 0)", "opaque photo must not get an artificial background: \(photoBg ?? "nil")")

        // 5. Dark transparent logo is NOT inverted and stays visible via light backing; white logo stays transparent.
        let darkLogoFilter = await eval(webView, "getComputedStyle(document.getElementById('dark-logo')).filter")
        let darkLogoBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('dark-logo')).backgroundColor") ?? ""))
        #expect(darkLogoFilter == "none", "logo must not be inverted")
        #expect(ReaderDarkColorMath.relativeLuminance(darkLogoBg) > 0.70, "dark transparent logo needs visible light backing: \(darkLogoBg)")

        let whiteLogoBg = await eval(webView, "getComputedStyle(document.getElementById('white-logo')).backgroundColor")
        #expect(whiteLogoBg == "rgba(0, 0, 0, 0)", "white transparent logo must stay transparent on dark: \(whiteLogoBg ?? "nil")")

        // 6. Real offscreen WKWebView bitmap snapshot: verify dark rendered pixels and uninverted photo pixels.
        if style == .graphite {
            let img = try #require(await snapshot(webView), "WKWebView offscreen snapshot")
            let tiff = try #require(img.tiffRepresentation)
            let rep = try #require(NSBitmapImageRep(data: tiff))
            #expect(rep.pixelsWide >= 720 && rep.pixelsHigh >= 900)
            // Sample a corner pixel on the canvas: must be genuinely dark, not white!
            let corner = try #require(rep.colorAt(x: 8, y: 8)?.usingColorSpace(.sRGB))
            let cornerRGB = ReaderDarkColorMath.RGB(r: corner.redComponent * 255, g: corner.greenComponent * 255, b: corner.blueComponent * 255)
            #expect(ReaderDarkColorMath.relativeLuminance(cornerRGB) < 0.10, "snapshot canvas must render dark: \(cornerRGB)")

            // Locate the photo's bounding rect in the viewport and verify its left half is still warm orange-red (not inverted cyan!).
            let rectJSON = try #require(await eval(webView, "JSON.stringify(document.getElementById('photo').getBoundingClientRect())"))
            struct Rect: Decodable { var left: Double; var top: Double; var width: Double; var height: Double }
            let rect = try JSONDecoder().decode(Rect.self, from: Data(rectJSON.utf8))
            let scaleX = Double(rep.pixelsWide) / Double(webView.bounds.width)
            let scaleY = Double(rep.pixelsHigh) / Double(webView.bounds.height)
            let sampleX = Int((rect.left + rect.width * 0.25) * scaleX)
            let sampleY = Int((rect.top + rect.height * 0.5) * scaleY)
            if sampleX >= 0, sampleX < rep.pixelsWide, sampleY >= 0, sampleY < rep.pixelsHigh,
               let px = rep.colorAt(x: sampleX, y: sampleY)?.usingColorSpace(.sRGB) {
                #expect(px.redComponent > 0.70 && px.blueComponent < 0.35,
                        "photo left half must stay orange-red (uninverted), got r=\(px.redComponent) g=\(px.greenComponent) b=\(px.blueComponent)")
            }

            if let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] {
                try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                let png = try #require(rep.representation(using: .png, properties: [:]))
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("reader-dark-email-\(style.rawValue).png"))
            }
        }

        // 7. Instant toggle OFF restores original white background & dark inline text without reloading!
        let disabled = await eval(webView, ReaderDarkEngine.disableScript)
        #expect(disabled == "disabled")
        let restoredCard = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('card')).backgroundColor") ?? ""))
        let restoredText = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('p-black')).color") ?? ""))
        #expect(ReaderDarkColorMath.relativeLuminance(restoredCard) > 0.90, "toggling off must restore white card: \(restoredCard)")
        #expect(ReaderDarkColorMath.relativeLuminance(restoredText) < 0.05, "toggling off must restore inline black text: \(restoredText)")
    }

    @Test func syntheticLightWebPageWithButtonsGradientsAndSVGIconsStaysReadable() async throws {
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><style>
          body { margin: 0; padding: 24px; background: #ffffff; color: #18181b; font: 15px/1.5 -apple-system, sans-serif; }
          header { background: linear-gradient(180deg, #ffffff, #f3f4f6); padding: 16px; border-bottom: 1px solid #e4e4e7; }
          .btn-primary { background: #1d4ed8; color: #ffffff; border: 0; padding: 10px 16px; border-radius: 6px; }
          .btn-warn { background: #facc15; color: #111827; border: 0; padding: 10px 16px; border-radius: 6px; }
          .btn-secondary { background: #e5e7eb; color: #111827; border: 0; padding: 10px 16px; border-radius: 6px; }
        </style></head><body>
          <header id="hdr">
            <svg id="brand-svg" width="24" height="24" viewBox="0 0 24 24"><path id="brand-path" d="M4 4h16v16H4z" fill="#111111"/></svg>
            <h1 id="h1">Synthetic Article</h1>
          </header>
          <main>
            <p id="lead" style="color:#3f3f46">A synthetic article paragraph with inline muted styling.</p>
            <button id="b-primary" class="btn-primary">Subscribe</button>
            <button id="b-warn" class="btn-warn">Try free</button>
            <button id="b-secondary" class="btn-secondary">Cancel</button>
          </main>
        </body></html>
        """
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 720, height: 600))
        let helpers = ReaderWebViewTests()
        await helpers.load(html, in: webView)

        let palette = ReaderDarkPalette.forStyle(.mocha)
        let status = await eval(webView, ReaderDarkEngine.applyScript(palette: palette, observeDynamic: true))
        #expect(status?.hasPrefix("applied:") == true)

        let auditJSON = try #require(await eval(webView, "window.__cpReaderDark.auditContrast()"))
        let audit = try JSONDecoder().decode(AuditReport.self, from: Data(auditJSON.utf8))
        #expect(audit.samples.count >= 5)
        #expect(audit.issues.isEmpty, "web page WCAG AA issues: \(audit.issues)")

        // Light CSS gradient header was darkened.
        let hdrBg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('hdr')).backgroundColor") ?? ""))
        #expect(ReaderDarkColorMath.relativeLuminance(hdrBg) < 0.12)

        // Monochrome dark SVG icon was lifted to light ink so it remains visible.
        let svgFill = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.getElementById('brand-path')).fill") ?? ""))
        #expect(ReaderDarkColorMath.relativeLuminance(svgFill) > 0.65, "dark monochrome SVG path should lift to light ink: \(svgFill)")
    }

    @Test func nativelyDarkPageIsLeftIntact() async throws {
        let html = """
        <!doctype html><html><head><meta charset="utf-8"><style>
          html, body { background: #0f172a; color: #f1f5f9; font: 15px -apple-system, sans-serif; }
        </style></head><body><p id="p">Already dark content.</p></body></html>
        """
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 500, height: 300))
        let helpers = ReaderWebViewTests()
        await helpers.load(html, in: webView)

        let status = await eval(webView, ReaderDarkEngine.applyScript(palette: .forStyle(.black), observeDynamic: false))
        #expect(status == "native-dark")
        let bg = try #require(Self.parseRGB(await eval(webView, "getComputedStyle(document.body).backgroundColor") ?? ""))
        #expect(Int(bg.r) == 15 && Int(bg.g) == 23 && Int(bg.b) == 42)
    }

    @Test func mailAndWebPaneSnapshotsRenderWithToggleInDarkAndLight() throws {
        let store = ReaderDarkModeStore(defaults: Self.isolatedDefaults())
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        let item = try #require(MailFixtures.items.first)

        for mode in [ReaderDarkMode.dark, .light] {
            store.mode = mode
            let reader = MailReaderView(item: item, model: mail, darkStore: store)
                .counterphaseTheme()
                .environment(\.colorScheme, .dark)
                .environment(\.apDarkStyle, .graphite)
                .environment(\.apStaticRendering, true)
                .frame(width: 760, height: 640)
            let renderer = ImageRenderer(content: reader)
            renderer.scale = 2
            let cg = try #require(renderer.cgImage)
            #expect(cg.width == 1520 && cg.height == 1280)
        }
    }
}
#endif
