// The Feeds reader (right pane), top to bottom: the source with its icon and stars and the title, the action bar
// (Mail's, with the item's own verbs), what Counterphase says it is and why it is here, the media (a picture, a
// podcast's artwork, or a YouTube video's thumbnail with Play), then the text. Nothing is drawn over anything else:
// the media sits in its own frame, sized to the pane's width with a capped height and clipped to rounded corners.
// When the feed gives only an excerpt, "Read it here" shows the article's own page in an in-app web view; a YouTube
// video has "Watch here", which plays it in the reader. Open in browser (Open on YouTube) always works.
// An item that describes an event (a date ahead and an event word) offers Add to Calendar: a one-event .ics handed
// to Calendar, which asks before adding it.

import SwiftUI
import WebKit
import CounterphaseCore
import CounterphaseModels

struct FeedReaderPane: View {
    @Environment(\.appearsActive) private var appearsActive
    var model: SocialModel

    var body: some View {
        Group {
            if let item = model.openItem {
                FeedReaderView(item: item, model: model)
                    .readingTheme(model.readingStyle.style.theme)   // the "Aa" page colour, when one is chosen
                    .id(item.id)        // a new item starts at the top, its web view gone
            } else {
                FeedCaughtUp(model: model)
            }
        }
        // Reading time runs only while the reader is on screen in the key window (4 December 2026).
        .onAppear { model.setReaderActive(appearsActive) }
        .onDisappear { model.setReaderActive(false) }
        .onChange(of: appearsActive) { _, on in model.setReaderActive(on) }
    }
}

