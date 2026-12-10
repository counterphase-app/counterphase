// Settings → Appearance: System / Light / Dark, which dark style, the left menu's order, and the side panel's sections
// with the focus timer's and the bonsai's options under their rows. Changes apply to every window at once.

import SwiftUI

struct AppearancePane: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    var body: some View {
        GuidedTitle(symbol: "circle.lefthalf.filled", title: "Appearance",
                    subtitle: "Light, dark, or follow your Mac. Mail text always stays on white, as senders intend.", tint: tint).settingAnchor("pane.appearance")
        GuidedCard {
            GuidedHeading("Appearance", tint: tint)
            HStack(spacing: 12) {
                ForEach(AppearanceMode.allCases) { mode in
                    ThemeSwatch(title: mode.title, palettes: swatches(mode), selected: model.appearance.mode == mode, tint: tint) {
                        model.appearance.mode = mode
                    }
                }
            }
        }
        .settingAnchor("appearance.mode")
        GuidedCard {
            GuidedHeading("Dark style", tint: tint)
            GuidedNote(model.appearance.mode == .light
                       ? "Used when Appearance is Dark, or System while your Mac is dark."
                       : "How Counterphase looks in dark mode.")
            HStack(spacing: 12) {
                ForEach(DarkStyle.allCases) { style in
                    ThemeSwatch(title: style.title, subtitle: style.blurb, palettes: [.forDarkStyle(style)],
                                selected: model.appearance.darkStyle == style, tint: tint) {
                        model.appearance.darkStyle = style
                    }
                }
            }
        }
        .settingAnchor("appearance.darkStyle")
        GuidedCard {
            GuidedHeading("Reading typography", tint: tint)
            GuidedNote("Applies to Mail messages, Feed articles and Focus reading.")
            ReadingTypographySettings(store: .shared, tint: tint)
        }
        .settingAnchor("appearance.typography")
        GuidedCard {
            HStack(spacing: 10) {
                GuidedHeading("Sidebar", tint: tint)
                Spacer(minLength: 0)
                Button("Reset order") { withAnimation(.snappy(duration: 0.2)) { model.resetSidebar() } }
                    .buttonStyle(.plain).font(.system(size: 12, weight: .medium))
                    .foregroundStyle(model.sidebar.isStandard ? p.faint : tint)
                    .disabled(model.sidebar.isStandard)
                    .apHelp("Back to Brief, Mail, Agenda, Agents, Feeds, Reading list.")
            }
            GuidedNote("The tabs on the left, in the order you like. The number keys follow it: the top tab is 1. In the window, drag a tab or right-click it to move it.")
            VStack(alignment: .leading, spacing: 6) {
                let ordered = model.sidebar.ordered
                ForEach(Array(ordered.enumerated()), id: \.element) { i, tab in
                    HStack(spacing: 10) {
                        APIconView(icon: tab.icon, size: 12, color: tab.tint(p))
                            .frame(width: 20, height: 20)
                            .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(tab.tint(p).opacity(0.15)))
                        Text(tab.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                        if tab == .agents {
                            Text("once an agent is connected").font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        if i < 9 { KeyHint(key: String(i + 1)) }
                        HStack(spacing: 2) {
                            orderButton("chevron.up", "Move \(tab.title) up", enabled: i > 0) { model.moveSidebarTab(tab, .up) }
                            orderButton("chevron.down", "Move \(tab.title) down", enabled: i < ordered.count - 1) {
                                model.moveSidebarTab(tab, .down)
                            }
                        }
                    }
                }
            }
        }
        .settingAnchor("appearance.sidebar")
        GuidedCard {
            GuidedHeading("Side panel", tint: tint)
            GuidedNote("The panel on the right, on every tab (] or the button at the top right). Choose what it holds and in which order; in the panel, “Add a section…” at the foot adds one, and the ⋯ on a title moves or hides it. Clocks, weather elsewhere, rates, countdowns and flights live here.")
            VStack(alignment: .leading, spacing: 10) {
                let ordered = model.extras.ordered
                ForEach(ordered) { s in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 10) {
                            Image(systemName: s.symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(tint).frame(width: 18)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(s.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                                Text(s.help).font(.system(size: 11.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 8)
                            HStack(spacing: 2) {
                                orderButton("chevron.up", "Move \(s.title) up", enabled: s != ordered.first) {
                                    model.extras.order = ExtrasModel.moved(model.extras.ordered, s, .up)
                                }
                                orderButton("chevron.down", "Move \(s.title) down", enabled: s != ordered.last) {
                                    model.extras.order = ExtrasModel.moved(model.extras.ordered, s, .down)
                                }
                            }
                            GuidedSwitch("Show \(s.title) in the side panel", on: Binding(get: { !model.extras.hidden.contains(s) }, set: { on in
                                model.extras.hidden.removeAll { $0 == s }
                                if !on { model.extras.hidden.append(s) }
                            }))
                        }
                        .apHelp(s.help)
                        if !model.extras.hidden.contains(s) {
                            switch s {
                            case .focusTimer: FocusTimerSettingsOptions(model: model, tint: tint)
                            case .bonsai: BonsaiSettingsOptions(model: model, tint: tint)
                            case .clocks, .weather, .markets, .countdowns, .trips:
                                if let g = s.glance { GlanceItemsSettings(model: model, glance: g, tint: tint) }
                            default: EmptyView()
                            }
                        }
                    }
                }
            }
        }
        .settingAnchor("appearance.sidePanel")
    }

    private func orderButton(_ symbol: String, _ help: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: { withAnimation(.snappy(duration: 0.2), action) }) {
            Image(systemName: symbol).font(.system(size: 10, weight: .semibold))
                .foregroundStyle(enabled ? p.dim : p.faint.opacity(0.5))
                .frame(width: 22, height: 22).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!enabled)
        .apHelp(help).accessibilityLabel(help)
    }

