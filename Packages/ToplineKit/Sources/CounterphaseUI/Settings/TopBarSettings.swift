// The chips in Settings (4 December 2026): Brief → On the Brief says what may join Today and points to the side panel;
// Appearance → Side panel lists each glance section's items with move, remove and Add…. When counterphase.toml lists
// chips, they are shown read-only.

import SwiftUI
import CounterphaseCore

extension SettingsModel {
    /// The chip form's view of Settings: saves as it changes, like every Settings preference.
    var chipFormContext: ChipFormContext {
        let secrets = services.secrets
        return ChipFormContext(chips: brief.chips, consented: brief.consentedHosts,
                               hasKey: { a in ((try? secrets.get(a)) ?? nil).map { !$0.isEmpty } ?? false }) { [weak self] chips, consent, key in
            guard let self else { return }
            if let key { try? secrets.set(key.value, for: key.account) }
            var b = self.brief
            let before = BriefChipPlacement.glances(b.chips)
            b.chips = Array(chips.prefix(BriefPreferences.maxChips))
            for h in consent where b.chipConsents[h] == nil { b.chipConsents[h] = self.services.now() }
            self.brief = b
            // A first item added here brings its hidden section back into the panel.
            let arrived = BriefChipPlacement.glances(b.chips).subtracting(before).map(ExtrasSection.init(glance:))
            if arrived.contains(where: self.extras.hidden.contains) { self.extras.hidden.removeAll(where: arrived.contains) }
        }
    }

    /// The chips counterphase.toml sets, if any (they win over this list).
    var fileChips: [BriefChipSpec]? { services.config().briefChips.flatMap { $0.isEmpty ? nil : $0 } }
}

/// Settings → Brief → On the Brief (4 December 2026, in place of the Top bar card): what may join Today when the day
/// calls for it, and where the old bar's chips went.
struct OnTheBriefCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color

    static let help = "What may join Today when the day calls for it. Each shows only on the day it matters."

    var body: some View {
        GuidedCard {
            HStack(spacing: 8) {
                GuidedHeading("On the Brief", tint: tint)
                InfoHover(text: Self.help)
                Spacer()
            }
            ForEach(BriefDayRowKind.allCases) { kind in
                HStack {
                    Text(kind.title).font(.system(size: 13.5, weight: .semibold)).foregroundStyle(p.ink)
                    Spacer()
                    GuidedSwitch(tint: tint, on: Binding(get: { model.brief.dayRowOn(kind) }, set: { model.brief.setDayRow(kind, on: $0) }))
                        .accessibilityLabel("\(kind.title) on the Brief")
                }
                .apHelp(kind.help)
            }
            Divider().opacity(0.6)
            HStack(spacing: 10) {
                GuidedNote("Clocks, rates, countdowns and flights live in the side panel; your local weather stays on the Brief.")
                Spacer(minLength: 8)
                QuietButton(title: "Side panel settings…") { model.pane = .appearance }
            }
        }
    }
}

/// Under a glance section's row in Appearance → Side panel: its items in order, with move, remove and Add… (the top
/// bar's list until 4 December 2026, split by section). Items set in counterphase.toml are shown read-only.
struct GlanceItemsSettings: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var glance: SideGlance
    var tint: Color
    @State private var adding = false

    var body: some View {
        let file = model.fileChips
        let stored = file ?? model.brief.chips
        let items = BriefChipPlacement.items(glance, in: stored)
        VStack(alignment: .leading, spacing: 6) {
            if file != nil {
                GuidedNote("Set in counterphase.toml ([[brief.chips]]). Remove them there to set them up here.")
            }
            ForEach(items) { c in
                HStack(spacing: 10) {
                    Text(c.displayLabel).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                    Text(detail(c)).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                    Spacer(minLength: 8)
                    if file == nil {
                        IconButton(symbol: "chevron.up", help: "Move up") { BriefChipPlacement.move(c.id, by: -1, in: &model.brief.chips) }
                            .disabled(!BriefChipPlacement.canMove(c.id, by: -1, in: stored))
                        IconButton(symbol: "chevron.down", help: "Move down") { BriefChipPlacement.move(c.id, by: 1, in: &model.brief.chips) }
                            .disabled(!BriefChipPlacement.canMove(c.id, by: 1, in: stored))
                        QuietButton(title: "Remove") { BriefChipList.remove(c.id, from: &model.brief.chips) }
                    }
                }
                .help(c.problem ?? (c.hosts.isEmpty ? "Nothing leaves this Mac." : c.hosts.map(BriefChipHosts.disclosure).joined(separator: " ")))
            }
            if file == nil {
                QuietButton(title: GlanceAddForm.help(glance) + "…") { adding = true }
                    .popover(isPresented: $adding, arrowEdge: .bottom) {
                        GlanceAddForm(context: model.chipFormContext, glance: glance) { adding = false }
                            .environment(\.apPalette, p)
                    }
            }
        }
        .padding(.leading, 28)
    }

    func detail(_ c: BriefChipSpec) -> String {
        var parts = [c.kind.title]
        switch c.kind {
        case .worldClock: if let z = c.zone { parts.append(z) }
        case .countdown: if let d = c.date { parts.append((c.since == true ? "since " : "to ") + d + (c.time.map { " " + $0 } ?? "")) }
        case .flight:
            if let d = c.date { parts.append(d) }
            parts.append(c.flightProvider == .none ? "no fetch" : c.flightProvider.rawValue)
        default: break
        }
        if !c.hosts.isEmpty, !c.hosts.allSatisfy(model.brief.consentedHosts.contains) { parts.append("waiting for your OK") }
        return parts.joined(separator: " · ")
    }
}

/// A small borderless symbol button with hover help.
struct IconButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.isEnabled) private var enabled
    var symbol: String
    var help: String
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(enabled ? p.dim : p.faint.opacity(0.5))
                .frame(width: 22, height: 22).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
        .accessibilityLabel(Text(help))
    }
}