struct FeedReaderView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.colorScheme) private var scheme
    @Environment(\.apDarkStyle) private var darkStyle
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.knowledgeActions) private var knowledge
    @Environment(\.taskApps) private var taskApps
    @Environment(\.readLater) private var readLater
    @Environment(\.recordSecurityAudit) private var recordAudit
    @Environment(\.itemAsk) private var itemAsk
    @Environment(\.podcastPlayer) private var podcast
    var commands = ItemCommandEnvironment()
    @AppStorage(FeedVideoSetting.key) private var playsVideosHere = true
    var item: SocialItem
    var model: SocialModel
    var darkStore: ReaderDarkModeStore = .shared
    @State private var pictureGone = false
    @State private var injection: InjectionAssessment?

    private var hue: ChipHue { FeedTheme.hue(for: item.sourceName) }
    private var showsWeb: Bool { model.webItemID == item.id && !staticRendering && FeedReading.webURL(item) != nil }
    private var darkItemKey: String { "feed:\(item.id)" }
    private var readerDark: Bool { darkStore.isDark(for: darkItemKey, systemIsDark: scheme == .dark) }

    var body: some View {
        if let page = model.linkPage, page.itemID == item.id, !staticRendering {
            // A link clicked in the article: its page here, the item's header above it.
            VStack(spacing: 0) {
                header.padding(EdgeInsets(top: 16, leading: 26, bottom: 4, trailing: 22))
                ReaderWebPane(url: page.url, backTitle: "Back to summary", tint: p.world,
                              itemKey: "feed:\(item.id):web:\(page.url.absoluteString)", darkStore: darkStore,
                              back: { model.linkPage = nil },
                              openInBrowser: { model.openURL($0) })
            }
            .background(p.background)
        } else if showsWeb, let url = FeedReading.webURL(item) {
            VStack(spacing: 0) {
                header.padding(EdgeInsets(top: 16, leading: 26, bottom: 10, trailing: 22))
                actions.padding(EdgeInsets(top: 0, leading: 26, bottom: 12, trailing: 26))
                HandoverSlot(.feed(item), insets: EdgeInsets(top: 0, leading: 26, bottom: 12, trailing: 26))
                // No callout over the article's own page: the Ask line stands alone under the bar.
                ItemAskLine(.feed(item), standalone: true)
                    .padding(EdgeInsets(top: 0, leading: 26, bottom: 12, trailing: 26))
                Rectangle().fill(p.line).frame(height: 1)
                ArticleWebView(url: url, darkMode: readerDark, darkStyle: darkStyle,
                               signedIn: SignedInSitesStore.shared.isEnabled(for: url),
                               openExternally: { model.openURL($0) })
            }
            .background(p.background)
            .onExitCommand { model.webItemID = nil }        // Esc: back to Counterphase's view
        } else if staticRendering {
            // An image render draws no scroll view: the page from the top, clipped.
            Color.clear.overlay(alignment: .top) { page.fixedSize(horizontal: false, vertical: true) }.clipped()
                .background(p.background)
        } else {
            ScrollView { page }.background(p.background)
                // Scrolled to the end of an item longer than the pane: a read deeply.
                .onScrollGeometryChange(for: Bool.self) { g in
                    g.contentSize.height > g.containerSize.height + 40
                        && g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 24
                } action: { _, end in
                    if end { model.readerReachedEnd(item.id) }
                }
        }
    }

    private var page: some View {
        VStack(alignment: .leading, spacing: 0) {
            header.padding(EdgeInsets(top: 18, leading: 26, bottom: 0, trailing: 22))
            actions.padding(EdgeInsets(top: 14, leading: 26, bottom: 0, trailing: 26))
            // Hand to agent, in place (Agents/Dispatch/HandoverSlotViews.swift).
            HandoverSlot(.feed(item), insets: EdgeInsets(top: 12, leading: 26, bottom: 0, trailing: 26))
            callout.padding(EdgeInsets(top: 14, leading: 26, bottom: 0, trailing: 26))
            FeedbackBarSlot(anchor: model.barAnchor(item)).padding(EdgeInsets(top: 8, leading: 26, bottom: 0, trailing: 26))
            if let podcast, let episode = PodcastEpisodeRef.feed(item) {
                // An episode: its page is the player (slice 5), the notes under it.
                EpisodePageSection(ref: episode, player: podcast, insets: EdgeInsets(top: 18, leading: 26, bottom: 0, trailing: 26)) {
                    bodyText.padding(EdgeInsets(top: 18, leading: 26, bottom: 48, trailing: 26))
                }
            } else {
                if FeedMedia.shows(item, pictureGone: pictureGone) {
                    FeedMedia(item: item, model: model, pictureGone: $pictureGone)
                        .padding(EdgeInsets(top: 16, leading: 26, bottom: 0, trailing: 26))
                }
                Rectangle().fill(p.line).frame(height: 1).padding(.top, 18).padding(.horizontal, 26)
                bodyText.padding(EdgeInsets(top: 22, leading: 26, bottom: 48, trailing: 26))
            }
        }
        // One reading column (about 70 characters at the chosen size), centred in the pane.
        .frame(maxWidth: model.readingStyle.style.measure + 52, alignment: .leading)
        .frame(maxWidth: .infinity)
        .task(id: item.id) {
            guard !staticRendering else { return }
            let assessment = await InjectionDetector.inspectAsync(text: item.text, html: nil, subject: item.title)
            guard !Task.isCancelled else { return }
            injection = assessment
            if assessment.isFlagged {
                recordAudit(SecurityAuditEntry(
                    ts: Timestamp(Date().timeIntervalSince1970),
                    source: .feed,
                    score: assessment.score,
                    signals: assessment.signals,
                    action: .flagged,
                    target: "feed:reader"
                ))
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                SourceIconView(host: item.iconHost, name: item.sourceName, hue: hue, size: 30)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 4) {
                        Text(item.sourceName).font(APType.name).foregroundStyle(p.ink).lineLimit(1)
                        star(.source, name: item.sourceTitle)
                    }
                    HStack(spacing: 4) {
                        if FeedFavourites.fold(item.creator) != FeedFavourites.fold(item.sourceName) {
                            Text(item.creator).foregroundStyle(p.text).lineLimit(1)
                            star(.author, name: item.creator)
                            Text("·").foregroundStyle(p.faint)
                        }
                        Text(FeedReading.date(item.published, now: model.now())).foregroundStyle(p.faint).lineLimit(1).fixedSize()
                        if let post = item.postLink.flatMap(LinkedArticle.bareHost) {
                            // A link-blog post: its own site, then quietly where it points.
                            Text("·").foregroundStyle(p.faint)
                            Text(post).foregroundStyle(p.faint).lineLimit(1)
                            if let host = item.siteHost {
                                Text("links to \(host)").foregroundStyle(p.faint).lineLimit(1)
                                    .help("This post points to an article on \(host)")
                            }
                        } else if let host = item.siteHost {
                            Text("·").foregroundStyle(p.faint)
                            Text(host).foregroundStyle(p.faint).lineLimit(1)
                        }
                        if let injection, injection.isFlagged { InjectionWarningBadge(assessment: injection) }
                    }
                    .font(APType.meta)
                }
                Spacer(minLength: 0)
                if showsWeb {
                    ReaderDarkToggle(store: darkStore, itemKey: darkItemKey)
                }
                ReadingStyleButton(store: model.readingStyle)
            }
            Text(item.title).font(APType.readerSubject).foregroundStyle(p.ink).lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .accessibilityAddTraits(.isHeader)
            HandedOverChip(KnowledgeSubject.feed(item).key, showsRequest: false)    // a request shows in the slot under the actions
        }
    }

    private func star(_ kind: SocialModel.FavouriteKind, name: String) -> some View {
        let on = model.isFavourite(kind, item)
        return FeedIconButton(symbol: on ? "star.fill" : "star", tint: on ? ChipHue.amber.color(p) : nil,
                              help: on ? "Unstar \(name)" : "Star \(name): new items from it come first in Feeds") {
            model.toggleFavourite(kind, of: item)
        }
    }

    private var callout: some View {
        let context = model.taughtMark(item)?.why ?? FeedRanking.reason(item, favourites: model.favourites)
        let why = [context, item.covered ?? (item.alsoIn > 0 ? "Also in \(item.alsoIn) other \(item.alsoIn == 1 ? "source" : "sources")" : nil)]
            .compactMap { $0 }.joined(separator: " · ")
        let working = model.summarising.contains(item.id)
        let summary: String? = !item.gist.isEmpty ? item.gist
            : item.aiBlocked != nil || item.summaryOff ? nil
            : working ? "Summarising on this Mac…" : (item.gistTried ? nil : (model.gists == nil ? nil : "Summarising on this Mac…"))
        // Ask about this item (A): the line at the callout's foot grows into the chat (Ask/ItemAskLine.swift).
        return VoiceCallout(summary: summary, why: why.isEmpty ? item.why : why, pending: item.gist.isEmpty, working: working,
                            smart: smart, footer: ItemAskLine.footer(.feed(item), center: itemAsk))
            .help(item.aiBlocked ?? "")
            .onAppear { model.wantGist(item) }
    }

    /// Your rule, and Add to Calendar when the item describes an event. The thumbs are at the bar's right end, where
    /// feedback lives in every reader (7 December 2026).
    private var smart: AnyView? {
        let event = FeedEvents.detect(item, now: model.now())
        let mark = model.taught == nil ? nil : model.taughtMark(item)
        guard event != nil || mark != nil else { return nil }
        return AnyView(
            HStack(spacing: 6) {
                if let mark, let taught = model.taught {
                    FeedIconButton(symbol: "list.bullet", tint: nil, help: "Your rule: " + mark.why + ". Open it in What Counterphase learnt") {
                        taught.showRule(mark.record)
                    }
                }
                if let event {
                    PillButton("Add to Calendar", symbol: "calendar.badge.plus", primary: p.voice, compact: true,
                               help: "Hands this event (\(FeedReading.date(event.start, now: model.now()))) to Calendar, which asks before adding it") {
                        FeedEvents.addToCalendar(event, item: item) { model.openURL($0) }
                    }
                    .fixedSize()
                }
            }
        )
    }

    /// More like this and Less like this, which teach For you at once (+ and −).
    private var thumbs: ActionThumbs {
        let thumb = model.thumb(item)
        let subject = item.ruleSubject().item.map { [$0] } ?? []
        return ActionThumbs(marked: thumb == true ? .up : thumb == false ? .down : nil,
                            upLabel: RuleCopy.spoken(.more, subject, in: .feeds), downLabel: RuleCopy.spoken(.less, subject, in: .feeds),
                            upHelp: model.taught == nil ? "More like this: For you leans towards \(item.sourceName) and this topic" : "More like this",
                            downHelp: model.taught == nil ? "Less like this: For you leans away from \(item.sourceName) and this topic" : "Less like this",
                            upKey: "+", downKey: "−") { d in model.like(item, d == .up) }
    }

    /// The bar, cut from the item's command list (`FeedCommands`): Full article or Play · Archive · Read later, `…`,
    /// then Summarise, Focus and Hand to agent with the wave "more" menu, and the thumbs at the right end.
    private var actions: some View {
        let list = FeedCommands.list(item, model: model, services: commands.services,
                                     reader: FeedCommands.ReaderState(playsVideosHere: playsVideosHere))
        return ActionBar(list, thumbs: thumbs, foldCounterphase: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func grokFooter(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "info.circle").font(.system(size: 11)).foregroundStyle(p.faint)
            Text(text).font(.system(size: 11.5)).foregroundStyle(p.faint).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: 680, alignment: .leading)
    }

    /// Favourite people on X: "Show as" (one card per person or per post; no new request) and Refresh now.
    @ViewBuilder private func favouritesControls(_ layout: GrokFavouritesLayout?) -> some View {
        if !staticRendering, model.refreshGrokFavourites != nil {
            HStack(spacing: 12) {
                if let layout, model.setGrokFavouritesLayout != nil {
                    Picker("Show as", selection: Binding(get: { layout }, set: { model.showFavouritesOnX(as: $0) })) {
                        ForEach(GrokFavouritesLayout.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented).controlSize(.small).labelsHidden().fixedSize()
                    .apHelp("One card per person with Grok's summary, or every post as its own card. Uses the last refresh; costs nothing.")
                }
                if model.refreshingGrokFavourites {
                    ProgressView().controlSize(.small)
                    Text("Refreshing…").font(.system(size: 12)).foregroundStyle(p.dim)
                } else {
                    QuietButton(title: "Refresh now") { model.refreshFavouritesOnX() }
                        .apHelp("Search X again for your favourite people now (one call per 20 people on your xAI key)")
                    if let n = model.grokFavouritesNotice {
                        Text(n).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                    }
                }
            }
        }
    }

    @ViewBuilder private var bodyText: some View {
        let text = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
        VStack(alignment: .leading, spacing: 14) {
            if let person = item.x?.person {
                XPersonCard(digest: person, now: model.now(), shownAbove: item.gist, showsSummary: !item.summaryOff) { model.openURL($0) }
                grokFooter(GrokFavouritesFeed.footer)
                favouritesControls(.people)
            } else if let post = item.x?.post {
                XPostCard(post: post, personName: item.x?.personName, now: model.now(), large: true, framed: true) { model.openURL($0) }
                    .frame(maxWidth: 680, alignment: .leading)
                grokFooter(GrokFavouritesFeed.footer)
                favouritesControls(.posts)
            } else if GrokSummaryDocument.isGrokItem(item),
               let grokDoc = GrokSummaryDocument.parse(text, gist: item.gist, xPosts: item.x?.posts) {
                GrokSummaryBodyView(document: grokDoc) { url in
                    model.openURL(url)
                }
                if SocialModel.isGrokFavourites(item) { favouritesControls(nil) }
            } else {
                // Read and parsed off the main actor the first time (`loadArticle`); snapshots parse in place.
                let article = text.isEmpty ? nil : staticRendering ? model.article(for: item) : model.cachedArticle(for: item)
                if let article, !article.isEmpty {
                    ArticleBodyView(document: article, style: model.readingStyle.style,
                                    leadImage: FeedVideo.of(item) == nil && !pictureGone ? item.image : nil,
                                    dates: .article(title: item.title, source: item.sourceName, link: item.link,
                                                    published: item.published)) { url, intent in
                        model.followLink(url, intent: intent, in: item)
                    }
                } else if article == nil, !text.isEmpty {
                    Color.clear.frame(height: 1)
                        .task(id: item.id) { await model.loadArticle(for: item) }
                } else {
                    Text("The feed gave no text for this one.").font(.system(size: 13.5)).foregroundStyle(p.dim)
                }
            }
            if FeedVideo.of(item) != nil, !staticRendering, model.playingItemID != item.id {
                HStack(spacing: 8) {
                    if playsVideosHere {
                        PillButton(FeedReading.hereLabel(item), symbol: "play.fill", primary: p.world) { model.play(item) }.fixedSize()
                    }
                    PillButton(FeedReading.browserLabel(item), symbol: "safari") { model.openInBrowser(item) }.fixedSize()
                }
                .padding(.top, 4)
            } else if FeedVideo.of(item) == nil, FeedReading.offersFullArticle(item), FeedReading.webURL(item) != nil, !staticRendering {
                HStack(spacing: 8) {
                    PillButton("Full article", symbol: "doc.richtext", primary: p.world) { model.webItemID = item.id }
                        .apHelp("Load the whole article from the website and read it here, inside Counterphase")
                        .fixedSize()
                    if item.postLink != nil {
                        PillButton(FeedReading.postLabel(item), symbol: "safari") { model.openInBrowser(item, .post) }
                            .apHelp("Open this post on \(item.postLink.flatMap(LinkedArticle.bareHost) ?? "its site") in your browser")
                            .fixedSize()
                        PillButton(FeedReading.articleLabel(item), symbol: "safari") { model.openInBrowser(item, .article) }
                            .apHelp("Open the article it links to in your browser")
                            .fixedSize()
                    } else {
                        PillButton("Open in browser", symbol: "safari") { model.openInBrowser(item) }.fixedSize()
                    }
                }
                .padding(.top, 4)
            }
            if !staticRendering { SocialThreadSection(item: item, model: model) }   // Mastodon and Bluesky posts only
        }
    }
}