    private func swatches(_ mode: AppearanceMode) -> [APPalette] {
        switch mode {
        case .system: [.light, .forDarkStyle(model.appearance.darkStyle)]
        case .light: [.light]
        case .dark: [.forDarkStyle(model.appearance.darkStyle)]
        }
    }
}

/// A small picture of a palette (or two, split diagonally for System) with a title under it.
struct ThemeSwatch: View {
    @Environment(\.apPalette) private var p
    var title: String
    var subtitle: String?
    var palettes: [APPalette]
    var selected: Bool
    var tint: Color
    var select: () -> Void

    var body: some View {
        Button(action: select) {
            VStack(alignment: .leading, spacing: 8) {
                ZStack {
                    if let first = palettes.first { MiniWindow(palette: first) }
                    if palettes.count > 1 {
                        MiniWindow(palette: palettes[1]).mask(DiagonalHalf())
                    }
                }
                .frame(height: 84)
                .clipShape(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                    .strokeBorder(selected ? tint : p.line, lineWidth: selected ? 2 : 1))
                HStack(spacing: 6) {
                    RadioMark(on: selected, tint: tint)
                    Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                }
                if let subtitle {
                    Text(subtitle).font(.system(size: 12)).foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// A sketch of the window in a palette: menu column, two cards, the section colours and the voice.
private struct MiniWindow: View {
    var palette: APPalette

    var body: some View {
        let q = palette
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 5) {
                ForEach([q.voice, q.mail, q.today], id: \.self) { c in
                    RoundedRectangle(cornerRadius: 2).fill(c).frame(width: 14, height: 5)
                }
                Spacer(minLength: 0)
            }
            .padding(7)
            .frame(width: 30)
            .frame(maxHeight: .infinity)
            .background(q.card2)
            Rectangle().fill(q.line).frame(width: 1)
            VStack(alignment: .leading, spacing: 6) {
                card(q, accent: q.voice, wide: true)
                card(q, accent: q.mail, wide: false)
            }
            .padding(8)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(q.background)
        }
    }

    private func card(_ q: APPalette, accent: Color, wide: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 4) {
                Circle().fill(accent).frame(width: 7, height: 7)
                RoundedRectangle(cornerRadius: 1.5).fill(q.ink).frame(width: wide ? 40 : 30, height: 4)
            }
            RoundedRectangle(cornerRadius: 1.5).fill(q.faint).frame(width: wide ? 56 : 44, height: 3)
        }
        .padding(6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(q.card))
        .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(q.line, lineWidth: 0.5))
    }
}

