// State for the Brief: the picked content, the selected card, the Tune field and the keyboard.
// Refreshes quietly (when it appears and every two minutes; sources changes and stale activations through the
// runtime's SourceSync) without moving the selection. Opening a mail
// from here hands it to the Mail tab's reader; nothing on this screen marks mail as read.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels

@MainActor @Observable
public final class BriefModel {
    public private(set) var content: BriefContent
    public private(set) var inputs: BriefInputs
    public private(set) var selectedID: String?
    /// The card whose Tune field is open.
    public private(set) var tuningID: String?
    /// The reminder or event whose detail popover is open (a click on its row, or Space).
    public private(set) var detailID: String?
    public var tuneText = ""
    /// Waiting for 1–4 (or 5, Pick…) after L.
    public private(set) var choosingLater = false
    /// Pick… on a mail card: the day-and-time picker is open over the chooser.
    public var pickingLater = false
    /// The status bar line.
    public var status = ""
    // What you've taught (3 December 2026). The Brief's own rules: "Less" leaves a card out of the Brief only and never
    // changes Mail's sorting; F opens the bar's words, read into a Brief rule (Tune's text used to be stored unread).
    @ObservationIgnored public var taught: FeedbackCenter?
    /// The Brief's rules in force, best first.
    public private(set) var rules: [KnowledgeRecord] = []
    public var settings: BriefSettings
    /// What the top bar can change (BriefTopBar.swift). Nil: edits stay on this model (fixtures, previews).
    @ObservationIgnored public var chipActions: BriefChipActions?
    /// How many items each panel takes (counterphase.toml `[brief.caps]`); changing it re-picks from the same inputs.
    /// R3-B: today's Out there picks (at most one per creator), as one line; nil keeps the section's subtitle.
    public var worldNote: String?
    public var caps: [String: Int] = BriefPicks.caps {
        didSet { if caps != oldValue { update(inputs) } }
    }
    /// Calm / Balanced / Show more for the Brief (the header's menu): scales the mail, feed and reminder caps.
    public private(set) var calmness: FeedCalmness = FeedCalmness.currentBrief
    /// Where the Brief's calmness is remembered; tests pass their own.
    @ObservationIgnored public var modeDefaults: UserDefaults = .standard { didSet { reloadCalmness() } }
    /// The caps in force: `caps` as the calmness scales them.
    public var effectiveCaps: [String: Int] { calmness.briefCaps(caps) }

    public func setCalmness(_ value: FeedCalmness) {
        FeedCalmness.save(value, forKey: FeedCalmness.briefKey, defaults: modeDefaults)
        reloadCalmness()
    }

    /// Takes up the stored calmness; re-picks only on a change.
    public func reloadCalmness() {
        let next = FeedCalmness.load(forKey: FeedCalmness.briefKey, defaults: modeDefaults)
        guard next != calmness else { return }
        calmness = next
        update(inputs)
    }
    /// From your feeds (Brief/BriefFeeds.swift): the feed items worth the Brief, each with its reason. Re-picked from
    /// `feeds` when items arrive (Runtime/ItemArrivals.swift) and at every refresh of the cards.
    public private(set) var feedPicks: [BriefFeedPick] = []
    /// The feed row under the pointer, so ⇧A hands it over (feed rows are not keyboard cards). Not observed: hovering
    /// redraws nothing.
    @ObservationIgnored public var hoveredFeedID: Int64?
    /// From your favourites (Brief/BriefFavourites.swift): one row per favourite person or starred source with new
    /// items, regrouped from memory at every pick; the runtime supplies its model and cache.
    public let favourites = BriefFavouritesModel()
    /// The PA's note under Ask (Brief/BriefOverview.swift): two or three sentences on the day, re-read after every
    /// re-pick; the runtime supplies its model and cache.
    public let overview = BriefOverviewModel()
    /// The Refresh button was clicked and the refresh has not settled yet: the button shows working dots.
    public private(set) var isRefreshing = false
    /// Live check from the shell: true while Mail or Feeds are syncing, so the Brief can hold its first cold load
    /// smoothly and show the sidebar refreshing dots while waiting on upstream sources.
    @ObservationIgnored public var sourcesSyncing: (@MainActor () -> Bool)?
    public var isWaitingOnSources: Bool {
        isRefreshing || overview.isWriting || (sourcesSyncing?() ?? false)
    }
    /// The running Refresh, so tests can wait for it.
    @ObservationIgnored public private(set) var refreshing: Task<Void, Never>?
    /// The shortest time Refresh shows its dots (a calm confirmation even when nothing needs fetching), and the
    /// longest it waits for sources to settle.
    @ObservationIgnored public var refreshMinimum: Duration = .milliseconds(700)
    @ObservationIgnored public var refreshLimit: Duration = .seconds(4)
    public var hoveredFeedPick: BriefFeedPick? { hoveredFeedID.flatMap { id in feedPicks.first { $0.id == id } } }
    /// The Feeds model: what the section picks from, and where its archive, dismiss and save go, so Feeds shows the
    /// same at once. Set by the shell; nil in fixtures and previews.
    @ObservationIgnored public weak var feeds: SocialModel?
    /// The shared podcast player, so P plays or pauses a selected podcast feed pick on the Brief. Set by the shell.
    @ObservationIgnored public weak var podcast: PodcastPlayer?
    public var calendar: Calendar
    /// The greeting's first name (Settings → You); nil leaves it out. Set by the runtime.
    public var ownerName: String?
    /// Seasons the other way round for the greeting (from the owner's region). Set by the runtime.
    public var southern = false
    /// Encouraging lines in the greeting now and then (Settings → Brief → Greeting). Set by the runtime.
    public var encouraging = true
    /// Shared Ask ("Ask anything"): searches across every area and names which area each answer comes from.
    public let ask = AskModel(scope: .brief)
    /// Upcoming's quick add, for the "+" beside Today (the same model as Upcoming's field). Set by the runtime; nil
    /// leaves the "+" out (fixtures).
    public var quickAdd: QuickAddModel?
    /// This look at the Brief: began after a long break, or the first time (BriefGreeting.swift).
    public private(set) var visit: BriefVisit?
    /// Where the last moment the Brief was in front of you is kept between launches; nil keeps it in memory only.
    @ObservationIgnored public var visitDefaults: UserDefaults? { didSet { favourites.defaults = visitDefaults } }
    @ObservationIgnored private var lastSeen: Date?
    static let lastSeenKey = "counterphase.brief.lastSeen"

