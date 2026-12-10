// The Counterphase window. Owner: M5 (shell, tokens, Mail), M7 (Reminders), M8 (Brief), M9 (onboarding, settings).
// A custom shell as the prototype: left menu, content column, optional reader, a side panel on `]`, a status bar.

import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

/// `.reminders` is the Upcoming tab (3 December 2026): same slot and key, the case name kept for its callers.
/// `.saved` is the Reading list (3 December 2026): items saved to read or watch later, not Mail's Later (a snooze).
public enum ShellTab: String, CaseIterable, Sendable {
    case brief, mail, reminders, agents, social, saved

    var title: String {
        switch self {
        case .brief: "Brief"
        case .mail: "Mail"
        case .reminders: "Agenda"
        case .agents: "Agents"
        case .social: "Feeds"
        case .saved: ReadingListCopy.title
        }
    }

    var icon: APIcon {
        switch self {
        case .brief: .brief
        case .mail: .mail
        case .reminders: .upcoming
        case .agents: .agents
        case .social: .social
        case .saved: .saved
        }
    }

    func tint(_ p: APPalette) -> Color {
        switch self {
        case .brief: p.voice
        case .mail: p.mail
        case .reminders: p.today
        case .agents: p.agents
        case .social: p.world
        case .saved: ChipHue.blue.color(p)
        }
    }
}

@MainActor @Observable
public final class ShellModel {
    public var tab: ShellTab {
        didSet { if tab != oldValue { syncYouTubeContext() } }
    }
    public var sideOpen: Bool
    /// The Tracking side panel (Side/TrackingModel.swift): the Brief's trackers with local marks.
    public let tracking: TrackingModel
    /// The side panel's other sections (Side/ExtrasModel.swift): Needs a hand, Spending, Someday, Quick note.
    public let extras: ExtrasModel
    var readingStats = ReadingStatsModel(store: nil)
    /// The window is narrower than `TrackingLayout.collapseBelow`: the panel folds to its tab and opens over the content.
    public var narrow = false
    /// In-flight lookup when `openMail(id:)` loads an archived or non-inbox message from the store.
    @ObservationIgnored var openMailTask: Task<Void, Never>?
    /// The left menu column hidden by the window's left button (⌃⌘S); remembered between launches.
    public var menuHidden: Bool = UserDefaults.standard.bool(forKey: "CounterphaseMenuHidden") {
        didSet { UserDefaults.standard.set(menuHidden, forKey: "CounterphaseMenuHidden") }
    }
    public func toggleMenu() { menuHidden.toggle() }

    /// The window's right-hand button: closes whichever right panel is open (Summary or Tracking), or opens Tracking.
    var rightPanelOpen: Bool { summaryOpen || showsSidePanel }
    public func toggleRightPanel() {
        if summaryOpen { knowledge.closeSummary(); return }
        toggleTracking()
    }
    /// Tracking shown over the content while the window is narrow.
    public var peek = false
    /// The menu, Summary and Tracking widths the user dragged (Shell/PanelWidths.swift), saved across launches.
    public let widths: PanelWidths
    public let mail: MailViewModel
    public let reminders: RemindersViewModel
    /// The Upcoming tab (Upcoming/UpcomingModel.swift); its reminder actions go through `reminders`.
    public let upcoming: UpcomingModel
    /// Later on a calendar event, for the Brief and Agenda: the chooser, the move in Calendar, the toast and Undo.
    public let eventLater: EventLaterModel
    public let brief: BriefModel
    /// The bonsai in the side panel's Bonsai section (Bonsai/, Side/BonsaiSection.swift): not planted until you pick one.
    public let bonsai = BonsaiModel()
    /// The side panel's focus timer and its sound (Side/FocusTools.swift). Here, with the shell, so the timer keeps
    /// running on every tab and with the panel closed.
    public let focusTools = FocusToolsModel()
    /// Opens an event's join link or web URL. The browser by default (untrusted provenance); tests replace it.
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { SafeOpen.open($0, provenance: .untrusted) } {
        didSet { openURLOverridden = true }
    }
    @ObservationIgnored private var openURLOverridden = false

    func openLink(_ url: URL, provenance: LinkProvenance) {
        if openURLOverridden { openURL(url) }
        else { SafeOpen.open(url, provenance: provenance) }
    }
    /// Reads one reminder or event in full for the detail popover (Components/ItemDetailPopover.swift). Set by the runtime.
    public var calendarDetails: (any CalendarDetails)?
    /// The menu footer's sync line ("synced 14:05", the last error), or nil for the fixture shell.
    public var syncLine: String?
    /// Set by the runtime: Sync Now from the sidebar foot.
    @ObservationIgnored public var syncNow: (@MainActor () -> Void)?
    /// Set by the runtime: a question's search terms by meaning (one small model call, cached), or nil when there is
    /// no model or it failed. Ask then searches all stored mail with them (8 December 2026).
    @ObservationIgnored public var askSearchTerms: (@Sendable (String) async -> [String]?)?
    /// The processing indicator: what is being fetched or sorted, per section (Shell/ShellActivity.swift).
    public let activity = ShellActivity()
    /// Plain warnings that must not be missed, e.g. the unread set changed during a sync.
    public var faults: [String] = []
    /// Set by the runtime: opens the account and model sheets from the menu.
    @ObservationIgnored public var addAccount: (@MainActor () -> Void)?
    @ObservationIgnored public var chooseModels: (@MainActor () -> Void)?
    /// Focus reading over the whole window (R2-C); see Focus/FocusReaderView.swift.
    public let focus = FocusPresenter()
    /// The app's one ambient sound (Focus/AmbientSession.swift): focus reading and the side panel's Sound section play
    /// through it. The engine starts only when something plays.
    public let ambient = AmbientSession(engine: AmbientPlayer())
    /// R4: the Summary panel and agent hand-over (Knowledge/KnowledgeCenter.swift).
    public let knowledge = KnowledgeCenter()
    /// Ask about this item, in the reader (Ask/ItemAskCenter.swift): one conversation per item for the session.
    public let itemAsk = ItemAskCenter()
    /// Ask's own request routing ("write to…", "reply to…", "remember that…") for Ask about this item: the same
    /// AskModel the pages use, with nothing to retrieve, so only requests are handled here (Ask/ItemAskActionsShell.swift).
    let itemAskRouter = AskModel(scope: .brief)
    /// The item the router's unanswered question belongs to.
    var itemAskRouterKey: String?
    /// Every Ask that takes requests (a reminder, an event, an email, a reply, a forward, a fact to remember): the
    /// pages' own, the Feeds and Reading list bars' and the open item's. They share one wiring.
    var actionAsks: [AskModel] { [mail.ask, upcoming.ask, brief.ask, social.assistant, readingList.assistant, itemAskRouter] }
    /// R2-D: Agents and Out there, the model chip, and Settings from the sidebar foot.
    public let agents: AgentsModel
    public let social: SocialModel
    /// Track (W): follow-up tracking for mail, shared by Mail, the Brief and Agenda (FollowUp/). The runtime attaches the
    /// store; the fixture shell keeps none, so nothing is tracked there.
    public let followUps = FollowUpCenter()
    /// The local message row of a tracker (the runtime looks it up by Message-ID in the store).
    @ObservationIgnored public var resolveFollowUpMail: @MainActor (MailFollowUp) -> Int64? = { $0.mailID }
    /// The Reading list (ReadingList/): saved from Mail and Feeds to read, watch or listen to later.
    public let readingList: ReadingListModel
    /// The podcast player (Podcast/): one for the app, so it keeps going on every tab. Makes no audio engine until the
    /// first Play; the runtime gives it the store and Now Playing.
    public let podcast = PodcastPlayer(store: nil)
    /// The shared YouTube player (Social/YouTubePlayback.swift): one live privacy-enhanced WKWebView re-parented across
    /// Feeds, the floating mini-player and the audio-only sidebar bar.
    public let youTube = YouTubePlaybackController()
    /// Favourite people as Mail's star sees them (Share/FavouriteSenders.swift); the runtime attaches the store.
    public let favouriteSenders = FavouriteSenders()
    /// Favourites changed: the runtime sorts Mail again (a favourite's mail is not held back).
    @ObservationIgnored public var favouritesChanged: (@MainActor () -> Void)?
    /// Any agent connected (AgentConnections.anyConnected). Until then the menu has no Agents tab. The runtime keeps it current.
    public var agentsConnected = true {
        didSet { if !agentsConnected && tab == .agents { tab = .brief } }
    }
    /// The reader's tab order (Shell/SidebarOrder.swift); the runtime loads it from the store and saves each move.
    public internal(set) var sidebar = SidebarPreferences()
    @ObservationIgnored public var saveSidebar: @MainActor (SidebarPreferences) -> Void = { _ in }
    /// Records a content-free security audit entry off the main thread (Slice G). Wired by the runtime.
    @ObservationIgnored public var recordSecurityAudit: @Sendable (SecurityAuditEntry) -> Void = { _ in }
    /// The tabs the menu shows, in the reader's order. The number keys follow it.
    public var tabs: [ShellTab] { sidebar.ordered.filter { $0 != .agents || agentsConnected } }
    /// Hand to agent: the inline composer, its log and the agent connections (Agents/Dispatch). Nil in the fixture shell.
    public var dispatch: AgentSendModel?
    /// The reader's selected text when Hand to agent opens (Knowledge/KnowledgeHooks.swift). Tests set their own.
    @ObservationIgnored public var selectionProbe: (@MainActor () -> String?)? = { HandoverSelection.fromKeyWindow() }
    /// Task apps (Todoist, Things): ⇧T adds the current item as a to-do after a preview. Nil in the fixture shell.
    public var tasks: TaskAppsModel?
    /// Readwise Reader ⇄ Reading list (Settings → Accounts). Nil in the fixture shell.
    public var readwise: ReadwiseSync?
    /// What Counterphase knows: "Tell Counterphase…" (T) and the silences in Why here. Nil in the fixture shell.
    public var teach: TeachModel?
    /// What you've taught: More, Less and Never in every area, the bar, and the rules (Taught/). In the fixture shell it
    /// keeps rules in memory.
    public let taught = FeedbackCenter()
    /// Share… (⇧S): the open share sheet, and what it needs from the app. Nil services: Share is not offered.
    public var sharing: ShareModel?
    @ObservationIgnored public var shareServices: (any ShareServices)?
    /// What sorts and what writes; nil in the fixture shell until set.
    public var modelChip: ModelChip?
    @ObservationIgnored public var downloadClassifier: (@MainActor () -> Void)?
    /// Set by the runtime: Needs a hand's "Try again" on a failed summary request.
    @ObservationIgnored public var retrySummaries: (@MainActor () -> Void)?
    @ObservationIgnored public var openSettings: (@MainActor (SettingsPane) -> Void)?

