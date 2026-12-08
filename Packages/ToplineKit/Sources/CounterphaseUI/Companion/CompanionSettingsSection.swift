// Settings → Privacy and data → iPhone. Shown only with the developer flag (CompanionSettings.debugFlagKey); off by
// default. The owner chooses how the iPhone and this Mac connect (iCloud, Direct, or Both), and one plain line says
// which path is in use. Phase 0: the cloud path is a folder on this Mac standing in for iCloud, and the direct path is
// not built yet; the status line says both plainly.

import SwiftUI
import AppKit
import CounterphaseSync

struct CompanionSettingsSection: View {
    @Environment(\.apPalette) private var p
    var tint: Color
    @State private var on = CompanionSettings.isEnabled()
    @State private var connection = CompanionSettings.connection()
    private var status = CompanionStatus.shared

    init(tint: Color) { self.tint = tint }

    var body: some View {
        if CompanionSettings.isVisible() {
            GuidedCard {
                HStack(spacing: 6) {
                    GuidedHeading("iPhone", tint: tint)
                    InfoHover(text: "Developer preview. Each Brief is sealed with a key kept in this Mac's Keychain; actions from the phone are applied once through Mail, with the usual Undo. Nothing reaches iCloud or a phone until the iCloud set-up is done.")
                }
                Toggle(isOn: Binding(get: { on }, set: { on = $0; CompanionSettings.setEnabled($0) })) {
                    Text("Share the Brief with the iPhone companion").font(.system(size: 13)).foregroundStyle(p.text)
                }
                .toggleStyle(.switch)
                if on {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Connection").font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                        ForEach(CompanionConnection.allCases) { c in
                            Button { choose(c) } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: connection == c ? "largecircle.fill.circle" : "circle")
                                        .foregroundStyle(connection == c ? tint : p.faint)
                                    Text(c.title).font(.system(size: 13)).foregroundStyle(p.text)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .help(c.help)
                        }
                    }
                    HStack(spacing: 6) {
                        Circle().fill(status.line.hasPrefix("Connected") || status.line.hasPrefix("Using") ? p.today : p.faint)
                            .frame(width: 7, height: 7)
                        Text(status.line).font(.system(size: 12.5)).foregroundStyle(p.dim)
                    }
                    HStack(spacing: 12) {
                        PillButton("Show folder", primary: tint) {
                            let url = CompanionSettings.folder()
                            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
                            NSWorkspace.shared.activateFileViewerSelecting([url])
                        }
                        GuidedNote("Sealed files only; they cannot be read without this Mac's key.")
                    }
                }
            }
        }
    }

    private func choose(_ c: CompanionConnection) {
        guard c != connection else { return }
        connection = c
        CompanionSettings.setConnection(c)
    }
}
