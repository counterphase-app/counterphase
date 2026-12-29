// Two quiet header menus shared by Mail, Feeds and the Brief (0.1.2): the calmness pill ("Balanced ⌄": Calm /
// Balanced / Show more, one click to switch, the same choice as Settings) and the organisation menu (an icon, plus its
// name when not the default: Important & recent / By topic / By author or source). Feeds' menu also holds
// "Show Trending in your feed" so a hidden Trending is easy to bring back.

import SwiftUI
import CounterphaseCore

/// A small capsule label used by both menus: hairline border, the tint only while hovered.
private struct ModePillLabel: View {
    @Environment(\.apPalette) private var p
    var symbol: String
    var title: String?
    var tint: Color
    var hover: Bool

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 10.5, weight: .medium))
            if let title { Text(title).font(.system(size: 11.5, weight: .medium)).lineLimit(1) }
            Image(systemName: "chevron.down").font(.system(size: 7.5, weight: .bold)).foregroundStyle(p.faint)
        }
        .foregroundStyle(hover ? p.ink : p.dim)
        .padding(.horizontal, 8).frame(height: 24)
        .background(Capsule().fill(hover ? tint.opacity(0.10) : p.card))
        .overlay(Capsule().strokeBorder(hover ? tint.opacity(0.35) : p.line))
        .contentShape(Capsule())
        .fixedSize()
    }
}

/// Calm / Balanced / Show more for one list. `key` picks the description (FeedCalmness.mailKey, .feedsKey, .briefKey).
struct CalmnessMenu: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var value: FeedCalmness
    var key: String
    var tint: Color
    var set: (FeedCalmness) -> Void

    static func symbol(_ c: FeedCalmness) -> String {
        switch c {
        case .calm: "leaf"
        case .balanced: "circle.lefthalf.filled"
        case .showMore: "list.bullet"
        }
    }

    var body: some View {
        Menu {
            ForEach(FeedCalmness.allCases, id: \.self) { c in
                Toggle(isOn: Binding(get: { value == c }, set: { if $0 { set(c) } })) {
                    Label(c.label, systemImage: Self.symbol(c))
                }
                .help(c.description(forKey: key))
            }
        } label: {
            ModePillLabel(symbol: Self.symbol(value), title: value.label, tint: tint, hover: hover)
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .onHover { hover = $0 }
        .apHelp("How much shows up front: \(value.label). \(value.description(forKey: key))")
        .accessibilityLabel(Text("Calmness: \(value.label)"))
    }
}

/// Important & recent / By topic / By author or source; `extra` adds items below a divider (Feeds: Show trending).
struct OrganizationMenu<Extra: View>: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var value: FeedOrganizationMode
    var mail: Bool
    var tint: Color
    var set: (FeedOrganizationMode) -> Void
    @ViewBuilder var extra: () -> Extra

    private func title(_ m: FeedOrganizationMode) -> String { mail ? m.mailLabel : m.label }

    var body: some View {
        Menu {
            ForEach(FeedOrganizationMode.allCases) { m in
                Toggle(isOn: Binding(get: { value == m }, set: { if $0 { set(m) } })) {
                    Label(title(m), systemImage: m.symbol)
                }
                .help(m.help)
            }
            extra()
        } label: {
            // The default shows only its icon; a chosen grouping says what it is.
            ModePillLabel(symbol: value == .importantRecent ? "line.3.horizontal.decrease" : value.symbol,
                          title: value == .importantRecent ? nil : title(value), tint: tint, hover: hover)
        }
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        .onHover { hover = $0 }
        .apHelp("Organise the list: \(title(value))")
        .accessibilityLabel(Text("Organise: \(title(value))"))
    }
}

extension OrganizationMenu where Extra == EmptyView {
    init(value: FeedOrganizationMode, mail: Bool, tint: Color, set: @escaping (FeedOrganizationMode) -> Void) {
        self.init(value: value, mail: mail, tint: tint, set: set, extra: { EmptyView() })
    }
}

/// Feeds' extra: brings Trending back (or hides it) from the organisation menu.
struct ShowTrendingToggle: View {
    @AppStorage(FeedTrendingSettings.key) private var showTrending = true

    var body: some View {
        Divider()
        Toggle(isOn: $showTrending) { Label("Show Trending in your feed", systemImage: "flame") }
    }
}
