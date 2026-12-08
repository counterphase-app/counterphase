// The action bar: one row, three zones (command placement, 7 December 2026).
//
//   [lead · finish · defer · keep  …] │ [〰 at most three named Counterphase verbs  〰…] ··· [feedback]
//
// The item's own verbs come first (Reply leads), then Counterphase's, voice-tinted and led by the wave mark, then the
// feedback on the right: the thumbs, or Mail's Show or Hold back. Pills never wrap. When the row runs out of room it
// folds before it shrinks, so a name is the last thing to go (`ActionBarFit`): key hints go, the item verbs after the
// lead and finish fold into `…`, the Counterphase verbs fold into the wave "more" menu down to one, only then do the
// remaining pills show their symbol alone, then the Counterphase verbs become the one wave menu, and last the finish
// verb folds too. The lead and the feedback never fold. Hover always names the action and its key.

import SwiftUI

/// How the bar gives way, pure so the order is tested.
public enum ActionBarFit {
    public struct Stage: Equatable, Hashable, Sendable {
        /// Key hints beside the labels.
        public var keys: Bool
        /// How many item verbs show, in fold priority (lead, finish, defer, keep…); the rest are in `…`. Never below 1
        /// when there are any (the lead).
        public var itemVisible: Int
        /// How many named Counterphase verbs show, from the front; the rest are in the wave "more" menu.
        public var counterphaseVisible: Int
        /// Item verbs after the lead show their symbol only (a pill without a symbol, such as a suggested answer, keeps
        /// its words).
        public var itemIconOnly: Bool
        /// Counterphase verbs show their symbol only.
        public var counterphaseIconOnly: Bool
        /// The Counterphase verbs sit in one wave-mark menu.
        public var counterphaseFolded: Bool
        /// Everything sits in the one wave-mark menu, the lead too: a last resort, only for bars whose lead is not Reply
        /// (the Focus toolbar's Load images).
        public var allFolded = false

        public init(keys: Bool, itemVisible: Int, counterphaseVisible: Int, itemIconOnly: Bool = false,
                    counterphaseIconOnly: Bool = false, counterphaseFolded: Bool = false, allFolded: Bool = false) {
            self.keys = keys; self.itemVisible = itemVisible; self.counterphaseVisible = counterphaseVisible
            self.itemIconOnly = itemIconOnly; self.counterphaseIconOnly = counterphaseIconOnly
            self.counterphaseFolded = counterphaseFolded; self.allFolded = allFolded
        }
    }

    /// The layouts to try, best first. Each one gives up exactly one more thing than the one before. Fold before
    /// shrinking (Marc, 7 December 2026; amends the 2 December order): names outlast icons.
    public static func stages(items: Int, counterphase: Int, hasKeys: Bool, leadMayFold: Bool = false) -> [Stage] {
        var s = Stage(keys: hasKeys, itemVisible: items, counterphaseVisible: counterphase)
        var out = [s]
        func push() { if out.last != s { out.append(s) } }
        s.keys = false; push()                                                      // 1. key hints go
        for n in stride(from: items - 1, through: min(items, 2), by: -1) {          // 2. item verbs into `…`, down to
            s.itemVisible = n; push()                                               //    lead + finish
        }
        for n in stride(from: counterphase - 1, through: min(counterphase, 1), by: -1) {   // 3. Counterphase verbs into
            s.counterphaseVisible = n; push()                                       //    the wave "more", down to one
        }
        if s.itemVisible > 1 { s.itemIconOnly = true; push() }                      // 4. only then icons: item verbs,
        if counterphase > 0 { s.counterphaseIconOnly = true; push() }               //    then Counterphase's
        if counterphase > 0 { s.counterphaseFolded = true; push() }                 // 5. one wave menu
        for n in stride(from: s.itemVisible - 1, through: min(items, 1), by: -1) {  // 6. the finish verb folds too
            s.itemVisible = n; push()
        }
        if leadMayFold, items > 0, counterphase > 0 { s.allFolded = true; push() }  // 7. only where the lead is not Reply
        return out
    }

    /// The first stage whose width fits, as `ViewThatFits` picks it; the last one when nothing fits.
    public static func choose(_ stages: [Stage], available: CGFloat, width: (Stage) -> CGFloat) -> Stage? {
        stages.first { width($0) <= available } ?? stages.last
    }

    /// Which item verbs show at `visible`, in their order on screen: the first `visible` by fold priority (`priority`
    /// lists the indices, most kept first; nil keeps them in order).
    public static func shown(count: Int, visible: Int, priority: [Int]?) -> [Int] {
        let order = priority ?? Array(0..<count)
        return Set(order.prefix(visible)).sorted()
    }
}

