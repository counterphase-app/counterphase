// The Feeds list's rows. Each is an equatable view with plain inputs (its row, selection, summarising, the pending
// Archive all), so moving the selection redraws two rows and an archive only the rows that move (as Mail's list).
//
// An item: line 1 the source's icon, its name and the author, and the age; line 2 the title; the reason chip only when
// it adds something ("Mentions Ben Thompson"); then the wave mark and what Counterphase says it is, on the faint violet
// tint: one line beside the reader (which shows it whole), two when selected in one column. A small thumbnail sits at
// the right when the feed names a picture. On hover: star the source, archive, open in the browser.
// A group row (below the tiers) stands for many items: icon or logo, name, how many are new, the newest headline and a
// strip of up to three pictures; a click opens it in place. Section headers are small coloured labels.

import SwiftUI
import AppKit
import CounterphaseCore

struct FeedRowView: View, Equatable {
    let model: SocialModel
    let row: FeedRow
    let selected: Bool
    let narrow: Bool
    let now: Date
    let summarising: Bool
    let confirming: FeedBulkRequest?
    var grouping: FeedGrouping = .source
    /// For you's header while the model scores new items (the working dots).
    var ranking = false

    nonisolated static func == (a: FeedRowView, b: FeedRowView) -> Bool {
        a.model === b.model && a.row == b.row && a.selected == b.selected && a.narrow == b.narrow && a.now == b.now
            && a.summarising == b.summarising && a.confirming == b.confirming && a.grouping == b.grouping && a.ranking == b.ranking
    }

    var body: some View {
        let model = model, row = row
        let isHeader: Bool = if case .section = row.kind { true } else { false }
        rowContent
            .modifier(FeedDragSource(item: row.item, section: row.context?.section))
            .modifier(FeedSectionDropTarget(section: FeedDragSort.dropSection(for: row), isHeader: isHeader, model: model))
            .modifier(FeedMoveAccessibilityActions(item: row.item, model: model))
    }

    @ViewBuilder private var rowContent: some View {
        let model = model, row = row
        switch row.kind {
        case .section(let section, let ids):
            FeedSectionHeader(section: section, count: ids.count, archiveAll: section == .results ? nil : { model.beginArchiveAll(row.id) },
                              grouping: section == .more && row.fold?.folded != true ? grouping : nil, setGrouping: { model.setGrouping($0) },
                              fold: row.fold, selected: selected,
                              toggleFold: { all in model.toggleFold(section, all: all) }, ranking: ranking)
                .modifier(FeedArchiveConfirm(request: confirming, model: model))
        case .group(let g):
            VStack(alignment: .leading, spacing: 6) {
                FeedGroupRow(group: g, selected: selected, narrow: narrow, archiveAll: { model.beginArchiveAll(row.id) }) {
                    model.select(row.id); model.toggle(g.key)
                }
                .modifier(FeedArchiveConfirm(request: confirming, model: model))
                .contextMenu { FeedGroupMenu(group: g, model: model) }
                FeedbackBarSlot(anchor: "feedgroup:" + g.key)
            }
        case .item(let item, let context):
            VStack(alignment: .leading, spacing: 6) {
                FeedItemRow(item: item, context: context, selected: selected, narrow: narrow, now: now, summarising: summarising,
                            favourite: { model.toggleFavourite($0, of: item) },
                            archive: { model.archive(item) },
                            open: { model.openInBrowser(item) })
                    .contentShape(Rectangle())
                    .onTapGesture { model.activate(row.id) }
                    .contextMenu { FeedItemMenu(item: item, context: context, model: model) }
                FeedbackBarSlot(anchor: model.barAnchor(item, reader: false))
            }
        case .more(let key, let hidden, let open):
            FeedMoreRow(title: key == "held" ? (open ? "Hide held back" : "\(hidden) held back")
                            : (open ? "Show fewer" : "Show \(hidden) more"),
                        open: open, selected: selected) { model.select(row.id); model.toggle(key) }
        case .run(let key, let source, let hidden):
            FeedMoreRow(title: "\(hidden) more from \(source)", open: false, selected: selected) { model.select(row.id); model.toggle(key) }
        case .busy(let key, let source, let hidden, let open, let why):
            // Always shown under a busy source's best posts, so what was folded is one click away; the reason on hover.
            FeedMoreRow(title: BusySourceCopy.foldTitle(source, hidden), open: open, selected: selected) { model.select(row.id); model.toggle(key) }
                .apHelp(why)
                .accessibilityLabel(BusySourceCopy.foldTitle(source, hidden))
                .accessibilityHint(why)
        case .empty(let text):
            EmptyNote(text: text)
        }
    }
}

