// Liquid Glass: when it is drawn, the label colour on filled buttons, AA contrast on the eased glass tints, and an
// opt-in capture of real glass in live windows (COUNTERPHASE_GLASS_CAPTURE names a folder; ImageRenderer cannot draw glass).

import Testing
import Foundation
import SwiftUI
import AppKit
@testable import CounterphaseUI

@Suite struct GlassGateTests {
    @Test func glassNeedsALiveWindowAndTransparency() {
        #expect(!APGlass.enabled(staticRendering: true, reduceTransparency: false))
        #expect(!APGlass.enabled(staticRendering: false, reduceTransparency: true))
        #expect(APGlass.enabled(staticRendering: false, reduceTransparency: false) == APGlass.available)
        if #available(macOS 26, *) { #expect(APGlass.available) } else { #expect(!APGlass.available) }
    }

    /// Linear sRGB of a hex colour, as `Color.Resolved` gives it.
    static func linear(_ hex: UInt32) -> (Double, Double, Double) {
        func c(_ v: UInt32) -> Double {
            let x = Double(v & 0xFF) / 255
            return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4)
        }
        return (c(hex >> 16), c(hex >> 8), c(hex))
    }

    static func luminance(_ hex: UInt32) -> Double {
        let (r, g, b) = linear(hex)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    static func contrast(_ a: Double, _ b: Double) -> Double { (max(a, b) + 0.05) / (min(a, b) + 0.05) }

    /// White on the dark themes' pastel section colours was about 2:1; the button now picks ink there, white on violet.
    @Test func primaryButtonLabelPicksTheReadableInk() {
        let pastels: [UInt32] = [0x86D6C8, 0xF4BF86, 0xC6A8F8, 0x2FD0BA, 0xF7AA3C, 0xB89DFF, 0x45C7B5, 0xBBA4FF]
        for hex in pastels {
            let (r, g, b) = Self.linear(hex)
            #expect(APContrast.prefersDarkText(red: r, green: g, blue: b), "dark text on \(String(hex, radix: 16))")
            #expect(Self.contrast(Self.luminance(hex), Self.luminance(0x10141A)) >= 4.5)
        }
        let (r, g, b) = Self.linear(0x7454DC)       // light violet keeps white (5.2:1)
        #expect(!APContrast.prefersDarkText(red: r, green: g, blue: b))
    }

    /// The eased tint on a primary glass pill (the Highlight pill, Highlights while open) over the theme's ground keeps
    /// ink text at AA. Glass itself is approximated by the ground it sits on.
    @Test func easedGlassTintKeepsInkReadable() {
        let themes: [(APPalette, UInt32, UInt32)] = [
            (.light, 0xF4F6F9, 0x10141A), (.black, 0x050506, 0xF3F3F4), (.mocha, 0x1E1E2E, 0xE6EAFB), (.graphite, 0x25282F, 0xEDEFF3),
        ]
        let hues: [UInt32] = [0xE9A03B, 0x7454DC, 0xB89DFF, 0xC6A8F8, 0x8E92FF]
        for (p, ground, ink) in themes {
            let alpha = p.isDark ? 0.30 : 0.24
            for hue in hues {
                func mix(_ shift: UInt32) -> Double {
                    let a = Double((hue >> shift) & 0xFF), b = Double((ground >> shift) & 0xFF)
                    return (a * alpha + b * (1 - alpha)).rounded()
                }
                let mixed = (UInt32(mix(16)) << 16) | (UInt32(mix(8)) << 8) | UInt32(mix(0))
                let c = Self.contrast(Self.luminance(mixed), Self.luminance(ink))
                #expect(c >= 4.5, "ink on \(String(hue, radix: 16)) over \(String(ground, radix: 16)): \(c)")
            }
        }
    }
}

/// Real glass in live windows, one per theme, written as PNGs only when COUNTERPHASE_GLASS_CAPTURE names a folder.
/// Each window sits on a busy backdrop window so the glass has something to refract.
@MainActor @Suite struct GlassLiveCaptureTests {
    static let themes: [(String, Bool, DarkStyle)] = [
        ("light", false, .black), ("black", true, .black), ("mocha", true, .mocha), ("graphite", true, .graphite),
    ]

    @Test func captureLiveGlass() async throws {
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_GLASS_CAPTURE"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let saved = app.appearance
        defer { app.appearance = saved }
        for (name, dark, style) in Self.themes {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let brief = ShellModel.fixtures(tab: .brief)
            try capture(AnyView(ShellView(model: brief)), style: style, size: CGSize(width: 1320, height: 860), to: dir, "shell-brief-\(name)")
            let focus = FocusReaderModel(item: FocusFixture.item, html: FocusFixture.html, services: MemoryFocusServices(),
                                         player: SilentAmbientPlayer(), now: MailFixtures.now)
            focus.progress = 0.18
            focus.drawerOpen = true
            focus.exportStatus = "Copied 2 highlights"
            try capture(AnyView(FocusReaderView(model: focus, html: FocusFixture.html) {}), style: style,
                        size: CGSize(width: 1320, height: 860), to: dir, "focus-\(name)")
            let h = try SettingsHarness()
            h.model.pane = .models
            try capture(AnyView(CounterphaseSettingsView(model: h.model)), style: style, size: CGSize(width: 980, height: 700), to: dir,
                        "settings-\(name)")
        }
    }

    private func spin(_ seconds: Double) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.02)) }
    }

    private func capture(_ view: AnyView, style: DarkStyle, size: CGSize, to dir: String, _ name: String) throws {
        let frame = NSRect(x: 120, y: 120, width: size.width, height: size.height)
        // A busy backdrop: stripes of colour behind the window, so material and glass show what they do.
        let backdrop = NSWindow(contentRect: frame.insetBy(dx: -60, dy: -60), styleMask: .borderless, backing: .buffered, defer: false)
        backdrop.contentView = NSHostingView(rootView: LinearGradient(colors: [.orange, .pink, .blue, .teal], startPoint: .topLeading,
                                                                      endPoint: .bottomTrailing))
        let window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        backdrop.isReleasedWhenClosed = false
        window.title = "Counterphase"
        window.contentView = NSHostingView(rootView: view.counterphaseTheme().environment(\.apDarkStyle, style)
            .frame(width: size.width, height: size.height))
        backdrop.orderFrontRegardless()
        window.orderFrontRegardless()
        spin(1.2)
        let out = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png").path
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        p.arguments = ["-x", "-o", "-l\(window.windowNumber)", out]
        try p.run()
        p.waitUntilExit()
        window.orderOut(nil)
        backdrop.orderOut(nil)
        spin(0.1)
    }
}
