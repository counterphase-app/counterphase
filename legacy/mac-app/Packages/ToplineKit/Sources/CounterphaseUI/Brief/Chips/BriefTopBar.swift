// The chips' shared parts (the top bar itself left the Brief on 4 December 2026: the first weather chip is the Brief's,
// the rest are rows in the side panel's glance sections, Side/GlanceSections.swift): what editing the list does, the
// capsule face, the popover (what it is, where it comes from, Open, Refresh now, Edit) and the kind gallery.

import SwiftUI
import AppKit
import CounterphaseCore

/// What the bar can change. The runtime saves to Settings; without it (fixtures, previews) edits stay on the model.
@MainActor
public struct BriefChipActions {
    public var save: @MainActor (_ chips: [BriefChipSpec], _ consent: [String]) -> Void
    /// Records your OK for hosts without touching the list (a chip set in counterphase.toml).
    public var allow: @MainActor (_ hosts: [String]) -> Void
    public var refreshNow: @MainActor (String) -> Void
    public var saveKey: @MainActor (_ account: String, _ key: String) -> Void
    public var hasKey: @MainActor (_ account: String) -> Bool
    public var revealConfig: @MainActor () -> Void
    public var nudgeDone: @MainActor () -> Void
    /// The one-time "moved to the side panel" line was used or dismissed.
    public var movedDone: @MainActor () -> Void
    /// "Not on the Brief" on a day row: saved to Settings → Brief → On the Brief.
    public var dayRowOff: @MainActor (BriefDayRowKind) -> Void

    public init(save: @escaping @MainActor ([BriefChipSpec], [String]) -> Void, allow: @escaping @MainActor ([String]) -> Void = { _ in },
                refreshNow: @escaping @MainActor (String) -> Void = { _ in },
                saveKey: @escaping @MainActor (String, String) -> Void = { _, _ in }, hasKey: @escaping @MainActor (String) -> Bool = { _ in false },
                revealConfig: @escaping @MainActor () -> Void = {}, nudgeDone: @escaping @MainActor () -> Void = {},
                movedDone: @escaping @MainActor () -> Void = {}, dayRowOff: @escaping @MainActor (BriefDayRowKind) -> Void = { _ in }) {
        self.save = save; self.allow = allow; self.refreshNow = refreshNow; self.saveKey = saveKey; self.hasKey = hasKey
        self.revealConfig = revealConfig; self.nudgeDone = nudgeDone; self.movedDone = movedDone
        self.dayRowOff = dayRowOff
    }
}

extension BriefModel {
    /// Saves a new chip list (and any hosts just allowed).
    func saveChips(_ chips: [BriefChipSpec], consent: [String] = []) {
        if let a = chipActions { a.save(chips, consent); return }
        settings.chips = chips
        settings.consented.formUnion(consent)
    }

    func editChips(_ change: (inout [BriefChipSpec]) -> Void) {
        var list = settings.chips
        change(&list)
        saveChips(list)
    }

    func allowChipHosts(_ hosts: [String]) {
        if let a = chipActions { a.allow(hosts); return }
        settings.consented.formUnion(hosts)
    }

    func chipNudgeDone() {
        settings.nudge = false
        chipActions?.nudgeDone()
    }

    /// "Show" on the "moved to the side panel" line: the panel opens on the first section that moved; the line retires.
    func showMovedSections() {
        if let g = SideGlance.allCases.first(where: BriefChipPlacement.glances(settings.chips).contains) {
            navigate(.sidePanel(ExtrasSection(glance: g)))
        }
        sideMoveDone()
    }

    /// The line's × (or Show): it does not come back.
    func sideMoveDone() {
        settings.movedLine = nil
        chipActions?.movedDone()
    }
}

/// The capsule: the kind's glyph, a faint label, the value and a tinted note (or, with room, a small strip of steps).
/// One line, its ideal width, never wrapping. A faint wash of the kind's colour tells kinds apart.
struct ChipFace: View {
    @Environment(\.apPalette) private var p
    var label: String?
    var value: ChipValue
    var state: ChipDisplay.State
    var main = false
    var style: ChipStyle? = nil
    /// Show `value.steps` as a strip instead of the note.
    var strip = true