/// A section's header: a small coloured label (symbol, title, count), the explanation on hover, Archive all on hover
/// (asks first). Over the groups, "By source" chooses how they are grouped. A chevron folds it (3 December 2026): a
/// click folds or unfolds this section, ⌥-click every section; folded, the newest headline shows under the label.
struct FeedSectionHeader: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openSettingsPane) private var openSettingsPane
    @Environment(\.apStaticRendering) private var staticRendering
    @State private var hover = false
    var section: FeedSection
    var count: Int
    var archiveAll: (() -> Void)?
    var grouping: FeedGrouping? = nil
    var setGrouping: (FeedGrouping) -> Void = { _ in }
    /// Nil: the header does not fold (search results).
    var fold: FeedSectionFold? = nil
    var selected = false
    /// Folds or unfolds; true when ⌥ was held (every section).
    var toggleFold: (Bool) -> Void = { _ in }

    private var folded: Bool { fold?.folded == true }

    private var foldHelp: String {
        section.help + "\n" + (folded ? "Click to unfold." : "Click to fold.") + " ⌥-click folds or unfolds every section; ⌘← and ⌘→ fold and unfold the one you are in."
    }
    var ranking = false

    /// Every section keeps a colour (7 December 2026: nothing greyed out).
    var tint: Color {
        if let hue = section.hue { return hue.color(p) }
        switch section {
        case .forYou, .held: return p.voice
        case .results: return p.today
        default: return ChipHue.blue.color(p)
        }
    }

    /// Favourites is lifted: a larger tile and title, as the mock-up's; the rest share Mail's standard header.
    private var lifted: Bool { section == .favourites }

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            label
            // Folded: the newest headline, small, so the section still says what is in it.
            if folded, let newest = fold?.newest {
                Text(newest).font(.system(size: 11.5 * APType.scale)).foregroundStyle(p.dim).lineLimit(1)
                    .padding(.leading, 36).padding(.bottom, 4)
            }
        }
        .padding(.horizontal, 6)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(selected ? p.selection : .clear))
        .overlay { if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 8, style: .continuous)) } }
        .contentShape(Rectangle())
        .onTapGesture { if fold != nil { toggleFold(NSEvent.modifierFlags.contains(.option)) } }
        .onHover { hover = $0 }
        .help(fold == nil ? section.help : foldHelp)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(section.title), \(count)" + (folded ? ", folded. Newest: \(fold?.newest ?? "")" : "")))
        .accessibilityAddTraits(fold == nil ? .isHeader : [.isHeader, .isButton])
        .accessibilityAction(named: folded ? "Unfold" : "Fold") { toggleFold(false) }
    }

    private var label: some View {
        HStack(spacing: 6) {
            if fold != nil {
                Image(systemName: "chevron.right").font(.system(size: 8.5, weight: .bold)).foregroundStyle(hover ? p.dim : p.faint)
                    .rotationEffect(.degrees(folded ? 0 : 90))
                    .frame(width: 10)
            }
            SectionTile(size: lifted ? 22 : 18, tint: tint) {
                if section == .forYou || section == .held {
                    WaveMark(bars: tint, slash: tint, cut: false).frame(width: lifted ? 12 : 10, height: lifted ? 12 : 10)
                } else {
                    Image(systemName: section.symbol).font(.system(size: lifted ? 11 : 9.5, weight: .semibold)).foregroundStyle(tint)
                }
            }
            Text(section.title)
                .font(lifted ? .system(size: 14 * APType.scale, weight: .semibold) : StandardSectionHeader.titleFont)
                .foregroundStyle(lifted ? p.ink : p.text).fixedSize()
            Text("\(count)").font(.system(size: 12, weight: .medium)).foregroundStyle(p.faint).monospacedDigit().fixedSize()
            if ranking {
                WorkingDots(tint: tint, size: 4).help("Choosing what is for you from the newest items")
                    .accessibilityLabel(Text("Choosing what is for you"))
            }
            Spacer(minLength: 4)
            if section == .favourites, let openSettingsPane, !staticRendering {
                // + adds a favourite person; Manage opens Settings → Favourites (9 December 2026).
                FeedIconButton(symbol: "plus", help: "Add a favourite person") {
                    FavouritesIntent.shared.request(.add); openSettingsPane(.favourites)
                }
                .opacity(hover ? 1 : 0).allowsHitTesting(hover)
                FeedHoverPill(title: "Manage", symbol: "star", help: "Open Settings → Favourites. " + FavouritesPane.model) {
                    openSettingsPane(.favourites)
                }
                .opacity(hover ? 1 : 0).allowsHitTesting(hover)
            }
            if let archiveAll {
                // Held back: always visible, "Clear all" (3 December 2026, Marc: "a clear … all held back button").
                let held = section == .held && count > 0
                FeedHoverPill(title: held ? "Clear all" : "Archive all", symbol: "archivebox",
                              help: held ? "Archive all \(count) held-back items: adverts and what went over a source's weekly share. Asks first; Undo brings them back."
                                         : "Archive every item in \(section.title). Asks first; Undo brings them back.",
                              action: archiveAll)
                    .opacity(hover || held ? 1 : 0)
                    .allowsHitTesting(hover || held)
            }
            if let grouping { groupMenu(grouping) }
        }
        .frame(height: lifted ? 28 : 24)
    }

    /// "By source ⌄": Source, Topic or Type.
    @ViewBuilder private func groupMenu(_ current: FeedGrouping) -> some View {
        let label = HStack(spacing: 3) {
            Text("By \(current.title.lowercased())").font(.system(size: 11.5, weight: .medium))
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .semibold))
        }
        .foregroundStyle(p.dim)
        if staticRendering {
            label.fixedSize()
        } else {
            Menu {
                Picker("Group by", selection: Binding(get: { current }, set: { setGrouping($0) })) {
                    ForEach(FeedGrouping.allCases, id: \.self) { g in Text(g.title).tag(g) }
                }
                .pickerStyle(.inline)
            } label: { label }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help("Group by source, topic or type")
        }
    }
}

