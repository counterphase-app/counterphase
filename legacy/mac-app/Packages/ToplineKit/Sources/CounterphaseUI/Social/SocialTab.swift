// Feeds (called Out there in code): Mail's two panes for what you follow (owner, 3 December 2026). The list sits on
// the left at a width of its own (dragged, saved, Mail's limits; `ListDetailSplit`), the reader on the right; selecting changes
// only the reader, never the list's width or layout. Below `MailSplitLayout.splitMin` one column pushes the reader.
// The list: the search field with two small buttons (Tell Counterphase what you like, Quiet), then `FeedTopBar`
// (Trending and Ask, Social/FeedInsights/) scrolling with the tiers from FeedRanking.swift; a trending topic narrows
// the tiers. Below Favourites and For you, one row per group. Rows are lazy and equatable, as in Mail (MailFeedList.swift).

import SwiftUI
import Combine
import CounterphaseCore
import CounterphaseConfig

public struct SocialTab: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: SocialModel
    var widths: PanelWidths
    @State private var layout: MailLayout = .split
    @State private var clampedContent: CGFloat = 1100
    @State private var liveWidth = LiveWidthRef()

    /// `widths` keeps the list's dragged width (`ResizablePanel.feedList`); previews and tests may omit it.
    public init(model: SocialModel, widths: PanelWidths? = nil) {
        self.model = model
        self.widths = widths ?? PanelWidths()
    }

    public var body: some View {
        FeedSplitView(model: model, widths: widths, layout: layout, content: clampedContent, liveWidth: liveWidth)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .onGeometryChange(for: CGFloat.self, of: \.size.width) { newWidth in
                liveWidth.width = newWidth
                let nextLayout = MailSplitLayout.mode(width: newWidth, current: layout)
                if nextLayout != layout { layout = nextLayout }
                let currentList = SplitLayout.listWidth(.feedList, stored: widths[.feedList], content: clampedContent)
                let nextList = SplitLayout.listWidth(.feedList, stored: widths[.feedList], content: newWidth)
                if abs(nextList - currentList) >= 1 { clampedContent = newWidth }
            }
            .onChange(of: widths.feedList) { _, _ in
                clampedContent = liveWidth.width
            }
            .onAppear { model.setLayout(layout); model.keepReaderFilled() }
            .onChange(of: layout) { _, new in model.setLayout(new) }
        // A thumbs down took the item off the list: its bar floats here until it closes (Undo brings the item back).
        .overlay(alignment: .bottom) { FeedbackLeftDock(.feeds) }
        .background(p.background)
        .background { shortcuts }
        // A show's page: every episode its feed lists (Podcast/PodcastShowPage.swift).
        .sheet(item: $model.showPage) { PodcastShowPageView(page: $0) }
        .sheet(item: $model.podcastImport) { PodcastImportSheet(model: $0, tint: p.world) }
        .environment(\.openPodcastShow, openShow)
        .task { if !staticRendering { await model.refresh() } }
        // Settings → Feeds changed the calmness or the organisation: the list follows at once.
        .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification).receive(on: RunLoop.main)) { _ in
            model.reloadListModes()
        }
    }

    /// A show's name on an episode row opens its page.
    private var openShow: (@MainActor (Int64) -> Void)? {
        guard model.showInfo != nil else { return nil }
        let model = model
        return { id in model.openShow(feedID: id) }
    }

    /// ⌘F searches the feed; ⌘R fetches every feed now (⇧⌘R stays Sync Now). ⌘Z and plain keys go through the shell.
    private var shortcuts: some View {
        ZStack {
            Button("Search") { model.beginSearch() }.keyboardShortcut("f", modifiers: .command)
            Button("Search or ask") { model.omni.focus() }.keyboardShortcut("k", modifiers: .command)
            Button("Refresh feeds") { Task { await model.refreshNow() } }.keyboardShortcut("r", modifiers: .command)
        }
        .opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
    }
}