    /// The Brief is the landing tab.
    public init(tab: ShellTab = .brief, sideOpen: Bool = true, mail: MailViewModel,
                reminders: RemindersViewModel = .fixtures(), brief: BriefModel? = nil, agents: AgentsModel? = nil, social: SocialModel? = nil,
                tracking: TrackingModel? = nil, widths: PanelWidths? = nil, upcoming: UpcomingModel? = nil,
                readingList: ReadingListModel? = nil, extras: ExtrasModel? = nil) {
        self.widths = widths ?? PanelWidths(store: .standard)
        self.readingList = readingList ?? ReadingListModel(now: { mail.clock.now }, calendar: mail.clock.calendar)
        self.tab = tab; self.sideOpen = sideOpen; self.mail = mail; self.reminders = reminders
        self.agents = agents ?? AgentsModel(); self.social = social ?? SocialModel()
        self.brief = brief ?? BriefModel(inputs: BriefInputs(mail: mail.storeItems), mailActions: PreviewMailActions(), calendar: mail.clock.calendar)
        let brief = self.brief
        self.tracking = tracking ?? TrackingModel(calendar: brief.calendar, now: { mail.clock.now })
        self.tracking.source = { brief.content.trackers }
        let trackingModel = self.tracking
        self.brief.arrivals = { trackingModel.cards.filter { $0.group == .arriving } }
        self.extras = extras ?? ExtrasModel(calendar: brief.calendar, now: { mail.clock.now })
        self.upcoming = upcoming ?? UpcomingModel(reminders: reminders, roles: DefaultsListRoles(), calendar: mail.clock.calendar,
                                                  now: { mail.clock.now })
        if upcoming == nil {
            let tracking = self.tracking
            self.upcoming.parcels = { tracking.cards.filter { !$0.delivered }.map(\.tracker) }
            self.upcoming.travel = { brief.travel }
        }
        // Later on an event: one model for the Brief and Agenda; both rows move at once, the tab in front says the line.
        let eventLater = EventLaterModel(calendar: brief.calendar, now: { mail.clock.now })
        self.eventLater = eventLater
        self.brief.eventLater = eventLater
        self.upcoming.eventLater = eventLater
        let upcomingModel = self.upcoming
        eventLater.onChange = { [weak brief, weak upcomingModel] change in
            brief?.eventLaterChanged(change)
            upcomingModel?.eventLaterChanged(change)
        }
        eventLater.willShowNotice = { reminders.dismissLaterNotice() }
        self.tracking.openMail = { [weak self] t in self?.openTracker(t) }
        eventLater.say = { [weak self] line in
            guard let self else { return }
            if self.tab == .reminders { self.upcoming.say(line) } else { self.brief.status = line }
        }
        self.tracking.openTrack = { [weak self] _, url in self?.openURL(url) }
        self.upcoming.openParcel = { [weak self] t in self?.openMail(id: t.msgId) }
        wireFollowUps()         // Track (W): Mail, the Brief and Agenda share one set of trackers (FollowUp/FollowUpShell.swift)
        // One set of optimistic changes for Mail and the Brief: an action in either shows in both at once.
        self.brief.share(mail.overlay)
        self.brief.moveMailHandler = { [weak mail] item, section in mail?.moveMail(item, to: section) ?? false }
        self.brief.undoMailMove = { [weak mail] in mail?.undoBulk() }
        self.brief.mailStatusReader = { [weak mail] in mail?.status ?? "" }
        self.brief.navigate = { [weak self] in self?.go($0) }
        // Later on a reminder row of the Brief: the shared reminders model moves it; the Brief hears the outcome.
        self.brief.reminderLater = reminders
        reminders.laterRelay = ReminderLaterRelay(moved: { [weak brief] in brief?.reminderMoved($0) },
                                                  finished: { [weak brief] line, moved in brief?.reminderLaterFinished(line, moved: moved) })
        self.brief.heldCue = mail.heldCue       // one held-back count for Mail and the Brief
        self.brief.agents = self.agents
        self.brief.sourcesSyncing = { [weak self] in
            guard let self else { return false }
            return self.mail.syncing || self.social.isFetching
        }
        self.brief.feeds = self.social          // From your feeds: picks, archive, dismiss and save go through Feeds
        self.brief.podcast = self.podcast       // P on a selected podcast feed pick plays or pauses it
        // Highlights save into the shell's folders (Knowledge, Highlights).
        self.focus.knowledge = self.knowledge
        self.focus.player = self.ambient
        self.focusTools.ambient = self.ambient
        // Mail's Read smart pill (R2-B) opens focus reading (R2-C).
        self.mail.openFocusReader = { [weak self] id in self?.openFocusReader(id) }
        // A full article or a clicked link opens over the reader, from any tab.
        self.mail.showReader = { [weak self] item in self?.openMail(id: item.id) }
        // Out there → Read opens the feed item's text in focus reading (highlights keyed by feed and item).
        self.social.focusReader = { [weak self] item in
            guard let self else { return false }
            // When the feed reader is showing a linked article in the in-app browser, Focus reads that open web page.
            if let page = self.social.linkPage, page.itemID == item.id {
                self.openWebPageInFocus(page.url, title: item.title, published: Int(item.published.timeIntervalSince1970))
                return true
            }
            guard !item.text.isEmpty else { return false }
            let reading = MailItem(id: -item.id, mid: "feed:\(item.feedID):\(item.id)", from: item.creator, subject: item.title,
                                   ts: Int(item.published.timeIntervalSince1970), inbox: false, kind: .content, snippet: item.text)
            // A link-only item (a Hacker News listing…): the article read from its page, as Summarise and Ask read it;
            // its listing and a plain line meanwhile, and "Only the link was available." when the page can't be read.
            if let linked = item.linked {
                let listing = LinkedArticle.context(linked)
                func page(_ line: String, _ body: String = "") -> String {
                    (listing.isEmpty ? "" : "<p>" + LinkedArticle.escape(listing) + "</p>") + "<p><em>" + line + "</em></p>" + body
                }
                focus.open(reading, html: page("Reading the article from \(LinkedArticle.escape(linked.host))…"))
                Task { [weak self] in
                    let article = await LinkedArticleReader.shared.article(linked.url)
                    guard let self, self.focus.session?.item.id == reading.id else { return }
                    let html = article.map { page("From \(LinkedArticle.escape(linked.host)).", LinkedArticle.html(fromText: $0)) }
                        ?? page(LinkedArticle.onlyLinkLine + " Open in browser shows the page.")
                    self.focus.open(reading, html: html)
                }
                return true
            }
            // The feed's own markup when it gave some, so Focus keeps its paragraphs, lists and pictures.
            focus.open(reading, html: self.social.articleHTML(item.id))
            return true
        }
        self.readingList.openURL = { [weak self] url in self?.openURL(url) }
        wireReadingList()       // Read later from Mail and Feeds, Focus for saved items (ReadingList/ReadingListShell.swift)
        wireFavouriteSenders()  // the star in Mail and on the Brief, `*` (Share/FavouriteSenders.swift)
        wireHighlights()        // the Highlights list in the Reading list (ReadingList/HighlightsShell.swift)
        wireAgentsPage()        // the Agents page: View, Open item, Back, Save to Reading list (Agents/AgentsPageShell.swift)
        // Feeds → "Tell Counterphase what you like": the Teach box on the item (or, from the list's link, on Feeds as
        // a whole), with the sentence started so it reads as a preference about feeds.
        // Feeds' own targets and Feeds rules only: no mail stand-in (fixed 3 December 2026).
        self.social.teach = { [weak self] item in
            guard let self else { return }
            if let item {
                self.taught.compose(on: item.ruleSubject(), anchor: self.social.barAnchor(item, reader: self.social.reading || self.social.layout != .single))
            } else {
                self.taught.compose(on: FeedTeaching.oftenSeen(self.social.items), anchor: "feeds")
            }
        }
        wireTaught()            // What you've taught: the bar's center for every area (Taught/TaughtShell.swift)
        // Feeds learns from summarising, sharing and handing over its items (model-ranked feeds).
        self.knowledge.used = { [weak self] subject, kind in self?.social.noteUse(key: subject.key, kind) }
        wireExtras()            // the side panel's sections (Side/ExtrasShell.swift)
        wireAsk()               // shared Ask in Mail, Agenda and the Brief (Ask/AskShell.swift)
        wireItemAsk()           // Ask about this item, in the reader (Ask/ItemAskShell.swift)
        wireItemAskActions()    // …and its requests: a reminder, an event, a reply, an email (Ask/ItemAskActionsShell.swift)
        wireOmnibars()          // the one bar at the top of each page (Ask/OmnibarShell.swift)
        wirePodcast()           // the podcast player: queue, signals, opening its page (Podcast/PodcastShell.swift)
        wireYouTube()           // background YouTube playback: mini-player, audio-only bar, mutual exclusion with podcasts
    }

