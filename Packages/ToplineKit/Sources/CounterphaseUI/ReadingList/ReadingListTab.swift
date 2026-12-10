// The Reading list tab: the list (filters, the tidy's sections, a quiet let-go line) and the item on the right.
// Text and mail show in full on the right, in their source's reader; Focus is a choice (F). A video plays in the
// right pane or opens in the browser (Settings → Feeds → Videos). The list's width is dragged on the divider and kept
// (`ListDetailSplit`, `ResizablePanel.readingList`), as in Mail and Feeds.

import SwiftUI
import WebKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

struct ReadingListTab: View {
    @Environment(\.apPalette) private var p
    var model: ReadingListModel
    var widths: PanelWidths
    @State private var clampedContent: CGFloat = 1100
    @State private var liveWidth = LiveWidthRef()

    /// `widths` keeps the list's dragged width (the shell's, saved across launches); previews and tests may omit it.
    init(model: ReadingListModel, widths: PanelWidths? = nil) {
        self.model = model
        self.widths = widths ?? PanelWidths()
    }

    var body: some View {
        if model.showingHighlights {
            HighlightsLibraryView(model: model.highlights, back: { model.showingHighlights = false })
        } else {
            ListDetailSplit(widths: widths, panel: .readingList, content: clampedContent, liveContent: liveWidth) {
                ReadingListColumn(model: model, roomy: widths.readingList >= 420)
            } detail: {
                ReadingDetailPane(model: model)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { newWidth in
                liveWidth.width = newWidth
                let currentList = SplitLayout.listWidth(.readingList, stored: widths[.readingList], content: clampedContent)
                let nextList = SplitLayout.listWidth(.readingList, stored: widths[.readingList], content: newWidth)
                if abs(nextList - currentList) >= 1 { clampedContent = newWidth }
            }
            .onChange(of: widths.readingList) { _, _ in
                clampedContent = liveWidth.width
            }
            .background(p.background)
        }
    }

    static func tint(_ p: APPalette) -> Color { ChipHue.blue.color(p) }

    static func hue(_ kind: SavedKind) -> ChipHue {
        switch kind {
        case .article: .violet
        case .video: .coral
        case .newsletter: .teal
        case .mail: .amber
        case .post: .blue
        case .podcast: .green
        }
    }
}

// MARK: - List

struct ReadingListColumn: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: ReadingListModel
    /// Wide enough for the Highlights pill's word beside the filters; narrower, its icon alone (it never wraps).
    var roomy = true

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(EdgeInsets(top: 34, leading: 18, bottom: 10, trailing: 14))     // clear of the window buttons
            // One bar (Ask/OmnibarView.swift): typing filters the list at once; ↩ asks, or takes a request.
            VStack(alignment: .leading, spacing: 8) {
                OmnibarField(model: model.omni, ask: model.assistant, title: "Search or ask", tint: ReadingListTab.tint(p),
                             quickAdd: model.assistant.services.quickAdd?())
                AskBar(model: model.assistant, tint: ReadingListTab.tint(p), field: false)
            }
            .padding(.horizontal, 14).padding(.bottom, 10)
            .zIndex(1)      // a long request in the bar drops over the list, never under it
            .background {
                ZStack {
                    Button("Search") { model.omni.focus() }.keyboardShortcut("f", modifiers: .command)
                    Button("Search or ask") { model.omni.focus() }.keyboardShortcut("k", modifiers: .command)
                }
                .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
            }
            filters.padding(.horizontal, 18).padding(.bottom, 8)
            if model.confirmingClearAll { clearAllConfirm.padding(.horizontal, 14).padding(.bottom, 8) }
            if !model.letGo.isEmpty { letGoLine.padding(.horizontal, 18).padding(.bottom, 8) }
            if let note = model.tidyNote {
                Text(note).font(APType.meta).foregroundStyle(p.dim).padding(.horizontal, 18).padding(.bottom, 6)
            }
            Rectangle().fill(p.line).frame(height: 1)
            if model.sections.isEmpty {
                empty
            } else if staticRendering {
                Color.clear.overlay(alignment: .top) { list.fixedSize(horizontal: false, vertical: true) }.clipped()
            } else {
                ScrollView { list }
            }
        }
    }

    private var header: some View {
        let tint = ReadingListTab.tint(p)
        return HStack(spacing: 10) {
            Image(systemName: ReadingListCopy.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 26, height: 26)
                .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(tint.opacity(p.isDark ? 0.22 : 0.14)))
            VStack(alignment: .leading, spacing: 1) {
                Text(ReadingListCopy.title).font(APType.sectionTitle).foregroundStyle(p.ink).lineLimit(1)
                Text(subtitle).font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
            }
            .help("Saved from Mail and Feeds with Read later (Q). Not Later (L), which hides a mail until a time you choose.")
            Spacer(minLength: 6)
            if model.tidying {
                HStack(spacing: 6) {
                    WorkingDots(tint: p.voice, size: 4)
                    Text("Tidying…").font(APType.meta).foregroundStyle(p.voice).lineLimit(1)
                }
                .fixedSize()
                .help("The assistant model is sorting your list into Top picks, Coming up and Someday")
            } else if model.canTidy {
                FeedIconButton(symbol: "wand.and.stars", tint: p.voice,
                               help: "Tidy now: the assistant model sorts the list and suggests what to let go. Nothing is removed without you") {
                    Task { await model.tidy() }
                }
            }
            if roomy {
                if model.hasDone {
                    headerButton("Clear done", help: "Removes the items marked done. Undo brings them back") { model.clearDone() }
                }
                if !model.items.isEmpty {
                    headerButton("Clear all…", help: "Empties the whole list after asking. Undo brings it back") { model.beginClearAll() }
                }
            } else if model.hasDone || !model.items.isEmpty {
                Menu {
                    if model.hasDone {
                        Button("Clear done") { model.clearDone() }
                    }
                    if !model.items.isEmpty {
                        Button("Clear all…", role: .destructive) { model.beginClearAll() }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                        .frame(width: 24, height: 22)
                        .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .apHelp("Clear done or clear all saved items")
            }
        }
    }

    private func headerButton(_ title: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                .padding(.horizontal, 8).padding(.vertical, 3)
                .background(Capsule().fill(p.card2)).overlay(Capsule().strokeBorder(p.line))
        }
        .buttonStyle(.plain).fixedSize().apHelp(help)
    }

    private var subtitle: String {
        let n = model.saved.count, unread = model.unreadCount
        if n == 0 { return "Nothing saved yet" }
        return "\(n) saved" + (unread > 0 ? " · \(unread) not opened" : "")
    }

    private var filters: some View {
        HStack(spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(SavedFilter.allCases, id: \.self) { f in
                        let on = model.filter == f
                        let n = model.count(f)
                        Button { model.filter = f } label: {
                            HStack(spacing: 5) {
                                Text(f.title).font(.system(size: 12.5, weight: on ? .semibold : .regular)).lineLimit(1)
                                if n > 0 { Text("\(n)").font(.system(size: 11, weight: .semibold).monospacedDigit()).opacity(0.7).lineLimit(1) }
                            }
                            .fixedSize()
                            .foregroundStyle(on ? p.ink : p.dim)
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .background(Capsule().fill(on ? ReadingListTab.tint(p).opacity(p.isDark ? 0.24 : 0.14) : p.card2))
                            .overlay(Capsule().strokeBorder(on ? ReadingListTab.tint(p).opacity(0.4) : p.line))
                        }
                        .buttonStyle(.plain)
                        .fixedSize()
                        .apHelp(help(f))
                    }
                }
            }
            highlightsPill
        }
    }

    /// The way to every highlight, organised by source or date.
    private var highlightsPill: some View {
        let tint = HighlightsCopy.tint(p)
        return Button { model.showingHighlights = true } label: {
            HStack(spacing: 5) {
                Image(systemName: HighlightsCopy.symbol).font(.system(size: 10.5, weight: .semibold))
                if roomy { Text(HighlightsCopy.title).font(.system(size: 12.5, weight: .medium)).lineLimit(1) }
            }
            .foregroundStyle(tint)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .background(Capsule().fill(tint.opacity(p.isDark ? 0.2 : 0.12)))
            .overlay(Capsule().strokeBorder(tint.opacity(0.35)))
        }
        .buttonStyle(.plain).fixedSize()
        .apHelp("Highlights: everything you highlighted in Focus, by source or by date, with search")
        .accessibilityLabel(Text(HighlightsCopy.title))
    }

    private func help(_ f: SavedFilter) -> String {
        switch f {
        case .all: "Everything you saved"
        case .read: "Articles, newsletters, mail and posts"
        case .watch: "Videos"
        case .listen: "Podcasts"
        }
    }

    private var clearAllConfirm: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.circle").foregroundStyle(p.overdue)
            Text("Clear all \(model.items.count)? Undo brings them back.").font(APType.meta).foregroundStyle(p.ink)
            Spacer(minLength: 4)
            PillButton("Clear all", primary: p.overdue, compact: true) { model.clearAll() }.fixedSize()
            PillButton("Cancel", compact: true) { model.confirmingClearAll = false }.fixedSize()
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.overdue.opacity(0.08)))
    }

    /// One quiet line: never removes anything by itself.
    private var letGoLine: some View {
        let picks = model.letGo
        return HStack(spacing: 6) {
            Image(systemName: "leaf").font(.system(size: 11)).foregroundStyle(p.dim)
            Text("\(picks.count) you might let go: \(picks.first?.why.lowercasedFirst ?? "")\(picks.count > 1 ? " and more" : "")")
                .font(APType.meta).foregroundStyle(p.dim).lineLimit(1)
            Spacer(minLength: 4)
            Button("Clear these") { model.clearLetGo() }
                .buttonStyle(.plain).font(.system(size: 12, weight: .semibold)).foregroundStyle(ReadingListTab.tint(p)).fixedSize()
        }
        .help(picks.map { "\($0.item.title): \($0.why)" }.joined(separator: "\n"))
    }

    private var list: some View {
        LazyVStack(alignment: .leading, spacing: 2) {
            ForEach(model.sections) { section in
                ReadingSectionHeader(section: section)
                    .padding(.top, 12).padding(.bottom, 2).padding(.horizontal, 14)
                ForEach(section.items) { item in
                    ReadingRow(item: item, selected: model.selectedID == item.id, summarising: model.summarising.contains(item.ref),
                               now: model.now(), calendar: model.calendar,
                               toggleDone: { model.toggleDone(item.id) }, remove: { model.remove(item.id) })
                        .contentShape(Rectangle())
                        .onTapGesture { model.open(item.id) }
                        // The complete list (`SavedCommands`, as the reader's bar and the Item menu).
                        .contextMenu { SavedItemMenu(item: item, model: model) }
                        .padding(.horizontal, 8)
                }
            }
        }
        .padding(.bottom, 16)
    }

    private func openTitle(_ item: SavedItem) -> String { ReadingDetailPane.openTitle(item, videos: model.videoOpening()) }

    private var empty: some View {
        VStack(spacing: 12) {
            ZStack {
                Circle().fill(ReadingListTab.tint(p).opacity(0.12)).frame(width: 56, height: 56)
                Image(systemName: ReadingListCopy.symbol).font(.system(size: 22, weight: .semibold)).foregroundStyle(ReadingListTab.tint(p))
            }
            Text(!model.query.isEmpty ? "Nothing saved matches" : model.filter == .all ? "Nothing saved for later" : "Nothing to \(model.filter.title.lowercased()) here")
                .font(APType.sectionTitle).foregroundStyle(p.ink)
            Text("Press Q, or Read later, on a mail or a feed item. It stays where it is, and waits here.")
                .font(APType.sectionSub).foregroundStyle(p.dim).multilineTextAlignment(.center).frame(maxWidth: 300)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct ReadingSectionHeader: View {
    @Environment(\.apPalette) private var p
    var section: ReadingSection

    private var tint: Color {
        switch section.kind {
        case .tier(.top): p.voice
        case .tier(.soon): ReadingListTab.tint(p)
        case .tier(.someday), .done: p.dim
        }
    }

    private var symbol: String {
        switch section.kind {
        case .tier(.top): "star"
        case .tier(.soon): "calendar"
        case .tier(.someday): "tray"
        case .done: "checkmark"
        }
    }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: symbol).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 20, height: 20)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(tint.opacity(p.isDark ? 0.22 : 0.13)))
            Text(section.title).font(APType.groupLabel).foregroundStyle(p.ink)
            Text("\(section.items.count)").font(.system(size: 11, weight: .semibold).monospacedDigit()).foregroundStyle(p.dim)
                .padding(.horizontal, 6).padding(.vertical, 1).background(Capsule().fill(p.card2))
            Spacer(minLength: 0)
        }
        .help(helpText)
    }

    private var helpText: String {
        switch section.kind {
        case .tier(let t): t.help
        case .done: "Finished. Clear done removes them; until then they stay here, struck through"
        }
    }
}

