// The Mail feed's rows (3 December 2026: "archiving and moving to the next mail is laggy"). The feed was an eager
// `VStack` built in the tab's body, so every arrow key and every action re-evaluated every row: about 80 ms per key and
// 170 ms per archive with 500 mails shown. Now the stack is lazy in the scroll view (only rows on screen are built),
// and each row is an equatable view with plain inputs (its selection, peek, summary and insight), so a change of
// selection redraws two rows and an archive redraws only the rows that move.
// Beside the reader (two panes, MailSplitView.swift) the "Matters now" cards are compact two-line rows like the rest
// (`compactCards`); the summary callout, quick actions and Why live in the reader, and Space still opens a row in place.

import SwiftUI
import CounterphaseConfig
import CounterphaseCore

/// A `LazyVStack` in the scroll view; a plain `VStack` when rendering to an image, which draws no lazy content.
struct FeedStack<Content: View>: View {
    var lazy: Bool
    @ViewBuilder var content: Content

    var body: some View {
        if lazy {
            LazyVStack(alignment: .leading, spacing: 0) { content }
        } else {
            VStack(alignment: .leading, spacing: 0) { content }
        }
    }
}

/// One feed row and, under the mail just rated, the scope chips. Compared on its inputs only (the model by identity;
/// the actions are built from it in the body), so an unchanged row is not drawn again.
struct MailFeedRowView: View, Equatable {
    @Environment(\.apPalette) private var p
    @Environment(\.apConfig) private var config
    @Environment(\.apStaticRendering) private var staticRendering
    let model: MailViewModel
    let row: MailRow
    let selected: Bool
    let peeked: Bool
    let narrow: Bool
    /// Cards draw as compact rows (the list beside the reader).
    let compactCards: Bool
    let clock: MailClock
    let summarising: Bool
    let insight: MailInsight?
    let relatedOpen: Bool
    /// The Held back header's count.
    let heldCount: Int
    let bulkConfirm: HeldBulkRequest?
    /// The scope chips follow this row.
    let prompt: MailViewModel.FeedbackPrompt?
    let overflowShown: Bool
    /// Settings → Mail → Checkmark (a value, so a change redraws the rows).
    var checkmark: MailCheckmark = .archive
    /// The feedback bar follows this row.
    var bar: FeedbackCenter.Bar? = nil
    /// A Held back group: how many of its mail are new since you last looked ("· 3 new").
    var heldNew: Int = 0
    /// A row in Held back that is new since you last looked: a small dot in Held back's tint.
    var heldDot = false
    /// Discreet account indicator when more than one mail account is configured.
    var accountBadge: MailAccountInfo? = nil
    /// Held back is one block (7 December 2026): this row's place in it, from MailTab. Nil: not in the block.
    var heldShape: RowShape.Kind? = nil
    /// Number of recorded forwards on this mail (forces Equatable redraw immediately after Forward completes).
    var forwarded: Int = 0

    nonisolated static func == (a: MailFeedRowView, b: MailFeedRowView) -> Bool {
        a.model === b.model && a.row == b.row && a.selected == b.selected && a.peeked == b.peeked && a.narrow == b.narrow
            && a.compactCards == b.compactCards
            && a.clock == b.clock && a.summarising == b.summarising && a.insight == b.insight && a.relatedOpen == b.relatedOpen
            && a.heldCount == b.heldCount && a.bulkConfirm == b.bulkConfirm && a.prompt == b.prompt && a.overflowShown == b.overflowShown
            && a.checkmark == b.checkmark && a.bar == b.bar && a.heldNew == b.heldNew && a.heldDot == b.heldDot
            && a.accountBadge == b.accountBadge && a.heldShape == b.heldShape && a.forwarded == b.forwarded
    }