    /// The fixture shell the app shows until the store and sync land. Mail and the Brief share one actions object;
    /// Reminders are synthetic unless given.
    public static func fixtures(tab: ShellTab = .brief, reminders: RemindersViewModel = .fixtures()) -> ShellModel {
        let actions = PreviewMailActions()
        return ShellModel(tab: tab,
                          mail: MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock,
                                              body: { MailFixtures.body($0) }),
                          reminders: reminders,
                          brief: BriefFixtures.model(mailActions: actions),
                          agents: .fixtures(), social: .fixtures(), upcoming: .fixtures(reminders: reminders))
    }

    /// A tracker's card opens the mail it came from; keyboard focus leaves the panel.
    func openTracker(_ t: Tracker) {
        tracking.leave()
        peek = false
        openMail(id: t.msgId)
    }

    /// Opens a mail in the Mail tab's reader. Opening never marks it read. When the mail is no longer in the inbox
    /// (for instance an archived order opened from a tracker card), loads it from the store's index and opens it
    /// beyond the list, using the same path as search results. Every opener comes through here: a tracker card, a
    /// Spending order, an Ask citation, an agent's reply. `then` runs once the mail is open (Reply on an archived
    /// answer), with the mail as the reader has it.
    public func openMail(id: Int64, then: (@MainActor (MailItem) -> Void)? = nil) {
        openMailTask?.cancel()
        openMailTask = nil
        select(.mail)
        // New mail may still be waiting behind Mail's "N new" pill: opening it from elsewhere brings it in.
        mail.reveal(id)
        if let item = mail.items.first(where: { $0.id == id }) ?? mail.storeItems.first(where: { $0.id == id }) {
            mail.openFromElsewhere(item)
            then?(mail.openItem ?? item)
            return
        }
        guard let index = mail.searchIndex else { return }
        openMailTask = Task { [weak self] in
            let hit = try? await index.stored(id: id)
            guard !Task.isCancelled, let self else { return }
            self.openStored(hit, then: then)
        }
    }

    /// Opens a mail by its Message-ID (an agent's answer names the mail it was about): from the list when it is there,
    /// else from the store, like `openMail(id:)`.
    public func openMail(mid: String) {
        guard !mid.isEmpty else { return }
        if let item = mail.items.first(where: { $0.mid == mid }) ?? mail.storeItems.first(where: { $0.mid == mid }) {
            openMail(id: item.id)
            return
        }
        openMailTask?.cancel()
        openMailTask = nil
        guard let index = mail.searchIndex else { return }
        openMailTask = Task { [weak self] in
            // A key that names no stored mail does nothing: not every knowledge key is a mail.
            guard let hit = try? await index.stored(mid: mid), !Task.isCancelled, let self else { return }
            self.select(.mail)
            self.openStored(hit, then: nil)
        }
    }

    /// A stored mail beyond the list, in Mail's reader. A mail the store no longer has says so instead of doing nothing.
    private func openStored(_ hit: StoredMailHit?, then: (@MainActor (MailItem) -> Void)?) {
        guard let hit else {
            mail.status = "That mail is no longer on this Mac"
            return
        }
        let item = MailSearch.item(hit)
        mail.openFromElsewhere(item)
        then?(mail.openItem ?? item)
    }

    /// Opens a mail the caller already holds (a Brief card): it opens even when Mail's list does not show it.
    func openMail(_ item: MailItem) {
        openMailTask?.cancel()
        openMailTask = nil
        select(.mail)
        mail.openFromElsewhere(mail.items.first(where: { $0.id == item.id }) ?? mail.storeItems.first(where: { $0.id == item.id }) ?? item)
    }

    /// Undo on the send toast, from any tab: back to Mail with the reply as it was. Nothing was sent.
    public func undoSend() {
        guard mail.pendingSend?.phase == .waiting else { return }
        if tab != .mail { select(.mail) }
        mail.undoSend()
    }

    /// Undo on the Held back toast, from any tab: exactly the mails of the last Archive all or Hide come back.
    public func undoBulk() {
        mail.undoBulk()
    }

    /// "Show" on the toast after a failed or uncertain send: the reply box in Mail's reader.
    public func showSendResult() {
        if tab != .mail { select(.mail) }
        mail.showSendResult()
    }

    /// True while viewing content opened directly from the Brief, so a quiet "Return to Brief" bar shows at the top.
    public var openedFromBrief = false

    /// Returns straight to the Brief after opening an item from it.
    public func returnToBrief() {
        openedFromBrief = false
        select(.brief)
    }

    /// Carries out where a Brief card leads.
    public func go(_ to: BriefNavigation) {
        let fromBrief = (tab == .brief)
        switch to {
        case .mail(let item): openMail(item)
        case .reply(let item, let choice):
            openMail(item)
            if let known = mail.items.first(where: { $0.id == item.id }) ?? mail.current.flatMap({ $0.id == item.id ? $0 : nil }) {
                mail.startReply(known, choice: choice)
            }
        case .mailTab: select(.mail)
        case .heldBack:
            select(.mail)
            mail.showHeldBack()
        case .reminder(let r):
            select(.reminders)
            Task { [upcoming] in
                await upcoming.start()
                upcoming.reveal(reminderID: r.id)
            }
        case .remindersTab: select(.reminders)
        case .url(let url): openLink(url, provenance: .untrusted)
        case .appURL(let url): openLink(url, provenance: .appBuilt)
        case .agentsTab: select(.agents)
        case .feed(let id):
            select(.social)
            social.reveal(id)
        case .mailID(let id): openMail(id: id)
        case .askMail(let id):
            // Ask more on From your favourites: the reader with Ask about this item open and focused.
            openMail(id: id) { [weak self] item in self?.itemAsk.open(.mail(item), focus: true) }
        case .askFeed(let id):
            select(.social)
            social.reveal(id)
            if let item = social.openItem.flatMap({ $0.id == id ? $0 : nil }) ?? social.items.first(where: { $0.id == id }),
               item.aiBlocked == nil {
                itemAsk.open(.feed(item), focus: true)
            }
        case .tracker(let t): openTracker(t)
        case .sidePanel(let section): showSideSection(section)
        }
        if fromBrief && tab != .brief {
            openedFromBrief = true
        }
    }

    /// The side panel, open on one section (shown, unfolded and scrolled to).
    public func showSideSection(_ section: ExtrasSection) {
        extras.add(section)
        if !showsSidePanel { if narrow { peek = true } else { sideOpen = true } }
    }

    /// Tracking shows on the Brief and Mail, and steps aside while the reader or the Summary panel is open (one
    /// right-hand panel at a time; the Summary panel wins). Empty, `]` still opens it on its empty state.
    public var sidePanelAvailable: Bool {
        trackingAllowedHere && knowledge.panel == nil
    }
    public var showsSidePanel: Bool { sidePanelAvailable && (narrow ? peek : sideOpen) }
    /// The edge tab ("2 arriving ‹") only when there is something to show.
    /// Something is arriving while Tracking is closed: a dot on the toolbar button.
    public var showsEdgeTab: Bool { sidePanelAvailable && !showsSidePanel && tracking.tabLabel != nil }

    /// `]`: Tracking on or off (over the content while the window is narrow). One right-hand panel at a time: while
    /// the Summary panel is open, `]` and the toolbar button put Tracking in its place.
    public func toggleTracking() {
        if knowledge.panel != nil && !focus.isOpen && trackingAllowedHere {
            knowledge.closeSummary()
            if narrow { peek = true } else { sideOpen = true }
            return
        }
        if narrow { peek.toggle() } else { sideOpen.toggle() }
        if !showsSidePanel { tracking.leave(); extras.panelClosed() }
    }

    /// Tracking belongs on this tab (the Brief, or Mail's list), whatever else is open. Mail in two panes keeps it
    /// beside the reader; one column steps it aside while a mail is pushed over the list.
    var trackingAllowedHere: Bool {
        // 3 December 2026: every tab, so the window's right-hand button always does something.
        !(tab == .mail && mail.isReading && mail.layout == .single)
    }

    /// The toolbar's Tracking button: usable where Tracking can show, even while the Summary panel holds its place.
    var trackingToggleAvailable: Bool { trackingAllowedHere && !focus.isOpen }

    /// The toolbar's Summary button: lit while the panel is open; it opens the panel on the current item (as S does)
    /// and closes it. The panel is per item, so with nothing selected that can be summarised it is dimmed.
    var summaryOpen: Bool { knowledge.panel != nil }
    var summaryToggleAvailable: Bool { summaryOpen || knowledgeSubject()?.canSummarise == true }

    public func toggleSummaryPanel() {
        if knowledge.panel != nil { knowledge.closeSummary(); return }
        guard let subject = knowledgeSubject(), subject.canSummarise else { return }
        knowledge.summarise(subject)
        if focus.isOpen { focus.session?.drawerOpen = false }   // the panel takes the drawer's place
    }

    /// Agenda's "N reminders with no date are in Someday →": the side panel opens with Someday shown and unfolded.
    public func showSomeday() {
        if !extras.shows(.someday) { extras.setShown(.someday, true) }
        if extras.isFolded(.someday) { extras.toggleFold(.someday) }
        if !showsSidePanel { if narrow { peek = true } else { sideOpen = true } }
    }

    /// `⇧]`: Tracking opens if needed and keyboard focus moves into it.
    public func focusTracking() {
        if !showsSidePanel { if narrow { peek = true } else { sideOpen = true } }
        guard showsSidePanel else { return }
        tracking.focusIn()
    }

    public func select(_ tab: ShellTab) {
        guard tab != self.tab, tabs.contains(tab) else { return }
        openedFromBrief = false
        mail.closeReader()
        self.tab = tab
        if tab == .reminders { Task { [reminders, upcoming] in await reminders.start(); await upcoming.start() } }
        if tab == .social { Task { await social.refresh() } }
        if tab == .saved { readingList.reload(); readingList.refreshTidyReady(); Task { await readingList.tidyIfDue() } }
    }

    /// A plain key from the window. While a text field or editor has the keyboard (a reply, a search, a note), plain keys
    /// are typing: "1" for 11am must never switch to the Brief, and Space must never peek a row (owner, 2 December 2026).
    /// Only the mail search keeps its own routing. Returns whether the key was used.
    @discardableResult
    public func handlePlain(_ key: ShellKey, textHasKeyboard: Bool) -> Bool {
        if textHasKeyboard || mail.editorFocused {
            guard tab == .mail, mail.searchFocused else { return false }
        }
        // Typing a mail search: only the search's own keys (Esc, Return). Digits and letters must reach the field, never
        // the feedback bar's 1–6, T, S or other shell keys (owner, 4 December 2026: "search doesn't support numbers").
        if tab == .mail, mail.searchFocused { return mail.handle(key) }
        return handle(key)
    }

    /// Edit → Undo (⌘Z): delegates to native text undo when a text field has focus, otherwise undoes the last app action.
    public func performUndoCommand() {
        #if os(macOS)
        if TypingGuard.textHasKeyboard() {
            NSApp.sendAction(Selector(("undo:")), to: nil, from: nil)
            return
        }
        #endif
        _ = handleCommandUndo()
    }

    /// Edit → Redo (⇧⌘Z): forwards to native text redo for focused editors.
    public func performRedoCommand() {
        #if os(macOS)
        NSApp.sendAction(Selector(("redo:")), to: nil, from: nil)
        #endif
    }

    /// ⌘Z anywhere outside a text field: reverses the last undoable action (pending send, active feedback bar, or the active tab's undo).
    @discardableResult
    public func handleCommandUndo() -> Bool {
        if mail.pendingSend?.phase == .waiting {
            undoSend()
            return true
        }
        if mail.pendingSend?.canUndoArchive == true {
            mail.undoSentArchive()
            return true
        }
        if taught.bar != nil, taught.canUndo {
            taught.undo()
            return true
        }
        switch tab {
        case .mail:
            if mail.canUndoFeedback {
                mail.undoFeedback()
            } else if case .dragSort = mail.lastBulk {
                mail.undoFeedback()
            } else {
                mail.undo()
            }
        case .brief:
            brief.undo()
        case .reminders:
            upcoming.undo()
        case .agents:
            _ = agents.handle(.char("z"))
        case .social:
            social.undoLast()
        case .saved:
            readingList.undo()
        }
        return true
    }

    /// Shell keys first (the numbers in the menu's order, ]), then the tab's own. Returns whether the key was used.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if case .char(let c) = key, c == "z" || c == "Z", mail.pendingSend?.phase == .waiting, !mail.editorFocused {
            undoSend()                                      // Z while "Sending… Undo" shows, on any tab: nothing leaves
            return true
        }
        if case .char(let c) = key, c == "z" || c == "Z", mail.pendingSend?.canUndoArchive == true, !mail.editorFocused {
            mail.undoSentArchive()                          // Z while "Sent & archived · Undo" shows, on any tab
            return true
        }
        // Track (W)'s chooser has the keyboard while it is open; Z on its toast undoes the tracking (and the archive).
        if followUps.isChoosing { return followUps.handle(key) }
        if case .char(let c) = key, c == "z" || c == "Z", followUps.notice != nil, !mail.editorFocused {
            followUps.undo()
            return true
        }
        if handleKnowledgeKey(key) { return true }      // R4: S summarise, ⇧A hand over (Knowledge/KnowledgeHooks.swift)
        if handleItemAskKey(key) { return true }        // A: Ask about the open item (Ask/ItemAskShell.swift)
        if handleTaskKey(key) { return true }           // ⇧T: Add to Todoist / Things (Tasks/TaskShell.swift)
        if handleShareKey(key) { return true }          // ⇧S: Share… (Share/ShareShell.swift)
        if taught.bar != nil, taught.handle(key) { return true }   // the feedback bar: 1–6 pick a target, Esc closes it
        if handleTeachKey(key) { return true }          // T: Tell Counterphase… (Knowledge/TeachShell.swift)
        if focus.isOpen { return focus.handle(key) }
        if tab == .mail, mail.searchFocused { return mail.handle(key) }      // typing a search: keys belong to the field
        if tab == .mail, mail.pickingLater { return mail.handle(key) }      // Pick…'s picker has the keyboard (Esc closes it)
        if tab == .mail, mail.choosingLater || mail.feedbackPrompt != nil, mail.handle(key) { return true }
        if tab == .reminders || tab == .brief, eventLater.isActive { return eventLater.handle(key) }
        if tab == .reminders || tab == .brief, reminders.choosingLater { return reminders.handle(key) }
        if tab == .brief, brief.pickingLater { return brief.handle(key) }   // Pick…'s picker has the keyboard (Esc closes it)
        if tab == .brief, brief.choosingLater || brief.tuningID != nil, brief.handle(key) { return true }
        if tracking.focused {
            if !showsSidePanel { tracking.leave() } else if tracking.handle(key) { return true }
        }
        // After the pickers above, which have the keyboard while open, and before the shell's own ] (Tracking).
        if handlePodcastKey(key) { return true }        // P, ⇧P; Space ←→ [ ] on an episode's page (Podcast/PodcastShell.swift)
        switch key {
        case .char(let c) where tabForKey(c) != nil: select(tabForKey(c)!)     // 1–9: the menu's order
        case .char("]"): toggleTracking()
        case .char("}"): focusTracking()          // ⇧]
        case .char("f") where tab == .mail && !mail.editorFocused && mail.current != nil: openFocusReader(mail.current!.id)
        default:
            switch tab {
            case .mail: return mail.handle(key)
            case .brief: return brief.handle(key)
            case .reminders: return upcoming.handle(key)
            case .agents: return agents.handle(key)
            case .social: return social.handle(key)
            case .saved: return readingList.handle(key)
            }
        }
        return true
    }

    var status: String {
        if followUps.isChoosing || followUps.notice != nil, !followUps.status.isEmpty { return followUps.status }
        return switch tab {
        // Feeds' clock is the runtime's (`deps.now`); Mail's schedule reads the same one.
        case .mail: mail.statusLine(now: social.now())
        case .brief: brief.status
        case .reminders: upcoming.status
        case .agents: agents.status
        case .social: social.status
        case .saved: readingList.status
        }
    }

    /// The status bar's hover: how often the tab refreshes, in plain words (Mail and Feeds).
    var statusHelp: String? {
        switch tab {
        case .mail: mail.schedule.isKnown ? RefreshCopy.mail : nil
        case .social: social.schedule.isKnown ? social.statusHelp : nil
        default: nil
        }
    }

    /// ⌘← and ⌘→: fold and unfold the Feeds section holding the selection. Elsewhere they are left alone.
    func handleCommandArrow(_ key: ShellKey) -> Bool {
        guard tab == .social, key == .left || key == .right else { return false }
        return social.foldCurrentSection(key == .left)
    }

    /// About four or five hints for what is open (Shell/FooterHints.swift): the reader's keys with A when Ask is
    /// available, else the list's.
    var keyHints: [(String, String)] {
        if tracking.focused && showsSidePanel { return TrackingModel.keyHints }
        return FooterHints.hints(footerContext)
    }
}