    /// Where a card goes when opened. The shell sets this.
    @ObservationIgnored public var navigate: @MainActor (BriefNavigation) -> Void = { _ in }
    /// Stored mail attachments for a message ID (local store only, cached; never fetches over the network).
    @ObservationIgnored public var mailAttachments: @MainActor (Int64, [String]) -> [MailAttachment] = { _, files in
        files.enumerated().map { MailAttachment(index: $0.offset, name: $0.element, type: "", size: 0, complete: false) }
    }
    /// Stored bytes for one mail attachment (local store only; nil if not stored or truncated).
    @ObservationIgnored public var mailAttachmentData: @MainActor (Int64, MailAttachment) -> Data? = { _, _ in nil }
    /// Tracking's Arriving group, for the parcels day row (set by the shell; read while drawing, so it redraws).
    @ObservationIgnored public var arrivals: @MainActor () -> [TrackingCard] = { [] }
    /// R3-A: the Agents tab's model; the Brief shows only its unresolved requests (`briefItems`). Set by the shell.
    /// Track (W): the follow-up cards at the top of To process and W on a mail card (FollowUp/FollowUpCenter.swift).
    @ObservationIgnored public weak var followUps: FollowUpCenter?
    @ObservationIgnored public weak var agents: AgentsModel? {
        didSet { agents?.briefDismissed = { [weak self] s in self?.agentDismissed(s) } }
    }
    /// R4: personal agents; the Brief admits their posts by kind (PersonalAdmission). Set by the shell.
    @ObservationIgnored public weak var personal: PersonalAgentsModel?
    /// Send to agent (Agents/Dispatch): a line in Your agents opens the window. Set by the runtime.
    @ObservationIgnored public weak var dispatch: AgentSendModel?
    /// Task apps: today's and overdue to-dos from Todoist or Things, read on this refresh (cached). Set by the runtime.
    @ObservationIgnored public weak var tasks: TaskAppsModel?
    /// Sources changed (Runtime/SourceSync.swift): the "Adding …" line while a new source is first fetched, and the
    /// refresh on activation. Set by the runtime; nil in fixtures and previews.
    @ObservationIgnored public weak var sources: SourceSync?
    /// Held back since you last looked (Mail/HeldCue.swift), the Mail list's. Set by the shell; nil in fixtures.
    @ObservationIgnored public weak var heldCue: HeldCueModel?
    /// R2-B: per mail the chip, trust line and smart actions, and the mail whose overflow is showing.
    public var insights: [Int64: MailInsight] = [:]
    /// Configured mail accounts for discreet multi-account badges on Brief mail posts.
    public var mailAccounts = MailAccountDirectory()
    public var overflowID: Int64?
    /// R3-C: Telegram "waiting on you" items (only these reach the Brief), and the link to Out there.
    public var messagesWaiting: [TelegramWaiting] = []
    /// Travel times per event id (only while travel times are on). Filled by `TravelCoordinator`, never per render.
    public var travel: [String: EventTravel] = [:]
    /// Called after every refresh of the cards; the travel coordinator listens.
    @ObservationIgnored public var onRefreshed: @MainActor () -> Void = {}
    /// Each compose, with what it picked: the iPhone companion publishes it (Companion/CompanionBridge.swift). Nil, and
    /// so free, unless Settings → iPhone companion is on.
    @ObservationIgnored public var onComposed: (@MainActor (BriefContent) -> Void)?
    @ObservationIgnored public var openOutThere: @MainActor () -> Void = {}
    /// Opens a Settings pane (the "Connect agents or feeds" line). Set by the runtime; nil leaves the line as text.
    @ObservationIgnored public var openSettings: (@MainActor (SettingsPane) -> Void)?
    @ObservationIgnored public var runSmart: @MainActor (SmartAction, MailItem) -> Void = { _, _ in }
    /// Reads fresh inputs. Nil keeps the current ones (fixtures, tests).
    @ObservationIgnored public var load: (@Sendable () async -> BriefInputs)?
    @ObservationIgnored public let now: @MainActor () -> Date
    @ObservationIgnored let mailActions: any MailActions
    @ObservationIgnored private let reminderActions: any ReminderCompletion
    @ObservationIgnored private let feedback: any BriefFeedback
    /// Inputs that arrived while the Tune field was open; applied when it closes.
    @ObservationIgnored private var deferred: BriefInputs?
    @ObservationIgnored var lastUndoable: UndoTarget?
    /// Shell hooks for moving a Brief mail card through MailViewModel (shared rules, toast and overlay).
    @ObservationIgnored public var moveMailHandler: (@MainActor (MailItem, MailSection) -> Bool)?
    @ObservationIgnored public var undoMailMove: (@MainActor () -> Void)?
    /// The star on a mail card and `*`: add the sender to favourites or remove them (FavouriteSenders.swift).
    @ObservationIgnored public var toggleFavourite: (@MainActor (MailItem) -> Void)?
    /// Z after a star here: Mail keeps the change and its Undo.
    @ObservationIgnored public var undoFavourite: (@MainActor () -> Void)?
    @ObservationIgnored public var mailStatusReader: (@MainActor () -> String)?
    /// Local undo record when BriefModel runs standalone (without ShellModel).
    @ObservationIgnored var lastBriefDragUndo: BriefDragUndo?
    /// Mail changes shown before the mailbox confirmed them, shared with the Mail tab (`share(_:)`) so an action in
    /// either shows in both at once. A change is cleared when its action finishes.
    @ObservationIgnored public private(set) var overlay = MailOverlay()
    /// Reminders marked done here, as they were: the tile leaves at once, comes back if Reminders refuses or on Undo,
    /// and a repeating one comes back as its next occurrence (it reads differently then).
    @ObservationIgnored private var completed: [String: ReminderItem] = [:]
    /// Reminders moved by Later here, as they were: the row leaves Today at once and stays out until Reminders is read
    /// again with its new date, or comes back if Reminders refuses.
    @ObservationIgnored private var movedHere: [String: ReminderItem] = [:]
    /// Later on a reminder: the shared reminders model moves its due date in Reminders and shows the chooser (set by the
    /// shell, which also tells it to relay the outcome here). Nil: reminders have no Later on the Brief.
    @ObservationIgnored public weak var reminderLater: RemindersViewModel?
    /// Later on an event: the shared event model moves it in Calendar and shows the chooser (set by the shell). Nil:
    /// events have no Later on the Brief.
    @ObservationIgnored public weak var eventLater: EventLaterModel?
    /// Events moved by Later, by their id before the move → the row as moved: shown at once, until Calendar is read again
    /// with the new time (the old id is gone then), or put back on a refusal.
    @ObservationIgnored private var movedEvents: [String: BriefEvent] = [:]
    /// Events marked done here ("id:start" → end): off the Brief, still in the calendar. Kept a day past their end.
    @ObservationIgnored public internal(set) var doneEvents: [String: Timestamp] = [:]
    /// Reminders and agent requests cleared from the Brief only ("r:id", "a:id@ts" → until when), kept until the
    /// day's end (Brief/BriefClear.swift). Nothing changes in Reminders or the Agents tab.
    public internal(set) var hiddenHere: [String: Timestamp] = [:]
    @ObservationIgnored public var saveHiddenHere: (@MainActor ([String: Timestamp]) -> Void)?
    /// The last section cleared, so Z brings exactly that batch back.
    @ObservationIgnored var lastClear: BriefClearBatch?
    /// The cleared mails' undo tokens, once the batch's archive has finished.
    @ObservationIgnored var clearTokens: [UndoToken] = []
    /// The last greeting slot and whether it was an encouraging line (BriefGreeting.swift).
    @ObservationIgnored var greetingMemory: GreetingMemory?
    /// The all-clear line shown last, and the slot it is steady for (Brief/BriefAllClear.swift).
    @ObservationIgnored var allClearShown: (slot: String, id: String)?
    @ObservationIgnored public var saveDoneEvents: (@MainActor ([String: Timestamp]) -> Void)?
    @ObservationIgnored private var lastDoneEvent: String?
    @ObservationIgnored private var lastHiddenReminder: String?
    /// After a change made here that the store or Reminders must read back (a reminder added): the runtime re-reads.
    @ObservationIgnored public var changed: (@MainActor () async -> Void)?
    @ObservationIgnored private var loading = false
    /// Edit and Delete in the detail popover; the writer is set by the runtime (none in fixtures).
    @ObservationIgnored lazy var edit: ItemEditSession = {
        let s = ItemEditSession(calendar: calendar)
        s.announce = { [weak self] line in self?.status = line }
        s.changed = { [weak self] _ in self?.detailID = nil; self?.refresh() }
        return s
    }()

    /// The writer for Edit and Delete (EventKit in the app, a fake in tests).
    public func setEditor(_ editor: (any ItemEditing)?) { edit.editor = editor }
    /// The last action or refresh task, so tests can wait for it.
    @ObservationIgnored public internal(set) var pending: Task<Void, Never>?
    /// Number of queued or in-flight mailbox writes started from the Brief.
    @ObservationIgnored private var pendingMailWriteCount = 0

    public var hasPendingMailWrites: Bool { pendingMailWriteCount > 0 }

    public func waitForMailWrites() async {
        while let current = pending, pendingMailWriteCount > 0 {
            await current.value
            if pending == current { break }
        }
    }

    enum UndoTarget { case mail, reminder, hiddenReminder, reminderLater, eventLater, feed, event, clear, dragSort, favourite, agentDismiss, personalDismiss }

    /// An agent card dismissed here (its pill or E): Z brings it back.
    func agentDismissed(_ s: AgentStatus) {
        lastUndoable = .agentDismiss
        status = "Dismissed until \(s.agent) changes it · Z to undo"
    }

    /// Dismiss on one of a personal agent's posts (From your agents): gone at once, Z brings it back.
    public func personalDismissed(_ agent: String) {
        lastUndoable = .personalDismiss
        status = "Dismissed · Z to undo"
    }