/// The top of the list: Trending in your feed and Ask about your feed (Social/FeedInsights/). It scrolls with the
/// tiers, so long answers never squeeze the list. A topic narrows the tiers (`SocialModel.rebuild`); an item it names
/// opens in the reader (`SocialModel.reveal`).
public struct FeedTopBar: View {
    var model: SocialModel
    /// How tall the chat's turns may grow (about 40% of the list column).
    var chatHeight: CGFloat
    public init(model: SocialModel, chatHeight: CGFloat = 320) { self.model = model; self.chatHeight = chatHeight }
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.apPalette) private var p
    @ViewBuilder public var body: some View {
        // Held to the list's width: an image render lays the topic cards out without their scroll view.
        let bar = FeedInsightsBar(model: model.insights, openSettings: model.openSettings,
                                  readerItem: model.openItem.map { FeedChatReaderItem(id: $0.id, title: $0.title, subject: .feed($0)) }, chatHeight: chatHeight)
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        VStack(alignment: .leading, spacing: 8) {
            // What a request typed in the bar came to ("Which recipient did you mean…?"); nothing until one is made.
            AskBar(model: model.assistant, tint: p.world, field: false)
            if staticRendering { bar.clipped() } else { bar }
        }
    }
}

/// The panes at a given width. Two panes: list │ reader. One column: the list, or the reader over it.
struct FeedSplitView: View {
    var model: SocialModel
    var widths: PanelWidths
    var layout: MailLayout
    var content: CGFloat
    var liveWidth: LiveWidthRef

    var body: some View {
        switch layout {
        case .split:
            ListDetailSplit(widths: widths, panel: .feedList, content: content, liveContent: liveWidth) {
                FeedListPane(model: model, beside: true)
            } detail: {
                FeedReaderPane(model: model)
            }
        case .single:
            FeedSingleColumn(model: model)
        }
    }
}

struct FeedSingleColumn: View {
    @Environment(\.apPalette) private var p
    var model: SocialModel

    var body: some View {
        let reading = model.reading && model.openItem != nil
        ZStack {
            FeedListPane(model: model, beside: false)
                .opacity(reading ? 0 : 1)
                .allowsHitTesting(!reading)
                .accessibilityHidden(reading)
            if reading {
                VStack(spacing: 0) {
                    FeedBackBar { model.closeReader() }
                    Rectangle().fill(p.line).frame(height: 1)
                    FeedReaderPane(model: model)
                }
                .background(p.background)
            }
        }
    }
}

