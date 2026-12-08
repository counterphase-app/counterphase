// The side panel's Bonsai section (owner, 3 December 2026: moved from beside the Brief, so it is there on every tab).
// Before a tree is planted it offers the three plants (what the Brief's seedling invitation used to open); then the
// tree stands in the section, as wide as the panel allows. Click it to water it; right-click, or the ⋯ by the title,
// for another plant. The breeze and anything in the air run only while the section is open in the open panel, in the
// active window (BonsaiViews.swift).

import SwiftUI

struct BonsaiSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var extras: ExtrasModel
    var bonsai: BonsaiModel
    /// The Brief's own weather reading, when its chip has one: rain dampens the soil, snow lies on the pot.
    var weather: BriefWeather?
    @State private var width: CGFloat = 0

    private var tint: Color { bonsai.preferences.style == .cherry && bonsai.showing != nil ? ChipHue.coral.color(p) : ChipHue.green.color(p) }

    var body: some View {
        let folded = extras.isFolded(.bonsai)
        VStack(alignment: .leading, spacing: 8) {
            ExtrasSectionHeader(section: .bonsai, count: nil, tint: tint, folded: folded, toggle: { extras.toggleFold(.bonsai) }) {
                if let style = bonsai.showing { menu(style) }
            }
            if !folded {
                if let style = bonsai.showing {
                    tree(style)
                } else {
                    picker
                }
            }
        }
    }

    private func water() {
        let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        bonsai.water(animated: BonsaiMotion.pours(BonsaiConditions(reduceMotion: reduceMotion, lowPower: lowPower)))
    }

    private func hide() { extras.setShown(.bonsai, false) }

    private func tree(_ style: BonsaiStyle) -> some View {
        let scale = BonsaiLayout.panelScale(width: width)
        let tile = CGSize(width: BonsaiLayout.tile.width * scale, height: BonsaiLayout.tile.height * scale)
        return BonsaiTreeView(model: bonsai, style: style, weather: BonsaiWeather(weather), tile: tile, hide: hide)
            .frame(maxWidth: .infinity)
            .padding(.top, 6).padding(.bottom, 2)
            .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(tint.opacity(p.isDark ? 0.07 : 0.05)))
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .contentShape(Rectangle())
            .pointerStyle(.link)
            .onTapGesture(perform: water)
            .contextMenu { items(style) }
    }

    @ViewBuilder private func items(_ style: BonsaiStyle) -> some View {
        Button("Water the \(style.name)", action: water)
        Divider()
        Menu("Plant") {
            ForEach(BonsaiStyle.allCases) { s in
                Toggle(s.title, isOn: Binding(get: { s == style }, set: { if $0 { bonsai.choose(s) } }))
            }
        }
        if let open = bonsai.openSettings {
            Button("Settings…") { open() }
        }
        Divider()
        Button("Hide Bonsai", action: hide)
    }

    @ViewBuilder private func menu(_ style: BonsaiStyle) -> some View {
        let label = Image(systemName: "ellipsis").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint)
            .frame(width: 22, height: 18).contentShape(Rectangle())
        if staticRendering {
            label
        } else {
            Menu { items(style) } label: { label }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .apHelp("Water it, choose another tree, or hide the section")
                .accessibilityLabel(Text("Bonsai options"))
        }
    }

    /// Not planted yet: the three trees to pick from, a few tips, and a quiet way to put the section away.
    private var picker: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(BonsaiText.pickTitle).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                Text(BonsaiText.pickLine).font(.system(size: 12)).foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            BonsaiPicker(model: bonsai).frame(maxWidth: .infinity)
            VStack(alignment: .leading, spacing: 3) {
                ForEach(BonsaiText.tips, id: \.self) { tip in
                    Label(tip, systemImage: tip.contains("water") ? "drop" : "hand.point.up.left")
                        .font(.system(size: 11)).foregroundStyle(p.faint)
                }
            }
            HStack {
                Spacer(minLength: 0)
                Button("Not now", action: hide)
                    .buttonStyle(.plain)
                    .font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim)
                    .apHelp(BonsaiText.notNowHelp)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous).fill(tint.opacity(p.isDark ? 0.07 : 0.05)))
        .overlay(RoundedRectangle(cornerRadius: APRadius.group, style: .continuous)
            .strokeBorder(tint.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
    }
}
