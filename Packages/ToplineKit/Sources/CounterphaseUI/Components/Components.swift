// The building blocks every Counterphase screen shares. Three layers look different on purpose:
// what you received (ContentCard), what Counterphase says (VoiceCallout), what you can do (PillButton).

import SwiftUI

/// Icons. SF Symbols stand in for the prototype's hand-drawn strokes; the wave mark is drawn (WaveMark).
public enum APIcon: String, Sendable {
    case brief, mail, reminders, today, reply, archive, pin, later, check, open, tune, box, recent, held
    case agents, social, settings, reading, upcoming, saved, favourites

    var symbol: String {
        switch self {
        case .brief, .held: "waveform"
        case .mail: "envelope"
        case .reminders, .check: "checkmark"
        case .today: "calendar"
        case .upcoming: "calendar.day.timeline.leading"
        case .reply: "arrowshape.turn.up.left"
        case .archive: "archivebox"
        case .pin: "flag"
        case .later, .recent: "clock"
        case .open: "arrow.up.right.square"
        case .tune: "slider.horizontal.3"
        case .box: "shippingbox"
        case .agents: "sparkles"
        case .social: "globe"
        case .settings: "gearshape"
        case .reading: "book"
        case .saved: "bookmark"
        case .favourites: "star.fill"
        }
    }
}

struct APIconView: View {
    var icon: APIcon
    var size: CGFloat
    var color: Color
    var body: some View {
        if icon == .brief || icon == .held {
            WaveMark(bars: color, slash: color, cut: false).frame(width: size, height: size)
        } else {
            Image(systemName: icon.symbol)
                .font(.system(size: size * 0.82, weight: .medium))
                .foregroundStyle(color)
                .frame(width: size, height: size)
        }
    }
}

// MARK: - Content

/// A card: what you received. White with a hairline; lifted (`RowLevel`) it sits higher, with a deeper warm shadow in
/// light mode, a brighter card and stronger edge in dark mode, and the amber edge. Selected: the focus ring every list
/// shares.
public struct ContentCard<Content: View>: View {
    @Environment(\.apPalette) private var p
    var selected: Bool
    var level: RowLevel
    var edge: Bool
    var radius: CGFloat
    var padding: EdgeInsets
    @ViewBuilder var content: Content

    public static var padding: EdgeInsets { EdgeInsets(top: 16, leading: 18, bottom: 12, trailing: 18) }
    /// A lifted card's: a little more room.
    public static var liftedPadding: EdgeInsets { EdgeInsets(top: 17, leading: 19, bottom: 13, trailing: 19) }

    public init(selected: Bool = false, level: RowLevel = .standard, edge: Bool = false, radius: CGFloat = APRadius.card,
                padding: EdgeInsets = ContentCard<EmptyView>.padding, @ViewBuilder content: () -> Content) {
        self.selected = selected; self.level = level; self.edge = edge; self.radius = radius; self.padding = padding
        self.content = content()
    }

    public var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .rowSurface(RowShape(kind: .solo, radius: radius), selected: selected, palette: p, level: level, edge: edge)
    }
}

// MARK: - Voice

/// What Counterphase says: the summary and the reason, in violet with the wave mark.
public struct VoiceCallout: View {
    @Environment(\.apPalette) private var p
    var summary: String?
    var why: String?
    var pending: Bool
    /// A model is producing the summary now: shows the working dots.
    var working: Bool
    var lineLimit: Int?
    /// R2-B: the trust line for money, legal and account mail.
    var trust: String?
    /// R2-B: the smart pill and overflow, inside the callout (it is Counterphase's suggestion).
    var smart: AnyView?
    /// A standard row's lighter tint (7 December 2026); lifted rows keep `voiceBackground`.
    var soft: Bool
    /// At the foot, under a hairline: the reader's "Ask about this item…" line (Ask/ItemAskLine.swift).
    var footer: AnyView?