struct ReadingRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.podcastPlayer) private var podcast
    @State private var hover = false
    @State private var pictureGone = false
    var item: SavedItem
    var selected: Bool
    /// Moved here by a Reading list rule and being summarised now: the working dots in place of the gist.
    var summarising = false
    var now: Date
    var calendar: Calendar
    var toggleDone: () -> Void
    var remove: () -> Void

    private static let leadingColumnWidth: CGFloat = 56

    private var done: Bool { item.status == .done }

    private var presentation: ReadingRowPresentation {
        let podState = ReadingRowPodcastState.from(item: item, player: podcast)
        return ReadingRowPresentation(item: item, now: now, calendar: calendar, podcast: podState)
    }

    private var podcastEpisode: PodcastEpisodeRef? {
        guard item.kind == .podcast else { return nil }
        let duration = podcast?.progress(for: item.ref)?.duration ?? item.minutes.map { Double($0) * 60 }
        return PodcastEpisodeRef.saved(item, duration: duration)
    }

    private var kindGlyphTint: Color {
        let hue = ReadingListTab.hue(item.kind).color(p)
        switch item.kind {
        case .mail: return p.mail.opacity(0.9)
        case .podcast: return presentation.meta.isPlayingDetail ? p.world : hue.opacity(0.9)
        case .video: return hue.opacity(0.9)
        case .article, .newsletter, .post: return p.dim
        }
    }

    var body: some View {
        let pres = presentation
        let meta = pres.meta
        HStack(alignment: .top, spacing: 10) {
            leadingVisual(pres.visual)
                .frame(width: Self.leadingColumnWidth, alignment: .center)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                Text(item.title)
                    .font(.system(size: 13.5 * APType.scale, weight: item.isUnread ? .semibold : .regular))
                    .foregroundStyle(done ? p.dim : p.ink)
                    .strikethrough(done, color: p.faint)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 5) {
                    Image(systemName: meta.kindSymbol)
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(kindGlyphTint)
                        .accessibilityHidden(true)
                    Text(meta.sourceLabel).foregroundStyle(p.text).lineLimit(1).layoutPriority(-1)
                    if let detail = meta.detailText {
                        dot
                        if meta.isPlayingDetail {
                            Label(detail, systemImage: "play.fill").labelStyle(.titleAndIcon)
                                .font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.world).fixedSize()
                        } else {
                            Text(detail).foregroundStyle(p.dim).monospacedDigit().fixedSize()
                        }
                    }
                    if meta.showPlayNextTag {
                        dot
                        Text("Next").foregroundStyle(p.world).fixedSize()
                    }
                    if let badge = meta.sourceBadge {
                        dot
                        Text(badge).foregroundStyle(p.dim).fixedSize()
                            .help("Synced with Readwise Reader")
                    }
                    dot
                    Text(meta.savedAgo).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                }
                .font(APType.meta)
                let gist = ReadableText.clean(item.gist)
                if !gist.isEmpty, !done {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 11, height: 11)
                            .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1.5 }
                        Text(gist).font(APType.rowVoice).foregroundStyle(p.text).lineLimit(2)
                    }
                } else if summarising, !done {
                    HStack(spacing: 6) {
                        WorkingDots(tint: p.voice)
                        Text("Summarising on this Mac…").font(APType.rowVoice).foregroundStyle(p.faint)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 2) {
                if let podcast, let ep = podcastEpisode, pres.showPodcastPlayButton(hover: hover, selected: selected) {
                    let playing = podcast.isPlaying(ep.ref)
                    FeedIconButton(symbol: playing ? "pause.fill" : "play.fill", tint: playing ? p.world : nil,
                                   help: playing ? "Pause (P)" : "Play it here (P)") {
                        if playing { podcast.pause() } else { podcast.play(ep) }
                    }
                }
                // Done stays in view; Remove is on ⌫, in right-click and in the reader (7 December 2026).
                FeedIconButton(symbol: done ? "checkmark.circle.fill" : "checkmark.circle", tint: done ? p.today : nil,
                               help: done ? "Not done yet (X)" : "Done (X): it moves to Done; Undo brings it back", action: toggleDone)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(selected ? p.selection : hover ? p.card2 : .clear))
        .overlay { if selected { FocusRing(shape: RoundedRectangle(cornerRadius: 8, style: .continuous)) } }
        .opacity(done ? 0.75 : 1)
        .onHover { hover = $0 }
        .help(item.tierWhy.isEmpty ? item.kind.noun : item.tierWhy)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text(pres.accessibilityLabel))
    }

    private var dot: some View { Text("·").foregroundStyle(p.faint) }

    @ViewBuilder private func leadingVisual(_ visual: ReadingRowVisual) -> some View {
        let hue = ReadingListTab.hue(item.kind).color(p)
        switch visual {
        case .podcast(let artwork, let progress, let isPlaying):
            podcastThumb(artwork: artwork, progress: progress, isPlaying: isPlaying, hue: hue)
        case .video(let thumbnail, let isShort, let durationBadge):
            videoThumb(thumbnail: thumbnail, isShort: isShort, durationBadge: durationBadge, hue: hue)
        case .article(let thumbnail, let symbol):
            articleThumb(thumbnail: thumbnail, symbol: symbol, hue: hue)
        case .mail:
            mailThumb
        }
    }

    /// Square 44×44 show artwork (or restrained headphones tile) with subtle audio cue and bottom progress bar when started.
    private func podcastThumb(artwork: URL?, progress: Double?, isPlaying: Bool, hue: Color) -> some View {
        let hasArt = artwork != nil && !pictureGone
        return Group {
            if let artwork, !pictureGone {
                FeedPicture(url: artwork, pixels: 132, corner: 8, gone: $pictureGone)
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line.opacity(0.6), lineWidth: 0.5))
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: isPlaying ? "waveform" : "headphones")
                            .font(.system(size: 8.5, weight: .semibold)).foregroundStyle(.white)
                            .frame(width: 16, height: 16)
                            .background(Circle().fill(Color.black.opacity(0.62)))
                            .padding(.trailing, 3)
                            .padding(.bottom, progress != nil ? 7 : 3)
                    }
            } else {
                Image(systemName: isPlaying ? "waveform" : "headphones")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(isPlaying ? p.world : hue)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(hue.opacity(p.isDark ? 0.18 : 0.11)))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(hue.opacity(p.isDark ? 0.28 : 0.20), lineWidth: 0.5))
            }
        }
        .frame(width: 44, height: 44)
        .overlay(alignment: .bottom) {
            if let progress, progress > 0 {
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(hasArt ? Color.white.opacity(0.35) : p.line)
                        Capsule().fill(hasArt ? Color.white : hue).frame(width: max(3, g.size.width * min(1, progress)))
                    }
                }
                .frame(height: 2.5)
                .padding(.horizontal, 4).padding(.bottom, 3)
                .shadow(color: .black.opacity(hasArt ? 0.28 : 0), radius: 1)
                .accessibilityHidden(true)
            }
        }
    }

    /// Widescreen 16:9 frame (56×32) with subtle play glyph and optional compact duration pill in the corner.
    private func videoThumb(thumbnail: URL?, isShort: Bool, durationBadge: String?, hue: Color) -> some View {
        let hasThumb = thumbnail != nil && !pictureGone
        return Group {
            if let thumbnail, !pictureGone {
                FeedPicture(url: thumbnail, pixels: 168, corner: 6, crop: isShort ? 9.0 / 16.0 : 16.0 / 9.0, gone: $pictureGone)
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(p.line.opacity(0.7), lineWidth: 0.5))
                    .overlay {
                        Image(systemName: "play.fill").font(.system(size: 7.5, weight: .bold)).foregroundStyle(.white)
                            .offset(x: 0.5)
                            .frame(width: 18, height: 18)
                            .background(Circle().fill(Color.black.opacity(0.56)))
                    }
            } else {
                Image(systemName: "play.rectangle")
                    .font(.system(size: durationBadge == nil ? 14 : 12.5, weight: .medium))
                    .foregroundStyle(hue)
                    .offset(x: durationBadge == nil ? 0 : -6, y: durationBadge == nil ? 0 : -2)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(hue.opacity(p.isDark ? 0.16 : 0.10)))
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(hue.opacity(p.isDark ? 0.26 : 0.18), lineWidth: 0.5))
            }
        }
        .frame(width: 56, height: 32)
        .overlay(alignment: .bottomTrailing) {
            if let durationBadge {
                Text(durationBadge)
                    .font(.system(size: 8.5, weight: .semibold).monospacedDigit())
                    .foregroundStyle(hasThumb ? .white : p.dim)
                    .lineLimit(1).fixedSize()
                    .padding(.horizontal, 3.5).padding(.vertical, 1)
                    .background(RoundedRectangle(cornerRadius: 3, style: .continuous).fill(hasThumb ? Color.black.opacity(0.74) : p.card.opacity(0.88)))
                    .padding(2.5)
            }
        }
    }

    /// Clean editorial thumbnail (40×40) or restrained neutral icon tile (36×36) for articles, newsletters and posts.
    @ViewBuilder private func articleThumb(thumbnail: URL?, symbol: String, hue: Color) -> some View {
        if let thumbnail, !pictureGone {
            FeedPicture(url: thumbnail, pixels: 120, corner: 7, gone: $pictureGone)
                .frame(width: 40, height: 40)
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line.opacity(0.6), lineWidth: 0.5))
        } else {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(hue.opacity(p.isDark ? 0.9 : 0.85))
                .frame(width: 36, height: 36)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line, lineWidth: 0.5))
        }
    }

    /// Quiet warm-tinted envelope tile (36×36) echoing the Mail tab.
    private var mailThumb: some View {
        Image(systemName: "envelope")
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(p.mail)
            .frame(width: 36, height: 36)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.mail.opacity(p.isDark ? 0.16 : 0.10)))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.mail.opacity(p.isDark ? 0.28 : 0.22), lineWidth: 0.5))
    }
}

