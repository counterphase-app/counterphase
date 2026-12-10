// Native switches (proposal 2026-12-09 §3, items 10–11): GuidedSwitch carries a spoken label, takes the accent
// unless a caller asks for amber, and draws a capsule the size of the small native switch in screenshots.

import Testing
import SwiftUI
import AppKit
@testable import CounterphaseUI

@MainActor @Suite struct GuidedSwitchTests {
    private func render(_ view: some View) throws -> CGImage {
        let content = view.counterphaseTheme().environment(\.apStaticRendering, true).fixedSize()
        let renderer = ImageRenderer(content: content)
        renderer.scale = 1
        return try #require(renderer.cgImage)
    }

    @Test func carriesItsSpokenLabelAndDefaultsToTheAccent() {
        let plain = GuidedSwitch("Mark read when I open a mail", on: .constant(true))
        #expect(plain.label == "Mark read when I open a mail")
        #expect(plain.tint == nil)
    }

    @Test func amberOnlyWhenTheCallerAsks() {
        let weather = GuidedSwitch("Weather", tint: ConsentBox.warm, on: .constant(false))
        #expect(weather.tint == ConsentBox.warm)
    }

    @Test func drawnFallbackMatchesTheSmallNativeSwitch() throws {
        for on in [true, false] {
            let image = try render(GuidedSwitch("Weather", on: .constant(on)))
            #expect(image.width == Int(GuidedSwitch.drawnSize.width))
            #expect(image.height == Int(GuidedSwitch.drawnSize.height))
        }
    }

    @Test func switchRowRendersOnOffDisabledAndWithANote() throws {
        let rows = VStack(alignment: .leading, spacing: 8) {
            GuidedSwitchRow("Check for updates automatically", on: .constant(true))
            GuidedSwitchRow("Download and install automatically", on: .constant(false)).padding(.leading, 18).disabled(true)
            GuidedSwitchRow("Accept unsigned updates", tint: ConsentBox.warm, size: 12.5, on: .constant(true))
            GuidedSwitchRow("Open links in Counterphase", note: "Off: links open in your default browser.", on: .constant(true))
        }
        .frame(width: 420)
        let image = try render(rows)
        #expect(image.width == 420)
        #expect(image.height > 4 * Int(GuidedSwitch.drawnSize.height))
    }

    @Test func convertedCardsRenderInScreenshots() throws {
        _ = try render(ReadingLinksCard(tint: .blue).frame(width: 560))
        _ = try render(FeedVideoSettingCard(tint: .blue).frame(width: 560))
        _ = try render(XAvatarSettingCard(tint: .blue).frame(width: 560))
    }
}