    /// - Parameter pending: the summary is a placeholder ("Summarising on this Mac…") and reads quieter.
    public init(summary: String?, why: String?, pending: Bool = false, working: Bool = false, lineLimit: Int? = nil,
                trust: String? = nil, smart: AnyView? = nil, soft: Bool = false, footer: AnyView? = nil) {
        self.summary = summary; self.why = why; self.pending = pending; self.working = working; self.lineLimit = lineLimit; self.trust = trust; self.smart = smart
        self.soft = soft; self.footer = footer
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 10) {
            WaveMark(bars: p.voice, slash: p.voice, cut: false)
                .frame(width: 18, height: 18)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 8) {
                if let summary, !summary.isEmpty {
                    Text(summary)
                        .font(pending ? APType.voice.italic() : APType.voice)
                        .foregroundStyle(pending ? p.dim : p.text)
                        .lineSpacing(6)        // line-height 1.5
                        .lineLimit(lineLimit)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if working { WorkingDots() }
                if let why, !why.isEmpty {
                    Text(why).font(APType.why).foregroundStyle(p.voice)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let trust, !trust.isEmpty {
                    Label(trust, systemImage: trust.hasPrefix("First") ? "exclamationmark.shield" : "checkmark.shield")
                        .font(APType.meta).foregroundStyle(trust.hasPrefix("First") ? p.text : p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let smart { smart }
                if let footer {
                    Rectangle().fill(p.voiceLine).frame(height: 1).padding(.top, 2).accessibilityHidden(true)
                    footer
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 12)
        .background(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).fill(soft ? p.voiceSoft : p.voiceBackground))
        .overlay(RoundedRectangle(cornerRadius: APRadius.voice, style: .continuous).strokeBorder(p.voiceLine.opacity(soft ? 0.6 : 1), lineWidth: 1))
        .accessibilityElement(children: smart == nil && footer == nil ? .combine : .contain)
        .accessibilityLabel(Text("Counterphase says: " + [summary, why, trust].compactMap { $0 }.joined(separator: ". ")))
    }
}

// MARK: - Actions

/// What you can do: a rounded pill with an optional icon and key hint. A pill never wraps its label: it keeps its ideal
/// width, and rows that run out of room drop the key hints first and then fold pills into `…` (`AdaptivePillRow`).
public struct PillButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apPillKeysHidden) private var keysHidden
    @Environment(\.apPillGlass) private var glass
    @State private var hover = false
    var title: String
    var icon: APIcon?
    /// An SF Symbol, used in place of `icon` (the shared action commands, `ActionCommand`).
    var symbol: String?
    var key: String?
    var primary: Color?
    var compact: Bool
    /// Shown on hover in place of the title: what the pill does, in a sentence.
    var explanation: String?
    var action: () -> Void

    /// - Parameter primary: a section colour fills the pill faintly (`.pill.primary`).
    public init(_ title: String, icon: APIcon? = nil, symbol: String? = nil, key: String? = nil, primary: Color? = nil,
                compact: Bool = false, help explanation: String? = nil, action: @escaping () -> Void) {
        self.title = title; self.icon = icon; self.symbol = symbol; self.key = key; self.primary = primary; self.compact = compact
        self.explanation = explanation; self.action = action
    }

    public var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let symbol, !compact { PillSymbol(symbol: symbol, color: primary ?? p.dim) }
                else if let icon, !compact { APIconView(icon: icon, size: 14, color: primary ?? p.dim) }
                Text(title).font(compact ? .system(size: 12 * APType.scale, weight: .medium) : APType.pill)
                    .lineLimit(1)
                    .fixedSize()
                if let key, !keysHidden, !compact { KeyCap(key) }
            }
            .foregroundStyle(hover || primary != nil ? p.ink : p.text)
            .padding(.horizontal, compact ? 9 : 11)
            .padding(.vertical, compact ? 2 : 4)
            .modifier(PillSurface(glass: glass, primary: primary, hover: hover))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .onHover { hover = $0 }
        .apHelp(helpText)
        .accessibilityLabel(Text(title))
        .accessibilityHint(key.map { Text("Key \($0)") } ?? Text(""))
    }
}

extension PillButton {
    var helpText: String {
        let base = explanation ?? title
        return key.map { "\(base) (\($0))" } ?? base
    }
}

/// A key hint drawn as a small keycap, so "." or "esc" never reads as stray punctuation.
public struct KeyCap: View {
    @Environment(\.apPalette) private var p
    var key: String
    public init(_ key: String) { self.key = key }
    public var body: some View {
        Text(key)
            .font(.system(size: 10 * APType.scale, weight: .medium, design: .rounded))
            .foregroundStyle(p.faint)
            .lineLimit(1)
            .fixedSize()
            .padding(.horizontal, 4)
            .frame(minWidth: 16, minHeight: 15)
            .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(p.background.opacity(0.7)))
            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(p.line, lineWidth: 1))
            .accessibilityHidden(true)
    }
}

/// An SF Symbol at a pill's icon size.
struct PillSymbol: View {
    var symbol: String
    var color: Color
    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 14 * 0.82, weight: .medium))
            .foregroundStyle(color)
            .frame(width: 14, height: 14)
            .accessibilityHidden(true)
    }
}