    public init(inputs: BriefInputs, settings: BriefSettings = BriefSettings(), mailActions: any MailActions,
                reminderActions: any ReminderCompletion = PreviewReminderCompletion(), feedback: any BriefFeedback = PreviewBriefFeedback(),
                calendar: Calendar = .current, now: @escaping @MainActor () -> Date = { Date() }) {
        self.inputs = inputs
        self.settings = settings
        self.mailActions = mailActions
        self.reminderActions = reminderActions
        self.feedback = feedback
        var c = calendar
        c.locale = Locale(identifier: "en_GB")
        self.calendar = c
        self.now = now
        content = BriefContent.compute(inputs, now: Timestamp(now().timeIntervalSince1970), timeZone: c.timeZone)
        selectedID = content.cards.first?.id
        overlay.observe { [weak self] in self?.reapply() }
        favourites.now = now
        favourites.changed = { [weak self] in self?.repickFeeds() }
        overview.now = now
    }

    /// Uses the Mail tab's overlay, so archive, pin, later and a sent reply show here the moment they are chosen there
    /// (and the other way round). The Brief's mail input must then be the store's items (`MailViewModel.storeItems`).
    public func share(_ shared: MailOverlay) {
        guard shared !== overlay else { return }
        overlay = shared
        shared.observe { [weak self] in self?.reapply() }
        reapply()
    }

    /// The overlay changed: the cards again from the same inputs.
    private func reapply() { apply(inputs) }

    // MARK: Derived

    public var cards: [BriefCard] { content.cards }

    /// The knowledge keys of the items the Brief shows (cards and feed rows): a request about one of them shows in its
    /// own hand-over slot, so "Your agents" leaves it out.
    public var handoverKeys: Set<String> {
        var keys = Set(feedPicks.map { KnowledgeSubject.feed($0).key })
        for card in cards {
            switch card {
            case .mail(let m): keys.insert(KnowledgeSubject.mailKey(m))
            case .event(let e): keys.insert("event:" + e.id)
            case .reminder(let r): keys.insert("reminder:" + r.id)
            }
        }
        return keys
    }
    public static func favouriteGroupID(_ groupID: String) -> String { "fav:\(groupID)" }
    public static func favouriteItemID(_ itemID: String) -> String { "favi:\(itemID)" }
    public static func feedPickID(_ itemID: Int64) -> String { "feed:\(itemID)" }

    public static func agentNeedID(_ id: String) -> String { "ag:\(id)" }
    public static func personalAgentID(_ id: String) -> String { "pa:\(id)" }

    /// Every keyboard-selectable row on the Brief in top-to-bottom screen order:
    /// "Agents need you" cards, agenda + mail cards, "Your agents" personal agent cards, visible "From your favourites" groups (plus expanded child items), and "From your feeds" picks.
    public var briefSelectableIDs: [String] {
        var ids = visibleAgentItems.prefix(BriefAgentsNeedYou.cap).map { Self.agentNeedID($0.id) }
        ids.append(contentsOf: cards.map(\.id))
        if let personal, extras.personalPosts {
            let pb = personal.brief
            for q in pb.questions.prefix(PersonalBrief.cap) { ids.append(Self.personalAgentID(q.id)) }
            for d in pb.digests.prefix(PersonalBrief.cap) { ids.append(Self.personalAgentID(d.id)) }
            for e in pb.done.prefix(PersonalBrief.cap) { ids.append(Self.personalAgentID(e.id)) }
        }
        for row in favourites.visibleShown {
            ids.append(Self.favouriteGroupID(row.group.id))
            if !row.group.opensDirectly, favourites.expanded.contains(row.group.id) {
                for item in row.group.items {
                    ids.append(Self.favouriteItemID(item.id))
                }
            }
        }
        for group in BriefFeedPicks.grouped(feedPicks) {
            for pick in group.picks {
                ids.append(Self.feedPickID(pick.item.id))
            }
        }
        return ids
    }

    public var selected: BriefCard? { cards.first { $0.id == selectedID } }

    /// The selected "Agents need you" coding-agent card when `selectedID` points to an `"ag:<id>"` row.
    public var selectedAgentNeed: AgentStatus? {
        guard let id = selectedID, id.hasPrefix("ag:") else { return nil }
        let raw = String(id.dropFirst(3))
        return visibleAgentItems.prefix(BriefAgentsNeedYou.cap).first { $0.id == raw }
    }

    /// Dismisses the selected "Agents need you" card on the Brief (E) and advances selection cleanly.
    public func dismissSelectedAgentNeed() {
        guard let s = selectedAgentNeed, let agents else { return }
        let at = briefSelectableIDs.firstIndex { $0 == selectedID } ?? 0
        agents.dismiss(s)
        let after = briefSelectableIDs
        selectedID = after.isEmpty ? nil : after[min(at, after.count - 1)]
    }

    /// Opens the Agents tab directly on the given personal agent's page.
    public func openPersonalAgent(named name: String) {
        agents?.selectAgent(AgentConnections.key(name))
        navigate(.agentsTab)
    }

    /// The selected personal-agent card id when `selectedID` points to a `"pa:<id>"` row in Your agents.
    public var selectedPersonalAgentID: String? {
        guard let id = selectedID, id.hasPrefix("pa:") else { return nil }
        return String(id.dropFirst(3))
    }

    /// Dismisses the selected personal-agent card on the Brief (E) and advances selection cleanly; Z undoes.
    public func dismissSelectedPersonalAgent() {
        guard let rawID = selectedPersonalAgentID, let personal else { return }
        let at = briefSelectableIDs.firstIndex { $0 == selectedID } ?? 0
        let pb = personal.brief
        if let q = pb.questions.first(where: { $0.id == rawID }) {
            personal.dismiss(question: q)
            personalDismissed(q.agentName)
        } else if let e = pb.done.first(where: { $0.id == rawID }) {
            personal.dismiss(e)
            personalDismissed(e.agentName)
        } else if let d = pb.digests.first(where: { $0.id == rawID }) {
            personal.toggle(d.id)
            return
        } else {
            return
        }
        reconcileSelection(at: at)
    }

    /// The selected Favourite group when `selectedID` points to a `"fav:<id>"` row.
    public var selectedFavouriteGroup: FavouriteBriefGroup? {
        guard let id = selectedID, id.hasPrefix("fav:") else { return nil }
        let groupID = String(id.dropFirst(4))
        return favourites.visibleShown.first { $0.group.id == groupID }?.group
    }

    /// The selected expanded Favourite child item when `selectedID` points to a `"favi:<id>"` row.
    public var selectedFavouriteItem: FavouriteBriefCandidate? {
        guard let id = selectedID, id.hasPrefix("favi:") else { return nil }
        let itemID = String(id.dropFirst(5))
        for row in favourites.visibleShown where !row.group.opensDirectly && favourites.expanded.contains(row.group.id) {
            if let item = row.group.items.first(where: { $0.id == itemID }) { return item }
        }
        return nil
    }

    /// The selected Feed pick when `selectedID` points to a `"feed:<id>"` row.
    public var selectedFeedPick: BriefFeedPick? {
        guard let id = selectedID, id.hasPrefix("feed:"), let itemID = Int64(id.dropFirst(5)) else { return nil }
        return feedPicks.first { $0.item.id == itemID }
    }
    public var nowStamp: Timestamp { Timestamp(now().timeIntervalSince1970) }
    var mailClock: MailClock { MailClock(now: now(), calendar: calendar) }

    /// Which of Your agents, Out there and the setup line show.
    public var extras: BriefExtras {
        let pb = personal?.brief ?? PersonalBrief()
        return BriefExtras(agentItems: !visibleAgentItems.isEmpty || !(agents?.push?.requests.isEmpty ?? true),
                           personalPosts: personal != nil && (!pb.questions.isEmpty || !pb.digests.isEmpty || !pb.done.isEmpty),
                           agentsSetUp: (agents?.hasSources ?? false) || !(personal?.snapshot.agents.isEmpty ?? true)
                               || !(dispatch?.connections.isEmpty ?? true),
                           feedsSetUp: worldNote != nil || !feedPicks.isEmpty || favourites.shows,
                           sentRequests: !(dispatch?.briefRequests(onBrief: handoverKeys).isEmpty ?? true))
    }

    // MARK: Refresh

    /// New inputs from the store, EventKit or a refresh. The selection stays on the same card when it is still
    /// there, else at the same position; nothing re-renders under an open Tune field.
    public func update(_ inputs: BriefInputs) {
        if tuningID != nil { deferred = inputs; return }
        apply(inputs)
    }