/// A small round button beside the search field (Tell Counterphase, Quiet).
struct FeedToolButton<Label: View>: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var on = false
    var help: String
    var action: () -> Void
    @ViewBuilder var label: () -> Label

    var body: some View {
        Button(action: action) {
            label()
                .frame(width: 28, height: 28)
                .background(Circle().fill(on ? p.voice.opacity(0.14) : hover ? p.card2 : p.card))
                .overlay(Circle().strokeBorder(on ? p.voice.opacity(0.4) : p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help(help)
        .accessibilityLabel(Text(help))
    }
}

/// "‹ Feeds" above the pushed reader in one column.
struct FeedBackBar: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var action: () -> Void

    var body: some View {
        HStack {
            Button(action: action) {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.left").font(.system(size: 11, weight: .semibold))
                    Text("Feeds").font(.system(size: 13, weight: .medium))
                }
                .foregroundStyle(hover ? p.ink : p.dim)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Capsule().fill(hover ? p.card2 : .clear))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .onHover { hover = $0 }
            .help("Back to the list (Esc)")
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
    }
}

// MARK: - The list

struct FeedListPane: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var model: SocialModel
    var beside: Bool
    @State private var heightBucket: CGFloat = 800

    var body: some View {
        VStack(spacing: 0) {
            toolbar.zIndex(1)       // a long request in the bar drops over the list, never under it
            if !model.insights.chatExpanded {
                FeedCategoryBar(model: model)
                    .frame(maxWidth: APLayout.contentMax)
                    .padding(.horizontal, beside ? 16 : 28).padding(.bottom, 4)
                    .frame(maxWidth: .infinity)
            }
            if model.insights.chatExpanded {
                // The chat popped out: the whole column, Back returns to the list.
                FeedChatCard(model: model.insights, openSettings: model.openSettings,
                             readerItem: model.openItem.map { FeedChatReaderItem(id: $0.id, title: $0.title, subject: .feed($0)) },
                             turnsHeight: heightBucket, expanded: true)
                    .frame(maxWidth: APLayout.contentMax)
                    .padding(.horizontal, beside ? 12 : 28).padding(.top, 6).padding(.bottom, 14)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            } else {
                list(chatHeight: max(160, heightBucket * 0.4))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onGeometryChange(for: CGFloat.self, of: { max(320, ($0.size.height / 32).rounded() * 32) }) { bucket in
            heightBucket = bucket
        }
    }

    /// The search field, then "Tell Counterphase what you like" and Quiet as two small buttons beside it.
    private var toolbar: some View {
        VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 8) {
            if !beside {
                Text("Feeds").font(APType.sectionTitle).foregroundStyle(p.ink)
                Spacer(minLength: 0)
            }
            searchField
            if model.fetchNow != nil {
                RefreshButton(spinning: model.isFetching, help: "Refresh feeds now (⌘R)") { Task { await model.refreshNow() } }
                    .contextMenu {
                        Button("Refresh feeds") { Task { await model.refreshNow() } }
                        if let x = model.xStatus, model.refreshGrokFavourites != nil {
                            Button(x.refreshTitle) { model.refreshFavouritesOnX() }
                        }
                    }
            }
            if let teach = model.teach {
                FeedToolButton(help: "Tell Counterphase what you like: which writers, sources or topics you want more or less of (T)",
                               action: { teach(nil) }) {
                    WaveMark(bars: p.voice, slash: p.voice, cut: false).frame(width: 13, height: 13)
                }
            }
            FeedToolButton(on: model.quiet, help: model.quiet ? "Quiet is on: only Favourites and For you; the rest is folded away. Click to show everything."
                                                              : "Quiet: show only Favourites and For you, and fold the rest away",
                           action: { model.toggleQuiet() }) {
                Image(systemName: model.quiet ? "moon.fill" : "moon").font(.system(size: 12, weight: .medium))
                    .foregroundStyle(model.quiet ? p.voice : p.dim)
            }
        }
        FeedbackBarSlot(anchor: "feeds")      // "Tell Counterphase what you like": words read into a Feeds rule
        }
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, beside ? 16 : 28)
        .padding(.top, 16).padding(.bottom, 6)
        .frame(maxWidth: .infinity)
    }

    /// One bar (Ask/OmnibarView.swift): typing filters the feed at once (titles, sources, authors and summaries);
    /// ↩ asks about the feed or takes a request, unless ↑ ↓ stepped to an item.
    private var searchField: some View {
        OmnibarField(model: model.omni, ask: model.assistant, title: "Search or ask",
                     example: beside ? nil : AskScope.feed.examples.first, tint: p.world, working: model.insights.asking,
                     onEscape: {
                         guard model.insights.chatShowing else { return false }
                         model.insights.closeChat()
                         return true
                     },
                     quickAdd: model.assistant.services.quickAdd?())
            .frame(maxWidth: beside ? .infinity : 460)
    }

    @ViewBuilder private func list(chatHeight: CGFloat) -> some View {
        if staticRendering {
            Color.clear.overlay(alignment: .top) { feed(chatHeight: chatHeight).fixedSize(horizontal: false, vertical: true) }.clipped()
                .overlay(alignment: .top) { arrivalsPill }
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    // Archived rows fade and the rest close up; only the ids are compared, once per change.
                    feed(chatHeight: chatHeight).animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.rows.map(\.id))
                }
                .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top <= 4 } action: { _, top in
                    model.setListAtTop(top)
                }
                .onChange(of: model.selectedID) { _, id in
                    guard let id else { return }
                    withAnimation(.easeOut(duration: 0.12)) { proxy.scrollTo(id) }
                }
                // A section folded above the selection must not carry it off screen.
                .onChange(of: model.foldRevision) {
                    guard let id = model.selectedID else { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.12)) { proxy.scrollTo(id) }
                }
                .onChange(of: model.scrollToTopRequest) {
                    guard let first = model.rows.first?.id else { return }
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { proxy.scrollTo(first, anchor: .top) }
                }
                // Over the list, not in it: showing the pill moves no row and keeps the scroll position.
                .overlay(alignment: .top) { arrivalsPill }
                // Floating drop dock shown only while dragging a Feed item (isolated observer: zero row rebuilds).
                .overlay(alignment: .bottom) { FeedDragDropDock(model: model) }
                .onChange(of: model.items.isEmpty) { _, empty in
                    if !empty { everLoadedFeeds = true }
                }
            }
        }
    }

    /// "↑ 3 new" while a refresh's new items wait above; a click shows them and scrolls up.
    @ViewBuilder private var arrivalsPill: some View {
        let n = model.arrivals.count
        if n > 0 {
            FeedArrivalsPill(count: n) { model.mergeArrivals() }
                .padding(.top, 8)
                .transition(reduceMotion ? .identity : .move(edge: .top).combined(with: .opacity))
        }
    }

    @State private var everLoadedFeeds = false

    private func feed(chatHeight: CGFloat) -> some View {
        let rows = model.rows
        let selectedID = model.selectedID, openID = model.openID, summarising = model.summarising
        let confirm = model.bulkConfirm, now = model.now(), grouping = model.grouping
        return FeedStack(lazy: !staticRendering) {
            if let m = model.messages, m.isConnected {
                TelegramMessagesSection(connection: m, now: now).padding(.bottom, 8)      // R3-C
            }
            FeedTopBar(model: model, chatHeight: chatHeight).padding(.bottom, 6)    // Trending and Ask (Social/FeedInsights/)
            if let x = model.xStatus {
                // Favourite people on X (Social/FeedXBar.swift): Refresh X with its cost on the X filter, and the one
                // calm never-seen line on All, Social and X.
                if model.showsRefreshX { FeedXRefreshBar(model: model, status: x, now: now).padding(.bottom, 6) }
                if [.all, .social, .x].contains(model.category) { FeedXNeverSeenLine(model: model, status: x).padding(.bottom, 6) }
            }
            let finding = model.showsPodcastFinder, noPodcasts = finding && !model.hasPodcasts
            if finding, let finder = model.podcastFinder {
                PodcastFinderSection(finder: finder, empty: noPodcasts,
                                     importPodcasts: model.makePodcastImport.map { make in { model.podcastImport = make() } })
                    .padding(.bottom, 8)
            }
            if !staticRendering && !everLoadedFeeds && model.isFetching && model.items.isEmpty && model.feedCount > 0 {
                FirstLoadCard(
                    tint: p.world,
                    title: "Loading up your feeds…",
                    detail: "Pulling in the latest posts, articles, and episodes."
                )
                .padding(.top, 24)
                .transition(.opacity)
            }
            ForEach(Array((noPodcasts ? [] : rows).enumerated()), id: \.element.id) { n, row in
                let item = row.item
                FeedRowView(model: model, row: row, selected: row.id == selectedID || (selectedID == nil && item?.id == openID && openID != nil),
                            narrow: beside, now: now,
                            summarising: item.map { summarising.contains($0.id) } ?? false,
                            confirming: confirm?.rowID == row.id ? confirm : nil, grouping: grouping,
                            ranking: model.ranking && row.id == "h:forYou")
                    .equatable()
                    .padding(.top, spacing(before: n, in: rows))
                    .id(row.id)
                    .transition(.opacity)
                    .onAppear { if let item, !staticRendering { model.wantGist(item) } }
            }
            if model.feedCount == 0, let open = model.openSettings {
                PillButton("Open Settings → Feeds & Podcasts", primary: p.world, action: open).padding(.top, 12)
            }
        }
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, beside ? 12 : 28)
        .padding(.top, 6)
        .padding(.bottom, 60)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    /// One rhythm: 20 before a section, 6 under its label, 2 between items and group rows, 8 after an open group's items.
    private func spacing(before n: Int, in rows: [FeedRow]) -> CGFloat {
        guard n > 0 else { return 6 }
        switch rows[n].kind {
        case .section: return 20
        case .empty: return 10
        case .more, .run, .busy: return 2
        case .group:
            if case .item = rows[n - 1].kind { return 8 }        // after an open group's items
            return 2
        case .item:
            if case .section = rows[n - 1].kind { return 6 }
            return 2
        }
    }
}