/// A pill's surface: the faint fill and hairline in content, or glass for pills that float as chrome (`apPillGlass`).
struct PillSurface: ViewModifier {
    @Environment(\.apPalette) private var p
    var glass: Bool
    var primary: Color?
    var hover: Bool

    func body(content: Content) -> some View {
        let fill = primary.map { $0.opacity(0.16) } ?? p.card2
        let stroke = primary.map { $0.opacity(0.4) } ?? (hover ? p.faint : p.line)
        if glass {
            content.apGlass(in: Capsule(), tint: primary, interactive: true, fill: fill, stroke: stroke)
        } else {
            content.background(Capsule().fill(fill)).overlay(Capsule().strokeBorder(stroke, lineWidth: 1))
        }
    }
}

private struct PillGlassKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Pills below this point float as chrome (the reader's bar, the floating Highlight pill) and may be glass.
    /// Pills in content (cards, the composer) stay solid.
    var apPillGlass: Bool {
        get { self[PillGlassKey.self] }
        set { self[PillGlassKey.self] = newValue }
    }
}

private struct PillKeysHiddenKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// Set by `AdaptivePillRow` when a row has to drop its key hints to fit.
    var apPillKeysHidden: Bool {
        get { self[PillKeysHiddenKey.self] }
        set { self[PillKeysHiddenKey.self] = newValue }
    }
}

/// One pill in an `AdaptivePillRow`, in priority order: the first pills stay longest.
public struct PillSpec: Identifiable {
    public var title: String
    public var icon: APIcon?
    /// An SF Symbol, used in place of `icon` (set by the shared commands, `ActionCommand.spec`).
    public var symbol: String?
    public var key: String?
    public var primary: Color?
    /// What the pill does, shown on hover.
    public var help: String?
    /// Why the pill cannot be used here (shown on hover, the pill greyed out); nil when it can.
    public var disabled: String?
    /// Which zone of an `ActionBar` it belongs to: the item's own verbs or Counterphase's.
    public var group: ActionGroup
    public var action: () -> Void
    public var id: String { title }
    public init(_ title: String, icon: APIcon? = nil, symbol: String? = nil, key: String? = nil, primary: Color? = nil,
                help: String? = nil, disabled: String? = nil, group: ActionGroup = .item, action: @escaping () -> Void) {
        self.title = title; self.icon = icon; self.symbol = symbol; self.key = key; self.primary = primary; self.help = help
        self.disabled = disabled; self.group = group; self.action = action
    }
}

/// How a row of pills fits: pure, so the order of what gives way is tested.
public enum PillFit {
    public struct Variant: Equatable, Hashable, Sendable {
        /// How many pills show, from the front.
        public var visible: Int
        public var keys: Bool
        /// The rest sit in the `…` menu.
        public var overflow: Bool
        public init(visible: Int, keys: Bool, overflow: Bool) { self.visible = visible; self.keys = keys; self.overflow = overflow }
    }

    /// The layouts to try, best first: every pill with its key, every pill without keys, then one pill fewer each time
    /// (lowest priority first) with the rest folded into `…`. A pill's label never wraps.
    public static func variants(count: Int, hasKeys: Bool) -> [Variant] {
        guard count > 0 else { return [] }
        var out: [Variant] = []
        if hasKeys { out.append(Variant(visible: count, keys: true, overflow: false)) }
        out.append(Variant(visible: count, keys: false, overflow: false))
        for n in stride(from: count - 1, through: 0, by: -1) { out.append(Variant(visible: n, keys: false, overflow: true)) }
        return out
    }

    /// The first variant that fits `available`, as `ViewThatFits` picks it; the last one when nothing fits.
    public static func choose(withKeys: [CGFloat], withoutKeys: [CGFloat], overflowWidth: CGFloat, spacing: CGFloat,
                              available: CGFloat) -> Variant? {
        let hasKeys = withKeys != withoutKeys
        let all = variants(count: withoutKeys.count, hasKeys: hasKeys)
        func width(_ v: Variant) -> CGFloat {
            let ws = Array((v.keys ? withKeys : withoutKeys).prefix(v.visible)) + (v.overflow ? [overflowWidth] : [])
            return ws.reduce(0, +) + spacing * CGFloat(max(ws.count - 1, 0))
        }
        return all.first { width($0) <= available } ?? all.last
    }
}

/// A row of pills that never wraps: keys go first, then the lowest-priority pills move into a `…` menu.
public struct AdaptivePillRow: View {
    @Environment(\.apStaticRendering) private var staticRendering
    var pills: [PillSpec]
    var compact: Bool
    var spacing: CGFloat