    /// The rules changed: the Brief picks again from the same inputs.
    public func setRules(_ all: [KnowledgeRecord]) {
        let cues = all.filter { $0.cue != nil && $0.destination == .brief && $0.inForce(at: nowStamp) }
        let cuesChanged = cues != cueRules
        if cuesChanged {
            cueRules = cues
            // "No Leave by": the travel line goes at once, before the next travel pass.
            let kept = travel.filter { id, _ in !noTravel(id) }
            if kept.count != travel.count { travel = kept }
        }
        let next = RuleResolver.ordered(all, destination: .brief, now: nowStamp)
        guard next != rules else { if cuesChanged { onRefreshed() }; return }
        rules = next
        apply(inputs)
    }

    // MARK: Cues

    /// The Brief's cue rules in force ("No Leave by", RuleCues.swift).
    public private(set) var cueRules: [KnowledgeRecord] = []

    /// The "No Leave by" rule covering this event, or nil.
    public func noTravelRule(_ e: BriefEvent) -> KnowledgeRecord? {
        cueRules.isEmpty ? nil : RuleResolver.cue(.noTravel, for: BriefRuleSubjects.event(e, calendar: calendar), rules: cueRules, now: nowStamp)
    }

    /// Whether the event with this id (a Brief event id) has "No Leave by".
    func noTravel(_ id: String) -> Bool {
        guard !cueRules.isEmpty else { return false }
        guard case .events(let events) = inputs.calendar, let e = events.first(where: { $0.id == id }) else { return false }
        return noTravelRule(e) != nil
    }

    /// The events the travel planner may time: every event on the cards except those with "No Leave by".
    public func travelEvents() -> [BriefEvent] {
        cards.compactMap { c -> BriefEvent? in
            guard case .event(let e) = c, noTravelRule(e) == nil else { return nil }
            return e
        }
    }

    /// The event's travel line, unless it has "No Leave by".
    public func travelLine(_ e: BriefEvent) -> EventTravel? { noTravelRule(e) == nil ? travel[e.id] : nil }

    /// "No Leave by for this" (or back on): on the event's series when it repeats, else on this occurrence.
    public func setNoTravel(_ e: BriefEvent, _ on: Bool) {
        guard let taught else { return }
        let s = BriefRuleSubjects.event(e, calendar: calendar)
        let target = s.series ?? s.item
        taught.setCue(.noTravel, on: on, subject: s, targets: target.map { [$0] } ?? [], title: e.title)
    }

    /// A card as rule targets: this card, and its sender or list, calendar, reminder list or feed.
    public func subject(for card: BriefCard) -> RuleSubject {
        switch card {
        case .mail(let m): return taught?.subject(for: m, in: .brief) ?? m.ruleSubject(.brief)
        case .event(let e): return BriefRuleSubjects.event(e, calendar: calendar)
        case .reminder(let r): return BriefRuleSubjects.reminder(r)
        }
    }

    /// Which thumb shows filled on a card: the bar's own verb while it shows, else the Brief rule that placed it.
    public func marked(_ card: BriefCard) -> FeedbackDirection? {
        if let b = taught?.bar, b.anchor == "brief:" + card.id, b.recordID != nil { return b.effect == .more ? .up : .down }
        guard let w = briefRule(subject(for: card)) else { return nil }
        return w.effect == .more ? .up : .down
    }

    /// The Brief's winning rule for a subject.
    func briefRule(_ s: RuleSubject) -> RuleWinner? {
        rules.isEmpty ? nil : RuleResolver.winner(s, ordered: rules)
    }

    /// Less and Never leave mail out of the Brief (and sort it in Mail too, RuleResolver.sorting); More brings a recent
    /// mail back in as new.
    func briefMail(_ list: [MailItem]) -> [MailItem] {
        guard !rules.isEmpty else { return list }
        var fires: [RuleFire] = []
        let out = list.compactMap { m -> MailItem? in
            let s = taught?.subject(for: m, in: .brief) ?? m.ruleSubject(.brief)
            guard let w = briefRule(s) else { return m }
            fires.append(RuleFire(w.record, item: s.item?.key ?? String(m.id)))
            if w.effect != .more { return nil }
            var m = m
            if m.tier == .recent { m.tier = .new }
            return m
        }
        if !fires.isEmpty { taught?.fire(fires) }
        return out
    }

    func apply(_ inputs: BriefInputs) {
        let at = briefSelectableIDs.firstIndex { $0 == selectedID } ?? 0
        self.inputs = inputs
        var shown = inputs
        if !overlay.isEmpty { shown.mail = overlay.apply(inputs.mail) }
        shown.mail = briefMail(shown.mail)
        if !rules.isEmpty {
            shown.reminders = shown.reminders.filter { r in briefRule(BriefRuleSubjects.reminder(r)).map { $0.effect == .more } ?? true }
            if case .events(let events) = shown.calendar {
                shown.calendar = .events(events.filter { e in
                    briefRule(BriefRuleSubjects.event(e, calendar: calendar)).map { $0.effect == .more } ?? true
                })
            }
        }
        if !completed.isEmpty {
            completed = completed.filter { id, was in inputs.reminders.contains { $0.id == id && $0 == was } }
            shown.reminders = shown.reminders.filter { completed[$0.id] == nil }
        }
        if !movedHere.isEmpty {
            movedHere = movedHere.filter { id, was in inputs.reminders.contains { $0.id == id && $0 == was } }
            shown.reminders = shown.reminders.filter { movedHere[$0.id] == nil }
        }
        if !hiddenHere.isEmpty { shown.reminders = shown.reminders.filter { !hides("r:" + $0.id) } }
        if !thumbedAway.isEmpty {
            // A thumbs down took these cards off the Brief at once (7 December 2026), whatever the rule's target.
            shown.mail = shown.mail.filter { !thumbedAway.contains("m:\($0.id)") }
            shown.reminders = shown.reminders.filter { !thumbedAway.contains("r:" + $0.id) }
            if case .events(let events) = shown.calendar { shown.calendar = .events(events.filter { !thumbedAway.contains("e:" + $0.id) }) }
        }
        if !doneEvents.isEmpty, case .events(let events) = shown.calendar {
            shown.calendar = .events(events.filter { doneEvents[$0.id + ":" + String($0.start)] == nil })
        }
        if !movedEvents.isEmpty, case .events(let read) = inputs.calendar, case .events(let events) = shown.calendar {
            movedEvents = movedEvents.filter { id, _ in read.contains { $0.id == id } }
            // A row moved past tomorrow leaves the Brief; one moved within it shows at its new time.
            let today = calendar.startOfDay(for: now())
            let end = Timestamp((calendar.date(byAdding: .day, value: 2, to: today) ?? today).timeIntervalSince1970)
            shown.calendar = .events(events.compactMap { e in
                guard let m = movedEvents[e.id] else { return e }
                return m.start < end ? m : nil
            })
        }
        let next = BriefContent.compute(shown, now: nowStamp, timeZone: calendar.timeZone, caps: effectiveCaps)
        if next != content { content = next }
        onComposed?(content)
        repickFeeds(preservingIndex: at)
        onRefreshed()
    }

    private func reconcileSelection(at previousIndex: Int) {
        let list = briefSelectableIDs
        if let id = selectedID, list.contains(id) { return }
        selectedID = list.isEmpty ? nil : list[min(max(previousIndex, 0), list.count - 1)]
    }

    /// The quiet line while new sources are first fetched ("Adding Fernwood Notes…"); nil when nothing is.
    public var addingLine: String? { BriefText.adding(sources?.adding ?? []) }

    /// The app came to the front. With the runtime, its sources refresh reads what is stale (older than a few
    /// minutes) and rebuilds; here the cards are only re-picked (events end, reminders come due). Without it, a refresh.
    public func activated() {
        guard sources != nil else { refresh(); return }
        update(inputs)
    }

    // MARK: Greeting

    /// The Brief is in front of you now: a look after a long break (or the first) starts a new visit.
    public func noteVisit() {
        let at = now()
        let last = lastSeen ?? (visitDefaults?.object(forKey: Self.lastSeenKey) as? Date)
        let next = BriefVisit.next(visit, lastSeen: last, now: at)
        if next != visit { visit = next }
        lastSeen = at
        visitDefaults?.set(at, forKey: Self.lastSeenKey)
    }