/// "↑ 3 new": a small capsule in Feeds' colour floating at the top of the list (Mail's arrivals pill, for feeds).
struct FeedArrivalsPill: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var count: Int
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "arrow.up").font(.system(size: 10, weight: .semibold))
                Text(ArrivalsPill.title(count)).font(.system(size: 12, weight: .semibold))
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 12).padding(.vertical, 5)
            .background(Capsule().fill(p.world.opacity(hover ? 1 : 0.92)))
            .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .help("New since you scrolled down. Click to show them at the top.")
        .accessibilityLabel(Text("\(ArrivalsPill.title(count)) in Feeds"))
        .accessibilityHint(Text("Shows them at the top of the list"))
    }
}

// MARK: - Shared with the Brief and Settings

extension FeedURL.Kind {
    var label: String {
        switch self {
        case .blog: "writing"
        case .video: "video"
        case .post: "post"
        case .podcast: "podcast"
        case .hackernews: "Hacker News"
        case .newsletter: "newsletter"
        case .topic: "topic"
        }
    }

    var hue: ChipHue {
        switch self {
        case .blog: .violet
        case .video: .coral
        case .post: .blue
        case .podcast: .green
        case .hackernews: .amber
        case .newsletter: .teal
        case .topic: .grey
        }
    }
}