/// The reader's media, in its own frame below the summary: a YouTube video (thumbnail with Play and its duration, then
/// the player in place), a podcast's square artwork, or the item's picture at the pane's width (at most 680 pt, 16:9).
/// Clipped to rounded corners; never drawn over the header, the summary or the actions.
struct FeedMedia: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.youTubePlayer) private var youTubePlayer
    var item: SocialItem
    var model: SocialModel
    @Binding var pictureGone: Bool
    @AppStorage(FeedVideoSetting.key) private var playsVideosHere = true
    @State private var hover = false

    static let maxWidth: CGFloat = 680
    /// A Short's height (9:16, so about 292 pt wide).
    static let shortHeight: CGFloat = 520
    static let artwork: CGFloat = 180
    static let corner: CGFloat = 12

    static func shows(_ item: SocialItem, pictureGone: Bool) -> Bool {
        FeedVideo.of(item) != nil || item.image != nil && !pictureGone
    }

    var body: some View {
        if let video = FeedVideo.of(item) {
            framed(aspect: video.aspect, maxWidth: video.isShort ? Self.shortHeight * video.aspect : Self.maxWidth) {
                if let yt = youTubePlayer {
                    if yt.itemID == item.id, yt.presentation == .docked, !staticRendering, playsVideosHere {
                        YouTubeWebViewHost(webView: yt.webView)
                            .background(Color.black)
                            .overlay(alignment: .topTrailing) { closeButton }
                    } else {
                        thumbnail(video)
                    }
                } else if model.playingItemID == item.id, !staticRendering, playsVideosHere {
                    YouTubePlayerView(video: video) { model.openURL($0) }
                        .background(Color.black)
                        .overlay(alignment: .topTrailing) { closeButton }
                        // Standalone reader without a shell: the player stops when the view disappears.
                        .onDisappear { if model.playingItemID == item.id { model.stopVideo() } }
                } else {
                    thumbnail(video)
                }
            }
        } else if let image = item.image, !pictureGone {
            if item.kind == .podcast {
                FeedPicture(url: image, pixels: 600, corner: Self.corner, gone: $pictureGone)
                    .frame(width: Self.artwork, height: Self.artwork)
            } else {
                framed(aspect: 16.0 / 9.0, maxWidth: Self.maxWidth) {
                    FeedPicture(url: image, pixels: 1400, corner: Self.corner, gone: $pictureGone)
                }
            }
        }
    }

    /// A clear box of the given shape at the pane's width (capped), the content laid over it and clipped to it.
    private func framed(aspect: CGFloat, maxWidth: CGFloat, @ViewBuilder _ content: () -> some View) -> some View {
        Color.clear
            .aspectRatio(aspect, contentMode: .fit)
            .frame(maxWidth: maxWidth)
            .overlay { content() }
            .clipShape(RoundedRectangle(cornerRadius: Self.corner, style: .continuous))
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Stops the video and brings the thumbnail back.
    private var closeButton: some View {
        Button { model.stopVideo() } label: {
            Label("Close video", systemImage: "xmark")
                .font(.system(size: 12, weight: .semibold)).foregroundStyle(.white)
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Capsule().fill(Color.black.opacity(0.7)))
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.25)))
        }
        .buttonStyle(.plain)
        .apHelp("Stop the video and show its picture again")
        .padding(10)
    }

    private func thumbnail(_ video: FeedVideo) -> some View {
        Button { model.play(item) } label: {
            FeedPicture(url: video.thumbnail, pixels: 1400, corner: Self.corner, crop: video.aspect)
                .overlay {
                    ZStack {
                        Circle().fill(Color.black.opacity(hover ? 0.72 : 0.55)).frame(width: 64, height: 64)
                        Image(systemName: "play.fill").font(.system(size: 26, weight: .semibold)).foregroundStyle(.white)
                            .offset(x: 2)
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if let d = video.duration {
                        Text(FeedVideo.durationText(d))
                            .font(.system(size: 12, weight: .semibold).monospacedDigit()).foregroundStyle(.white)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(Color.black.opacity(0.75)))
                            .padding(10)
                    }
                }
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(playsVideosHere ? "Play here" : "Open on YouTube in your browser (Settings → Feeds & Podcasts → Videos)")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("Play video" + (video.duration.map { ", " + FeedVideo.durationText($0) } ?? "")))
        .accessibilityAddTraits(.isButton)
    }
}

