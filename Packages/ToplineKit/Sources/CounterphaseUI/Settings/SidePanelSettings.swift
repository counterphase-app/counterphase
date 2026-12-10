// Settings for the side panel's Focus timer and Bonsai sections, under their rows in Settings → Appearance → Side
// panel (they were in Settings → Brief → Widgets and Appearance → Bonsai until 3 December 2026), and the Brief's
// Greeting card, which keeps the encouraging lines' switch.

import SwiftUI

/// Under the Focus timer row: the lengths, the chime and the Dock badge.
struct FocusTimerSettingsOptions: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 14) {
                labelled("Focus") {
                    GuidedMenu(value: "\(model.focusTools.focusMinutes) min",
                               options: FocusToolPreferences.focusChoices.map { "\($0) min" }, tint: tint) { v in
                        if let m = Int(v.prefix { $0.isNumber }) { model.focusTools.focusMinutes = m }
                    }
                }
                labelled("Break") {
                    GuidedMenu(value: "\(model.focusTools.breakMinutes) min",
                               options: FocusToolPreferences.breakChoices.map { "\($0) min" }, tint: tint) { v in
                        if let m = Int(v.prefix { $0.isNumber }) { model.focusTools.breakMinutes = m }
                    }
                }
                Spacer()
            }
            small("Chime at the end", help: "A soft chime when focus or a break ends, at your Mac's volume. Silent when the Mac is muted",
                  on: $model.focusTools.chime)
            small("Minutes on the Dock icon", help: "While the timer runs, the minutes left show on Counterphase's Dock icon",
                  on: $model.focusTools.dockBadge)
        }
        .padding(.leading, 28)
        .settingAnchor("appearance.focusTimer")
    }

    private func labelled(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.system(size: 12.5)).foregroundStyle(p.dim)
            content()
        }
    }

    private func small(_ title: String, help: String, on: Binding<Bool>) -> some View {
        HStack {
            Text(title).font(.system(size: 13)).foregroundStyle(p.text)
            Spacer()
            GuidedSwitch(title, on: on)
        }
        .apHelp(help)
    }
}

/// Under the Bonsai row: the three plants. Picking one plants it if none grows yet; your care goes with you to another.
struct BonsaiSettingsOptions: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !model.bonsai.enabled {
                GuidedNote("Nothing planted yet. Pick a tree here, or in the panel's Bonsai section.")
            }
            HStack(spacing: 12) {
                ForEach(BonsaiStyle.allCases) { style in
                    BonsaiSwatch(style: style, selected: model.bonsai.enabled && model.bonsai.style == style, tint: tint) {
                        model.bonsai.style = style
                        model.bonsai.enabled = true
                    }
                }
            }
        }
        .padding(.leading, 28)
        .settingAnchor("appearance.bonsai")
    }
}

/// Settings → Brief → Greeting: the encouraging lines.
struct GreetingSettingsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedCard {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Encouraging greetings").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    GuidedNote("Now and then the greeting says “Keep building” or “One thing at a time” instead. Never late at night.")
                }
                Spacer()
                GuidedSwitch("Encouraging greetings", on: $model.focusTools.encouraging)
            }
        }
    }
}