/// A group below the tiers, closed: its icon or logo, the name, how many are new (or how many in all), the newest
/// headline, and up to three small pictures; a chevron says it opens. Open, the items follow underneath.
struct FeedGroupRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var group: FeedGroup
    var selected: Bool
    var narrow: Bool
    var archiveAll: () -> Void
    var action: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            icon
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(group.label).font(.system(size: 13 * APType.scale, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                    count
                    Spacer(minLength: 4)
                    if hover {
                        FeedIconButton(symbol: "archivebox", help: "Archive all \(group.ids.count) in \(group.label). Asks first; Undo brings them back.",
                                       action: archiveAll)
                    }
                }
                .frame(height: 20)
                if !group.open {
                    Text(group.newest).font(.system(size: 12.5 * APType.scale)).foregroundStyle(p.dim).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !group.open, !group.thumbs.isEmpty { strip }
            Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.faint)
                .rotationEffect(.degrees(group.open ? 90 : 0))
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(RowShape(kind: .solo).fill(selected ? p.selection : hover ? p.card2 : .clear))
        .rowSurface(RowShape(kind: .solo), selected: selected, palette: p)
        .contentShape(Rectangle())
        .onTapGesture(perform: action)
        .onHover { hover = $0 }
        .help(group.open ? "Close \(group.label)" : "Open \(group.label): \(group.ids.count) \(group.ids.count == 1 ? "item" : "items")")
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("\(group.label), \(group.newCount) new of \(group.ids.count). \(group.newest)"))
        .accessibilityAddTraits(.isButton)
        .accessibilityValue(Text(group.open ? "open" : "closed"))
    }

    @ViewBuilder private var icon: some View {
        switch group.icon {
        case .source(let host, let name):
            SourceIconView(host: host, name: name, hue: group.hue, size: 26)
        case .symbol(let symbol):
            Image(systemName: symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(group.hue.color(p))
                .frame(width: 26, height: 26)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(group.hue.color(p).opacity(p.isDark ? 0.22 : 0.14)))
        }
    }

    /// "3 new" in the group's colour, or the plain count when nothing is new.
    private var count: some View {
        Group {
            if group.newCount > 0 {
                Text("\(group.newCount) new").foregroundStyle(group.hue.color(p))
            } else {
                Text("\(group.ids.count)").foregroundStyle(p.faint)
            }
        }
        .font(.system(size: 11.5, weight: .semibold)).monospacedDigit().fixedSize()
    }

    private var strip: some View {
        HStack(spacing: -6) {
            ForEach(Array(group.thumbs.prefix(narrow ? 2 : 3).enumerated()), id: \.offset) { _, t in
                Group {
                    switch t {
                    case .picture(let url): FeedPicture(url: url, pixels: 64, corner: 6)
                    case .source(let host, let name, let hue): SourceIconView(host: host, name: name, hue: hue, size: 26)
                    }
                }
                .frame(width: 26, height: 26)
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.background, lineWidth: 1.5))
            }
        }
        .accessibilityHidden(true)
    }
}

