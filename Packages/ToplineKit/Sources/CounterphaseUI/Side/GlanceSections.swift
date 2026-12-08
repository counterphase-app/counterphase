// The side panel's glance sections (owner, 4 December 2026): Clocks, Weather, Markets, Countdowns and Trips hold the
// chips that were the Brief's top bar, drawn as rows. The stored list is the same (`prefs.brief.chips`, or
// counterphase.toml's `[[brief.chips]]`); which section a chip is in is decided when drawing
// (CounterphaseCore/SidePlacement.swift). A row's click opens the chip's own popover (detail, source credit, Refresh now,
// Edit); right-click moves, edits or removes it; the "+" on the title adds another with the same form and consent box.

import SwiftUI
import CounterphaseCore

struct GlanceSection: View {
    @Environment(\.apPalette) private var p
    var shell: ShellModel
    var section: ExtrasSection
    @State private var adding = false

    private var extras: ExtrasModel { shell.extras }
    private var brief: BriefModel { shell.brief }

    var body: some View {
        let glance = section.glance ?? .clocks
        let now = brief.now()
        let items = BriefChipPlacement.items(glance, in: brief.settings.chips)
        let rows = items.compactMap { ChipDisplays.display($0, settings: brief.settings, now: now, calendar: brief.calendar) }
        let folded = extras.isFolded(section)
        VStack(alignment: .leading, spacing: 6) {
            ExtrasSectionHeader(section: section, count: folded ? rows.count : nil, tint: Self.tint(glance, p), folded: folded,
                                toggle: { extras.toggleFold(section) }, add: brief.settings.fromFile ? nil : { adding = true }) {
                GlanceAddButton(model: brief, glance: glance, adding: $adding)
            }
            if !folded {
                if rows.isEmpty {
                    Text(Self.empty(glance)).font(.system(size: 12)).foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 4)
                } else {
                    VStack(spacing: 2) {
                        ForEach(rows) { d in GlanceRow(model: brief, display: d, now: now) }
                    }
                }
            }
        }
    }

    /// Each section's colour cue, from the chips' own accents (clocks stay neutral).
    static func tint(_ g: SideGlance, _ p: APPalette) -> Color {
        switch g {
        case .clocks: p.dim
        case .weather: p.agents
        case .markets: p.mail
        case .countdowns, .trips: p.voice
        }
    }

    static func empty(_ g: SideGlance) -> String {
        switch g {
        case .clocks: "No other cities yet. + adds one."
        case .weather: "No other places yet. + adds one; your own weather is on the Brief."
        case .markets: "No rates yet. + adds a currency, coin or share."
        case .countdowns: "No countdowns yet. + adds a date."
        case .trips: "No flights yet. + adds one."
        }
    }
}

/// The "+" on a glance section's title: the kind's form straight away, or for Markets a choice of currency, coin or
/// share first.
struct GlanceAddButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BriefModel
    var glance: SideGlance
    @Binding var adding: Bool
    @State private var hover = false

    var body: some View {
        if !model.settings.fromFile {
            let face = Image(systemName: "plus").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(hover ? p.text : p.faint)
                .frame(width: 22, height: 20).contentShape(Rectangle())
            if staticRendering { face } else {
                Button { adding = true } label: { face }
                    .buttonStyle(.plain)
                    .onHover { hover = $0 }
                    .popover(isPresented: $adding, arrowEdge: .leading) {
                        GlanceAddForm(context: model.chipFormContext, glance: glance) { adding = false }
                            .environment(\.apPalette, p)
                    }
                    .apHelp(GlanceAddForm.help(glance))
                    .accessibilityLabel(Text(GlanceAddForm.help(glance)))
            }
        }
    }
}

/// Adds one item to a glance section: the kind's form (city, place, date, flight), or a short choice first.
struct GlanceAddForm: View {
    @Environment(\.apPalette) private var p
    var context: ChipFormContext
    var glance: SideGlance
    var done: () -> Void
    /// Back out of the first step; nil: the same as done (close the popover).
    var cancel: (() -> Void)? = nil
    /// Padded and sized for a popover of its own; off inside the catalogue, which has both.
    var framed = true
    @State private var picked: BriefChipKind?

