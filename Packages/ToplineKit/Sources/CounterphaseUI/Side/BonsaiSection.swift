// The side panel's Bonsai section (owner, 3 December 2026: moved from beside the Brief, so it is there on every tab).
// Before a tree is planted it offers the three plants (what the Brief's seedling invitation used to open); then the
// tree stands in the section, as wide as the panel allows. Click it to water it; right-click, or the ⋯ by the title,
// for another plant. The breeze and anything in the air run only while the section is open in the open panel, in the
// active window (BonsaiViews.swift). Companion mode (⋯ menu, off by default) adds a compact care bar under the pot.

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
                    if bonsai.preferences.pet { BonsaiCareBar(model: bonsai, tint: tint, care: care) }
                } else {
                    picker
                }
            }
        }
    }

    private var animates: Bool {
        BonsaiMotion.pours(BonsaiConditions(reduceMotion: reduceMotion, lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled))
    }

    private func water() { bonsai.water(animated: animates) }

    private func care(_ action: BonsaiCareAction) { bonsai.care(action, animated: animates) }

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
        Toggle(BonsaiText.petModeTitle, isOn: Binding(get: { bonsai.preferences.pet }, set: { bonsai.setPet($0) }))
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
                .apHelp("Water it, choose another tree, switch companion mode, or hide the section")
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

/// Companion mode's bar under the pot: Water, Mist, Trim and Sun, each with a thin gauge of what it helps, and one line
/// for its mood and streak. It reads the clock when drawn and every ten minutes, as the tree's still picture does.
struct BonsaiCareBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BonsaiModel
    var tint: Color
    var care: (BonsaiCareAction) -> Void

    var body: some View {
        if staticRendering {
            content(at: model.now())
        } else {
            TimelineView(.periodic(from: BonsaiMotion.settled(model.now()), by: BonsaiMotion.still)) { _ in content(at: model.now()) }
        }
    }

    private func content(at date: Date) -> some View {
        let v = model.vitality(at: date) ?? BonsaiVitality(hydration: 1, sunlight: 1, tidiness: 1)
        let mood = model.petMood(at: date) ?? .content
        let wanted = mood == .sleepy ? nil : BonsaiPet.wants(v)
        return VStack(spacing: 5) {
            HStack(spacing: 6) {
                ForEach(BonsaiCareAction.allCases) { action in
                    button(action, level: v.value(action), wanted: wanted == action)
                }
            }
            Text(BonsaiText.petLine(mood, wants: wanted, streak: model.streak))
                .font(.system(size: 11)).foregroundStyle(p.faint)
                .lineLimit(1)
        }
        .padding(.horizontal, 2)
    }

    private func button(_ action: BonsaiCareAction, level: Double, wanted: Bool) -> some View {
        Button { care(action) } label: {
            VStack(spacing: 4) {
                Image(systemName: action.symbol)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(wanted ? tint : p.dim)
                    .frame(height: 14)
                Capsule().fill(p.faint.opacity(0.22)).frame(width: 24, height: 3)
                    .overlay(alignment: .leading) {
                        Capsule().fill(tint.opacity(0.85)).frame(width: 24 * CGFloat(min(1, max(0, level))), height: 3)
                    }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 5)
            .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(tint.opacity(wanted ? 0.16 : 0.07)))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .pointerStyle(.link)
        .apHelp(action.help)
        .accessibilityLabel(Text(action.title))
        .accessibilityValue(Text("\(Int((level * 100).rounded())) percent"))
    }
}