/// "Archive 12 items in For you?", anchored to the header.
struct FeedArchiveConfirm: ViewModifier {
    var request: FeedBulkRequest?
    var model: SocialModel

    func body(content: Content) -> some View {
        content.popover(isPresented: Binding(get: { request != nil }, set: { if !$0 { model.cancelArchiveAll() } }), arrowEdge: .bottom) {
            if let request {
                FeedArchiveConfirmation(request: request, confirm: { model.confirmArchiveAll() }, cancel: { model.cancelArchiveAll() })
            }
        }
    }
}

struct FeedArchiveConfirmation: View {
    @Environment(\.apPalette) private var p
    var request: FeedBulkRequest
    var confirm: () -> Void
    var cancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(request.question).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text(FeedBulkRequest.detail).font(.system(size: 12)).foregroundStyle(p.dim)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                Button("Archive", action: confirm).keyboardShortcut(.defaultAction)
            }
            .controlSize(.small)
        }
        .padding(14)
        .frame(width: 290)
    }
}

/// A small pill that shows on hover (a header's Archive all).
struct FeedHoverPill: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var title: String
    var symbol: String
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 10.5, weight: .medium))
                Text(title).font(.system(size: 12, weight: .medium)).fixedSize()
            }
            .foregroundStyle(hover ? p.ink : p.dim)
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Capsule().fill(hover ? p.card2 : p.card))
            .overlay(Capsule().strokeBorder(p.line))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(help)
    }
}

/// "Show 5 more" under a group, or the Held back fold line.
struct FeedMoreRow: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var title: String
    var open: Bool
    var selected: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9, weight: .semibold))
                Text(title).font(.system(size: 12.5, weight: .medium))
                Spacer(minLength: 0)
            }
            .foregroundStyle(hover || selected ? p.ink : p.dim)
            .padding(.horizontal, 12).frame(height: 28)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(selected ? p.selection : hover ? p.card : .clear))
            .overlay { if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 8, style: .continuous)) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
    }
}