    /// The greeting for `date`: steady within a day-part and a visit.
    public func greeting(at date: Date) -> String { BriefGreeting.line(greetingContext(at: date)) }

    /// The title as shown: the greeting, now and then with a small emoji.
    public func greetingTitle(at date: Date) -> String { BriefGreeting.display(greetingContext(at: date)) }

    private func greetingContext(at date: Date) -> BriefGreetingContext {
        var c = BriefGreetingContext(now: date, calendar: calendar, name: ownerName,
                                     visit: visit ?? BriefVisit(started: calendar.startOfDay(for: date)), southern: southern,
                                     encouraging: encouraging)
        // Never two encouraging lines in a row: remember whether the greeting before this slot was one.
        let key = BriefGreeting.slotKey(c)
        let memory = greetingMemory ?? (visitDefaults?.data(forKey: Self.greetingMemoryKey))
            .flatMap { try? JSONDecoder().decode(GreetingMemory.self, from: $0) }
        if let memory, memory.key == key {
            c.afterCheer = memory.afterCheer
        } else {
            c.afterCheer = memory?.cheered ?? false
            let next = GreetingMemory(key: key, cheered: BriefGreeting.cheering(c), afterCheer: c.afterCheer)
            greetingMemory = next
            if let data = try? JSONEncoder().encode(next) { visitDefaults?.set(data, forKey: Self.greetingMemoryKey) }
        }
        return c
    }

    struct GreetingMemory: Codable, Equatable {
        var key: String
        var cheered: Bool
        var afterCheer: Bool
    }
    static let greetingMemoryKey = "counterphase.brief.greetingMemory"

    /// Reads fresh inputs quietly. Called every two minutes and when the Brief appears.
    /// Manual Brief refresh from the discreet refresh button in the hero: syncs all live sources and re-picks the Brief.
    /// The Refresh button: every source now, the cards again, and a fresh overview once the refresh settles (also
    /// back if × hid it). `isRefreshing` shows the dots meanwhile, for at least `refreshMinimum`.
    public func refreshNow() {
        guard !isRefreshing else { return }
        isRefreshing = true
        let clock = ContinuousClock()
        let started = clock.now
        sources?.refreshAll()
        refresh()
        let minimum = refreshMinimum, limit = refreshLimit
        refreshing = Task { [weak self] in
            await self?.pending?.value
            // Sources fetch and rebuild on their own; wait for them, but never longer than the limit.
            while let self, self.sources?.isBusy == true, clock.now - started < limit {
                try? await Task.sleep(for: .milliseconds(100))
            }
            let shown = clock.now - started
            if shown < minimum { try? await Task.sleep(for: minimum - shown) }
            guard let self else { return }
            self.overview.refresh()
            self.isRefreshing = false
        }
    }

    public func refresh() {
        if let agents { Task { await agents.refresh() } }     // R3-A: the agents panel reads the same sources
        tasks?.refreshDue()                                   // Task apps: at most every ten minutes
        guard let load, !loading else {
            if load == nil { update(inputs) }     // still re-pick: events end and reminders come due
            return
        }
        loading = true
        pending = Task { [weak self] in
            let fresh = await load()
            guard let self else { return }
            self.loading = false
            self.update(fresh)
        }
    }

    // MARK: From your feeds

    /// The feed items again from the Feeds model in memory: no store read, no fetch. Cheap; called when items arrive
    /// (debounced), after the Brief's own refreshes and after an action here.
    public func repickFeeds() {
        repickFeeds(preservingIndex: nil)
    }

    private func repickFeeds(preservingIndex previousIndex: Int?) {
        let at = previousIndex ?? (briefSelectableIDs.firstIndex { $0 == selectedID } ?? 0)
        guard let feeds else {
            regroupFavourites(feedItems: [])
            if !feedPicks.isEmpty { feedPicks = [] }
            reconcileSelection(at: at)
            syncOverview()
            return
        }
        // A category hidden in Settings → Feeds stays off the Brief too.
        var all = feeds.hiddenCategories.isEmpty ? feeds.items : feeds.items.filter { !feeds.hiddenCategories.contains(FeedCategory.of($0)) }
        // Hidden in Feeds (Never) leaves From your feeds and From your favourites too (Marc, 7 December 2026), unless a
        // Brief rule at least as narrow brings it back.
        if !feeds.rules.isEmpty { all.removeAll { hiddenInFeeds($0, in: feeds) } }
        // From your favourites first: what it speaks for leaves From your feeds.
        regroupFavourites(feedItems: all)
        let covered = favourites.coveredFeedIDs
        let items = covered.isEmpty ? all : all.filter { !covered.contains($0.id) }
        // Feeds' own rules never pick for the Brief (destination isolation): only the Brief's rules mark items here.
        let marked = items.compactMap { i -> SocialItem? in
            var i = i
            i.taught = nil
            if rules.isEmpty { return i }
            guard let w = briefRule(i.ruleSubject(.brief)) else { return i }
            if w.effect != .more { return nil }
            i.taught = TaughtMark(w)
            return i
        }
        let next = BriefFeedPicks.pick(marked, favourites: feeds.favourites, topics: feeds.insights.topics, now: now(),
                                       cap: min(effectiveCaps["feeds"] ?? BriefFeedPicks.cap, calmness == .showMore ? 8 : 5),
                                       learning: feeds.learning)
        if next != feedPicks { feedPicks = next }
        reconcileSelection(at: at)
        syncOverview()
    }

    /// Whether Feeds' own Never rule keeps this item off the Brief. A Brief More rule that is as narrow or narrower wins.
    func hiddenInFeeds(_ i: SocialItem, in feeds: SocialModel) -> Bool {
        guard let mark = feeds.taughtMark(i), mark.effect == .never else { return false }
        guard !rules.isEmpty, let w = briefRule(i.ruleSubject(.brief)), w.effect == .more else { return true }
        let feedsRank = feeds.rules.first { $0.id == mark.record }?.rank ?? 7
        return w.record.rank > feedsRank
    }

    /// Opens the item in the Feeds reader.
    public func openFeed(_ pick: BriefFeedPick) { navigate(.feed(pick.item.id)) }

    /// Archives the item in Feeds too (the store's archive flag); Z on the Brief brings it back.
    public func archiveFeed(_ pick: BriefFeedPick) {
        guard let feeds else { return }
        feeds.archive(pick.item)
        lastUndoable = .feed
        status = "Archived in Feeds · Z to undo"
        repickFeeds()
    }

    /// Not for the Brief: marked seen in Feeds, where it stays (it is no longer new there either).
    public func dismissFeed(_ pick: BriefFeedPick) {
        guard let feeds else { return }
        feeds.setSeen(pick.item.id)
        status = "Dismissed. It stays in Feeds."
        repickFeeds()
    }

    /// Cards a thumbs down took off the Brief this session ("m:12", "e:…", "r:…"), until Undo.
    @ObservationIgnored var thumbedAway: Set<String> = []

    /// Less or Never on a card or a feed pick (owner, 7 December 2026: a thumbs down removes the item at once, whatever
    /// the rule's target). A feed pick is marked seen in Feeds, where it stays; a card leaves the Brief. True when it
    /// left; the bar then shows in the Brief's dock (FeedbackLeftDock).
    @discardableResult
    public func leaveOnThumbsDown(anchor: String) -> Bool {
        if anchor.hasPrefix("brief:f:") {
            guard let id = Int64(anchor.dropFirst("brief:f:".count)), let feeds else { return false }
            feeds.setSeen(id)
            repickFeeds()
            return true
        }
        guard anchor.hasPrefix("brief:") else { return false }
        // The card may already be gone (a mail card's mail moved to Held back in the same tick): it stays away anyway.
        let id = String(anchor.dropFirst("brief:".count))
        guard ["m:", "e:", "r:"].contains(where: id.hasPrefix) else { return false }
        thumbedAway.insert(id)
        apply(inputs)
        return true
    }

    /// Undo of a thumbs down: the card or feed pick is back.
    public func returnAfterThumbsDown(anchor: String) {
        if anchor.hasPrefix("brief:f:") {
            guard let id = Int64(anchor.dropFirst("brief:f:".count)), let feeds else { return }
            feeds.setUnseen([id])
            repickFeeds()
            return
        }
        guard anchor.hasPrefix("brief:"), thumbedAway.remove(String(anchor.dropFirst("brief:".count))) != nil else { return }
        apply(inputs)
    }