    var body: some View {
        let isHeader: Bool = if case .head = row.kind { true } else { false }
        VStack(alignment: .leading, spacing: 0) {
            content
            if let prompt {
                FeedbackScopeChips(prompt: prompt) { [model] in model.chooseFeedbackScope($0) }.padding(.top, 6)
            }
            if let bar, let center = model.taught {
                FeedbackBarView(center: center, bar: bar).padding(.top, 6)
            }
        }
        .modifier(MailDragSource(item: row.item))
        .modifier(MailSectionDropTarget(section: MailDragSort.dropSection(for: row), isHeader: isHeader, model: model))
        .modifier(MailMoveAccessibilityActions(item: row.item, model: model))
    }

    @ViewBuilder private var content: some View {
        let model = model, row = row
        switch row.kind {
        case .head(let section, let empty):
            VStack(alignment: .leading, spacing: 0) {
                header(section)
                if let empty { EmptyNote(text: empty).padding(.top, 10) }
                if empty == MailFeed.noAccountNote, let open = model.openAccounts {
                    PillButton("Open Settings → Accounts", primary: p.mail, action: open).fixedSize().padding(.top, 12)
                }
            }
        case .group(let g):
            GroupRowView(group: g, selected: selected, bulk: GroupBulkActions.make(g, model: model), newCount: heldNew, shape: heldShape)
                .onTapGesture { model.select(row.id); model.toggleGroup(g.cat) }
        case .card(let item) where compactCards && peeked:
            peekedCard(item)
        case .card(let item) where compactCards:
            compact(item, why: true, shape: .solo, level: .lifted)
        case .card(let item):
            card(item, level: .lifted)
        case .compact(let item, _, _, _) where peeked:
            peekedCard(item)
        case .compact(let item, let why, let solo, let attachment):
            compact(item, why: why, shape: heldShape ?? (solo ? .solo : attachment == .last ? .last : attachment == .middle ? .middle : .solo))
                .overlay(alignment: .topLeading) { if heldDot { HeldNewDot() } }
        }
    }

