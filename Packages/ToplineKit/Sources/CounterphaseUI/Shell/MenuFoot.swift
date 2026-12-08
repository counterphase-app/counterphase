// R2-D: the sidebar foot. A labelled Settings gear, the model chip (with Download when GLiNER is missing), faults that
// must not be missed, and the sync status as one quiet line. The old toggles live in Settings and the View menu.

import SwiftUI

struct MenuFoot: View {
    @Environment(\.apPalette) private var p
    var model: ShellModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(model.faults, id: \.self) { fault in
                Text(fault).font(APType.footer).foregroundStyle(p.overdue).fixedSize(horizontal: false, vertical: true)
            }
            if let chip = model.modelChip {
                ModelChipView(chip: chip, download: model.downloadClassifier) { model.openSettings?(.models) }
            }
            SettingsGearButton { model.openSettings?(.accounts) }
            SyncLine(line: model.syncLine ?? "fixtures · nothing synced", syncNow: model.syncNow)
        }
    }
}

/// "synced 10:42" with a ↻ that syncs now: mail and every feed (Runtime/MailScheduler.swift has the schedule). The
/// explanation is on hover.
struct SyncLine: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var line: String
    var syncNow: (@MainActor () -> Void)?

    var body: some View {
        let syncing = line.hasPrefix("syncing")
        Button { syncNow?() } label: {
            HStack(spacing: 6) {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(hover ? p.ink : p.faint)
                    .symbolEffect(.rotate, isActive: syncing)
                Text(line).font(APType.footer).foregroundStyle(hover ? p.dim : p.faint).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8).padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(syncNow == nil || syncing)
        .onHover { hover = $0 }
        .help("Sync now (⇧⌘R): mail and every feed. In Mail or Feeds, ⌘R refreshes just that tab.")
        .accessibilityLabel("Sync now. \(line)")
    }
}

struct SettingsGearButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: "gearshape").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.dim)
                    .frame(width: 22, height: 22)
                    .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(p.card2))
                Text("Settings").font(APType.menu).foregroundStyle(hover ? p.ink : p.dim)
                Spacer(minLength: 0)
                KeyHint(key: "⌘,")
            }
            .padding(.horizontal, 8).padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(hover ? p.selection : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .accessibilityLabel("Settings")
    }
}

struct ModelChipView: View {
    @Environment(\.apPalette) private var p
    var chip: ModelChip
    var download: (@MainActor () -> Void)?
    var open: () -> Void

    var body: some View {
        let warn = chip.state != .ready
        let tint = warn ? p.mail : p.voice
        VStack(alignment: .leading, spacing: 6) {
            Button(action: open) {
                HStack(spacing: 6) {
                    Image(systemName: warn ? "exclamationmark.triangle.fill" : "cpu").font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(tint)
                    Text(chip.shortLabel).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.text).lineLimit(1)
                        .minimumScaleFactor(0.8).truncationMode(.middle)
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(tint.opacity(0.12)))
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(tint.opacity(0.35), lineWidth: 1))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Sorting: \(chip.classifier). Assistant: \(chip.summaries). Click for Settings → AI & Usage.")
            .accessibilityLabel("Models: \(chip.label)")
            if let w = chip.warning {
                Text(w).font(.system(size: 11)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 4)
            }
            if case .downloading(let v) = chip.state {
                ProgressBar(value: v, tint: p.mail).frame(height: 4).padding(.horizontal, 4)
            } else if chip.offersDownload, let download {
                PillButton("Download the model", primary: p.mail, compact: true, action: download)
            }
        }
    }
}

/// A thin bar drawn here so it renders in screenshots.
struct ProgressBar: View {
    @Environment(\.apPalette) private var p
    var value: Double
    var tint: Color
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(p.line)
                Capsule().fill(tint).frame(width: max(4, g.size.width * min(max(value, 0), 1)))
            }
        }
    }
}
