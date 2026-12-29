// Settings → Privacy and data → Config file: choose the folder for counterphase.toml, reveal it, and see whether the
// last save was taken. Shown only when the runtime provides a ConfigCenter in the environment.

import SwiftUI
import CounterphaseConfig

struct ConfigFileSection: View {
    @Environment(\.apPalette) private var p
    @Environment(ConfigCenter.self) private var center: ConfigCenter?
    var tint: Color

    var body: some View {
        if let center { card(center) }
    }

    private func card(_ c: ConfigCenter) -> some View {
        GuidedCard {
            GuidedHeading("Config file", tint: tint)
            GuidedNote("One file you, or an agent, can edit to change the look, section titles, Brief caps, freshness windows and favourites. It overrides Settings. Keys, consent and safety rails are not in it.")
            if let folder = c.folder {
                Text(folder.appendingPathComponent(ConfigFiles.config).path(percentEncoded: false))
                    .font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text).textSelection(.enabled).lineLimit(2)
            }
            HStack(alignment: .top, spacing: 8) {
                Circle().fill(statusColour(c)).frame(width: 9, height: 9).padding(.top, 4)
                GuidedNote(c.summary, color: c.status?.ok == false ? p.overdue : nil)
            }
            HStack(spacing: 10) {
                PillButton(c.folder == nil ? "Choose folder…" : "Change folder…", primary: tint) { c.chooseFolder() }
                if c.folder != nil {
                    PillButton("Reveal in Finder") { c.reveal() }
                    PillButton("Reload") { c.reload() }
                    PillButton("Stop using") { c.forget() }
                }
            }
        }
    }

    private func statusColour(_ c: ConfigCenter) -> Color {
        guard c.folder != nil, let s = c.status else { return p.faint }
        return s.ok ? (s.warnings.isEmpty ? p.today : p.mail) : p.overdue
    }
}