    /// Opened in place (Space or the chevron): the row shows as its card, with the whole summary and the quick actions;
    /// the chevron, Space, Esc or a new selection folds it back.
    private func peekedCard(_ item: MailItem) -> some View {
        let model = model, row = row
        // A Matters now card stays lifted when it opens in place; any other row opens as a standard card.
        let lifted: Bool = if case .card = row.kind, row.section == .new { true } else { false }
        return card(item, full: true, checkInset: 26, level: lifted ? .lifted : .standard)
            .overlay(alignment: .topTrailing) {
                Button { model.togglePeek(row.id) } label: {
                    Image(systemName: "chevron.up").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.voice)
                        .frame(width: 22, height: 22).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.top, 14).padding(.trailing, 14)
                .help("Fold back (Space)")
                .accessibilityLabel(Text("Fold back"))
            }
    }

    /// The two-line row: line 1 who and what, line 2 the wave mark and what Counterphase says.
    private func compact(_ item: MailItem, why: Bool, shape: RowShape.Kind, level: RowLevel = .standard) -> some View {
        let model = model, row = row
        return CompactRowView(item: item, showWhy: why, shape: shape,
                              selected: selected, narrow: narrow, clock: clock,
                              related: row.related, feedback: MailRowFeedback(model: model),
                              summarising: summarising,
                              act: { model.select(row.id); model.perform($0, on: item) },
                              later: { model.select(row.id); model.beginLater(for: item) },
                              peek: { model.togglePeek(row.id) },
                              dismiss: item.inbox ? { model.dismiss(item) } : nil, checkmark: checkmark,
                              accountBadge: accountBadge, level: level)
            .contentShape(Rectangle())
            .onTapGesture {
                #if os(macOS)
                let mods = NSEvent.modifierFlags
                model.handleRowClick(row, command: mods.contains(.command), shift: mods.contains(.shift))
                #else
                model.activate(row.id)
                #endif
            }
            .contextMenu { MailRowMenu(item: item, model: model) }
    }

    /// A mail as a post: a card row, or a compact row opened in place.
    private func card(_ item: MailItem, full: Bool = false, checkInset: CGFloat = 0, level: RowLevel) -> some View {
        let model = model, row = row
        return MailCardView(item: item, selected: selected, narrow: narrow, clock: clock,
                            related: row.related, relatedOpen: relatedOpen,
                            toggleRelated: { model.toggleGroup(MailFeed.threadKey(item.id)) },
                            feedback: MailRowFeedback(model: model),
                            act: { model.select(row.id); model.perform($0, on: item) },
                            later: { model.select(row.id); model.beginLater(for: item) },
                            dismiss: item.inbox ? { model.dismiss(item) } : nil, checkmark: checkmark, checkInset: checkInset,
                            insight: insight, smart: smart(item),
                            summarising: summarising, fullSummary: full, accountBadge: accountBadge, level: level)
            .contentShape(Rectangle())
            .onTapGesture {
                #if os(macOS)
                let mods = NSEvent.modifierFlags
                model.handleRowClick(row, command: mods.contains(.command), shift: mods.contains(.shift))
                #else
                model.activate(row.id)
                #endif
            }
            .contextMenu { MailRowMenu(item: item, model: model) }
    }

    /// The smart actions under a card, from this row's insight (not the model's whole dictionary, which would tie
    /// every row to every summary).
    private func smart(_ item: MailItem) -> AnyView? {
        guard let actions = insight?.actions, !actions.isEmpty else { return nil }
        let model = model
        let shown = Binding(get: { model.overflowID == item.id }, set: { model.overflowID = $0 ? item.id : nil })
        return AnyView(SmartActionRow(actions: actions, overflowShown: shown) { model.smart($0, on: item) })
    }

    @ViewBuilder private func header(_ section: MailSection) -> some View {
        switch section {
        case .new:
            let t = config.section(.mailNew)
            SectionHeader(icon: .mail, title: t.title, subtitle: t.subtitle, tint: p.mail)
        case .recent:
            let t = config.section(.mailRecent)
            StandardSectionHeader(icon: .recent, title: t.title, subtitle: t.subtitle, tint: p.today)
        case .reading:
            let t = MailPresentation.sectionCopy(.reading)
            StandardSectionHeader(icon: .reading, title: t.title, subtitle: t.subtitle, tint: ChipHue.blue.color(p))
        case .held:
            let t = config.section(.mailHeld)
            let cue = model.heldCue
            StandardSectionHeader(icon: .held, title: heldCount > 0 ? "\(t.title) · \(heldCount)" : t.title, subtitle: t.subtitle,
                                  tint: p.voice)
                // On screen for about a second counts as seen (HeldCue.swift); a fast scroll past does not. Only in
                // the scroll view: an image render has none, and nothing there is looked at.
                .onScrollVisibilityChange(threshold: 0.6) { on in if !staticRendering { cue.headerVisible(on) } }
                .onDisappear { if !staticRendering { cue.headerVisible(false) } }
        }
    }
}

/// New in Held back since you last looked: a small dot in Held back's tint, left of the avatar on the first line.
struct HeldNewDot: View {
    @Environment(\.apPalette) private var p

    var body: some View {
        Circle().fill(p.voice).frame(width: 5, height: 5)
            .padding(.leading, 7).padding(.top, 21 - 2.5)
            .accessibilityLabel(Text("New"))
            .allowsHitTesting(false)
    }
}

/// A mail row's right-click menu: the complete list (`MailCommands`, the same as the reader's bar and the Item menu),
/// then Show or Hold back, Move to… and Rerun.
struct MailRowMenu: View {
    var commands = ItemCommandEnvironment()
    var item: MailItem
    var model: MailViewModel

    var body: some View {
        ItemCommandMenu(MailCommands.list(item, model: model, services: commands.services, closeOut: model.checkmark)) {
            MailTeachMenuItem(item: item, model: model)
            MailMoveMenu(item: item, model: model)
            RerunMenuItem(item: item, rerun: model.rerun)
        }
    }
}