/// The lower-right triangle, for the System swatch's dark half.
private struct DiagonalHalf: Shape {
    func path(in r: CGRect) -> Path {
        Path { p in
            p.move(to: CGPoint(x: r.maxX, y: r.minY))
            p.addLine(to: CGPoint(x: r.maxX, y: r.maxY))
            p.addLine(to: CGPoint(x: r.minX, y: r.maxY))
            p.closeSubpath()
        }
    }
}

/// One of the three plants: its picture (held still, at midday), its name, and a tick on the one you grow.
struct BonsaiSwatch: View {
    @Environment(\.apPalette) private var p
    var style: BonsaiStyle
    var selected: Bool
    var tint: Color
    var toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            VStack(alignment: .leading, spacing: 8) {
                BonsaiPicture(scene: BonsaiScene(style: style, growth: 5, dark: p.isDark))
                    .frame(height: 84)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.background))
                    .overlay(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous)
                        .strokeBorder(selected ? tint : p.line, lineWidth: selected ? 2 : 1))
                HStack(spacing: 6) {
                    Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                        .font(.system(size: 15)).foregroundStyle(selected ? tint : p.faint)
                        .accessibilityHidden(true)
                    Text(style.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                }
                Text(style.blurb).font(.system(size: 12)).foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(selected ? "The one you grow." : "Grow this one instead. Your care goes with you.")
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// Settings → Appearance → Reading typography: typeface, text size and line spacing across Mail, Feeds and Focus.
private struct ReadingTypographySettings: View {
    @Environment(\.apPalette) private var p
    @Bindable var store: ReadingStyleStore
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Text("Typeface").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim).frame(width: 82, alignment: .leading)
                ChipPicker(
                    options: ReadingStyle.Face.allCases.map { ($0, $0.label) },
                    selection: $store.style.face,
                    tint: tint
                )
            }
            HStack(spacing: 12) {
                Text("Text size").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim).frame(width: 82, alignment: .leading)
                HStack(spacing: 8) {
                    Button { store.style.size = max(ReadingStyle.sizes.lowerBound, store.style.size - 1) } label: {
                        Text("A−").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.text)
                            .padding(.horizontal, 9).padding(.vertical, 4)
                            .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.style.size <= ReadingStyle.sizes.lowerBound)
                    Text("\(Int(store.style.size)) pt")
                        .font(.system(size: 12.5, weight: .semibold).monospacedDigit())
                        .foregroundStyle(p.ink)
                        .frame(width: 44)
                    Button { store.style.size = min(ReadingStyle.sizes.upperBound, store.style.size + 1) } label: {
                        Text("A+").font(.system(size: 12, weight: .semibold)).foregroundStyle(p.text)
                            .padding(.horizontal, 9).padding(.vertical, 4)
                            .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
                    }
                    .buttonStyle(.plain)
                    .disabled(store.style.size >= ReadingStyle.sizes.upperBound)
                }
            }
            HStack(spacing: 12) {
                Text("Line spacing").font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.dim).frame(width: 82, alignment: .leading)
                ChipPicker(
                    options: ReadingStyle.Spacing.allCases.map { ($0, $0.label) },
                    selection: $store.style.spacing,
                    tint: tint
                )
                Spacer(minLength: 0)
                if store.style != ReadingStyle() {
                    Button("Reset") { store.style = ReadingStyle() }
                        .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(tint)
                }
            }
        }
    }
}