/// Nothing to read: a calm panel.
struct FeedCaughtUp: View {
    @Environment(\.apPalette) private var p
    var model: SocialModel

    var body: some View {
        VStack(spacing: 14) {
            ZStack {
                Circle().fill(p.voiceBackground).frame(width: 56, height: 56)
                Image(systemName: "checkmark").font(.system(size: 22, weight: .semibold)).foregroundStyle(p.voice)
            }
            Text(model.feedCount == 0 ? "No feeds yet" : "All caught up").font(APType.sectionTitle).foregroundStyle(p.ink)
            Text(model.feedCount == 0 ? "Add blogs, channels and accounts in Settings → Feeds & Podcasts." : "Nothing new from your feeds.")
                .font(APType.sectionSub).foregroundStyle(p.dim)
            if model.feedCount == 0, let open = model.openSettings {
                PillButton("Open Settings → Feeds & Podcasts", primary: p.world, action: open).fixedSize()
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.background)
    }
}

// MARK: - Pure helpers

public enum FeedReading {
    /// Text shorter than this is an excerpt: the reader offers the article's own page.
    public static let excerptChars = 700

    /// The button that shows the item inside the reader: a video plays, an article's own page opens.
    public static func hereLabel(_ item: SocialItem) -> String { FeedVideo.of(item) != nil ? "Watch here" : "Full article" }