// MARK: - Detail

/// The right pane: the selected item in full, in the reader its source uses. Focus is a choice (F, the Focus pill).
struct ReadingDetailPane: View {
    @Environment(\.apPalette) private var p
    var model: ReadingListModel

    static func openTitle(_ item: SavedItem, videos: VideoOpening) -> String {
        switch ReadingOpenRoute.route(item, videos: videos) {
        case .mail, .text: "Read"
        case .player: item.kind == .video ? "Watch here" : "Open here"
        case .browser: item.kind == .video ? "Watch in browser" : item.kind == .podcast ? "Listen in browser" : "Open in browser"
        case .none: "Open"
        }
    }

    var body: some View {
        if let item = model.selected {
            let typeset = SavedItemReader.typesets(item, model: model)
            SavedItemReader(item: item, model: model, typeset: typeset)
                .readingTheme(typeset ? model.readingStyle.style.theme : .app)   // the "Aa" page colour, as in Feeds
                .id(item.id)
        } else {
            VStack(spacing: 10) {
                Image(systemName: "bookmark").font(.system(size: 22)).foregroundStyle(ReadingListTab.tint(p))
                Text(model.saved.isEmpty ? "Your Reading list" : "Choose something to read")
                    .font(APType.sectionTitle).foregroundStyle(p.ink)
                Text(model.saved.isEmpty ? "What you save from Mail and Feeds waits here, best first."
                                         : "Articles and mail open here to read; Focus is there when you want it.")
                    .font(APType.sectionSub).foregroundStyle(p.dim).multilineTextAlignment(.center).frame(maxWidth: 320)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(p.background)
        }
    }
}

/// One saved item, top to bottom: what it is and where from, the title, what Counterphase says, the action bar, then
/// the item itself. A mail's body is drawn as the Mail reader draws it (the sanitised document in a web view that
/// reaches nothing); a feed article (and a mail whose body is gone) is typeset from its blocks with the reading style;
/// a video plays here or in the browser.
struct SavedItemReader: View {
    @Environment(\.apPalette) private var p
    @Environment(\.colorScheme) private var scheme
    @Environment(\.apDarkStyle) private var darkStyle
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.knowledgeActions) private var knowledge
    @Environment(\.taskApps) private var taskApps
    @Environment(\.itemAsk) private var itemAsk
    @Environment(\.podcastPlayer) private var podcast
    @Environment(\.inlineDateQuickAdd) private var dateQuickAdd
    var commands = ItemCommandEnvironment()
    var item: SavedItem
    var model: ReadingListModel
    /// The text is typeset with the reading style (and the "Aa" button shows).
    var typeset: Bool
    var darkStore: ReaderDarkModeStore = .shared
    /// A link clicked in the item's text, shown in the in-app browser (the view is rebuilt per item, so it resets).
    @State private var linkPage: URL?
    @State private var pictureGone = false