public struct CounterphaseRootView: View {
    @State private var model: ShellModel

    /// The app: fixture mail for now, the real Reminders (asks for access on first launch).
    public init() { _model = State(initialValue: .fixtures(reminders: .live())) }
    public init(model: ShellModel) { _model = State(initialValue: model) }

    public var body: some View {
        ShellView(model: model)
            .counterphaseTheme()
            .frame(minWidth: 900, minHeight: 600)
    }
}

struct ShellView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Bindable var model: ShellModel
    @FocusState private var focused: Bool
    @State private var fallbackStatus: ModelFallbackStatus? = ModelHealth.shared.status
    @State private var dismissedWarningKey: String?
    @State private var menuBottomHeight: CGFloat = 110

    private struct ModelLimitWarning: Equatable {
        var key: String
        var message: String
        var detail: String
        var urgent: Bool
    }

    private var activeModelLimitWarning: ModelLimitWarning? {
        guard !staticRendering else { return nil }
        if let status = fallbackStatus {
            let key = "fallback:\(status.active.rawValue):\(status.activeName):\(status.allFailed):\(status.primaryReason?.rawValue ?? "")"
            return ModelLimitWarning(
                key: key,
                message: status.line(),
                detail: status.hover,
                urgent: status.allFailed
            )
        }
        let health = model.extras.runtimeHealth
        if let failure = health.assistantFailure, let name = health.assistant {
            switch failure {
            case .noCredit:
                return ModelLimitWarning(
                    key: "single:noCredit:\(name)",
                    message: "\(name) is out of credit — summaries and Ask have paused.",
                    detail: "Add credit with \(name) or pick a backup model in Settings → AI & Usage.",
                    urgent: true
                )
            case .rateLimited:
                return ModelLimitWarning(
                    key: "single:rateLimited:\(name)",
                    message: "\(name) hit its rate limit — requests will retry automatically.",
                    detail: "You can add a backup model in Settings → AI & Usage to keep going during limits.",
                    urgent: false
                )
            case .keyRefused:
                return ModelLimitWarning(
                    key: "single:keyRefused:\(name)",
                    message: "\(name) refused its API key — summaries and Ask have paused.",
                    detail: "Check or replace the key in Settings → AI & Usage.",
                    urgent: true
                )
            default:
                break
            }
        }
        return nil
    }

    @ViewBuilder private var modelLimitBanner: some View {
        if let warning = activeModelLimitWarning, dismissedWarningKey != warning.key {
            let accent = warning.urgent ? p.overdue : ConsentBox.warm
            HStack(spacing: 10) {
                Image(systemName: warning.urgent ? "exclamationmark.triangle.fill" : "bolt.trianglebadge.exclamationmark")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(accent)
                Text(warning.message)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(p.ink)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                if let openModels = model.chooseModels {
                    Button { openModels() } label: {
                        Text("AI & Usage")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(accent)
                            .padding(.horizontal, 9).padding(.vertical, 3)
                            .background(Capsule().fill(accent.opacity(0.14)))
                    }
                    .buttonStyle(.plain)
                    .help("Open Settings → AI & Usage")
                }
                Button { dismissedWarningKey = warning.key } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(p.dim)
                        .frame(width: 20, height: 20)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .help("Dismiss until status changes")
            }
            .padding(.horizontal, 16).padding(.vertical, 7)
            .background(accent.opacity(p.isDark ? 0.14 : 0.10))
            .overlay(alignment: .bottom) { Rectangle().fill(accent.opacity(0.25)).frame(height: 1) }
            .help(warning.detail)
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    @ViewBuilder private var returnToBriefBar: some View {
        if model.openedFromBrief, model.tab != .brief {
            HStack(spacing: 8) {
                Button { model.returnToBrief() } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Return to Brief")
                            .font(.system(size: 12.5, weight: .medium))
                    }
                    .foregroundStyle(p.voice)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(Capsule().fill(p.voice.opacity(0.10)))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .help("Go back to the Brief (1)")
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).padding(.vertical, 6)
            .background(p.card)
            .overlay(alignment: .bottom) { Rectangle().fill(p.line).frame(height: 1) }
            .transition(.move(edge: .top).combined(with: .opacity))
        }
    }

    var body: some View {
        HStack(spacing: 0) {
            if !model.menuHidden {
                MenuColumn(model: model, onBottomHeight: { menuBottomHeight = $0 })
                    .transition(PaneSlide.leading)
                PanelDivider(shell: model, panel: .menu, edge: .leading)
            }
            VStack(spacing: 0) {
                modelLimitBanner
                returnToBriefBar
                ZStack(alignment: .topTrailing) {
                    HStack(spacing: 0) {
                        content.frame(maxWidth: .infinity, maxHeight: .infinity)
                        KnowledgePanelSlot(shell: model)      // R4: the Summary panel beside the content
                        if model.showsSidePanel && !model.narrow {
                            PanelDivider(shell: model, panel: .tracking, edge: .trailing)
                            TrackingColumn(shell: model)
                                .transition(PaneSlide.trailing)
                        }
                    }
                    if model.showsSidePanel && model.narrow {
                        // narrow window: over the content, not beside it
                        TrackingColumn(shell: model)
                            .overlay(alignment: .leading) { PanelDivider(shell: model, panel: .tracking, edge: .trailing) }
                            .shadow(color: .black.opacity(p.isDark ? 0.4 : 0.12), radius: 18, x: -4)
                            .frame(maxHeight: .infinity)
                            .transition(PaneSlide.trailing)
                    }
                }
                .clipped()
                // The panel slides in and out from the right edge, like an inspector. Only the panel moves: the content
                // takes its new width in one step (final review P3; animating it re-laid the content out every frame).
                .overlay(alignment: .bottom) {
                    if let pending = model.mail.pendingSend {
                        SendToast(pending: pending, undo: { model.undoSend() }, undoArchive: { model.mail.undoSentArchive() },
                                  close: { model.mail.dismissSendToast() }, show: { model.showSendResult() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.mail.pendingSend?.phase)
                .overlay(alignment: .bottom) {
                    // Held back's Archive all and Hide: progress, the result and Undo (the send toast wins the spot).
                    if model.mail.pendingSend == nil, let notice = model.mail.bulkNotice {
                        HeldBulkToast(notice: notice, undo: { model.undoBulk() }, close: { model.mail.dismissBulkNotice() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.mail.bulkNotice?.serial)
                .overlay(alignment: .bottom) {
                    // Feeds: Archived or moved · Undo (one item or a whole section).
                    if model.tab == .social, model.mail.pendingSend == nil, model.mail.bulkNotice == nil, let notice = model.social.bulkNotice {
                        HeldBulkToast(notice: notice, undo: { model.social.undoLast() }, close: { model.social.dismissNotice() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.social.bulkNotice?.serial)
                .overlay(alignment: .bottom) {
                    // Reading list: Done, Removed, Cleared · Undo.
                    if model.tab == .saved, model.mail.pendingSend == nil, let notice = model.readingList.undoNotice {
                        ReadingUndoToast(notice: notice, undo: { model.readingList.undo() }, close: { model.readingList.dismissUndo() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.readingList.undoNotice?.serial)
                .overlay(alignment: .bottom) {
                    // Later's four times (L or the Later pill), over any toast until a time is chosen or Esc.
                    if model.tab == .mail, model.mail.choosingLater {
                        LaterChooser(subtitle: model.mail.laterTarget.map { $0.subject.isEmpty ? $0.from : $0.subject }, choices: model.mail.laterChoices,
                                     choose: { model.mail.chooseLater($0) }, cancel: { model.mail.cancelLater() },
                                     picking: Binding(get: { model.mail.pickingLater }, set: { model.mail.pickingLater = $0 }),
                                     pickDay: { model.mail.pickLater($0) }, firstDay: model.mail.laterClock.now,
                                     pickTime: true, pickFrom: model.mail.laterPickFrom, pickVerb: "Hide")
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else if model.tab == .reminders || model.tab == .brief, let move = model.eventLater.confirming {
                        // An event with guests: Calendar sends them the change, so it asks first.
                        EventMoveConfirm(line: EventLaterPlan.confirmLine(people: model.eventLater.confirmPeople), title: move.title,
                                         move: { model.eventLater.confirm() }, cancel: { model.eventLater.handle(.escape) })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else if model.tab == .reminders || model.tab == .brief, model.eventLater.choosing {
                        // An event's Later (the Brief and Agenda): it moves the event in Calendar, its length kept.
                        LaterChooser(subtitle: model.eventLater.target?.title, choices: model.eventLater.choices,
                                     choose: { model.eventLater.choose($0) }, cancel: { model.eventLater.cancel() },
                                     prompt: EventLaterModel.prompt,
                                     picking: Binding(get: { model.eventLater.picking }, set: { model.eventLater.picking = $0 }),
                                     pickDay: { model.eventLater.pick($0) }, firstDay: model.mail.clock.now,
                                     pickTime: !model.eventLater.pickAllDay, pickFrom: model.eventLater.pickStart)
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else if model.tab == .reminders || model.tab == .brief, model.reminders.choosingLater {
                        // A reminder's Later (Agenda and the Brief's Today rows): it moves the date in Reminders.
                        LaterChooser(subtitle: model.reminders.laterTitle, choices: model.reminders.laterChoices,
                                     choose: { model.reminders.later($0) }, cancel: { model.reminders.cancelLater() },
                                     prompt: LaterChoice.reminderPrompt,
                                     picking: Binding(get: { model.reminders.pickingDay }, set: { model.reminders.pickingDay = $0 }),
                                     pickDay: { model.reminders.later(on: $0) }, firstDay: model.mail.clock.now)
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else if model.tab == .brief, model.brief.choosingLater {
                        LaterChooser(subtitle: model.brief.laterTarget.map { $0.subject.isEmpty ? $0.from : $0.subject }, choices: model.brief.laterChoices,
                                     choose: { model.brief.chooseLater($0) }, cancel: { model.brief.cancelLater() },
                                     picking: Binding(get: { model.brief.pickingLater }, set: { model.brief.pickingLater = $0 }),
                                     pickDay: { model.brief.pickLater($0) }, firstDay: model.brief.mailClock.now,
                                     pickTime: true, pickFrom: model.brief.laterPickFrom, pickVerb: "Hide")
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.mail.choosingLater || model.brief.choosingLater || model.reminders.choosingLater
                           || model.eventLater.isActive)
                .overlay(alignment: .bottom) {
                    // Track (W): the chooser (↩ the first time, 1–4, ⇥ switches mode), then its toast with Undo.
                    if model.followUps.isChoosing {
                        TrackChooser(center: model.followUps)
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else if let notice = model.followUps.notice, model.mail.pendingSend == nil {
                        FollowUpToast(notice: notice, undo: { model.followUps.undo() }, close: { model.followUps.dismissNotice() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.followUps.isChoosing)
                .animation(.easeOut(duration: 0.18), value: model.followUps.notice?.serial)
                .overlay(alignment: .bottom) {
                    // A reminder's Later: "Moved to Wed 9 Dec, 09:30 · Undo", or a repeating one to move in Reminders.
                    if model.tab == .reminders || model.tab == .brief, !model.reminders.choosingLater, model.mail.pendingSend == nil,
                       let notice = model.reminders.laterNotice {
                        ReminderLaterToast(notice: notice, undo: { model.tab == .brief ? model.brief.undo() : model.upcoming.undo() },
                                           open: { model.reminders.openInReminders(notice.item) },
                                           close: { model.reminders.dismissLaterNotice() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.reminders.laterNotice)
                .overlay(alignment: .bottom) {
                    // An event's Later: "Moved to tomorrow 11:45 · Undo".
                    if model.tab == .reminders || model.tab == .brief, !model.eventLater.isActive, !model.reminders.choosingLater,
                       model.reminders.laterNotice == nil, model.mail.pendingSend == nil, let notice = model.eventLater.notice {
                        EventLaterToast(notice: notice, undo: { model.eventLater.undo() }, close: { model.eventLater.dismissNotice() })
                            .padding(.bottom, 14)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: model.eventLater.notice)
                Rectangle().fill(p.line).frame(height: 1)
                // Re-read every minute, so "Updated 2 min ago" keeps time.
                TimelineView(.everyMinute) { _ in
                    StatusBar(message: model.status, hints: model.keyHints, help: model.statusHelp)
                }
            }
            .background(p.background)
        }
        // 3 December 2026 (Marc): no system toolbar and no glass capsule. Two plain buttons in the title-bar strip, like
        // T3 Code: the left one beside the window buttons hides the menu, the right one at the far right shows or hides
        // the right-hand panel.
        .overlay(alignment: .topLeading) {
            WindowBarButton(symbol: "sidebar.left", on: !model.menuHidden,
                            help: model.menuHidden ? "Show the menu (⌃⌘S)" : "Hide the menu (⌃⌘S)") { model.toggleMenu() }
                .keyboardShortcut("s", modifiers: [.control, .command])
                .padding(.leading, 78).padding(.top, 5)
                .ignoresSafeArea()
        }
        .overlay(alignment: .topTrailing) {
            WindowBarButton(symbol: "sidebar.right", on: model.rightPanelOpen, dot: model.showsEdgeTab || model.showsNeedsHandDot,
                            dotColor: model.showsNeedsHandDot ? p.overdue : p.today,
                            cue: model.showsTimerCue ? FocusTimerCard.tint(model.focusTools.pomodoro.stretch, p) : nil,
                            help: model.rightButtonHelp) {
                model.toggleRightPanel()
            }
            .disabled(!model.rightPanelOpen && !model.trackingToggleAvailable)
            .padding(.trailing, 10).padding(.top, 5)
            .ignoresSafeArea()
        }
        .onGeometryChange(for: Bool.self) { $0.size.width < TrackingLayout.collapseBelow } action: { narrow in
            model.narrow = narrow
            if !narrow { model.peek = false }
        }
        // The window's width for panel clamping (Shell/PanelWidths.swift). Read by the panels, not by this body.
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { model.widths.window = $0 }
        .focusable()
        .focusEffectDisabled()
        .focused($focused)
        .onAppear { focused = true }
        .onReceive(NotificationCenter.default.publisher(for: ModelHealth.didChange).receive(on: DispatchQueue.main)) { _ in
            let next = ModelHealth.shared.status
            if next == nil { dismissedWarningKey = nil }
            fallbackStatus = next
        }
        .task { await model.reminders.start() }
        .onChange(of: model.brief.tuningID) { _, id in if id == nil { focused = true } }
        // Later waits for 1–4: the shell takes the keyboard back from the message body, which keeps it after a click.
        .onChange(of: model.mail.choosingLater || model.brief.choosingLater || model.reminders.choosingLater
                  || model.eventLater.isActive || model.followUps.isChoosing) { _, on in if on { focused = true } }
        .onKeyPress(phases: .down) { press in
            // ⌘← / ⌘→ fold sections in Feeds; ⌘Z undoes across every tab (unless a text field has the keyboard).
            if press.modifiers.contains(.command), press.modifiers.isDisjoint(with: [.shift, .option, .control]),
               let key = ShellKey(press) {
                if key == .left || key == .right {
                    guard !TypingGuard.textHasKeyboard() else { return .ignored }
                    return model.handleCommandArrow(key) ? .handled : .ignored
                }
                if case .char(let c) = key, c == "z" || c == "Z" {
                    guard !TypingGuard.textHasKeyboard() else { return .ignored }
                    return model.handleCommandUndo() ? .handled : .ignored
                }
            }
            guard press.modifiers.isDisjoint(with: [.command, .control, .option]), let key = ShellKey(press) else { return .ignored }
            // ⇧← ⇧→ on a podcast episode's page: previous and next chapter.
            if press.modifiers.contains(.shift), key == .left || key == .right, !TypingGuard.textHasKeyboard(),
               model.handlePodcastShiftArrow(key) { return .handled }
            return model.handlePlain(key, textHasKeyboard: TypingGuard.textHasKeyboard()) ? .handled : .ignored
        }
        .background {
            if model.readingStats.enabled { ReadingTracking(shell: model) }
            YouTubeBackgroundHost(controller: model.youTube)
        }
        .overlay(alignment: .bottomLeading) {
            YouTubeShellOverlay(model: model, menuBottomHeight: menuBottomHeight)
        }
        .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification).receive(on: RunLoop.main)) { _ in
            model.youTube.refreshBackgroundMode()
        }
        .onDisappear { model.youTube.stop() }
        .overlay { KnowledgeFocusLayout(shell: model) }      // R4: focus reading (+ the Summary panel at its edge)
        .knowledgeSheet(model)                               // R4: the hand-over sheet
        .taskAppsSheet(model.tasks)                          // Task apps: the Add preview
        .shareSheet(model)                                   // Share… (⇧S): the share sheet
        .teachSheet(model.teach)                             // Tell Counterphase…: the box and the card
        #if os(macOS)
        .agendaReviewSheet(model.upcoming.agendaReview)      // a screenshot or a brain-dump to events and reminders
        #endif
        .environment(\.feedbackCenter, model.taught)          // More · Less · Never: the bar in every area
        .environment(\.openSettingsPane, model.openSettings)
        .environment(\.calendarDetails, model.calendarDetails)
        .environment(\.openFocusReader, FocusReaderAction { [model] in model.openFocusReader($0) })
        .environment(\.readLater, model.readLaterAction)
        .environment(\.favouriteSender, model.favouriteSenderAction)
        .environment(\.itemAsk, model.itemAsk)
        .environment(\.inlineDateQuickAdd, InlineDateQuickAdd { [weak model] in model?.upcoming.quickAdd })   // dates in readers
        .environment(\.askFromRow, { [model] subject in model.askAbout(subject) })
        .environment(\.xEmbedLoader, .live)
        .environment(\.podcastPlayer, model.podcast)
        .environment(\.youTubePlayer, model.youTube)
    }

    @ViewBuilder private var content: some View {
        switch model.tab {
        case .mail: MailTab(model: model.mail, widths: model.widths, aside: model.mailAside)
        case .brief: BriefView(model: model.brief)
        case .reminders:
            // No "No date yet" shelf (owner, 3 December 2026): undated reminders live in the side panel's Someday; the
            // line at Agenda's foot opens the panel there.
            UpcomingTab(model: model.upcoming, shelf: false,
                        someday: SomedayPointer(count: model.reminders.someday.count) { [model] in model.showSomeday() })
        case .agents: AgentsTab(model: model.agents, widths: model.widths)
        case .social: SocialTab(model: model.social, widths: model.widths)
        case .saved: ReadingListTab(model: model.readingList, widths: model.widths)
        }
    }
}

/// A side pane's slide: the pane alone moves (and fades), carrying its own animation, so a toggle needs no animated
/// transaction and the content beside it is laid out once at its new width rather than on every frame of the slide.
enum PaneSlide {
    static var leading: AnyTransition { AnyTransition.move(edge: .leading).combined(with: .opacity).animation(.snappy(duration: 0.22)) }
    static var trailing: AnyTransition { AnyTransition.move(edge: .trailing).combined(with: .opacity).animation(.snappy(duration: 0.24)) }
}

extension ShellKey {
    init?(_ press: KeyPress) {
        switch press.key {
        case .downArrow: self = .down
        case .upArrow: self = .up
        case .leftArrow: self = .left
        case .rightArrow: self = .right
        case .return: self = .enter
        case .escape: self = .escape
        default:
            guard let c = press.characters.first, press.characters.count == 1 else { return nil }
            self = .char(c)
        }
    }
}

// MARK: - Menu

struct MenuColumn: View {
    @Environment(\.apPalette) private var p
    var model: ShellModel
    var onBottomHeight: (CGFloat) -> Void = { _ in }
    /// A short window: the mini-player shrinks to its artwork before any tab is pushed out (podcast player §10).
    @State private var short = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 7) {
                WaveMark(bars: Color(hex: 0x9AA0AA), slash: p.voice).frame(width: 16, height: 16)
                Text("Counterphase").font(APType.brand).foregroundStyle(p.ink).lineLimit(1)
                BetaBadge()
            }
            .padding(.horizontal, 6)
            .accessibilityElement(children: .combine)

            VStack(spacing: 1) {
                ForEach(model.tabs, id: \.self) { tab in
                    let cue = tab == .agents ? model.agents.sidebarCue : nil
                    let workingLabel: String? = {
                        if tab == .saved && model.readingList.tidying { return "Tidying your Reading list" }
                        if tab == .brief && model.brief.isWaitingOnSources { return "Preparing your brief" }
                        return model.activity.label(for: tab)
                    }()
                    MenuTabButton(tab: tab, selected: model.tab == tab, key: model.key(for: tab),
                                  working: workingLabel,
                                  badge: tab == .reminders ? model.upcoming.dueCount : tab == .saved ? model.readingList.unreadCount
                                      : cue?.count ?? 0,
                                  dot: cue?.dot) {
                        model.select(tab)
                    }
                    .modifier(SidebarReorder(tab: tab, shell: model))
                }
            }
            Spacer(minLength: 0)
            // Audio-only YouTube bar (Social/YouTubePlayback.swift): above the podcast mini-player, matching its style.
            YouTubeAudioBar(controller: model.youTube, compact: short)
                .frame(maxWidth: .infinity, alignment: short ? .center : .leading)
            VStack(alignment: .leading, spacing: 14) {
                // The podcast player (Podcast/PodcastViews.swift): only while an episode is loaded, the same on every tab.
                MiniPlayer(player: model.podcast, compact: short)
                    .frame(maxWidth: .infinity, alignment: short ? .center : .leading)
                MenuFoot(model: model)
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { onBottomHeight($0) }
        }
        .padding(EdgeInsets(top: 14, leading: 10, bottom: 12, trailing: 10))
        .onGeometryChange(for: Bool.self) { $0.size.height < MenuColumn.shortBelow(tabs: model.tabs.count) } action: { short = $0 }
        .frame(width: model.menuWidth)
        .frame(maxHeight: .infinity, alignment: .top)
        .apSidebarBackground(p.background)
    }
}

extension MenuColumn {
    /// Below this height the wide mini-player would crowd the tabs: brand, the tabs, the wide player and the foot.
    static func shortBelow(tabs: Int) -> CGFloat { 44 + CGFloat(tabs) * 33 + 70 + 190 }
}

struct MenuTabButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var tab: ShellTab
    var selected: Bool
    /// Its number key: its place in the menu (1–9), or nil past the ninth.
    var key: Character?
    /// What is being fetched or sorted for this section ("Sorting 3 new emails"), or nil: no dots, no space.
    var working: String? = nil
    /// Upcoming: reminders due today or overdue. Reading list: saved and not opened yet.
    var badge = 0
    /// Agents: an answer not yet seen; a small dot at the icon's corner, its words on hover.
    var dot: String? = nil
    var action: () -> Void

    private var badgeHelp: String {
        switch tab {
        case .saved: "\(badge) saved, not opened yet"
        case .agents: badge == 1 ? "One thing is waiting for you in Agents" : "\(badge) things are waiting for you in Agents"
        default: "\(badge) due today or overdue"
        }
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                APIconView(icon: tab.icon, size: 14, color: tab.tint(p))
                    .frame(width: 22, height: 22)
                    .background(RoundedRectangle(cornerRadius: APRadius.icon, style: .continuous).fill(tab.tint(p).opacity(0.15)))
                    .overlay(alignment: .topTrailing) {
                        if badge > 0 {
                            Text("\(badge)").font(.system(size: 9.5, weight: .bold).monospacedDigit()).foregroundStyle(.white)
                                .padding(.horizontal, 4).frame(minWidth: 15, minHeight: 15)
                                .background(Capsule().fill(tab.tint(p)))
                                .offset(x: 7, y: -6)
                                .help(badgeHelp)
                                .accessibilityLabel(Text(tab == .saved ? "\(badge) not opened" : tab == .agents ? "\(badge) need you" : "\(badge) due"))
                        } else if let dot {
                            Circle().fill(tab.tint(p)).frame(width: 7, height: 7)
                                .overlay(Circle().strokeBorder(p.background, lineWidth: 1.5))
                                .offset(x: 3, y: -3)
                                .help(dot)
                                .accessibilityLabel(Text(dot))
                        }
                    }
                Text(tab.title).font(APType.menu).foregroundStyle(selected ? p.ink : hover ? p.text : p.dim)
                Spacer(minLength: 0)
                // While work runs the dots take the key hint's place: nothing moves and the title is never squeezed.
                KeyHint(key: key.map(String.init) ?? "")
                    .opacity(working == nil && key != nil ? 1 : 0)
                    .overlay {
                        if let working {
                            WorkingDots(tint: tab.tint(p), size: 4)
                                .help(working)
                                .accessibilityLabel(Text(working))
                                .transition(.opacity)
                        }
                    }
            }
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(selected ? p.selection : .clear))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(key.map { "\(tab.title) (\($0)). Drag to reorder, or right-click to move it." } ?? "\(tab.title). Drag to reorder, or right-click to move it.")
        .accessibilityLabel(Text(tab.title))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: - Side panel

// Tracking (Side/TrackingPanel.swift) replaced the Deliveries list on 2 December 2026.

// MARK: - Status bar and placeholders

struct StatusBar: View {
    @Environment(\.apPalette) private var p
    var message: String
    var hints: [(String, String)]
    /// The message's hover (the refresh schedule in Mail and Feeds).
    var help: String? = nil
    var body: some View {
        HStack(spacing: 12) {
            Text(message).foregroundStyle(p.text).lineLimit(1)
                .help(help ?? "")
                .layoutPriority(1)
            Spacer(minLength: 0)
            // A narrow window shows fewer hints, dropping from the end (each list is most useful first), never a
            // truncated one (beta test, 5 December 2026).
            ViewThatFits(in: .horizontal) {
                ForEach(Self.prefixes(hints.count), id: \.self) { n in row(Array(hints.prefix(n))) }
            }
        }
        .font(APType.bar)
        .padding(.horizontal, 14)
        .frame(height: APLayout.barHeight)
        .background(p.background)
        .accessibilityElement(children: .contain)
    }

    /// How many hints to try, longest first: all of them, one fewer, … one, then none.
    static func prefixes(_ count: Int) -> [Int] { Array(stride(from: count, through: 0, by: -1)) }

    private func row(_ shown: [(String, String)]) -> some View {
        HStack(spacing: 14) {
            ForEach(shown, id: \.0) { h in
                HStack(spacing: 4) {
                    Text(h.0).font(APType.key).foregroundStyle(p.dim)
                    Text(h.1).foregroundStyle(p.faint)
                }
            }
        }
        .lineLimit(1)
        .fixedSize()
    }
}

struct Placeholder: View {
    @Environment(\.apPalette) private var p
    var tab: ShellTab
    var note: String
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(icon: tab.icon, title: tab.title, subtitle: "Not built yet", tint: tab.tint(p))
            EmptyNote(text: note)
        }
        .frame(maxWidth: APLayout.contentMax)
        .padding(.horizontal, 28).padding(.top, 32)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(p.background)
    }
}

/// Whether a text view or field (or its field editor) is the key window's first responder: then plain keys are text.
@MainActor enum TypingGuard {
    static func textHasKeyboard(_ window: NSWindow? = NSApp?.keyWindow) -> Bool {
        guard let responder = window?.firstResponder else { return false }
        if let tv = responder as? NSTextView { return tv.isEditable }
        return responder is NSTextField
    }
}

/// The side panel at its dragged width (Side/ExtrasPanel.swift; Tracking is one of its sections since 3 December 2026).
/// Its own view so a drag re-evaluates only this, not the shell.
struct TrackingColumn: View {
    var shell: ShellModel
    var body: some View {
        ExtrasPanel(shell: shell).frame(width: shell.trackingWidth)
    }
}

/// A plain icon button in the window's title-bar strip: lit while its panel is open, a small dot when something waits.
struct WindowBarButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.isEnabled) private var enabled
    @State private var hover = false
    var symbol: String
    var on: Bool
    var dot = false
    var dotColor: Color?
    /// The focus timer runs while the panel is closed: a small timer at the corner, in its colour, so it is never
    /// out of sight. It wins over the dot.
    var cue: Color?
    var help: String
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .regular))
                .foregroundStyle(on ? p.ink : p.dim)
                .frame(width: 28, height: 22)
                .background(RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(hover && enabled ? p.card2 : on ? p.card : .clear))
                .overlay(alignment: .topTrailing) {
                    if let cue, !on {
                        Image(systemName: "timer").font(.system(size: 7.5, weight: .bold)).foregroundStyle(Color.white)
                            .frame(width: 12, height: 12)
                            .background(Circle().fill(cue))
                            .overlay(Circle().strokeBorder(p.background, lineWidth: 1.5))
                            .offset(x: 2, y: -2)
                            .accessibilityHidden(true)
                    } else if dot && !on {
                        Circle().fill(dotColor ?? p.today).frame(width: 6, height: 6).offset(x: -3, y: 3)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(enabled ? 1 : 0.4)
        .onHover { hover = $0 }
        .help(help)
        .accessibilityLabel(Text(help))
    }
}