    static func help(_ g: SideGlance) -> String {
        switch g {
        case .clocks: "Add a city"
        case .weather: "Add a place"
        case .markets: "Add a rate, coin or share"
        case .countdowns: "Add a countdown"
        case .trips: "Add a flight"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let k = picked ?? (glance.kinds.count == 1 ? glance.kinds[0] : nil) {
                ChipForm(context: context, kind: k, editing: nil, back: {
                    if glance.kinds.count == 1 || picked == nil { (cancel ?? done)() } else { picked = nil }
                }, done: done)
            } else {
                Text(Self.help(glance)).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                VStack(spacing: 2) {
                    ForEach(glance.kinds) { k in GalleryRow(kind: k) { picked = k } }
                }
                if let cancel { HStack { Spacer(); QuietButton(title: "Back", action: cancel) } }
            }
        }
        .padding(framed ? 16 : 0)
        .frame(width: framed ? 340 : nil, alignment: .leading)
        .background(framed ? p.card : .clear)
    }
}

/// One item: the kind's glyph in its colour, the label, the value and a short note, on one line.
struct GlanceRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var model: BriefModel
    var display: ChipDisplay
    var now: Date
    @State private var open = false
    @State private var editing = false
    @State private var hover = false
    @State private var dropTargeted = false

    private static let dragPrefix = "chip:"

    var body: some View {
        Group {
            if staticRendering { face } else {
                let base = Button { editing = false; open = true } label: { face }
                    .buttonStyle(.plain)
                    .onHover { hover = $0 }
                    .popover(isPresented: $open, arrowEdge: .leading) {
                        ChipPopover(model: model, display: display, now: now, editing: $editing) { open = false }
                            .environment(\.apPalette, p)
                    }
                    .contextMenu { menu }
                if model.settings.fromFile {
                    base
                } else {
                    base
                        .overlay(
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .strokeBorder(dropTargeted ? p.voice : .clear, lineWidth: 1.5)
                        )
                        .draggable(Self.dragPrefix + display.id)
                        .dropDestination(for: String.self) { payloads, _ in
                            guard let raw = payloads.first, raw.hasPrefix(Self.dragPrefix) else { return false }
                            let sourceID = String(raw.dropFirst(Self.dragPrefix.count))
                            guard sourceID != display.id else { return false }
                            let before = model.settings.chips.map(\.id)
                            withAnimation(.easeOut(duration: 0.16)) {
                                model.editChips { BriefChipPlacement.reorder(sourceID, to: display.id, in: &$0) }
                            }
                            return model.settings.chips.map(\.id) != before
                        } isTargeted: { dropTargeted = $0 }
                }
            }
        }
        .help(display.help)
    }

    var face: some View {
        let style = ChipStyles.style(display, now: now)
        let v = display.value
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: style.glyph).font(.system(size: 11, weight: .medium))
                .foregroundStyle(glyphColour(style))
                .frame(width: 16)
                .accessibilityHidden(true)
            Text(display.label ?? display.spec.kind.title).font(.system(size: 12.5)).foregroundStyle(p.text)
                .lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 6)
            Text(v.text).font(.system(size: 13, weight: .semibold).monospacedDigit())
                .foregroundStyle(display.state == .ready ? p.ink : p.faint)
                .lineLimit(1).fixedSize()
            if let s = v.secondary {
                Text(s).font(.system(size: 11, weight: .medium).monospacedDigit()).foregroundStyle(tint(v.tint))
                    .lineLimit(1).fixedSize()
            }
            if display.state == .needsConsent { Circle().fill(ConsentBox.warm).frame(width: 6, height: 6) }
        }
        .opacity(display.state == .stale ? 0.6 : 1)
        .padding(.horizontal, 8).frame(height: 28)
        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(hover ? p.card2 : p.chipWash(style.accent)))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder var menu: some View {
        if model.settings.fromFile {
            Button("Set in counterphase.toml") {}.disabled(true)
            Button("Reveal counterphase.toml") { model.chipActions?.revealConfig() }
        } else {
            let chips = model.settings.chips
            if !display.spec.kind.fields.isEmpty { Button("Edit…") { editing = true; open = true } }
            Button("Move up") { model.editChips { BriefChipPlacement.move(display.id, by: -1, in: &$0) } }
                .disabled(!BriefChipPlacement.canMove(display.id, by: -1, in: chips))
            Button("Move down") { model.editChips { BriefChipPlacement.move(display.id, by: 1, in: &$0) } }
                .disabled(!BriefChipPlacement.canMove(display.id, by: 1, in: chips))
            if display.networked { Button("Refresh now") { model.chipActions?.refreshNow(display.id) } }
            Divider()
            Button("Remove") { model.editChips { BriefChipList.remove(display.id, from: &$0) } }
        }
    }

    func glyphColour(_ s: ChipStyle) -> Color {
        if let t = s.glyphTint { return tint(t) }
        return p.chipAccent(s.accent)?.opacity(0.9) ?? p.faint
    }

    func tint(_ t: ChipValue.Tint) -> Color {
        switch t {
        case .plain: p.dim
        case .faint: p.faint
        case .up: p.today
        case .down: p.overdue
        }
    }
}