/// The thumbs at the right end of an action bar.
public struct ActionThumbs {
    public var marked: FeedbackDirection?
    /// VoiceOver names: "Raise priority" / "Lower priority" for mail, "Useful" / "Not useful" for agents.
    public var upLabel: String
    public var downLabel: String
    /// Hover text before the key, e.g. "Should be higher".
    public var upHelp: String
    public var downHelp: String
    public var upKey: String?
    public var downKey: String?
    public var give: (FeedbackDirection) -> Void

    public init(marked: FeedbackDirection?, upLabel: String = ThumbsCopy.raise, downLabel: String = ThumbsCopy.lower, upHelp: String,
                downHelp: String, upKey: String? = ThumbsCopy.upKey, downKey: String? = ThumbsCopy.downKey,
                give: @escaping (FeedbackDirection) -> Void) {
        self.marked = marked; self.upLabel = upLabel; self.downLabel = downLabel; self.upHelp = upHelp; self.downHelp = downHelp
        self.upKey = upKey; self.downKey = downKey; self.give = give
    }
}

public struct ActionBar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var items: [PillSpec]
    var counterphase: [PillSpec]
    /// Always in `…`, whatever the width, in groups with a divider between them (this item; sender or source; lasting).
    var extraSections: [[PillSpec]]
    /// Always in the wave "more" menu: Share…, Add task, Tell Counterphase…, Highlights.
    var counterphaseMore: [PillSpec]
    /// The item verbs' fold priority (indices into `items`, most kept first); nil folds from the end.
    var itemPriority: [Int]?
    var thumbs: ActionThumbs?
    /// Mail's Show or Hold back: the feedback at the right end, never folded, keeping its words at any width.
    var teach: PillSpec?
    var compact: Bool
    var showKeys: Bool
    var spacing: CGFloat
    /// The lead may join the wave menu as the very last step. Never for Reply; for the Focus toolbar's Load images.
    var leadMayFold: Bool
    /// When true, Counterphase intelligence verbs sit inside one quiet wave menu instead of prominent purple pills.
    var foldCounterphase: Bool

    public init(items: [PillSpec], counterphase: [PillSpec] = [], extras: [PillSpec] = [], thumbs: ActionThumbs? = nil,
                teach: PillSpec? = nil, compact: Bool = false, showKeys: Bool = true, spacing: CGFloat = 6, leadMayFold: Bool = false,
                counterphaseMore: [PillSpec] = [], itemPriority: [Int]? = nil, extraSections: [[PillSpec]] = [],
                foldCounterphase: Bool = false) {
        self.items = items; self.counterphase = counterphase; self.thumbs = thumbs; self.teach = teach
        self.extraSections = ([extras] + extraSections).filter { !$0.isEmpty }
        self.counterphaseMore = counterphaseMore; self.itemPriority = itemPriority
        self.compact = compact; self.showKeys = showKeys; self.spacing = spacing; self.leadMayFold = leadMayFold
        self.foldCounterphase = foldCounterphase
    }

    /// The bar of an item's command list (`ItemCommandList`): its slots, fold priority and menus.
    public init(_ list: ItemCommandList, thumbs: ActionThumbs? = nil, teach: PillSpec? = nil, compact: Bool = false,
                showKeys: Bool = true, spacing: CGFloat = 6, foldCounterphase: Bool = false) {
        let bar = list.bar
        self.init(items: bar.items, counterphase: bar.counterphase, thumbs: thumbs, teach: teach, compact: compact,
                  showKeys: showKeys, spacing: spacing, counterphaseMore: bar.counterphaseMore, itemPriority: bar.itemPriority,
                  extraSections: bar.extraSections, foldCounterphase: foldCounterphase)
    }

    var extras: [PillSpec] { extraSections.flatMap { $0 } }

    var stages: [ActionBarFit.Stage] {
        let visibleCounterphase = foldCounterphase ? [] : counterphase
        let hasKeys = showKeys && !compact && (items + visibleCounterphase + [teach].compactMap { $0 }).contains { $0.key != nil }
        return ActionBarFit.stages(items: items.count, counterphase: visibleCounterphase.count, hasKeys: hasKeys,
                                   leadMayFold: leadMayFold)
    }

    public var body: some View {
        HStack(spacing: spacing) {
            if thumbs != nil || teach != nil {
                // The feedback sits at the right end, so the verbs take the room between.
                verbs.frame(maxWidth: .infinity, alignment: .leading)
                if let teach { ActionPill(spec: teach, iconOnly: false, keys: showKeys && !compact, compact: compact).fixedSize() }
                if let thumbs { ThumbsPair(thumbs: thumbs, compact: compact).fixedSize() }
            } else {
                verbs
            }
        }
        .apHelpHost()       // one AppKit view with every pill's hover text (HoverHelp.swift)
    }

    /// One row, chosen in code from the stages' widths (Components/FirstFit.swift): only that row is built. Snapshots
    /// (one render, no second pass for the choice) keep `ViewThatFits`, which picks the same stage.
    @ViewBuilder private var verbs: some View {
        let stages = stages
        if staticRendering {
            ViewThatFits(in: .horizontal) {
                ForEach(stages, id: \.self) { stage in row(stage).fixedSize() }
            }
        } else {
            FirstFitRow(widths: stages.map(width)) { i in row(stages[i]).fixedSize() }
        }
    }

    /// The item verbs shown at `stage`, in their order on screen, and the ones folded into `…`.
    func itemSplit(_ stage: ActionBarFit.Stage) -> (shown: [PillSpec], folded: [PillSpec]) {
        let keep = Set(ActionBarFit.shown(count: items.count, visible: stage.itemVisible, priority: itemPriority))
        var shown: [PillSpec] = [], folded: [PillSpec] = []
        for (i, s) in items.enumerated() { if keep.contains(i) { shown.append(s) } else { folded.append(s) } }
        return (shown, folded)
    }

    /// The `…` menu's groups at `stage`: the folded item verbs join the first group.
    func overflowSections(_ stage: ActionBarFit.Stage) -> [[PillSpec]] {
        let folded = itemSplit(stage).folded
        guard !folded.isEmpty else { return extraSections }
        guard let first = extraSections.first else { return [folded] }
        return [folded + first] + extraSections.dropFirst()
    }

    /// The wave "more" menu at `stage`: the folded named verbs first, then the ones that always live there.
    func waveMore(_ stage: ActionBarFit.Stage) -> [PillSpec] {
        Array(counterphase.dropFirst(stage.counterphaseVisible)) + counterphaseMore
    }

    /// The row's width at `stage`, from its parts, as `row(stage)` draws it.
    func width(_ stage: ActionBarFit.Stage) -> CGFloat {
        let overflow = PillMetrics.overflow(compact: compact)
        if stage.allFolded { return overflow }
        var parts: [CGFloat] = []
        let split = itemSplit(stage)
        for (i, s) in split.shown.enumerated() {
            parts.append(PillMetrics.action(s, iconOnly: i > 0 && stage.itemIconOnly && s.symbol != nil, keys: stage.keys, compact: compact))
        }
        let hasOverflow = !split.folded.isEmpty || !extraSections.isEmpty
        if hasOverflow { parts.append(overflow) }
        let hasCounterphase = !counterphase.isEmpty || !counterphaseMore.isEmpty
        if hasCounterphase {
            if !split.shown.isEmpty || hasOverflow { parts.append(1 + 2 * 2) }       // the hairline and its padding
            if foldCounterphase || stage.counterphaseFolded || counterphase.isEmpty {
                parts.append(overflow)
            } else {
                parts.append(13)                                                    // the wave mark
                for s in counterphase.prefix(stage.counterphaseVisible) {
                    parts.append(PillMetrics.action(s, iconOnly: stage.counterphaseIconOnly && s.symbol != nil, keys: stage.keys, compact: compact))
                }
                if !waveMore(stage).isEmpty { parts.append(overflow) }
            }
        }
        return PillMetrics.row(parts, spacing: spacing)
    }

    @ViewBuilder func row(_ stage: ActionBarFit.Stage) -> some View {
        if stage.allFolded {
            PillOverflowButton(pills: items + extras + counterphase + counterphaseMore, compact: compact, wave: true)
        } else {
            split(stage)
        }
    }

    private func split(_ stage: ActionBarFit.Stage) -> some View {
        let shown = itemSplit(stage).shown
        let sections = overflowSections(stage)
        let more = waveMore(stage)
        return HStack(spacing: spacing) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { i, s in
                ActionPill(spec: s, iconOnly: i > 0 && stage.itemIconOnly && s.symbol != nil, keys: stage.keys, compact: compact)
            }
            if !sections.isEmpty { PillOverflowButton(sections: sections, compact: compact) }
            if !counterphase.isEmpty || !counterphaseMore.isEmpty {
                if !shown.isEmpty || !sections.isEmpty {
                    Rectangle().fill(p.line).frame(width: 1, height: compact ? 14 : 18).padding(.horizontal, 2)
                        .accessibilityHidden(true)
                }
                if foldCounterphase || stage.counterphaseFolded || counterphase.isEmpty {
                    PillOverflowButton(pills: counterphase + counterphaseMore, compact: compact, wave: true)
                } else {
                    WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 13, height: 13)
                        .apHelp("Counterphase can do these with it")
                        .accessibilityHidden(true)
                    ForEach(counterphase.prefix(stage.counterphaseVisible)) { s in
                        ActionPill(spec: s, iconOnly: stage.counterphaseIconOnly && s.symbol != nil, keys: stage.keys, compact: compact)
                    }
                    if !more.isEmpty { PillOverflowButton(pills: more, compact: compact, wave: true) }
                }
            }
        }
    }
}