    /// Done on a Brief feedback bar: Less or Never always removes this feed pick from the Brief right away, even if
    /// the user typed a custom reason whose rule is scoped to future items.
    public func teachDone(anchor: String, effect: RuleEffect) {
        guard effect == .less || effect == .never,
              anchor.hasPrefix("brief:f:"),
              let id = Int64(anchor.dropFirst("brief:f:".count)),
              let feeds else { return }
        feeds.setSeen(id)
        repickFeeds()
    }

    /// Read later: saved to the Reading list; it stays on the Brief and in Feeds.
    public func saveFeed(_ pick: BriefFeedPick) {
        guard let feeds, let save = feeds.saveForLater else { return }
        save(pick.item)
        status = feeds.notice ?? "Saved to Reading list"
    }

    /// Plays or pauses the podcast episode on a feed pick when it is a playable podcast episode.
    @discardableResult
    public func togglePodcast(_ pick: BriefFeedPick) -> Bool {
        guard let podcast, let ep = PodcastEpisodeRef.feed(pick.item) else { return false }
        if podcast.isPlaying(ep.ref) { podcast.pause() } else { podcast.play(ep) }
        return true
    }

    // MARK: Event hand-offs (R2-A)

    /// "Remind me…" and "Run shortcut…" go through this; the runtime sets the live one.
    @ObservationIgnored public var handoffs: any EventHandoffs = PreviewEventHandoffs()
    /// The event whose Remind me sheet is open.
    public private(set) var remindingEventID: String?
    public private(set) var reminderLists: [ReminderListChoice] = []
    /// The event waiting for a shortcut name (asked the first time).
    public private(set) var namingShortcutEventID: String?

    public func beginRemind(_ e: BriefEvent) {
        namingShortcutEventID = nil
        remindingEventID = e.id
        let handoffs = handoffs
        pending = Task { [weak self] in
            let lists = await handoffs.reminderLists()
            self?.reminderLists = lists
        }
    }

    /// Adds the reminder ("Remind me · on your iPhone").
    public func remind(_ e: BriefEvent, leadMinutes: Int, listID: String?) {
        remindingEventID = nil
        let request = EventReminderRequest.from(e, leadMinutes: leadMinutes, listID: listID, calendar: calendar)
        let handoffs = handoffs
        status = "Adding the reminder…"
        pending = Task { [weak self] in
            do {
                self?.status = try await handoffs.remind(request)
                await self?.changed?()          // a reminder due today shows in Today now, not at the next refresh
            } catch let e as RemindersError where e == .notGranted {
                self?.status = "Counterphase may not add reminders; allow it in System Settings › Privacy › Reminders"
            } catch RemindersError.listUnavailable {
                // Never fall back to another list silently: ask again with the lists that exist now.
                handoffs.reminderListID = nil
                self?.status = RemindersError.listUnavailable.errorDescription ?? "Pick another list."
                self?.remindingEventID = e.id
            } catch {
                self?.status = "The reminder was not added."
            }
        }
    }

    /// Runs the named shortcut with the event; asks for the name the first time.
    public func runShortcut(_ e: BriefEvent, rename: Bool = false) {
        remindingEventID = nil
        guard !rename, let name = handoffs.shortcutName, let url = ShortcutHandoff.url(name: name, event: e, calendar: calendar) else {
            namingShortcutEventID = e.id
            return
        }
        handoffs.open(url)
        status = "Opened the shortcut “\(name)” in Shortcuts"
    }

    public func saveShortcutName(_ name: String, andRun e: BriefEvent) {
        namingShortcutEventID = nil
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty else { return }
        handoffs.shortcutName = n
        runShortcut(e)
    }

    public func cancelHandoff() {
        remindingEventID = nil
        namingShortcutEventID = nil
    }

    // MARK: Selection

    public func select(_ id: String) {
        guard briefSelectableIDs.contains(id) else { return }
        selectedID = id
    }

    public func move(_ delta: Int) {
        let list = briefSelectableIDs
        guard !list.isEmpty else { return }
        detailID = nil
        let n = list.firstIndex { $0 == selectedID } ?? 0
        selectedID = list[min(max(n + delta, 0), list.count - 1)]
    }

    // MARK: Details

    /// A click on a reminder or event row: it is selected and its details open beside it. Mail has no popover.
    public func showDetail(_ id: String) {
        select(id)
        guard selectedID == id, let card = selected, card.mail == nil else { return }
        detailID = id
    }

    public func closeDetail() { detailID = nil }

    /// "Delete from Calendar…" / "Delete from Reminders…" in a row's menus: its details open on the delete confirm,
    /// which asks "This event" or "All future events" for a repeating event. Nothing is deleted until that is clicked.
    func beginDelete(_ card: BriefCard) {
        guard let subject = card.detailSubject else { return }
        if detailID == card.id, edit.key == subject.key {
            edit.askDelete()
            return
        }
        edit.prepare(key: subject.key, mode: .confirmDelete)
        showDetail(card.id)
    }

    /// The row menus' Delete for a card: nil without a writer, or when it is known to be read-only.
    func deleteOffer(_ card: BriefCard) -> ItemEditSession.DeleteOffer? {
        card.detailSubject.flatMap { edit.deleteOffer(key: $0.key) }
    }

    /// Space: the selected reminder's or event's details, or closes them.
    public func toggleDetail() {
        if detailID != nil { detailID = nil } else if let id = selectedID { showDetail(id) }
    }

    /// The detail popover's buttons for a card.
    func detailActions(_ card: BriefCard) -> ItemDetailActions {
        switch card {
        case .reminder(let r):
            return ItemDetailActions(complete: { [weak self] in self?.complete(r) },
                                     openInReminders: { [weak self] in RemindersSource.openURL(r.id).map { self?.navigate(.appURL($0)) } },
                                     edit: edit)
        case .event(let e):
            return ItemDetailActions(openInCalendar: { [weak self] in self?.navigate(.appURL(UpcomingModel.calendarAppURL)) },
                                     join: { [weak self] in self?.navigate(.url($0)) }, travel: e.start > nowStamp ? travel[e.id] : nil,
                                     edit: edit)
        case .mail:
            return ItemDetailActions()
        }
    }

    /// Return: a mail opens in the Mail tab's reader, a reminder on its day in Upcoming, an event's join link in the
    /// browser, a Favourite group opens or expands, a Favourite child opens, and a Feed pick opens in Feeds.
    public func open(_ id: String? = nil) {
        if let id { select(id) }
        if let card = selected {
            switch card {
            case .mail(let m): navigate(.mail(m))
            case .reminder(let r): navigate(.reminder(r))
            case .event(let e):
                if let url = URL(string: e.url), url.scheme == "https" { navigate(.url(url)) }
            }
            return
        }
        if let group = selectedFavouriteGroup {
            if group.opensDirectly, let only = group.items.first { openFavourite(only) }
            else { favourites.toggle(group.id) }
            return
        }
        if let item = selectedFavouriteItem {
            openFavourite(item)
            return
        }
        if let pick = selectedFeedPick {
            openFeed(pick)
            return
        }
        if let s = selectedAgentNeed {
            agents?.open(s)
            return
        }
        if let rawID = selectedPersonalAgentID {
            let pb = personal?.brief
            if let name = pb?.questions.first(where: { $0.id == rawID })?.agentName
                ?? pb?.done.first(where: { $0.id == rawID })?.agentName
                ?? pb?.digests.first(where: { $0.id == rawID })?.agentName {
                openPersonalAgent(named: name)
            } else {
                navigate(.agentsTab)
            }
        }
    }

    // MARK: Actions

