// "Add a section…" (owner, 4 December 2026): a quiet dashed row at the foot of the side panel opens the catalogue,
// one tile per section with its one-sentence explanation on hover and a tick for what is already there. Picking a
// glance with nothing in it opens its first item's form straight away ("Which city?"), so an added section is never
// empty; a section with nothing to set up just appears. A hidden section comes back as it was.

import SwiftUI
import CounterphaseCore

/// What the catalogue does when a tile is picked. Pure, so tests can walk the flow without a window.
enum SectionCatalogueStep: Equatable {
    /// Shown (and opened, and scrolled to) at once.
    case added(ExtrasSection)
    /// A glance with no items yet: its first item's form, in place; the section is added when the form saves.
    case firstItem(SideGlance)

    @MainActor static func pick(_ s: ExtrasSection, chips: [BriefChipSpec], fromFile: Bool) -> SectionCatalogueStep {
        if let g = s.glance, !fromFile, BriefChipPlacement.items(g, in: chips).isEmpty { return .firstItem(g) }
        return .added(s)
    }
}

struct AddSectionRow: View {
    static let anchor = "extras.add-section"
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var shell: ShellModel
    @State private var hover = false

    static let help = "Clocks, rates, trips, a timer and more. Everything here is optional."

    var body: some View {
        @Bindable var extras = shell.extras
        let face = HStack(spacing: 6) {
            Image(systemName: "plus").font(.system(size: 10.5, weight: .semibold))
            Text("Add a section…").font(.system(size: 12, weight: .medium)).lineLimit(1)
            Spacer(minLength: 0)
        }
        .foregroundStyle(hover ? p.text : p.faint)
        .padding(.horizontal, 10).frame(height: 30)
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [3, 3])).foregroundStyle(p.faint.opacity(hover ? 0.8 : 0.5)))
        .contentShape(Rectangle())
        Group {
            if staticRendering { face } else {
                Button { extras.catalogueOpen = true } label: { face }
                    .buttonStyle(.plain)
                    .onHover { hover = $0 }
                    .popover(isPresented: $extras.catalogueOpen, arrowEdge: .leading) {
                        SectionCatalogue(shell: shell) { extras.catalogueOpen = false }
                            .environment(\.apPalette, p)
                    }
            }
        }
        .apHelp(Self.help)
        .accessibilityLabel(Text("Add a section"))
        .padding(.top, 4)
    }
}

/// The catalogue: Glances, From your mail, Lists and notes, Focus and calm.
struct SectionCatalogue: View {
    @Environment(\.apPalette) private var p
    var shell: ShellModel
    var done: () -> Void
    @State private var firstItem: SideGlance?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let g = firstItem {
                GlanceAddForm(context: shell.brief.chipFormContext, glance: g,
                              done: { shell.extras.add(ExtrasSection(glance: g)); done() },
                              cancel: { firstItem = nil }, framed: false)
            } else {
                Text("Add a section").font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                ForEach(ExtrasSection.catalogue, id: \.title) { group in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(group.title.uppercased()).font(.system(size: 10.5, weight: .semibold)).kerning(0.4).foregroundStyle(p.faint)
                        LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], alignment: .leading, spacing: 6) {
                            ForEach(group.sections) { s in
                                CatalogueTile(section: s, ticked: shell.extras.inPanel(s)) { pick(s) }
                            }
                        }
                    }
                }
                Text("✓ is already in the panel. Hide a section from the ⋯ on its title; its settings are kept.")
                    .font(.system(size: 11)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(16)
        .frame(width: 340, alignment: .leading)
        .background(p.card)
    }

    func pick(_ s: ExtrasSection) {
        switch SectionCatalogueStep.pick(s, chips: shell.brief.settings.chips, fromFile: shell.brief.settings.fromFile) {
        case .added(let s):
            withAnimation(.snappy(duration: 0.2)) { shell.extras.add(s) }
            done()
        case .firstItem(let g): firstItem = g
        }
    }
}

struct CatalogueTile: View {
    @Environment(\.apPalette) private var p
    var section: ExtrasSection
    var ticked: Bool
    var pick: () -> Void
    @State private var hover = false

    var body: some View {
        Button(action: pick) {
            HStack(spacing: 7) {
                Image(systemName: section.symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(p.voice).frame(width: 16)
                Text(section.title).font(.system(size: 12.5, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
                Spacer(minLength: 0)
                if ticked {
                    Image(systemName: "checkmark").font(.system(size: 9.5, weight: .bold)).foregroundStyle(p.today)
                        .accessibilityLabel(Text("in the panel"))
                }
            }
            .padding(.horizontal, 8).frame(height: 30)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(hover ? p.selection : p.card2))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(section.help)
    }
}