/// One pill of the bar: symbol, title and key, or the symbol alone. Counterphase verbs are voice-tinted.
struct ActionPill: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apPillGlass) private var glass
    @State private var hover = false
    var spec: PillSpec
    var iconOnly: Bool
    var keys: Bool
    var compact: Bool

    var body: some View {
        let voice = spec.group == .counterphase
        let enabled = spec.disabled == nil
        let tint: Color? = enabled ? (spec.primary ?? (voice ? p.voice : nil)) : nil
        let fill: Color? = enabled ? (spec.primary ?? nil) : nil
        Button(action: spec.action) {
            HStack(spacing: 6) {
                if let symbol = spec.symbol, !compact || iconOnly { PillSymbol(symbol: symbol, color: tint ?? p.dim) }
                else if let icon = spec.icon, !compact { APIconView(icon: icon, size: 14, color: tint ?? p.dim) }
                if !iconOnly {
                    Text(spec.title).font(compact ? .system(size: 12 * APType.scale, weight: .medium) : APType.pill)
                        .lineLimit(1).fixedSize()
                    if keys, let key = spec.key, !compact { KeyCap(key) }
                }
            }
            .foregroundStyle(hover || fill != nil ? p.ink : p.text)
            .padding(.horizontal, iconOnly ? (compact ? 6 : 8) : (compact ? 9 : 11))
            .padding(.vertical, compact ? 2 : 4)
            .modifier(VoicePillSurface(voice: voice && fill == nil && enabled, glass: glass, primary: fill, hover: hover))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .disabled(!enabled)
        .onHover { hover = $0 }
        .apHelp(helpText)
        .accessibilityLabel(Text(spec.title))
        .accessibilityHint(spec.key.map { Text("Key \($0)") } ?? Text(""))
    }

    /// Hover always gives the title and the key, even when the pill shows its symbol only.
    var helpText: String { Self.help(spec) }

    static func help(_ s: PillSpec) -> String {
        if let reason = s.disabled { return reason }
        let head = s.key.map { "\(s.title) (\($0))" } ?? s.title
        guard let more = s.help, more != s.title else { return head }
        return head + " · " + more
    }
}