    /// The button that leaves for the browser.
    public static func browserLabel(_ item: SocialItem) -> String { FeedVideo.of(item) != nil ? "Open on YouTube" : "Open in browser" }

    public static func isExcerpt(_ item: SocialItem) -> Bool {
        item.text.trimmingCharacters(in: .whitespacesAndNewlines).count < excerptChars
    }

    /// Full article (the linked page, read here) is offered for an excerpt, and always for a link-blog post.
    public static func offersFullArticle(_ item: SocialItem) -> Bool { isExcerpt(item) || item.postLink != nil }

    // Link-blog posts (7 December 2026): the post and the article it links to are different pages.

    /// The post's own words are real commentary (not just a pointer): its page leads Open in browser.
    public static func hasCommentary(_ item: SocialItem) -> Bool {
        guard item.postLink != nil else { return false }
        return item.linked.map { !$0.isLinkOnly } ?? !isExcerpt(item)
    }

    /// Where Open in browser goes first: the post when it has commentary, else the article.
    public static func browserTarget(_ item: SocialItem) -> SocialModel.BrowserTarget {
        hasCommentary(item) ? .post : .article
    }

    /// "Daring Fireball post"; "Discussion (news.ycombinator.com)" when the feed's own page is a discussion thread.
    public static func postLabel(_ item: SocialItem) -> String {
        if let host = item.postLink.flatMap(LinkedArticle.bareHost), LinkedArticle.isDiscussion(host) { return "Discussion (\(host))" }
        let name = item.sourceTitle.isEmpty ? (item.postLink.flatMap(LinkedArticle.bareHost) ?? "Feed") : item.sourceTitle
        return "\(name) post"
    }

