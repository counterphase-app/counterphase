// The Mail tab (UX spec §3.2), as far as slice 2 goes: the three lanes from the Mac's last snapshot, Held back closed,
// each held row with the Mac's reason. Long-press a card for Archive, Later, Show or Hold back. Sort (the screen's one
// tinted action, in the navigation bar) opens the triage deck; its physics, swipes on rows and the Later chooser are
// slice 3.

import SwiftUI
import CounterphaseSync
import CounterphaseMobileCore

struct MailScreen: View {
    @Environment(\.companionPalette) private var p
    let model: CompanionModel
    @State private var heldOpen = false

    var body: some View {
        let needs = model.lane(.needsYou), worth = model.lane(.worthReading), held = model.lane(.held)
        VStack(alignment: .leading, spacing: 0) {
            ScreenHeader(title: "Mail", line: line(needs.count, worth.count, held.count), model: model)
            if model.brief == nil {
                Text(model.mode == .waitingForKey ? "Your mail appears here once your Mac is connected."
                                                  : "Waiting for your Mac.")
                    .font(CompanionType.voice).foregroundStyle(p.dim)
                    .companionCard(p)
                    .padding(.top, 18)
            }
            if !needs.isEmpty {
                lane("Needs you", "envelope", p.mail, needs.count)
                VStack(spacing: 10) { ForEach(needs) { card($0) } }
            }
            if !worth.isEmpty {
                lane("Worth reading", "book.closed", p.today, worth.count)
                VStack(spacing: 0) {
                    ForEach(Array(worth.enumerated()), id: \.element.id) { i, m in
                        if i > 0 { Divider().overlay(p.line) }
                        CompactMailRow(card: m, model: model)
                    }
                }
                .companionCard(p, padding: 0)
            }
            if !held.isEmpty {
                DisclosureGroup(isExpanded: $heldOpen) {
                    VStack(spacing: 0) {
                        ForEach(Array(held.enumerated()), id: \.element.id) { i, m in
                            if i > 0 { Divider().overlay(p.line) }
                            CompactMailRow(card: m, model: model, showsWhy: true)
                        }
                    }
                    .companionCard(p, padding: 0)
                    .padding(.top, 8)
                } label: {
                    Label("Held back (\(model.brief?.held ?? held.count))", systemImage: "tray.and.arrow.down")
                        .font(CompanionType.meta.weight(.semibold)).foregroundStyle(p.dim)
                }
                .tint(p.dim)
                .padding(.top, 22)
            }
            if let notice = model.notice, model.canUndo {
                HStack {
                    Text(notice).font(CompanionType.meta).foregroundStyle(p.dim)
                    Spacer()
                    Button("Undo") { model.undo() }.font(CompanionType.button).foregroundStyle(p.voice).buttonStyle(.plain)
                }
                .padding(.top, 16)
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth(duration: 0.35), value: model.queue)
    }

    private func line(_ needs: Int, _ worth: Int, _ held: Int) -> String {
        guard model.brief != nil else { return "" }
        if needs + worth + held == 0 { return "All sorted." }
        return Headline.line(needs: needs, worthReading: worth)
    }

    private func lane(_ title: String, _ symbol: String, _ tint: Color, _ count: Int) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).font(CompanionType.section).foregroundStyle(tint)
            Text(title).font(CompanionType.section).foregroundStyle(p.ink)
            Spacer()
            Text("\(count)").font(CompanionType.meta).foregroundStyle(p.faint)
        }
        .padding(.top, 24)
        .padding(.bottom, 10)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private func card(_ m: MailCard) -> some View {
        MailCardView(card: m).contextMenu { MailChoices(card: m, model: model) }
    }
}

/// Archive, Later, Show, Hold back for one card.
struct MailChoices: View {
    let card: MailCard
    let model: CompanionModel

    var body: some View {
        ForEach([CompanionModel.Choice.archive, .later, .show, .holdBack], id: \.title) { c in
            Button(c.title, systemImage: c.symbol) { model.choose(c, card: card) }
        }
    }
}

/// One line each: sender, subject, Counterphase's line; for held mail, the Mac's reason.
struct CompactMailRow: View {
    @Environment(\.companionPalette) private var p
    let card: MailCard
    let model: CompanionModel
    var showsWhy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                Text(card.from).font(CompanionType.name).foregroundStyle(p.ink).lineLimit(1)
                Spacer(minLength: 6)
                Text(model.clock(card.received)).font(CompanionType.numerals).foregroundStyle(p.faint)
            }
            Text(card.subject).font(CompanionType.voice).foregroundStyle(p.text).lineLimit(1)
            Text(showsWhy && !card.why.isEmpty ? card.why : card.line)
                .font(CompanionType.meta).foregroundStyle(showsWhy ? p.dim : p.voice).lineLimit(2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .contentShape(Rectangle())
        .contextMenu { MailChoices(card: card, model: model) }
    }
}

/// The triage deck, opened from Sort.
struct SortSheet: View {
    @Environment(\.companionPalette) private var p
    @Environment(\.dismiss) private var dismiss
    let model: CompanionModel

    var body: some View {
        NavigationStack {
            ScrollView { TriageScreen(model: model) }
                .background(p.background)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
        }
    }
}