    public init(_ pills: [PillSpec], compact: Bool = false, spacing: CGFloat = 6) {
        self.pills = pills; self.compact = compact; self.spacing = spacing
    }

    public var body: some View {
        let variants = PillFit.variants(count: pills.count, hasKeys: !compact && pills.contains { $0.key != nil })
        Group {
            if staticRendering {
                // Snapshots: one render with no second pass for the choice; `ViewThatFits` picks the same variant.
                ViewThatFits(in: .horizontal) {
                    ForEach(variants, id: \.self) { v in row(v) }
                }
            } else {
                // Only the chosen variant is built (Components/FirstFit.swift).
                FirstFitRow(widths: variants.map(width)) { i in row(variants[i]) }
            }
        }
        .apHelpHost()
    }

    func row(_ v: PillFit.Variant) -> some View {
        HStack(spacing: spacing) {
            ForEach(pills.prefix(v.visible)) { s in
                PillButton(s.title, icon: s.icon, symbol: s.symbol, key: s.key, primary: s.disabled == nil ? s.primary : nil, compact: compact,
                           help: s.disabled ?? s.help, action: s.action)
                    .disabled(s.disabled != nil)
            }
            if v.overflow { PillOverflowButton(pills: Array(pills.dropFirst(v.visible)), compact: compact) }
        }
        .environment(\.apPillKeysHidden, !v.keys)
        .fixedSize()
    }

    /// The variant's width from its parts, as `row(v)` draws it (the same sum `PillFit.choose` makes).
    func width(_ v: PillFit.Variant) -> CGFloat {
        let parts = pills.prefix(v.visible).map { PillMetrics.button($0, keys: v.keys, compact: compact) }
            + (v.overflow ? [PillMetrics.overflow(compact: compact)] : [])
        return PillMetrics.row(parts, spacing: spacing)
    }
}

/// The `…` pill holding the pills a row had no room for.
struct PillOverflowButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apPillGlass) private var glass
    @State private var shown = false
    @State private var hover = false
    /// The menu's groups, with a divider between them (this item; the sender or source; lasting choices).
    var sections: [[PillSpec]]
    var compact: Bool
    /// The Counterphase verbs folded into one menu (`ActionBar`): the wave mark, voice-tinted, in place of `…`.
    var wave = false

    init(pills: [PillSpec], compact: Bool, wave: Bool = false) {
        self.sections = [pills]; self.compact = compact; self.wave = wave
    }

    init(sections: [[PillSpec]], compact: Bool, wave: Bool = false) {
        self.sections = sections.filter { !$0.isEmpty }; self.compact = compact; self.wave = wave
    }

    var pills: [PillSpec] { sections.flatMap { $0 } }

    var body: some View {
        Button { shown.toggle() } label: {
            Group {
                if wave {
                    WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 14, height: 14)
                } else {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(hover ? p.ink : p.text)
                }
            }
            .frame(width: compact ? 22 : 26, height: compact ? 16 : 18)
            .padding(.horizontal, compact ? 3 : 4)
            .padding(.vertical, compact ? 2 : 4)
            .modifier(PillSurface(glass: glass, primary: wave ? p.voice : nil, hover: hover))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .onHover { hover = $0 }
        .apHelp((wave ? "Counterphase: " : "More: ") + pills.map { s in s.key.map { "\(s.title) (\($0))" } ?? s.title }.joined(separator: ", "))
        .accessibilityLabel(Text(wave ? "More Counterphase actions" : "More item actions"))
        .popover(isPresented: $shown, arrowEdge: .bottom) {
            VStack(alignment: .leading, spacing: 2) {
                ForEach(Array(sections.enumerated()), id: \.offset) { n, section in
                if n > 0 { Divider().padding(.vertical, 3).padding(.horizontal, 6) }
                ForEach(section) { s in
                    Button { shown = false; s.action() } label: {
                        HStack(spacing: 8) {
                            if let symbol = s.symbol { PillSymbol(symbol: symbol, color: s.group == .counterphase ? p.voice : s.primary ?? p.dim) }
                            else if let icon = s.icon { APIconView(icon: icon, size: 13, color: s.primary ?? p.dim) }
                            Text(s.title).foregroundStyle(p.ink).lineLimit(1)
                            Spacer(minLength: 16)
                            if let key = s.key { KeyCap(key) }
                        }
                        .font(.system(size: 13))
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(s.disabled != nil)
                    .apHelp(s.disabled ?? ActionPill.help(s))
                }
                }
            }
            .padding(6)
            .frame(minWidth: 200)
            .environment(\.apHelpHosted, false)      // a popover is its own window: each item keeps its own tooltip
        }
    }
}