/// One item: source line, title, what Counterphase says; the picture at the right.
struct FeedItemRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.readLater) private var readLater
    @Environment(\.podcastPlayer) private var podcast
    @Environment(\.openPodcastShow) private var openShow
    @State private var hover = false
    @State private var sourceHover = false
    @State private var pictureGone = false
    var item: SocialItem
    var context: FeedItemContext
    var selected: Bool
    var narrow: Bool
    var now: Date
    var summarising: Bool
    var favourite: (SocialModel.FavouriteKind) -> Void
    var archive: () -> Void
    var open: () -> Void

    private var lifted: Bool { context.section == .favourites }

    /// The reason chip's colour: amber for a favourite, the voice colour for what Counterphase found.
    private var reasonTint: Color {
        context.favouriteSource || context.favouriteAuthor ? ChipHue.amber.color(p) : p.voice
    }

    private var byline: String? {
        let author = item.creator.trimmingCharacters(in: .whitespaces)
        guard !author.isEmpty, FeedFavourites.fold(author) != FeedFavourites.fold(item.sourceName) else { return nil }
        return author
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                sourceLine
                Text(item.title)
                    .font(.system(size: (lifted ? 14.25 : 13.5) * APType.scale, weight: item.seen && !lifted ? .regular : .semibold))
                    .foregroundStyle(p.ink)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, Self.indent)
                if context.newToYou {
                    HStack(spacing: 6) {
                        newToYouTag
                        if let reason = context.reason { reasonChip(reason) } else { Spacer(minLength: 0) }
                    }
                    .padding(.leading, Self.indent)
                } else if let reason = context.reason {
                    reasonChip(reason).padding(.leading, Self.indent)
                }
                aiLine.padding(.leading, Self.indent)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let video = FeedVideo.of(item), !pictureGone {
                // The same square as a picture (row height unchanged), with a play glyph and the duration when known.
                FeedPicture(url: video.thumbnail, pixels: 120, corner: 7, crop: video.aspect, gone: $pictureGone)
                    .frame(width: narrow ? 44 : 52, height: narrow ? 44 : 52)
                    .overlay {
                        Image(systemName: "play.fill").font(.system(size: 8, weight: .bold)).foregroundStyle(.white)
                            .offset(x: 0.5)
                            .frame(width: 18, height: 18)
                            .background(Circle().fill(Color.black.opacity(0.6)))
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if let d = video.duration {
                            Text(FeedVideo.durationText(d))
                                .font(.system(size: 9, weight: .semibold).monospacedDigit()).foregroundStyle(.white)
                                .lineLimit(1).fixedSize()
                                .padding(.horizontal, 3).padding(.vertical, 1)
                                .background(RoundedRectangle(cornerRadius: 3, style: .continuous).fill(Color.black.opacity(0.75)))
                                .padding(3)
                        }
                    }
                    .padding(.top, 2)
            } else if let episode, let podcast {
                // A podcast episode: its artwork with the progress line once started (podcast player §1).
                EpisodeArtwork(image: item.image, size: narrow ? 44 : 52, progress: podcast.progress(for: episode.ref).flatMap { $0.isStarted ? $0.fraction : nil })
                    .padding(.top, 2)
            } else if let image = item.image, !pictureGone {
                FeedPicture(url: image, pixels: 120, corner: 7, gone: $pictureGone)
                    .frame(width: narrow ? 44 : 52, height: narrow ? 44 : 52)
                    .padding(.top, 2)
            }
        }
        // Favourites are lifted (a little more room, the amber edge); the rest are standard. No source-colour rail: a
        // colour at the edge means a lifted row, and red only ever a problem (7 December 2026).
        .padding(.horizontal, lifted ? 13 : 12).padding(.vertical, lifted ? 10 : 9)
        .background(RowShape(kind: .solo).fill(selected ? p.selection : .clear))
        .rowSurface(RowShape(kind: .solo), selected: selected, palette: p, level: lifted ? .lifted : .standard, edge: lifted)
        .onHover { hover = $0 }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(accessibilityText))
    }

    static let indent: CGFloat = 20 + 8

    /// The favourite's handle for an X via Grok person or post item (the reposter for a repost), else nil.
    static func xPerson(_ item: SocialItem) -> String? {
        if let d = item.x?.person { return d.handle }
        if let post = item.x?.post { return post.repostedBy ?? post.handle }
        return nil
    }

    private var sourceLine: some View {
        HStack(spacing: 8) {
            Group {
                if let who = Self.xPerson(item) {
                    // Favourite people on X: the person's own colour, as on their card.
                    XAvatar(handle: who, name: item.creator, size: 20)
                } else {
                    SourceIconView(host: item.iconHost, name: item.sourceName, hue: context.hue, size: 20)
                }
            }
            // X, YouTube or a site's feed at a glance (FeedSourceMark.swift).
            .feedSourceBadge(FeedSourceMark.of(item), hue: context.hue)
            HStack(spacing: 4) {
                if item.kind == .podcast, let openShow {
                    // A show's name opens its page: every episode the feed lists.
                    Button { openShow(item.feedID) } label: {
                        Text(item.sourceName)
                            .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.text).lineLimit(1)
                            .underline(sourceHover)
                    }
                    .buttonStyle(.plain)
                    .onHover { sourceHover = $0 }
                    .help("All episodes of \(item.sourceName)")
                } else {
                Text(item.sourceName)
                    .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.text).lineLimit(1)
                }
                if context.favouriteSource {
                    Image(systemName: "star.fill").font(.system(size: 9)).foregroundStyle(ChipHue.amber.color(p))
                        .help("A favourite. " + FavouritesPane.model)
                        .accessibilityLabel(Text("favourite"))
                }
                if let byline {
                    Text("· " + byline).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                }
            }
            .layoutPriority(-1)
            Spacer(minLength: 4)
            if hover { quickActions.fixedSize() }
            if let episode, let podcast {
                EpisodeRowTime(ref: episode.ref, duration: episode.duration, player: podcast).font(APType.time)
            }
            // Archive is in the hover set with its own symbol (7 December 2026): no separate checkmark.
            Text(AgeText.short(item.published, now: now)).font(APType.time).foregroundStyle(p.dim).lineLimit(1).fixedSize()
        }
        .frame(height: 20)
    }

    /// Why it is here ("Mentions Ben Thompson"), on its own line so the source never truncates. Only when it adds
    /// something (`FeedRanking.listReason`).
    private func reasonChip(_ reason: String) -> some View {
        HStack(spacing: 4) {
            if context.favouriteSource || context.favouriteAuthor {
                Image(systemName: "star.fill").font(.system(size: 8.5))
            } else {
                WaveMark(bars: reasonTint, slash: reasonTint, cut: false).frame(width: 10, height: 10)
            }
            Text(reason).font(.system(size: 11, weight: .semibold)).lineLimit(1).truncationMode(.tail)
        }
        .foregroundStyle(reasonTint)
        .padding(.horizontal, 7).padding(.vertical, 1.5)
        .background(Capsule().fill(reasonTint.opacity(0.13)))
        // Hugs short reasons, shortens long ones (a model's reason can be long): never wider than the row, so a narrow
        // list no longer pushes the card past its edge (3 December 2026).
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        // From a source that posts a lot: why its posts are picked or folded.
        .apHelp(context.busyWhy ?? "")
        .help(item.lift != nil ? "\(reason): from what Counterphase knows you care about" : reason)
    }

    /// Something new now and then (4 December 2026): a quiet outline tag on the exploration item, explained on hover.
    private var newToYouTag: some View {
        Text(FeedExploration.tag)
            .font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim).lineLimit(1).fixedSize()
            .padding(.horizontal, 7).padding(.vertical, 1.5)
            .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
            .help(FeedExploration.help)
    }

    /// The hover set (command placement, 7 December 2026): Archive and the Reading list bookmark, as in the item's
    /// list (`FeedCommands`). The source's star stays on its name, on * and in right-click; the browser is on W, in the
    /// reader and in right-click.
    /// A podcast episode with its audio address (podcast player).
    private var episode: PodcastEpisodeRef? { PodcastEpisodeRef.feed(item) }

    private var quickActions: some View {
        HStack(spacing: 2) {
            if let episode, let podcast {
                let playing = podcast.isPlaying(episode.ref)
                FeedIconButton(symbol: playing ? "pause.fill" : "play.fill", tint: p.world, help: playing ? "Pause (P)" : "Play it here (P)") {
                    if playing { podcast.pause() } else { podcast.play(episode) }
                }
            }
            FeedIconButton(symbol: "archivebox", help: "Archive (E)", action: archive)
            if let readLater {
                if readLater.isSaved(item) {
                    FeedIconButton(symbol: ReadingListCopy.savedSymbol, tint: ReadingListTab.tint(p),
                                   help: "In your Reading list. Click to take it out") { readLater.toggle(item) }
                } else {
                    FeedIconButton(symbol: ReadingListCopy.symbol, help: "\(SavedDraft.kind(item).saveLabel): save it to your Reading list (Q)") {
                        readLater(item)
                    }
                }
            }
        }
    }

    @ViewBuilder private var aiLine: some View {
        if !item.gist.isEmpty || summarising {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                WaveMark(bars: p.voice, slash: p.voice, cut: false)
                    .frame(width: 12, height: 12)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1.5 }
                if item.gist.isEmpty {
                    HStack(spacing: 7) {
                        Text("Summarising…").font(APType.rowVoice.italic()).foregroundStyle(p.dim)
                        WorkingDots()
                    }
                } else {
                    Text(item.gist).font(APType.rowVoice).foregroundStyle(p.text)
                        .lineSpacing(2).lineLimit(gistLines).truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(lifted ? p.voiceBackground : p.voiceSoft))
            .help(item.gist.isEmpty ? item.why : item.gist)
        }
    }

    /// One line beside the reader, which shows the item whole (so moving the selection never changes a row's
    /// height); in one column the selected row opens to two.
    private var gistLines: Int { !narrow && selected ? 2 : 1 }

    private var accessibilityText: String {
        var parts = [item.sourceName, item.title]
        if let v = FeedVideo.of(item) { parts.append("Video" + (v.duration.map { ", " + FeedVideo.durationText($0) } ?? "")) }
        if context.newToYou { parts.append(FeedExploration.tag) }
        if let r = context.reason { parts.append(r) }
        if !item.gist.isEmpty { parts.append(item.gist) }
        if !item.seen { parts.append("new") }
        return parts.joined(separator: ". ")
    }
}