    /// "Linked article (leancrew.com)".
    public static func articleLabel(_ item: SocialItem) -> String {
        item.siteHost.map { "Linked article (\($0))" } ?? "Linked article"
    }

    /// The page the in-app web view may show: the item's own https link (http is upgraded); none for Telegram and Grok.
    public static func webURL(_ item: SocialItem) -> URL? {
        guard let link = item.link, item.source != .grokResearch, item.source != .telegramMessages,
              ["http", "https"].contains(link.scheme?.lowercased() ?? ""), link.host() != nil else { return nil }
        return FeedIcons.https(link)
    }

    /// "Today, 14:05", "Yesterday, 09:10", "Tue 1 Dec, 18:00".
    public static func date(_ d: Date, now: Date, calendar: Calendar = .current) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = "HH:mm"
        let time = f.string(from: d)
        if calendar.isDate(d, inSameDayAs: now) { return "Today, " + time }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return "Yesterday, " + time }
        if let t = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(d, inSameDayAs: t) { return "Tomorrow, " + time }
        f.dateFormat = calendar.isDate(d, equalTo: now, toGranularity: .year) ? "EEE d MMM, HH:mm" : "d MMM yyyy"
        return f.string(from: d)
    }
}

/// An event an item describes: a date ahead and an event word nearby. Local and cheap (NSDataDetector), no model.
public struct FeedEvent: Sendable, Hashable {
    public var start: Date
    public var allDay: Bool
}

public enum FeedEvents {
    static let words = ["event", "meetup", "meet-up", "conference", "webinar", "workshop", "talk", "concert", "festival", "launch",
                        "livestream", "live stream", "premiere", "tickets", "join us", "summit", "screening", "exhibition", "fair",
                        "keynote", "match", "seed swap", "open day", "lecture", "reading"]

    public static func detect(_ item: SocialItem, now: Date) -> FeedEvent? {
        let text = item.title + ". " + String(item.text.prefix(1500))
        let lower = text.lowercased()
        guard words.contains(where: { OutThereFilter.contains(lower, word: $0) }),
              let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue) else { return nil }
        let ns = text as NSString
        for m in detector.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let date = m.date, date > now, date.timeIntervalSince(now) < 180 * 86_400 else { continue }
            // "Saturday" alone resolves from the day it is read, not the day it was written: anchor it to publication.
            let phrase = ns.substring(with: m.range).lowercased()
            let hasTime = phrase.contains(":") || phrase.contains("am") || phrase.contains("pm")
            return FeedEvent(start: date, allDay: !hasTime || m.duration == 0 && !hasTime)
        }
        return nil
    }

    /// One VEVENT; the item's link as its URL. No attendees, no alarms.
    public static func ics(_ e: FeedEvent, item: SocialItem, stamp: Date = Date()) -> String {
        func utc(_ d: Date) -> String {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.timeZone = TimeZone(identifier: "UTC")
            f.dateFormat = "yyyyMMdd'T'HHmmss'Z'"
            return f.string(from: d)
        }
        func day(_ d: Date) -> String {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.timeZone = .current
            f.dateFormat = "yyyyMMdd"
            return f.string(from: d)
        }
        func escape(_ s: String) -> String {
            s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: ";", with: "\\;")
                .replacingOccurrences(of: ",", with: "\\,").replacingOccurrences(of: "\n", with: "\\n")
        }
        var lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Counterphase//Feeds//EN", "BEGIN:VEVENT",
                     "UID:feed-\(item.feedID)-\(item.id)@counterphase.app", "DTSTAMP:" + utc(stamp)]
        if e.allDay {
            lines.append("DTSTART;VALUE=DATE:" + day(e.start))
        } else {
            lines.append("DTSTART:" + utc(e.start))
            lines.append("DTEND:" + utc(e.start.addingTimeInterval(3600)))
        }
        lines.append("SUMMARY:" + escape(String(item.title.prefix(200))))
        if let link = item.link { lines.append("URL:" + link.absoluteString) }
        lines.append("DESCRIPTION:" + escape("From " + (item.sourceName)))
        lines += ["END:VEVENT", "END:VCALENDAR"]
        return lines.joined(separator: "\r\n") + "\r\n"
    }

    /// Writes the .ics to the temporary folder and hands it to Calendar (which asks before adding).
    @MainActor static func addToCalendar(_ e: FeedEvent, item: SocialItem, open: (URL) -> Void) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-feed-event-\(item.id).ics")
        guard (try? Data(ics(e, item: item).utf8).write(to: url, options: .atomic)) != nil else { return }
        open(url)
    }
}