    /// Runs a mail action on a mail card (the selected one by default). Pin toggles on the mail's state.
    /// Reply opens the mail in Mail's reader with the reply box, where it is written, then sent or saved to Drafts.
    public func perform(_ requested: MailAction, on target: MailItem? = nil) {
        followUps?.dismissNotice()      // a newer action owns Z, not an older Track toast
        guard let item = target ?? selected?.mail else { return }
        if let card = cards.first(where: { $0.mail?.id == item.id }) { selectedID = card.id }
        let action: MailAction = switch requested {
        case .pin, .unpin: item.pinned ? .unpin : .pin
        default: requested
        }
        if action == .markRead || action == .markUnread { return }      // never from the Brief
        if action == .archive, let refusal = MailPresentation.archiveRefusal(item) { status = refusal; return }
        if action == .reply {
            // The reply is written in Mail's reader, in the same box with the same choices; nothing changes here.
            navigate(.reply(item, choice: nil))
            return
        }
        status = MailOptimism.progress(action)
        // The card changes or leaves at once (and the Mail tab with it); the mailbox confirms it, or it comes back.
        let change = MailChange.action(action)
        let shows = MailOptimism.apply(action, to: item) != .some(item)
        if shows { overlay.add(change, to: item.id) }
        let actions = mailActions, overlay = overlay
        let previous = pending
        pendingMailWriteCount += 1
        pending = Task { [weak self] in
            defer { self?.pendingMailWriteCount = max(0, (self?.pendingMailWriteCount ?? 1) - 1) }
            await previous?.value
            do {
                let outcome = try await actions.perform(action, on: item)
                if shows { overlay.remove(change, from: item.id) }
                self?.finished(outcome, .mail)
            } catch {
                if shows { overlay.remove(change, from: item.id) }
                self?.status = MailOptimism.failure(action, error)
            }
        }
    }

    /// X: marks the reminder done (the selected one by default).
    /// The Brief's own event id, which is already "calendar id:start" (`BriefPicks.events`), so each occurrence counts.
    static func doneKey(_ e: BriefEvent) -> String { e.id }

    /// The saved list at launch; entries a day past their end are dropped.
    public func loadDoneEvents(_ saved: [String: Timestamp]) {
        let cutoff = nowStamp - 86_400
        doneEvents = saved.filter { $0.value > cutoff }
        apply(inputs)
    }

    /// Done with an event (picked up Mateo): it leaves the Brief; the calendar keeps it. Z undoes.
    public func markDone(_ event: BriefEvent) {
        let key = Self.doneKey(event)
        let cutoff = nowStamp - 86_400
        doneEvents = doneEvents.filter { $0.value > cutoff }
        doneEvents[key] = event.end
        saveDoneEvents?(doneEvents)
        lastDoneEvent = key
        lastUndoable = .event
        status = "Done. Off the Brief; still in your calendar · Z to undo"
        apply(inputs)
    }

    /// E on a reminder on the Brief: hides it from the Brief for today while keeping it in Reminders/Agenda. Z undoes.
    public func hideReminder(_ target: ReminderItem? = nil) {
        guard let item = target ?? selected?.reminder else { return }
        let key = "r:" + item.id
        let start = calendar.startOfDay(for: now())
        let until = Timestamp((calendar.date(byAdding: .day, value: 1, to: start) ?? start.addingTimeInterval(86_400)).timeIntervalSince1970)
        hiddenHere = hiddenHere.filter { $0.value > nowStamp }
        hiddenHere[key] = until
        saveHiddenHere?(hiddenHere)
        lastHiddenReminder = key
        lastUndoable = .hiddenReminder
        status = "Hidden from the Brief; still in Reminders · Z to undo"
        apply(inputs)
    }

    public func complete(_ target: ReminderItem? = nil) {
        if target == nil, let event = selected?.event { markDone(event); return }
        guard let item = target ?? selected?.reminder else { return }
        guard completed[item.id] == nil else { return }
        if let card = cards.first(where: { $0.reminder?.id == item.id }) { selectedID = card.id }
        // The tile leaves at once; Reminders confirms it, or it comes back.
        completed[item.id] = item
        apply(inputs)
        let actions = reminderActions
        pending = Task { [weak self] in
            do {
                let outcome = try await actions.complete(item)
                self?.finished(outcome, .reminder)
            } catch {
                guard let self else { return }
                completed[item.id] = nil
                apply(inputs)
                status = "That did not work; Reminders was not changed."
            }
        }
    }

    private func finished(_ outcome: MailActionOutcome, _ target: UndoTarget) {
        status = outcome.message + (outcome.undoable ? " · Z to undo" : "")
        lastUndoable = outcome.undoable ? target : lastUndoable
        refresh()
    }

    /// Z: reverses the last undoable change made from the Brief.
    public func undo() {
        status = "Undoing…"
        let target = lastUndoable ?? .mail
        lastUndoable = nil
        if target == .clear { undoClear(); return }
        if target == .dragSort { undoBriefDragSort(); return }
        if target == .favourite { status = ""; undoFavourite?(); return }
        if target == .agentDismiss {
            status = agents?.undoDismiss() == true ? "Back on the Brief" : "Nothing to undo"
            return
        }
        if target == .personalDismiss {
            status = personal?.undoDismiss() == true ? "Back on the Brief" : "Nothing to undo"
            return
        }
        if target == .event {
            if let key = lastDoneEvent { doneEvents[key] = nil; saveDoneEvents?(doneEvents) }
            lastDoneEvent = nil
            apply(inputs)
            status = "Back on the Brief"
            return
        }
        if target == .hiddenReminder {
            if let key = lastHiddenReminder { hiddenHere[key] = nil; saveHiddenHere?(hiddenHere) }
            lastHiddenReminder = nil
            apply(inputs)
            status = "Back on the Brief"
            return
        }
        if target == .eventLater, let later = eventLater {
            later.undo()        // the row moves back at once; the line comes from the event model
            pending = later.pending
            return
        }
        if target == .reminderLater, let reminders = reminderLater {
            movedHere = [:]
            reminders.undo()
            let wait = reminders.pending
            pending = Task { [weak self, weak reminders] in
                await wait?.value
                guard let self else { return }
                status = reminders?.status == "Undone" ? "Back on its old date" : reminders?.status ?? ""
                apply(inputs)
            }
            return
        }
        if target == .feed {
            feeds?.undoArchive()
            repickFeeds()
            status = "Back in Feeds"
            return
        }
        if target == .reminder { completed = [:] }          // reopened: the tile may come back
        let mail = mailActions, reminders = reminderActions
        pending = Task { [weak self] in
            do {
                let outcome = target == .reminder ? try await reminders.undo() : try await mail.undo()
                self?.status = outcome.message
                self?.refresh()
            } catch {
                self?.status = (error as? MailActionError)?.message ?? "Could not undo that."
            }
        }
    }

    /// L or the Later pill: shows the chooser (four times to click) and waits for 1–4.
    public func beginLater(for item: MailItem? = nil) {
        if let item, let card = cards.first(where: { $0.mail?.id == item.id }) { selectedID = card.id }
        guard let target = item ?? selected?.mail else { return }
        laterTarget = target
        choosingLater = true
        pickingLater = false
        status = LaterChoice.keysHint
    }

    /// The mail Later acts on, fixed when it was asked.
    public private(set) var laterTarget: MailItem?

    /// L, the clock or Later… on a reminder row: the shared chooser. The choice moves its due date in Reminders; the row
    /// leaves Today at once (`reminderMoved`), and Z puts the old date back.
    public func beginReminderLater(_ item: ReminderItem? = nil) {
        if let item, let card = cards.first(where: { $0.reminder?.id == item.id }) { selectedID = card.id }
        guard let r = item ?? selected?.reminder, let reminders = reminderLater else { return }
        eventLater?.dismissNotice()
        reminders.beginLater(for: r, fromBrief: true)
        status = LaterChoice.reminderKeysHint
    }

    /// L, the clock or Later… on an event row: the shared chooser. The choice moves the event in Calendar; the row moves
    /// at once (`eventLaterChanged`), and Z puts the old time back.
    public func beginEventLater(_ event: BriefEvent? = nil) {
        if let event, let card = cards.first(where: { $0.event?.id == event.id }) { selectedID = card.id }
        guard let e = event ?? selected?.event, let later = eventLater else { return }
        reminderLater?.dismissLaterNotice()
        later.begin(e)
    }

    /// Whether an event row offers Later: Calendar said it is the owner's to move.
    public func offersLater(_ e: BriefEvent) -> Bool { eventLater?.offers(e) ?? false }

    /// The shared event model: move a row now, read Calendar once it has the move, or put a row back.
    public func eventLaterChanged(_ change: EventLaterChange) {
        switch change {
        case .moving(let m): shiftEvent(m)
        case .failed(let m): shiftEvent(m.reversed)
        case .moved:
            lastUndoable = .eventLater
            refresh()
        }
    }