/// A borderless symbol button (a row's hover actions, the reader's stars).
struct FeedIconButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var symbol: String
    var tint: Color? = nil
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(tint ?? (hover ? p.ink : p.dim))
                .frame(width: 24, height: 22)
                .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(hover ? p.card2 : .clear))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(help))
    }
}

/// A row's context menu: the same verbs as the reader, plus the finer mutes.
/// A group header's menu: More, Less or Never for the named group itself (its feed, label or kind).
struct FeedGroupMenu: View {
    var group: FeedGroup
    var model: SocialModel

    var body: some View {
        if let center = model.taught, let target = Self.target(group) {
            let subject = RuleSubject(destination: .feeds, targets: [target])
            ForEach(RuleEffect.allCases, id: \.self) { e in
                Button(e.title + " · " + target.label) { center.give(e, on: subject, anchor: "feedgroup:" + group.key, group: [target]) }
                    .accessibilityLabel(Text(RuleCopy.spoken(e, [target], in: .feeds)))
            }
        }
    }

    /// The group as a rule target: a source by name, a label (area) or a kind. Topic groups from Trending have none.
    static func target(_ g: FeedGroup) -> RuleTarget? {
        let parts = g.key.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2, !parts[1].hasPrefix("*") else { return nil }
        switch parts[0] {
        case "source": return RuleTarget(.source, key: "name:" + parts[1], label: g.label)
        case "topic": return RuleTarget(.area, key: g.label, label: g.label)
        case "type": return FeedUse(rawValue: parts[1]).map { RuleTarget(.kind, key: $0.rawValue, label: $0.kindTitle) }
        default: return nil
        }
    }
}

struct FeedItemMenu: View {
    var commands = ItemCommandEnvironment()
    var item: SocialItem
    var context: FeedItemContext
    var model: SocialModel

    /// The complete list (`FeedCommands`, as the reader's bar and the Item menu), then Move to… and teaching.
    var body: some View {
        ItemCommandMenu(FeedCommands.list(item, model: model, services: commands.services)) {
            FeedMoveMenu(item: item, model: model)
            if let center = model.taught {
                let subject = item.ruleSubject()
                Button(model.learning.isBusy(item.sourceName) ? BusySourceCopy.moreLikeThis(item.sourceName) : "More like this") {
                    model.like(item, true, reader: false)
                }
                Button("Less like this") { model.like(item, false, reader: false) }
                Menu("Never") {
                    ForEach(subject.chips) { t in
                        Button(t.display(in: .feeds)) { center.give(.never, on: subject, anchor: model.barAnchor(item, reader: false), group: [t]) }
                    }
                }
                Button("What Counterphase learnt…") { center.showRule(item.taught?.record) }
            }
        }
    }
}