    private var darkItemKey: String { "saved:\(item.id)" }
    private var readerDark: Bool { darkStore.isDark(for: darkItemKey, systemIsDark: scheme == .dark) }

    /// A readable item with no mail body to show: its text is typeset.
    static func typesets(_ item: SavedItem, model: ReadingListModel) -> Bool {
        ReadingOpenRoute.route(item, videos: model.videoOpening()).readsHere && model.mailHTML(item) == nil
    }

    private var style: ReadingStyle { model.readingStyle.style }

    var body: some View {
        let route = ReadingOpenRoute.route(item, videos: model.videoOpening())
        VStack(alignment: .leading, spacing: 0) {
            header.padding(EdgeInsets(top: 34, leading: 26, bottom: 12, trailing: 40))
            // One order in every reader (7 December 2026): header, bar, then what Counterphase says with the Ask line.
            actions.padding(EdgeInsets(top: 0, leading: 26, bottom: 12, trailing: 26))
            callout.padding(EdgeInsets(top: 0, leading: 26, bottom: 14, trailing: 40))
            Rectangle().fill(p.line).frame(height: 1)
            if let linkPage, !staticRendering {
                ReaderWebPane(url: linkPage, backTitle: "Back to item", tint: ReadingListTab.tint(p),
                              itemKey: "saved:\(item.id):web:\(linkPage.absoluteString)", darkStore: darkStore,
                              back: { self.linkPage = nil },
                              openInBrowser: { model.openURL($0) })
            } else if model.playingID == item.id, case .player(let url) = route {
                if staticRendering {
                    playerPlaceholder
                } else {
                    ArticleWebView(url: url, darkMode: readerDark && item.kind != .video, darkStyle: darkStyle) { model.openURL($0) }
                        .id(url)
                }
            } else if let html = model.mailHTML(item) {
                mailBody(html)
            } else if let podcast, let episode = episodeRef(podcast) {
                // An episode always gets its player, Chapters and Transcript tabs (even when its show notes are HTML).
                scrolling(EpisodePageSection(ref: episode, player: podcast, insets: EdgeInsets(top: 20, leading: 26, bottom: 0, trailing: 26)) {
                    if typeset { article } else { preview }
                })
            } else if typeset {
                scrolling(article)
            } else {
                scrolling(preview)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(p.background)
    }

    @ViewBuilder private func scrolling(_ content: some View) -> some View {
        if staticRendering {
            // An image render draws no scroll view: the page from the top, clipped.
            Color.clear.overlay(alignment: .top) { content.fixedSize(horizontal: false, vertical: true) }.clipped()
        } else {
            ScrollView { content }
        }
    }

    private var header: some View {
        let hue = ReadingListTab.hue(item.kind)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    Image(systemName: item.kind.symbol).font(.system(size: 10.5, weight: .semibold))
                    Text(item.kind.noun).lineLimit(1)
                }
                .fixedSize()
                .font(APType.chip).foregroundStyle(hue.color(p))
                .padding(.horizontal, 8).padding(.vertical, 3).background(Capsule().fill(hue.color(p).opacity(0.13)))
                Text(item.source).font(APType.name).foregroundStyle(p.ink).lineLimit(1)
                Text("·").foregroundStyle(p.faint)
                Text(ReadingListCopy.savedAgo(item.saved, now: model.now(), calendar: model.calendar))
                    .font(APType.meta).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                let time = ReadingListCopy.timeLabel(item.kind, minutes: item.minutes)
                if !time.isEmpty, time != item.kind.noun {      // the chip already names the kind
                    Text("·").foregroundStyle(p.faint)
                    Text(time).font(APType.meta).foregroundStyle(p.dim).fixedSize()
                }
                Spacer(minLength: 0)
                if linkPage == nil && (model.mailHTML(item) != nil || (model.playingID == item.id && item.kind != .video)) {
                    ReaderDarkToggle(store: darkStore, itemKey: darkItemKey)
                }
                if typeset { ReadingStyleButton(store: model.readingStyle) }
            }
            Text(item.title).font(APType.readerSubject).foregroundStyle(p.ink).lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)
        }
    }

    /// The gist and why it is on the list, with the Ask line at the foot; without either, the Ask line alone.
    @ViewBuilder private var callout: some View {
        let gist = ReadableText.clean(item.gist)
        let subject = KnowledgeSubject.saved(item)
        if !gist.isEmpty || !item.tierWhy.isEmpty {
            VoiceCallout(summary: gist.isEmpty ? nil : gist, why: item.tierWhy, footer: ItemAskLine.footer(subject, center: itemAsk))
        } else {
            ItemAskLine(subject, standalone: true)
        }
    }

    /// The bar, cut from the item's command list (`SavedCommands`): Open or Play · Done · Remove, `…`, then Summarise,
    /// Focus and Hand to agent with the wave "more" menu.
    private var actions: some View {
        ActionBar(SavedCommands.list(item, model: model, services: commands.services), foldCounterphase: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: Bodies

    /// A link clicked or chosen in the item's text: here, in the browser or on the pasteboard (Settings → Reading).
    private func follow(_ url: URL, _ intent: ReaderLinkIntent) {
        switch ReaderLinks.decide(url, intent: intent, opening: ReaderLinkSetting.current()) {
        case .here(let target): linkPage = target
        case .browser(let target): model.openURL(target)
        case .copy(let target): MailViewModel.pasteboard(target.absoluteString)
        case .refuse: break
        }
    }

    /// As the Mail reader: the sanitised document in a web view that cannot reach anything; a clicked link opens as
    /// Settings → Reading says.
    @ViewBuilder private func mailBody(_ html: String) -> some View {
        let dark = readerDark
        VStack(spacing: 0) {
            if staticRendering {
                let darkPalette = ReaderDarkPalette.forStyle(darkStyle)
                Text(MessageBodyPolicy.plainText(html))
                    .font(.system(size: 14))
                    .foregroundStyle(dark ? darkPalette.swiftUIText : Color(hex: 0x1D1D1F))
                    .lineSpacing(4)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(EdgeInsets(top: 20, leading: 26, bottom: 20, trailing: 26))
                    .background(dark ? darkPalette.swiftUIBackground : Color.white)
            } else {
                MessageBodyView(html: html, darkMode: dark, darkStyle: darkStyle, onLink: { url, intent in follow(url, intent) },
                                dates: inlineDates)
            }
        }
    }

    /// Where a date clicked in this item came from: a saved mail reads as a mail, anything else as an article.
    private var dateSource: InlineDateSource {
        item.mailID != nil
            ? .mail(subject: item.title, from: item.source, sent: item.published ?? item.saved)
            : .article(title: item.title, source: item.source, link: item.url, published: item.published ?? item.saved)
    }

    private var inlineDates: MessageBodyView.InlineDates {
        let source = dateSource, palette = p, quickAdd = dateQuickAdd
        return MessageBodyView.InlineDates(sent: source.sent) { link in
            InlineDatePopover.show(link, source: source, palette: palette, quickAdd: quickAdd?.model())
        }
    }

    /// As the Feeds reader: the lead picture, then the blocks typeset with the reading style in one column.
    private var article: some View {
        let doc = model.article(item)
        let lead = item.mailID == nil && item.kind != .video && !pictureGone ? item.image : nil
        return VStack(alignment: .leading, spacing: 18) {
            if let lead {
                FeedPicture(url: lead, pixels: 1400, corner: 10, gone: $pictureGone)
                    .aspectRatio(16 / 9, contentMode: .fit)
                    .frame(maxWidth: min(680, style.measure))
            }
            if doc.isEmpty {
                Text("No text was kept for this one.").font(.system(size: 13.5)).foregroundStyle(p.dim)
            } else {
                ArticleBodyView(document: doc, style: style, leadImage: lead, dates: dateSource) { url, intent in follow(url, intent) }
            }
        }
        .frame(maxWidth: style.measure, alignment: .leading)
        .padding(EdgeInsets(top: 22, leading: 26, bottom: 48, trailing: 26))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var playerPlaceholder: some View {
        ZStack {
            Rectangle().fill(Color.black.opacity(0.85))
            Image(systemName: "play.circle").font(.system(size: 44)).foregroundStyle(.white.opacity(0.8))
        }
        .aspectRatio(16 / 9, contentMode: .fit)
        .padding(26)
    }

    private func episodeRef(_ podcast: PodcastPlayer) -> PodcastEpisodeRef? {
        guard item.kind == .podcast else { return nil }
        return PodcastEpisodeRef.saved(item, duration: podcast.progress(for: item.ref)?.duration ?? item.minutes.map { Double($0) * 60 })
    }

    /// A video or podcast: its description, as before.
    private var preview: some View {
        let text = model.keptText(item)
        return VStack(alignment: .leading, spacing: 12) {
            if text.isEmpty {
                Text(item.kind.isReading ? "No text was kept for this one."
                                         : "Use \(ReadingDetailPane.openTitle(item, videos: model.videoOpening())) to play it.")
                    .font(.system(size: 13.5)).foregroundStyle(p.dim)
            } else {
                Text(text)
                    .font(.system(size: 15 * APType.scale)).foregroundStyle(p.text).lineSpacing(6)
                    .textSelection(.enabled)
                    .frame(maxWidth: 680, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(EdgeInsets(top: 20, leading: 26, bottom: 40, trailing: 26))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The reader's pills, split into the bar's zones (tests). Pure enough to test: one of each, never two Shares.
@MainActor enum ReadingDetailActions {
    struct Bar { var items: [PillSpec]; var counterphase: [PillSpec]; var extras: [PillSpec] }

    /// The bar's pills from the item's command list (`SavedCommands`); `extras` holds `…` and the wave "more" menu.
    static func bar(_ item: SavedItem, model: ReadingListModel, tint: Color, knowledge: KnowledgeActions?,
                    taskApps: TaskAppsModel?, ask: ItemAskCenter? = nil) -> Bar {
        var s = ItemCommandServices()
        s.knowledge = knowledge; s.taskApps = taskApps; s.ask = ask
        let b = SavedCommands.list(item, model: model, services: s).bar
        return unique(Bar(items: b.items, counterphase: b.counterphase, extras: b.extraSections.flatMap { $0 } + b.counterphaseMore))
    }

    /// Each title once across the bar (a pill's id is its title): the first one stays.
    static func unique(_ bar: Bar) -> Bar {
        var seen = Set<String>()
        func keep(_ list: [PillSpec]) -> [PillSpec] { list.filter { seen.insert($0.title).inserted } }
        let items = keep(bar.items), cp = keep(bar.counterphase), extras = keep(bar.extras)
        return Bar(items: items, counterphase: cp, extras: extras)
    }

    static func openHelp(_ route: ReadingOpenRoute) -> String {
        switch route {
        case .mail, .text: "Shown here in full"
        case .player: "Plays here, in Counterphase. Settings → Feeds & Podcasts → Videos changes where videos open"
        case .browser(let url) where VideoEmbed.isVideoPage(url): "Opens in your browser. Settings → Feeds & Podcasts → Videos changes where videos open"
        case .browser: "Opens the page in your browser"
        case .none: ""
        }
    }
}

/// A saved row's right-click menu, from its command list.
struct SavedItemMenu: View {
    var commands = ItemCommandEnvironment()
    var item: SavedItem
    var model: ReadingListModel
    var body: some View { ItemCommandMenu(SavedCommands.list(item, model: model, services: commands.services)) }
}

/// Done, Removed, Cleared · Undo.
struct ReadingUndoToast: View {
    @Environment(\.apPalette) private var p
    var notice: HeldBulkNotice
    var undo: () -> Void
    var close: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(p.today)
            Text(notice.text).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(1)
            Spacer(minLength: 6)
            PillButton("Undo", key: "Z", primary: ReadingListTab.tint(p), compact: true, help: "Brings back exactly these items", action: undo)
                .fixedSize()
            Button(action: close) { Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim) }
                .buttonStyle(.plain).help("Close")
        }
        .padding(.horizontal, 14).padding(.vertical, 9)
        .frame(maxWidth: 420)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line))
        .shadow(color: .black.opacity(p.isDark ? 0.4 : 0.12), radius: 12, y: 4)
    }
}

private extension String {
    var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}