    /// Shows the event at its new time (or puts it back when the move returns it to where Calendar last had it).
    private func shiftEvent(_ m: EventMove) {
        guard case .events(let read) = inputs.calendar else { return }
        // Calendar's events here are "<EventKit id>:<start>", as the move names them.
        if let key = movedEvents.first(where: { $0.value.id == m.fromID })?.key {
            if key == m.movedID { movedEvents[key] = nil }
            else if let original = read.first(where: { $0.id == key }) { movedEvents[key] = Self.shifted(original, m) }
        } else if let original = read.first(where: { $0.id == m.fromID }) {
            movedEvents[m.fromID] = Self.shifted(original, m)
        }
        apply(inputs)
    }

    static func shifted(_ e: BriefEvent, _ m: EventMove) -> BriefEvent {
        var moved = e
        moved.id = m.movedID
        moved.start = Timestamp(m.to.start.timeIntervalSince1970)
        moved.end = Timestamp(m.to.end.timeIntervalSince1970)
        return moved
    }

    /// The relay from the reminders model: the reminder as moved, before Reminders confirms it.
    public func reminderMoved(_ moved: ReminderItem) {
        guard let was = inputs.reminders.first(where: { $0.id == moved.id }) else { return }
        movedHere[moved.id] = was
        apply(inputs)
    }

    /// The relay's outcome line; a refusal brings the row back.
    public func reminderLaterFinished(_ line: String, moved: Bool) {
        status = line
        if moved { lastUndoable = .reminderLater } else if !movedHere.isEmpty { movedHere = [:]; apply(inputs) }
    }

    public var laterChoices: [LaterChoice] { mailClock.laterChoices }

    public func chooseLater(_ n: Int) {
        guard choosingLater, (1...4).contains(n) else { return }
        hideLater(until: mailClock.later(n))
    }

    /// Pick… (5 or a click): the day-and-time picker, as in Mail.
    public func beginPickLater() {
        guard choosingLater else { return }
        pickingLater = true
    }

    /// Where Pick…'s picker starts: tomorrow at 08:00.
    public var laterPickFrom: Date { mailClock.pickFrom }

    /// Pick…'s day and time; a time already gone is refused with a plain line and the picker stays open.
    public func pickLater(_ date: Date) {
        guard choosingLater else { return }
        let until = Timestamp(date.timeIntervalSince1970)
        guard until > Timestamp(mailClock.now.timeIntervalSince1970) else { status = LaterChoice.pastLine; return }
        hideLater(until: until)
    }

    private func hideLater(until: Timestamp) {
        let target = laterTarget
        choosingLater = false
        pickingLater = false
        laterTarget = nil
        status = ""
        perform(.later(until: until), on: target)
    }

    public func cancelLater() {
        choosingLater = false
        pickingLater = false
        laterTarget = nil
        status = ""
    }

    // MARK: Tune

    /// F: a one-line field under the card. Text is stored as a `refine` feedback event.
    public func tune(_ id: String? = nil) {
        if let id { select(id) }
        guard let card = selected else { return }
        if let taught {
            taught.compose(on: subject(for: card), anchor: "brief:" + card.id)
            return
        }
        if tuningID == card.id { closeTune(); return }
        tuneText = ""
        tuningID = card.id
    }

    public func closeTune() {
        tuningID = nil
        tuneText = ""
        if let d = deferred { deferred = nil; apply(d) }
    }

    public func submitTune() {
        let text = tuneText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let card = cards.first(where: { $0.id == tuningID }) else { closeTune(); return }
        closeTune()
        guard !text.isEmpty else { return }
        let scope = card.tuneScope
        let note = RefineNote(text: String(text.prefix(600)), scope: scope.key)
        let msgID = card.mail?.id
        let feedback = feedback
        pending = Task { [weak self] in
            do {
                try await feedback.refine(note, msgID: msgID)
                self?.status = "Noted for " + scope.label
            } catch {
                self?.status = "Could not save that."
            }
        }
    }

    /// The Tune field's buttons on a mail card: teach now, through the mail actions.
    /// More, Less or Never on a card: a Brief rule, at once (the bar offers its sender, list or calendar next).
    public func give(_ effect: RuleEffect, on card: BriefCard) {
        taught?.give(effect, on: subject(for: card), anchor: "brief:" + card.id)
    }

    /// More, Less or Never on a feed pick: a Brief rule (Feeds is untouched).
    public func give(_ effect: RuleEffect, onFeed item: SocialItem) {
        taught?.give(effect, on: item.ruleSubject(.brief), anchor: "brief:f:\(item.id)")
    }

    public func teachFromTune(_ action: MailAction) {
        guard let item = cards.first(where: { $0.id == tuningID })?.mail else { return }
        closeTune()
        perform(action, on: item)
    }

    // MARK: Keyboard

    /// Handles a key for the Brief. Returns false when the key is not the Brief's, so the shell can use it.
    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if choosingLater {
            if pickingLater {
                if key == .escape { pickingLater = false; return true }
                return false        // the picker has the keyboard
            }
            if case .char(let c) = key, let n = Int(String(c)), (1...4).contains(n) { chooseLater(n) }
            else if case .char("5") = key { beginPickLater() }
            else { cancelLater() }
            return true
        }
        if tuningID != nil {
            if key == .escape { closeTune(); return true }
            return false
        }
        let card = selected
        let favGroup = selectedFavouriteGroup
        let favItem = selectedFavouriteItem
        let feedPick = selectedFeedPick
        switch key {
        case .down, .char("j"): move(1)
        case .up, .char("k"): move(-1)
        case .enter where card?.reminder != nil: complete()
        case .enter, .char("o"): open()
        case .char(" ") where card != nil && card?.mail == nil: toggleDetail()
        case .escape where ask.hasResult: ask.clear()
        case .escape where detailID != nil: closeDetail()
        case .char("r") where card?.mail != nil: perform(.reply)
        case .char("e") where card?.mail != nil: perform(.archive)
        case .char("e") where card?.reminder != nil: hideReminder()
        case .char("e") where card?.event != nil:
            if let event = card?.event { markDone(event) }
        case .char("e") where selectedAgentNeed != nil:
            dismissSelectedAgentNeed()
        case .char("e") where selectedPersonalAgentID != nil:
            dismissSelectedPersonalAgent()
        case .char("e") where favGroup != nil:
            if let group = favGroup {
                if group.opensDirectly, let only = group.items.first { archiveFavourite(only) }
                else { archiveFavouriteGroup(group) }
            }
        case .char("e") where favItem != nil:
            if let item = favItem { archiveFavourite(item) }
        case .char("e") where feedPick != nil:
            if let pick = feedPick { archiveFeed(pick) }
        case .char("a") where favGroup?.opensDirectly == true && favGroup?.items.first?.modelAllowed == true:
            if let only = favGroup?.items.first { askFavourite(only) }
        case .char("a") where favItem?.modelAllowed == true:
            if let item = favItem { askFavourite(item) }
        case .char("q") where feedPick != nil:
            if let pick = feedPick { saveFeed(pick) }
        case .char("p") where card?.mail != nil: perform(.pin)
        case .char("p") where feedPick.flatMap({ PodcastEpisodeRef.feed($0.item) }) != nil && podcast != nil:
            if let pick = feedPick { togglePodcast(pick) }
        case .char("l") where card?.mail != nil: beginLater()
        case .char("w") where card?.mail != nil && followUps != nil: followUps?.begin(for: card!.mail!)
        case .char("x") where card?.reminder != nil: complete()
        case .char("l") where card?.reminder != nil && reminderLater != nil: beginReminderLater()
        case .char("l") where card?.event != nil && eventLater?.editor != nil: beginEventLater()
        // T: Tell Counterphase… (it was Tune on F until 7 December 2026). With teaching on, the shell's T opens the
        // shared composer for a mail card first (Knowledge/TeachShell.swift).
        case .char("t") where card != nil: tune()
        case .char("*") where card?.mail != nil && toggleFavourite != nil: toggleFavourite?(card!.mail!)
        case .char("z"): undo()
        default: return false
        }
        return true
    }

    public static let keyHints: [(String, String)] = FooterHints.brief(card: nil)
}