/// A small coloured label: "reply", "school", "reading".
public struct CategoryChip: View {
    @Environment(\.apPalette) private var p
    var label: String
    var hue: ChipHue
    public init(_ label: String, hue: ChipHue) { self.label = label; self.hue = hue }
    public var body: some View {
        let c = hue.color(p)
        Text(label)
            .font(APType.chip)
            .foregroundStyle(c)
            .padding(.horizontal, 8)
            .padding(.vertical, 1)
            .background(Capsule().fill(c.opacity(0.15)))
            .fixedSize()
    }
}

/// A round avatar with the sender's initials on a hue taken from the name.
public struct SenderAvatar: View {
    var name: String
    var size: CGFloat
    public init(_ name: String, size: CGFloat = 40) { self.name = name; self.size = size }
    public var body: some View {
        Text(MailPresentation.initials(name))
            .font(.system(size: size * 0.35, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(Circle().fill(Color(hue: Double(MailPresentation.hue(name)), saturation: 0.52, lightness: 0.46)))
            .accessibilityHidden(true)
    }
}

/// A section header: tinted icon tile, title, subtitle, optional trailing link.
public struct SectionHeader: View {
    @Environment(\.apPalette) private var p
    var icon: APIcon
    var title: String
    var subtitle: String
    var tint: Color
    var tileBackground: Color?
    var link: String?
    var onLink: (() -> Void)?
    @State private var hovering = false

    public init(icon: APIcon, title: String, subtitle: String, tint: Color, tileBackground: Color? = nil,
                link: String? = nil, onLink: (() -> Void)? = nil) {
        self.icon = icon; self.title = title; self.subtitle = subtitle; self.tint = tint
        self.tileBackground = tileBackground; self.link = link; self.onLink = onLink
    }

    public var body: some View {
        HStack(spacing: 12) {
            APIconView(icon: icon, size: 18, color: tint)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(tileBackground ?? tint.opacity(0.16)))
            // The explanation lives on hover: the title alone should say what the section is.
            Text(title).font(APType.sectionTitle).foregroundStyle(p.ink)
            if !subtitle.isEmpty {
                InfoHover(text: subtitle)
                    .opacity(hovering ? 1 : 0)
            }
            Spacer(minLength: 0)
            if let link {
                Button(link) { onLink?() }
                    .buttonStyle(.plain)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(tint)
                    .padding(.horizontal, 8).padding(.vertical, 4)
            }
        }
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .help(subtitle)
        .accessibilityElement(children: .combine)
        .accessibilityHint(subtitle)
        .accessibilityAddTraits(.isHeader)
    }
}

/// A small tinted icon tile beside a section title: 18 pt for standard sections, 22 pt for Feeds' lifted ones.
struct SectionTile<Glyph: View>: View {
    @Environment(\.apPalette) private var p
    var size: CGFloat
    var tint: Color
    @ViewBuilder var glyph: Glyph

    var body: some View {
        glyph
            .frame(width: size, height: size)
            .background(RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).fill(tint.opacity(p.isDark ? 0.22 : 0.15)))
            .accessibilityHidden(true)
    }
}

/// A standard section's header (7 December 2026): the small tinted tile and a 13 pt semibold title in the text
/// colour, the explanation on hover. Lifted sections keep `SectionHeader`. Mail and Feeds share the look.
struct StandardSectionHeader: View {
    @Environment(\.apPalette) private var p
    var icon: APIcon
    var title: String
    var subtitle: String
    var tint: Color
    @State private var hovering = false

    static let titleFont = Font.system(size: 13 * APType.scale, weight: .semibold)

    var body: some View {
        HStack(spacing: 8) {
            SectionTile(size: 18, tint: tint) { APIconView(icon: icon, size: 11, color: tint) }
            Text(title).font(Self.titleFont).foregroundStyle(p.text).lineLimit(1)
            if !subtitle.isEmpty { InfoHover(text: subtitle).opacity(hovering ? 1 : 0) }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 22)
        .padding(.leading, 2)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        .help(subtitle)
        .accessibilityElement(children: .combine)
        .accessibilityHint(subtitle)
        .accessibilityAddTraits(.isHeader)
    }
}

/// The dashed "nothing here" box (`.sempty`).
struct EmptyNote: View {
    @Environment(\.apPalette) private var p
    var text: String
    var body: some View {
        Text(text)
            .font(.system(size: 14))
            .foregroundStyle(p.dim)
            .padding(.vertical, 16).padding(.horizontal, 18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(p.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
    }
}

/// A key hint in the menu and status bar.
struct KeyHint: View {
    var key: String
    var body: some View { KeyCap(key) }
}