// MARK: - The article's own page

/// The article's page inside the reader: its own web view, nothing kept (no cookies, no storage), no pop-ups, no
/// autoplay. Navigation stays on the article's site (the site it landed on, after any redirect); a link elsewhere, a
/// ⌘-click and the link menu's Open in browser open in the browser. Dismantled with the item. Also the in-app browser
/// for links clicked in a mail or a feed article (`ReaderWebPane`).
struct ArticleWebView: NSViewRepresentable {
    let url: URL
    var darkMode: Bool = false
    var darkStyle: DarkStyle = .black
    var signedIn: Bool = false
    var signedInStore: SignedInSitesStore = .shared
    /// Optional owning site URL for the isolated cookie store (so redirector URLs store cookies under the landed site).
    var signedInSiteURL: URL? = nil
    var openExternally: @MainActor (URL) -> Void
    /// Where the main frame landed, after each committed navigation.
    var landed: (@MainActor (URL) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(home: url, darkMode: darkMode, darkStyle: darkStyle, signedIn: signedIn, openExternally: openExternally)
    }

    func makeNSView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = signedIn ? signedInStore.dataStore(for: signedInSiteURL ?? url) : .nonPersistent()
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        c.preferences.isElementFullscreenEnabled = false
        c.mediaTypesRequiringUserActionForPlayback = .all
        // A reading inset for pages whose text runs edge to edge (Reader/ReaderInset.swift). The script and its handler
        // live in the client content world: the page can neither see nor call them.
        c.userContentController.addUserScript(WKUserScript(source: ReaderInset.measureScript, injectionTime: .atDocumentEnd,
                                                           forMainFrameOnly: true, in: .defaultClient))
        c.userContentController.add(InsetHandler(), contentWorld: .defaultClient, name: ReaderInset.handlerName)
        // Reader dark mode DOM-ready hook in the client world, so dark remapping runs as soon as the DOM parses.
        c.userContentController.addUserScript(WKUserScript(source: ReaderDarkEngine.domReadyScript, injectionTime: .atDocumentEnd,
                                                           forMainFrameOnly: true, in: .defaultClient))
        c.userContentController.add(DarkReadyHandler(coordinator: context.coordinator), contentWorld: .defaultClient,
                                    name: ReaderDarkEngine.readyHandlerName)
        let web = ReaderLinkWebView(frame: .zero, configuration: c)
        web.chose = { [weak coordinator = context.coordinator] in coordinator?.latch.set($0) }
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.allowsLinkPreview = false
        web.setAccessibilityLabel("Article")
        context.coordinator.landed = landed
        ReaderDarkEngine.update(web, dark: darkMode, style: darkStyle, observeDynamic: true, evaluateNow: false)
        web.load(URLRequest(url: url))
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {
        context.coordinator.openExternally = openExternally
        context.coordinator.landed = landed
        context.coordinator.setDarkMode(darkMode, style: darkStyle, in: web)
    }

    static func dismantleNSView(_ web: WKWebView, coordinator: Coordinator) {
        web.stopLoading()
        web.configuration.userContentController.removeScriptMessageHandler(forName: ReaderInset.handlerName, contentWorld: .defaultClient)
        web.configuration.userContentController.removeScriptMessageHandler(forName: ReaderDarkEngine.readyHandlerName, contentWorld: .defaultClient)
        web.navigationDelegate = nil
        web.uiDelegate = nil
    }