/// A feed item's own verbs, from the shared commands: Read (↩), Save (B), Mute (⇧M); the finer mutes wait in `…`.
enum SocialActions {
    static func items(read: @escaping () -> Void, save: @escaping () -> Void, mute: @escaping () -> Void) -> [PillSpec] {
        [ActionCommand.open.spec(action: read),
         ActionCommand.save.spec(action: save),
         ActionCommand.mute.spec(help: "Stop showing this feed", action: mute)]
    }

    static func muteMore(_ item: SocialItem, muteBy: @escaping (FeedMutes.Kind) -> Void) -> [PillSpec] {
        var out = [PillSpec("Mute \(item.creator) everywhere", symbol: "person.slash", help: "Hide this writer in every feed") { muteBy(.creator) }]
        if let host = item.siteHost {
            out.append(PillSpec("Mute \(host)", symbol: "globe", help: "Hide everything from this site") { muteBy(.domain) })
        }
        return out
    }
}


/// "Tell Counterphase what you like" from Feeds: the feedback bar opens on its words, with the item's own targets (or,
/// from the toolbar, what is often seen in Feeds: its busiest feeds, topics and kinds). A Feeds rule, never a mail one.
enum FeedTeaching {
    /// What the toolbar offers with no item: up to six often-seen feeds, topics and kinds.
    @MainActor static func oftenSeen(_ items: [SocialItem]) -> RuleSubject {
        var count: [String: (RuleTarget, Int)] = [:]
        for i in items.prefix(400) {
            for t in i.ruleSubject().targets where t.kind == .source || t.kind == .topic || t.kind == .kind {
                count[t.id, default: (t, 0)].1 += 1
            }
        }
        let best = count.values.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0.label < $1.0.label }.prefix(6).map(\.0)
        return RuleSubject(destination: .feeds, targets: best)
    }
}

/// All, News, Videos, Podcasts, Social, X: one quiet row of small chips under search (Retention, 3 December 2026).
/// Only categories that have items show; the choice is remembered on this Mac. On the right (0.1.2): how the list is
/// organised (with Show trending) and Calm / Balanced / Show more.
struct FeedCategoryBar: View {
    @Environment(\.apPalette) private var p
    var model: SocialModel

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 4) {
                chips
                Spacer(minLength: 8)
                controls
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 4) {
                    chips
                    Spacer(minLength: 0)
                }
                HStack(spacing: 6) {
                    controls
                    Spacer(minLength: 0)
                }
            }
        }
    }

    @ViewBuilder
    private var chips: some View {
        ForEach(model.categoryChoices) { c in
            let on = model.category == c
            Button { model.category = c } label: {
                Text(c.title).font(.system(size: 12, weight: on ? .semibold : .medium))
                    .lineLimit(1).fixedSize()
                    .foregroundStyle(on ? p.ink : p.dim)
                    .padding(.horizontal, 9).padding(.vertical, 3)
                    .background(Capsule().fill(on ? p.world.opacity(0.16) : .clear))
                    .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .help(c.help)
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        }
    }

    @ViewBuilder
    private var controls: some View {
        OrganizationMenu(value: model.organization, mail: false, tint: p.world, set: { model.organization = $0 }) {
            ShowTrendingToggle()
        }
        CalmnessMenu(value: model.calmness, key: FeedCalmness.feedsKey, tint: p.world, set: { model.calmness = $0 })
    }
}