/// The plain pill surface, or for a Counterphase verb a faint voice fill and line.
private struct VoicePillSurface: ViewModifier {
    @Environment(\.apPalette) private var p
    var voice: Bool
    var glass: Bool
    var primary: Color?
    var hover: Bool

    func body(content: Content) -> some View {
        if voice {
            let fill = p.voice.opacity(hover ? 0.16 : 0.09)
            let stroke = p.voice.opacity(hover ? 0.45 : 0.28)
            if glass {
                content.apGlass(in: Capsule(), tint: p.voice, interactive: true, fill: fill, stroke: stroke)
            } else {
                content.background(Capsule().fill(fill)).overlay(Capsule().strokeBorder(stroke, lineWidth: 1))
            }
        } else {
            content.modifier(PillSurface(glass: glass, primary: primary, hover: hover))
        }
    }
}

/// Thumbs up and down: filled once marked.
struct ThumbsPair: View {
    @Environment(\.apPalette) private var p
    var thumbs: ActionThumbs
    var compact = false

    var body: some View {
        HStack(spacing: compact ? 2 : 4) {
            thumb(.up, "hand.thumbsup", thumbs.upLabel, thumbs.upHelp, thumbs.upKey)
            thumb(.down, "hand.thumbsdown", thumbs.downLabel, thumbs.downHelp, thumbs.downKey)
        }
    }

    private func thumb(_ d: FeedbackDirection, _ symbol: String, _ label: String, _ help: String, _ key: String?) -> some View {
        let on = thumbs.marked == d
        return Button { thumbs.give(d) } label: {
            Image(systemName: on ? symbol + ".fill" : symbol)
                .font(.system(size: compact ? 11 : 12, weight: .medium))
                .foregroundStyle(p.voice)
                .frame(width: compact ? 22 : 26, height: compact ? 20 : 24)
                .background(Circle().fill(on ? p.voice.opacity(0.2) : p.voiceBackground))
                .overlay(Circle().strokeBorder(on ? p.voice.opacity(0.5) : .clear))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .apHelp(key.map { "\(help) (\($0))" } ?? help)
        .accessibilityLabel(Text(label))
        .accessibilityValue(Text(on ? "Marked" : ""))
        .accessibilityHint(Text(help))
    }
}