    /// Decides on the inset from the page's measurement and adds it, in the client world. Holds nothing, so the user
    /// content controller keeping it alive keeps nothing else alive.
    @MainActor final class InsetHandler: NSObject, WKScriptMessageHandler {
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let web = message.webView,
                  let data = try? JSONSerialization.data(withJSONObject: message.body),
                  let measure = try? JSONDecoder().decode(ReaderInset.Measure.self, from: data),
                  let css = ReaderInset.css(for: measure) else { return }
            web.evaluateJavaScript(ReaderInset.applyScript(css), in: nil, in: .defaultClient) { _ in }
        }
    }

    /// Applies reader dark mode at `DOMContentLoaded` in the client world; holds only a weak reference to `Coordinator`.
    @MainActor final class DarkReadyHandler: NSObject, WKScriptMessageHandler {
        weak var coordinator: Coordinator?
        init(coordinator: Coordinator) { self.coordinator = coordinator }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let web = message.webView, let coordinator, coordinator.darkMode else { return }
            ReaderDarkEngine.update(web, dark: true, style: coordinator.darkStyle, observeDynamic: true, evaluateNow: true)
        }
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        /// The site the page is on: the first address, then wherever the main frame landed (a tracking redirect's
        /// destination counts as home, so its own links stay here).
        var home: URL
        var darkMode: Bool
        var darkStyle: DarkStyle
        var signedIn: Bool
        var openExternally: @MainActor (URL) -> Void
        var landed: (@MainActor (URL) -> Void)?
        /// Open here / Open in browser from the link menu, for the navigation it starts.
        var latch = LinkIntentLatch()
        init(home: URL, darkMode: Bool, darkStyle: DarkStyle, signedIn: Bool = false, openExternally: @escaping @MainActor (URL) -> Void) {
            self.home = home
            self.darkMode = darkMode
            self.darkStyle = darkStyle
            self.signedIn = signedIn
            self.openExternally = openExternally
        }

        func setDarkMode(_ dark: Bool, style: DarkStyle, in webView: WKWebView) {
            guard dark != darkMode || style != darkStyle else { return }
            darkMode = dark
            darkStyle = style
            ReaderDarkEngine.update(webView, dark: dark, style: style, observeDynamic: true, evaluateNow: true)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let target = action.request.url else { return .cancel }
            let mainFrame = action.targetFrame?.isMainFrame ?? false
            let decision = ArticlePolicy.decide(target, home: home, userClick: action.navigationType == .linkActivated,
                                                mainFrame: mainFrame, command: action.modifierFlags.contains(.command),
                                                menuChoice: mainFrame ? latch.take() : nil,
                                                allowSignInHosts: signedIn)
            if decision == .external { openExternally(target) }
            return decision == .allow ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            if let url = webView.url, ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                home = url
                landed?(url)
            }
            ReaderDarkEngine.update(webView, dark: darkMode, style: darkStyle, observeDynamic: true, evaluateNow: false)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if darkMode {
                ReaderDarkEngine.update(webView, dark: true, style: darkStyle, observeDynamic: true, evaluateNow: true)
            }
        }

        /// target=_blank and window.open: when signed-in mode is on, load https auth/login flows in-place so
        /// sites like UnHerd/Piano/Substack can complete login; otherwise open in the default browser.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                     windowFeatures: WKWindowFeatures) -> WKWebView? {
            _ = latch.take()
            if let u = action.request.url, ["http", "https"].contains(u.scheme?.lowercased() ?? "") {
                if signedIn && u.scheme?.lowercased() == "https" && (ArticlePolicy.sameSite(u, home) || ArticlePolicy.isSignInHost(u)) {
                    webView.load(URLRequest(url: u))
                } else {
                    openExternally(u)
                }
            }
            return nil
        }
    }
}

/// Where the article view may go. Pure, so it is tested.
public enum ArticlePolicy {
    public enum Decision: Equatable, Sendable { case allow, external, block }

    /// Https only. Sub-frames and redirects load (sites need them); a click on a link to another site, a ⌘-click and
    /// the link menu's Open in browser open in the browser; the menu's Open here stays (https); anything that is not a
    /// web page is blocked.
    public static func decide(_ url: URL, home: URL, userClick: Bool, mainFrame: Bool, command: Bool = false,
                              menuChoice: ReaderLinkIntent? = nil, allowSignInHosts: Bool = false) -> Decision {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "data" || scheme == "blob" { return mainFrame ? .block : .allow }
        guard scheme == "https" || scheme == "http" else { return .block }
        if !mainFrame { return scheme == "https" ? .allow : .block }
        switch menuChoice {
        case .browser: return .external
        case .here: return scheme == "https" ? .allow : .external
        default: break
        }
        if userClick && command { return .external }
        if userClick && !sameSite(url, home) {
            if allowSignInHosts && scheme == "https" && isSignInHost(url) { return .allow }
            return .external
        }
        return scheme == "https" ? .allow : (userClick ? .external : .block)
    }

    /// Common publisher identity / paywall hosts allowed to stay inside the in-app reader when Keep signed in is on.
    /// Payment (`stripe.com`) and Google OAuth (`accounts.google.com`) stay out so users verify the full browser URL bar.
    public static func isSignInHost(_ url: URL) -> Bool {
        guard let host = url.host?.lowercased() else { return false }
        let suffixes = [
            "piano.io", "tinypass.com", "auth0.com", "memberful.com",
            "appleid.apple.com", "substack.com", "patreon.com", "ghost.org"
        ]
        return suffixes.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    /// The same registrable domain ("bbc.co.uk" for www.bbc.co.uk and news.bbc.co.uk).
    static func sameSite(_ a: URL, _ b: URL) -> Bool {
        func site(_ u: URL) -> String {
            let h = u.host(percentEncoded: false)?.lowercased() ?? ""
            return RegistrableDomain.of(host: h) ?? h
        }
        return site(a) == site(b)
    }
}
