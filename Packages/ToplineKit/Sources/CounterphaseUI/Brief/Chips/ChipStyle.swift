// Each kind of chip has its own quiet cue (owner, 3 December 2026): a small leading glyph and, for some, a faint wash
// of a palette colour. Clocks stay neutral (a clock; a sun or moon for the time of day there), weather is sky-tinted with
// its sky now, money is amber with an arrow that turns up or down, dates and flights take Counterphase's violet. A chip
// that is loading, waiting for your OK or has a problem drops its wash, so only live values carry colour.

import SwiftUI
import CounterphaseCore

/// The colour family a chip's wash and glyph come from.
public enum ChipAccent: Sendable, Hashable {
    case neutral, sky, money, dates
}

public struct ChipStyle: Sendable, Hashable {
    /// SF Symbol shown before the label.
    public var glyph: String
    public var accent: ChipAccent
    /// The glyph's own colour when it means something (a rate up or down); nil: the accent's.
    public var glyphTint: ChipValue.Tint?

    public init(glyph: String, accent: ChipAccent, glyphTint: ChipValue.Tint? = nil) {
        self.glyph = glyph; self.accent = accent; self.glyphTint = glyphTint
    }
}

public enum ChipStyles {
    public static func style(_ d: ChipDisplay, now: Date) -> ChipStyle {
        style(spec: d.spec, value: d.value, state: d.state, now: now)
    }

    public static func style(spec: BriefChipSpec, value: ChipValue, state: ChipDisplay.State, now: Date) -> ChipStyle {
        let live = state == .ready || state == .stale
        guard live else { return ChipStyle(glyph: spec.kind.symbol, accent: .neutral) }
        switch spec.kind {
        case .clock:
            return ChipStyle(glyph: "clock", accent: .neutral)
        case .worldClock:
            let day = spec.zone.map { isDaytime(zone: $0, now: now) } ?? true
            return ChipStyle(glyph: day ? "sun.max" : "moon", accent: .neutral)
        case .weather:
            return ChipStyle(glyph: value.glyph ?? spec.kind.symbol, accent: .sky)
        case .currency:
            switch value.trend {
            case .up?: return ChipStyle(glyph: "arrow.up.right", accent: .money, glyphTint: .up)
            case .down?: return ChipStyle(glyph: "arrow.down.right", accent: .money, glyphTint: .down)
            default: return ChipStyle(glyph: "arrow.left.arrow.right", accent: .money)
            }
        case .crypto:
            return ChipStyle(glyph: spec.kind.symbol, accent: .money)
        case .stock:
            return ChipStyle(glyph: value.tint == .down ? "chart.line.downtrend.xyaxis" : "chart.line.uptrend.xyaxis", accent: .money)
        case .countdown, .flight:
            return ChipStyle(glyph: spec.kind.symbol, accent: .dates)
        }
    }

    /// 07:00 to 19:00 there counts as day.
    public static func isDaytime(zone: String, now: Date) -> Bool {
        guard let tz = TimeZone(identifier: zone) else { return true }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        return (7..<19).contains(c.component(.hour, from: now))
    }
}

extension APPalette {
    /// The accent's colour; nil for neutral.
    func chipAccent(_ a: ChipAccent) -> Color? {
        switch a {
        case .neutral: nil
        case .sky: agents
        case .money: mail
        case .dates: voice
        }
    }

    /// The faint wash a chip of this accent sits on: just enough to tell kinds apart, never a block of colour.
    func chipWash(_ a: ChipAccent) -> Color {
        chipAccent(a).map { $0.opacity(isDark ? 0.11 : 0.07) } ?? .clear
    }

    /// The hairline round a tinted chip where glass is off.
    func chipStroke(_ a: ChipAccent) -> Color? {
        chipAccent(a).map { $0.opacity(isDark ? 0.28 : 0.22) }
    }
}
