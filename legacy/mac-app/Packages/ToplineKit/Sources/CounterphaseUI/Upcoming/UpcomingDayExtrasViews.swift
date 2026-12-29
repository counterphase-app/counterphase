// The weather and holidays on a day column's header (UpcomingExtras.swift): quiet, one line, details on hover.
// Full day: "☁ 9° / 4° Light rain", or on a trip "☁ London 9° · ☀ Lisbon 17°", and the day's holidays as small
// chips under the title. Summary: the symbol and the high, and one line of holidays. Sliver: the symbol and the high.

import SwiftUI
import CounterphaseCore

struct DayWeatherLabel: View {
    @Environment(\.apPalette) private var p
    var weather: DayWeather
    var zoom: UpcomingZoom

    var body: some View {
        Group {
            switch zoom {
            case .full: full
            case .summary:
                ViewThatFits(in: .horizontal) { named(size: 11.5); compact(size: 11.5) }
            case .sliver: sliver
            }
        }
        .apHelp(weather.help)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(weather.spoken))
    }

    /// Tinted, not multicolour: a multicolour cloud is white and vanishes on a light card.
    private func symbol(_ f: DayForecast, size: CGFloat) -> some View {
        Image(systemName: f.symbol).symbolRenderingMode(.hierarchical).font(.system(size: size))
            .foregroundStyle(WeatherTint.colour(f.code, p))
    }

    @ViewBuilder private var full: some View {
        if weather.isTrip, let a = weather.awayForecast, let name = weather.awayName {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) {
                    if let h = weather.home { place(weather.homeName, h, size: 12.5) }
                    Text("·").foregroundStyle(p.faint)
                    place(name, a, size: 12.5)
                }
                HStack(spacing: 6) {
                    if let h = weather.home { symbol(h, size: 12); Text(h.highText) }
                    Text("·").foregroundStyle(p.faint)
                    symbol(a, size: 12); Text(name).lineLimit(1); Text(a.highText)
                }
                HStack(spacing: 4) { symbol(a, size: 12); Text(a.highText) }
            }
            .font(.system(size: 12.5).monospacedDigit()).foregroundStyle(p.dim)
        } else if let h = weather.home ?? weather.awayForecast {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 5) { symbol(h, size: 12.5); Text(h.rangeText); Text(h.condition).foregroundStyle(p.faint).lineLimit(1) }
                HStack(spacing: 5) { symbol(h, size: 12.5); Text(h.rangeText) }
                HStack(spacing: 4) { symbol(h, size: 12.5); Text(h.highText) }
            }
            .font(.system(size: 12.5).monospacedDigit()).foregroundStyle(p.dim)
        }
    }

    private func place(_ name: String, _ f: DayForecast, size: CGFloat) -> some View {
        HStack(spacing: 4) {
            symbol(f, size: size - 0.5)
            Text(name).lineLimit(1)
            Text(f.highText)
        }
    }

    /// "☁ 9° · ☀ Lisbon 17°" in a summary column, when it fits.
    @ViewBuilder private func named(size: CGFloat) -> some View {
        HStack(spacing: 3) {
            if let h = weather.home { symbol(h, size: size); Text(h.highText) }
            if let a = weather.awayForecast, let name = weather.awayName {
                if weather.home != nil { Text("·").foregroundStyle(p.faint) }
                symbol(a, size: size); Text(name); Text(a.highText)
            } else if let h = weather.home {
                Text(h.condition).foregroundStyle(p.faint)
            }
        }
        .font(.system(size: size).monospacedDigit()).foregroundStyle(p.dim).lineLimit(1).fixedSize()
    }

    @ViewBuilder private func compact(size: CGFloat) -> some View {
        HStack(spacing: 3) {
            if let h = weather.home { symbol(h, size: size); Text(h.highText) }
            if let a = weather.awayForecast {
                if weather.home != nil { Text("·").foregroundStyle(p.faint) }
                symbol(a, size: size); Text(a.highText)
            }
        }
        .font(.system(size: size).monospacedDigit()).foregroundStyle(p.dim).fixedSize()
    }

    @ViewBuilder private var sliver: some View {
        if let h = weather.home ?? weather.awayForecast {
            VStack(spacing: 1) {
                symbol(h, size: 11)
                Text(h.highText).font(.system(size: 10.5).monospacedDigit()).foregroundStyle(p.dim)
            }
        }
    }
}