    var body: some View {
        let steps = strip ? (value.steps ?? []) : []
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let style {
                Image(systemName: style.glyph)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(glyphColour(style))
                    .accessibilityHidden(true)
            }
            if let label, !label.isEmpty { Text(label).font(.system(size: 12)).foregroundStyle(p.faint) }
            Text(steps.isEmpty ? value.text : Self.temperatureOnly(value.text))
                .font(main ? .system(size: 15, weight: .semibold).monospacedDigit() : .system(size: 13).monospacedDigit())
                .foregroundStyle(state == .ready ? (main ? p.ink : p.text) : p.faint)
            if !steps.isEmpty {
                StepStrip(steps: steps)
            } else if let s = value.secondary {
                Text(s).font(.system(size: 11.5, weight: .medium).monospacedDigit()).foregroundStyle(tint(value.tint))
            }
            if state == .needsConsent { Circle().fill(ConsentBox.warm).frame(width: 6, height: 6) }
        }
        .lineLimit(1)
        .fixedSize()
        .opacity(state == .stale ? 0.6 : 1)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .background(Capsule().fill(p.chipWash(style?.accent ?? .neutral)))
        .apGlass(in: Capsule(), stroke: style.flatMap { p.chipStroke($0.accent) }, shadow: true)
        .contentShape(Capsule())
        .accessibilityElement(children: .combine)
    }

    /// "11° drizzle" → "11°": with the strip the sky is in the glyph and the steps.
    static func temperatureOnly(_ text: String) -> String {
        text.split(separator: " ").first.map(String.init) ?? text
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

/// Weather's rest of the day on the chip: a hairline, then a symbol and temperature per part ("☁ 9°  ☂ 11°  ☁ 10°").
struct StepStrip: View {
    @Environment(\.apPalette) private var p
    var steps: [ChipStep]

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Capsule().fill(p.line).frame(width: 1, height: 11).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
            ForEach(steps, id: \.label) { s in
                HStack(alignment: .firstTextBaseline, spacing: 2) {
                    Image(systemName: s.symbol).font(.system(size: 9.5, weight: .medium)).foregroundStyle(p.faint)
                    Text(s.text).font(.system(size: 11, weight: .medium).monospacedDigit()).foregroundStyle(p.dim)
                }
                .help(s.detail)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(steps.map(\.detail).joined(separator: ", ")))
    }
}

// MARK: - The chip's popover

struct ChipPopover: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var display: ChipDisplay
    var now: Date
    @Binding var editing: Bool
    var close: () -> Void
    @State private var allowTicked = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if editing {
                ChipForm(model: model, kind: display.spec.kind, editing: display.spec, back: { editing = false }, done: close)
            } else {
                detail
            }
        }
        .padding(16)
        .frame(width: 340, alignment: .leading)
        .background(p.card)
    }

    @ViewBuilder var detail: some View {
        let style = ChipStyles.style(display, now: now)
        HStack(spacing: 8) {
            Image(systemName: style.glyph).foregroundStyle(p.chipAccent(style.accent) ?? p.dim)
            Text(display.label ?? display.spec.kind.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
            Text(display.spec.kind.title).font(.system(size: 12)).foregroundStyle(p.faint)
            Spacer(minLength: 0)
        }
        if display.state == .needsConsent {
            ConsentBox(statement: "Counterphase may ask \(display.spec.hosts.joined(separator: ", ")) for this chip.",
                       detail: display.spec.hosts.map(BriefChipHosts.disclosure).joined(separator: " "), ticked: $allowTicked)
            HStack {
                Spacer()
                PillButton("Allow", primary: allowTicked ? p.voice : nil) {
                    model.allowChipHosts(display.spec.hosts)
                    close()
                }
                .disabled(!allowTicked)
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(display.value.text).font(.system(size: 20, weight: .semibold).monospacedDigit()).foregroundStyle(p.ink)
                if let s = display.value.secondary { Text(s).font(.system(size: 13, weight: .medium)).foregroundStyle(p.dim) }
            }
            .lineLimit(1)
            if let steps = display.value.steps, !steps.isEmpty { DayPartsGrid(steps: steps) }
            if display.spec.kind == .weather,
               let tomorrow = model.calendar.date(byAdding: .day, value: 1, to: now),
               let dayWeather = model.settings.days[DayKey(BriefChipDates.iso(tomorrow, calendar: model.calendar))],
               let forecast = dayWeather.awayForecast ?? dayWeather.home {
                let place = dayWeather.awayName ?? dayWeather.homeName
                HStack(spacing: 8) {
                    Text("Tomorrow")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(p.dim)
                    if place.lowercased() != (display.label ?? "").lowercased(), !place.isEmpty {
                        Text("· \(place)")
                            .font(.system(size: 11.5))
                            .foregroundStyle(p.faint)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: forecast.symbol)
                        .font(.system(size: 13))
                        .foregroundStyle(p.voice)
                    Text("\(Int(forecast.high.rounded()))° / \(Int(forecast.low.rounded()))°")
                        .font(.system(size: 12.5, weight: .semibold).monospacedDigit())
                        .foregroundStyle(p.ink)
                    Text(forecast.condition)
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.dim)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: APRadius.tile, style: .continuous).fill(p.card2))
                .apHelp(dayWeather.help)
            }
            Text(display.help).font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
            if let a = display.value.attribution {
                Link(a.text, destination: a.url).font(.system(size: 12)).foregroundStyle(p.faint)
            }
        }
        if model.settings.fromFile {
            HStack(spacing: 8) {
                Text("Set in counterphase.toml").font(.system(size: 12)).foregroundStyle(p.faint)
                QuietButton(title: "Reveal") { model.chipActions?.revealConfig() }
            }
        }
        HStack(spacing: 8) {
            if let link = display.value.link {
                PillButton(display.value.linkTitle ?? "Open") { SafeOpen.open(link); close() }
            }
            if display.networked && display.state != .needsConsent {
                PillButton("Refresh now") { model.chipActions?.refreshNow(display.id); close() }
            }
            Spacer(minLength: 0)
            if !model.settings.fromFile && !display.spec.kind.fields.isEmpty {
                QuietButton(title: "Edit…") { editing = true }
            }
        }
    }
}