/// Sun amber, rain blue, storms violet, the rest the secondary ink.
enum WeatherTint {
    static func colour(_ code: Int, _ p: APPalette) -> Color {
        switch code {
        case 0, 1: ChipHue.amber.color(p)
        case 51...67, 80...82: ChipHue.blue.color(p)
        case 95...99: ChipHue.violet.color(p)
        default: p.dim
        }
    }
}

enum OccasionStyle {
    static func colour(_ c: OccasionCategory, _ p: APPalette) -> Color {
        switch c {
        case .publicHoliday: p.today
        case .festival: ChipHue.violet.color(p)
        case .occasion: p.world
        case .clocks: ChipHue.amber.color(p)
        }
    }

    /// "Christmas Day" or "Fiesta Nacional (ES)".
    static func title(_ o: Occasion) -> String { o.country.map { "\(o.name) (\($0))" } ?? o.name }

    static func help(_ o: Occasion) -> String {
        [title(o), o.detail].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// The full day's holidays: small chips in a row, wrapping never; extras fold into "+N".
struct OccasionChips: View {
    @Environment(\.apPalette) private var p
    var occasions: [Occasion]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(occasions)
            row(Array(occasions.prefix(2)), more: occasions.count - 2)
            row(Array(occasions.prefix(1)), more: occasions.count - 1)
        }
    }

    private func row(_ list: [Occasion], more: Int = 0) -> some View {
        HStack(spacing: 6) {
            ForEach(list) { o in chip(o) }
            if more > 0 {
                Text("+\(more)").font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.faint)
                    .apHelp(occasions.dropFirst(list.count).map(OccasionStyle.help).joined(separator: "\n"))
            }
        }
        .fixedSize()
    }

    private func chip(_ o: Occasion) -> some View {
        HStack(spacing: 4) {
            Image(systemName: o.category.symbol).font(.system(size: 10, weight: .semibold)).foregroundStyle(OccasionStyle.colour(o.category, p))
            Text(OccasionStyle.title(o)).font(.system(size: 11.5, weight: .medium)).foregroundStyle(p.dim).lineLimit(1)
        }
        .padding(.horizontal, 7).padding(.vertical, 2)
        .background(Capsule().fill(p.card2))
        .overlay(Capsule().strokeBorder(p.line, lineWidth: 0.5))
        .apHelp(OccasionStyle.help(o))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(OccasionStyle.help(o)))
    }
}

/// A summary column's holidays: one quiet line.
struct OccasionLine: View {
    @Environment(\.apPalette) private var p
    var occasions: [Occasion]

    var body: some View {
        if let first = occasions.first {
            HStack(spacing: 4) {
                Image(systemName: first.category.symbol).font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(OccasionStyle.colour(first.category, p))
                Text(occasions.map(\.name).joined(separator: ", ")).font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1)
            }
            .apHelp(occasions.map(OccasionStyle.help).joined(separator: "\n"))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(occasions.map(OccasionStyle.help).joined(separator: ", ")))
        }
    }
}

/// A sliver's holiday: the first one's symbol.
struct OccasionMark: View {
    @Environment(\.apPalette) private var p
    var occasions: [Occasion]

    var body: some View {
        if let first = occasions.first {
            Image(systemName: first.category.symbol).font(.system(size: 9.5, weight: .semibold))
                .foregroundStyle(OccasionStyle.colour(first.category, p))
                .apHelp(occasions.map(OccasionStyle.help).joined(separator: "\n"))
                .accessibilityLabel(Text(occasions.map(\.name).joined(separator: ", ")))
        }
    }
}