/// The popover's day at a glance: one column per part still ahead, its name, sky and temperature.
struct DayPartsGrid: View {
    @Environment(\.apPalette) private var p
    var steps: [ChipStep]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(steps, id: \.label) { s in
                VStack(spacing: 4) {
                    Text(s.label).font(.system(size: 11)).foregroundStyle(p.faint)
                    Image(systemName: s.symbol).font(.system(size: 15)).foregroundStyle(p.agents).frame(height: 18)
                    Text(s.text).font(.system(size: 13, weight: .semibold).monospacedDigit()).foregroundStyle(p.ink)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(s.detail))
            }
        }
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.chipWash(.sky)))
    }
}

/// A gallery of kinds with an in-place form (Settings' "Add…").
struct ChipGallery: View {
    @Environment(\.apPalette) private var p
    var context: ChipFormContext
    var fromFile: Bool
    var reveal: () -> Void
    var done: () -> Void
    @State private var picked: BriefChipKind?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if fromFile {
                Text("This bar is set in counterphase.toml").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                Text("Add a [[brief.chips]] table there, or remove them all to set the bar up here.")
                    .font(.system(size: 12.5)).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                QuietButton(title: "Reveal counterphase.toml") { reveal(); done() }
            } else if let k = picked {
                ChipForm(context: context, kind: k, editing: nil, back: { picked = nil }, done: done)
            } else {
                Text("Add to the top bar").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                VStack(spacing: 2) {
                    ForEach(BriefChipList.addable(given: context.chips)) { k in
                        GalleryRow(kind: k) {
                            if k == .clock {      // nothing to set
                                var list = context.chips
                                list.insert(BriefChipSpec(.clock), at: 0)
                                context.commit(list, [], nil)
                                done()
                            } else { picked = k }
                        }
                    }
                }
                Text("Right-click a chip to move, edit or remove it.").font(.system(size: 11.5)).foregroundStyle(p.faint)
            }
        }
        .padding(16)
        .frame(width: 360, alignment: .leading)
        .background(p.card)
    }
}

struct GalleryRow: View {
    @Environment(\.apPalette) private var p
    var kind: BriefChipKind
    var add: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: add) {
            HStack(spacing: 10) {
                Image(systemName: kind.symbol).font(.system(size: 14)).foregroundStyle(p.voice).frame(width: 22)
                VStack(alignment: .leading, spacing: 1) {
                    Text(kind.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                    Text(kind.blurb).font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
                }
                Spacer(minLength: 8)
                if !kind.fields.isEmpty || kind == .clock {
                    Text("Add").font(.system(size: 12, weight: .medium)).foregroundStyle(hover ? p.ink : p.dim)
                        .padding(.horizontal, 9).padding(.vertical, 3)
                        .background(Capsule().fill(p.card2))
                }
            }
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(hover ? p.selection : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(kind.blurb + (BriefChipSpec(kind).hosts.isEmpty ? " Nothing leaves this Mac." : ""))
    }
}
