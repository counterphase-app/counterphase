// One command list per item kind (command placement, Marc, 7 December 2026). Mail, a feed item, a saved item, a Brief
// mail card and an agent answer each have one ordered list of what can be done with them. The reader's bar, a row's
// hover set, the complete right-click menu and the menu bar's Item menu are all cut from it, in the same order, so a
// command is never in one and missing from the complete ones. Proposals: docs/proposals/2026-12-07-command-placement-*.
//
// Slots, the same in every reader (Fable §3.2):
//   lead · finish · defer · keep  …  │ 〰 at most three named Counterphase verbs 〰…  ···  feedback
// `…` holds this item's rarer verbs, then the sender or source, then lasting or destructive choices, with dividers. The
// wave "more" menu holds Share…, Add task, Tell Counterphase… and Highlights. Ask about this item lives on the summary
// callout (Ask/ItemAskLine.swift), so in the list it is a menu entry only (right-click and the Item menu).

import SwiftUI
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

/// The item kinds with a command list each.
public enum ItemCommandKind: String, Sendable, Hashable, CaseIterable {
    case mail, feedItem, savedItem, briefCard, agentAnswer, reminder, event
}

/// Where a command sits, in the bar's slot order.
public enum CommandSlot: Int, Sendable, Hashable, Comparable, CaseIterable {
    /// The coloured first verb: Reply, Full article or Play, Open. Never folds.
    case lead
    /// Archive, Done.
    case finish
    /// Later.
    case `defer`
    /// Pin, Read later, Remove.
    case keep
    /// The item `…`: this item's rarer verbs (Mark unread, Open in browser, Save as Markdown…).
    case more
    /// The item `…`: the sender or source (favourites, Unsubscribe, Always full article, Open in Mail).
    case source
    /// The item `…`: lasting or destructive choices (Block, Never, Delete).
    case lasting
    /// The named Counterphase verbs: Summarise, Focus, Hand to agent. At most three show on the bar.
    case counterphase
    /// The wave "more" menu: Share…, Add task, Tell Counterphase…, Highlights.
    case counterphaseMore

    public static func < (a: CommandSlot, b: CommandSlot) -> Bool { a.rawValue < b.rawValue }

    /// The slots of the item zone, shown on the bar.
    var isItemZone: Bool { self <= .keep }
    var isOverflow: Bool { self == .more || self == .source || self == .lasting }
}

/// Where a command shows.
public struct CommandPlaces: OptionSet, Sendable, Hashable {
    public let rawValue: Int
    public init(rawValue: Int) { self.rawValue = rawValue }
    /// The reader's action bar.
    public static let bar = CommandPlaces(rawValue: 1)
    /// A row's hover set.
    public static let hover = CommandPlaces(rawValue: 2)
    /// The right-click menu and the menu bar's Item menu (both complete).
    public static let menu = CommandPlaces(rawValue: 4)
    public static let all: CommandPlaces = [.bar, .menu]
}

/// One command of an item: its pill, its slot and where it shows.
public struct ItemCommand: Identifiable {
    /// Stable across states ("pin" for Pin and Unpin), so tests and menus can find it.
    public var id: String
    public var spec: PillSpec
    public var slot: CommandSlot
    public var places: CommandPlaces
    /// Shown on the row while it is on, without hovering: Pinned, In Reading list.
    public var marker: Bool

    public init(_ id: String, _ spec: PillSpec, slot: CommandSlot, places: CommandPlaces = .all, marker: Bool = false) {
        self.id = id; self.spec = spec; self.slot = slot; self.places = places; self.marker = marker
    }
}

/// An item's ordered commands, and the bar, hover set and menus cut from them.
public struct ItemCommandList {
    public var kind: ItemCommandKind
    public var commands: [ItemCommand]
    /// The item's name for the menu bar's Item menu ("Winter timetable and gala dates").
    public var title: String

    /// The named Counterphase verbs the bar shows at most; the rest wait in the wave "more" menu.
    public static let namedCounterphase = 3

    public init(kind: ItemCommandKind, title: String = "", commands: [ItemCommand] = []) {
        self.kind = kind; self.title = title; self.commands = commands
    }

    public mutating func add(_ id: String, _ spec: PillSpec, _ slot: CommandSlot, places: CommandPlaces = .all, marker: Bool = false) {
        commands.append(ItemCommand(id, spec, slot: slot, places: places, marker: marker))
    }

    public func command(_ id: String) -> ItemCommand? { commands.first { $0.id == id } }
    public var ids: [String] { commands.map(\.id) }

    // MARK: The bar

    public struct Bar {
        /// The item zone in slot order (lead, finish, defer, keep).
        public var items: [PillSpec]
        /// Which item verbs stay longest, as indices into `items`: the lead, finish, defer and keep slots, then the
        /// rest of the lead slot (suggested answers, Reply all).
        public var itemPriority: [Int]
        /// At most three named Counterphase verbs.
        public var counterphase: [PillSpec]
        /// The wave "more" menu: named verbs past three, then the ones that live there.
        public var counterphaseMore: [PillSpec]
        /// `…`: this item, the sender or source, lasting choices.
        public var extraSections: [[PillSpec]]
    }

    public var bar: Bar {
        let onBar = commands.filter { $0.places.contains(.bar) }
        let zone = onBar.filter { $0.slot.isItemZone }.enumerated().sorted { a, b in
            a.element.slot == b.element.slot ? a.offset < b.offset : a.element.slot < b.element.slot
        }.map(\.element)
        var priority: [Int] = []
        if !zone.isEmpty { priority.append(0) }
        for slot in [CommandSlot.finish, .defer, .keep] {
            priority += zone.indices.filter { zone[$0].slot == slot }
        }
        priority += zone.indices.filter { !priority.contains($0) }
        let named = onBar.filter { $0.slot == .counterphase }.map(\.spec)
        let more = onBar.filter { $0.slot == .counterphaseMore }.map(\.spec)
        let sections = [CommandSlot.more, .source, .lasting].map { slot in onBar.filter { $0.slot == slot }.map(\.spec) }
        return Bar(items: zone.map(\.spec), itemPriority: priority,
                   counterphase: Array(named.prefix(Self.namedCounterphase)),
                   counterphaseMore: Array(named.dropFirst(Self.namedCounterphase)) + more,
                   extraSections: sections.filter { !$0.isEmpty })
    }

    // MARK: Hover and markers

    /// A row's hover set, in list order: only what you would do without opening the item.
    public var hover: [PillSpec] { commands.filter { $0.places.contains(.hover) }.map(\.spec) }
    public var hoverIDs: [String] { commands.filter { $0.places.contains(.hover) }.map(\.id) }

    /// The markers a row keeps showing while they are on (Pinned, In Reading list), when not already in the hover set.
    public var markers: [PillSpec] {
        commands.filter { $0.marker && !$0.places.contains(.hover) }.map(\.spec)
    }

    // MARK: Menus

    /// The complete menu: item verbs · Counterphase verbs (Ask among them) · sender or source · lasting choices.
    public var menuSections: [[ItemCommand]] {
        let menu = commands.filter { $0.places.contains(.menu) }
        let item = menu.filter { $0.slot.isItemZone || $0.slot == .more }.enumerated().sorted { a, b in
            a.element.slot == b.element.slot ? a.offset < b.offset : a.element.slot < b.element.slot
        }.map(\.element)
        let cp = menu.filter { $0.slot == .counterphase } + menu.filter { $0.slot == .counterphaseMore }
        return [item, cp, menu.filter { $0.slot == .source }, menu.filter { $0.slot == .lasting }].filter { !$0.isEmpty }
    }

    public var menuIDs: [String] { menuSections.flatMap { $0.map(\.id) } }

    /// The menu entry's title: the command's, and in the menu bar its plain key, which only works in the window.
    static func menuTitle(_ s: PillSpec, key: Bool) -> String {
        guard key, let k = s.key else { return s.title }
        return "\(s.title) (\(k))"
    }
}

// MARK: - Services

/// What the lists need beside the item: the shell's services. Views read them from the environment
/// (`ItemCommandEnvironment`); the menu bar's Item menu takes them from the shell (`ShellModel.commandServices`).
@MainActor public struct ItemCommandServices {
    public var palette: APPalette = .light
    public var knowledge: KnowledgeActions?
    public var taskApps: TaskAppsModel?
    public var teach: TeachModel?
    public var readLater: ReadLaterAction?
    public var favourite: FavouriteSenderAction?
    /// Focus reading for a mail, by id.
    public var focus: (@MainActor (Int64) -> Void)?
    /// Ask about this item: the shared conversations. Nil hides the command (previews), as does AI off.
    public var ask: ItemAskCenter?
    /// Ask from a row or a menu: opens the item's reader with the Ask field focused. Nil: the reader is open already
    /// and Ask opens in place.
    public var askFromRow: (@MainActor (KnowledgeSubject) -> Void)?
    /// The podcast player: Play leads a podcast episode's commands (P). Nil in previews.
    public var podcast: PodcastPlayer?

    public init() {}

    /// The Ask command for `subject`: in the menus only (the reader's line is on the summary). Hidden with AI off;
    /// disabled, with the reason, for a source that restricts AI.
    func askCommand(_ subject: KnowledgeSubject) -> ItemCommand? {
        guard let ask, !ask.aiOff else { return nil }
        let kind = ItemAskCenter.kind(subject)
        let open = askFromRow
        let spec = ActionCommand.ask.spec(ItemAskCopy.menuTitle(kind), help: ItemAskCopy.pillHelp(kind), disabled: subject.aiBlocked) {
            if let open { open(subject) } else { ask.open(subject) }
        }
        return ItemCommand("ask", spec, slot: .counterphase, places: .menu)
    }
}

/// The services, read from a view's environment.
@MainActor struct ItemCommandEnvironment: DynamicProperty {
    @Environment(\.apPalette) private var palette
    @Environment(\.knowledgeActions) private var knowledge
    @Environment(\.taskApps) private var taskApps
    @Environment(\.teach) private var teach
    @Environment(\.readLater) private var readLater
    @Environment(\.favouriteSender) private var favourite
    @Environment(\.openFocusReader) private var focus
    @Environment(\.itemAsk) private var ask
    @Environment(\.askFromRow) private var askFromRow
    @Environment(\.podcastPlayer) private var podcast

    var services: ItemCommandServices {
        var s = ItemCommandServices()
        s.palette = palette; s.knowledge = knowledge; s.taskApps = taskApps; s.teach = teach; s.readLater = readLater
        s.favourite = favourite; s.ask = ask; s.askFromRow = askFromRow; s.podcast = podcast
        if let focus { s.focus = { id in focus(id) } }
        return s
    }
}

private struct AskFromRowKey: EnvironmentKey { static let defaultValue: (@MainActor (KnowledgeSubject) -> Void)? = nil }

extension EnvironmentValues {
    /// Ask about an item from its row or a menu: the shell opens its reader with the Ask field focused.
    public var askFromRow: (@MainActor (KnowledgeSubject) -> Void)? {
        get { self[AskFromRowKey.self] }
        set { self[AskFromRowKey.self] = newValue }
    }
}

// MARK: - The shared Counterphase verbs

extension ItemCommandList {
    /// Summarise, Focus (when offered), Hand to agent, then Ask (menus only), then Share…, Add task and Tell
    /// Counterphase… in the wave "more" menu. `focus` nil: no Focus here; `focusNamed` false: it waits in the menu.
    @MainActor mutating func addCounterphase(_ subject: KnowledgeSubject, _ s: ItemCommandServices, focus: PillSpec? = nil,
                                  focusNamed: Bool = true, summarise: Bool = true, tell: PillSpec? = nil) {
        if let k = s.knowledge, summarise, subject.canSummarise {
            add("summarise", ActionCommand.summarise.spec(disabled: subject.aiBlocked) { k.summarise(subject) }, .counterphase)
        }
        if let focus { add("focus", focus, focusNamed ? .counterphase : .counterphaseMore) }
        if let k = s.knowledge, k.canHandOver {
            add("handOver", ActionCommand.handOver.spec(help: k.handOverHelp(subject), disabled: subject.aiBlocked) { k.handOver(subject) },
                .counterphase)
        }
        if let ask = s.askCommand(subject) { commands.append(ask) }
        if let k = s.knowledge, let share = k.shareRun, subject.canShare {
            add("share", ActionCommand.share.spec { share(subject) }, .counterphaseMore)
        }
        if let pill = s.taskApps?.addPill(subject) { add("addTask", pill, .counterphaseMore) }
        if let tell { add("teach", tell, .counterphaseMore) }
    }
}

// MARK: - Mail

@MainActor public enum MailCommands {
    /// The commands for a mail. `closeOut` is the row checkmark's setting: the hover set's second verb archives or
    /// moves to Trash, with its own symbol (Settings → Mail).
    public static func list(_ item: MailItem, model: MailViewModel, services s: ItemCommandServices,
                            closeOut: MailCheckmark = .archive) -> ItemCommandList {
        var l = ItemCommandList(kind: .mail, title: item.subject)
        let p = s.palette
        if item.inbox {
            l.add("reply", ActionCommand.reply.spec(primary: p.mail) { model.perform(.reply, on: item) }, .lead, places: [.bar, .menu, .hover])
            // The answers, where reading ends: each opens the reply with that answer in grey, to use or type over.
            for (i, answer) in (model.insights[item.id]?.replies ?? []).prefix(2).enumerated() {
                l.add("answer\(i + 1)", PillSpec(answer.label, primary: p.voice, help: "Opens a reply saying this, in grey until you use it") {
                    model.startReply(item, choice: i + 1)
                }, .lead, places: .bar)
            }
            if let ctx = model.replyContext(item), ctx.canReplyAll {
                l.add("replyAll", ActionCommand.replyAll.spec { model.startReply(item, all: true) }, .lead)
            }
            let archive = ActionCommand.archive.spec(disabled: MailPresentation.archiveRefusal(item)) { model.perform(.archive, on: item) }
            l.add("archive", archive, .finish, places: closeOut == .archive ? [.bar, .menu, .hover] : .all)
            if closeOut == .delete {
                // The configured close-out on hover: Trash, with its own symbol so it never looks like Archive.
                l.add("trash", ActionCommand.trash.spec { model.perform(.delete, on: item) }, .lasting, places: [.menu, .hover])
            }
            l.add("later", ActionCommand.later.spec { model.beginLater(for: item) }, .defer)
            addTrack(&l, item, model: model, palette: p)
            l.add("pin", (item.pinned ? ActionCommand.unpin : .pin).spec(primary: item.pinned ? p.mail : nil) { model.perform(.pin, on: item) },
                  .keep, marker: item.pinned)
        } else if model.canReply(item) {
            // Archived or sent mail found by search: Reply (and Reply all) as R and ⇧R do; no Archive, Pin or Later.
            l.add("reply", ActionCommand.reply.spec(primary: p.mail) { model.startReply(item) }, .lead, places: [.bar, .menu, .hover])
            if let ctx = model.replyContext(item), ctx.canReplyAll {
                l.add("replyAll", ActionCommand.replyAll.spec { model.startReply(item, all: true) }, .lead)
            }
            addTrack(&l, item, model: model, palette: p)       // a sent mail found by search: Waiting on a reply
        }
        // Reading list (Q): saved to read later. Not Later (L), which snoozes. Once on the list: "In Reading list".
        if let readLater = s.readLater {
            l.add("readLater", readLater.pill(item, tint: ReadingListTab.tint(p)), .keep, marker: readLater.isSaved(item))
        } else if let save = model.saveForLater {
            l.add("readLater", ActionCommand.saveForLater(.mail).spec { save(item) }, .keep)
        }
        // Forward (⇧F) in `…` and right-click: opens New message with the mail forwarded; nothing is sent from here.
        if item.inbox || model.canReply(item) {
            l.add("forward", ActionCommand.forward.spec { model.startForward(item) }, .more)
        }
        if item.inbox {
            l.add("markRead", (item.unread ? ActionCommand.markRead : .markUnread).spec { model.perform(.markRead, on: item) }, .more)
        }
        // Focus only where it helps (newsletters, articles, long reads); otherwise it waits in the wave menu (and F).
        let focus = s.focus.map { f in ActionCommand.focus.spec { f(item.id) } }
        let tell = s.teach.flatMap { t in model.taught == nil || !item.inbox ? ActionCommand.teach.spec { t.begin(item) } : nil }
        l.addCounterphase(.mail(item), s, focus: focus, focusNamed: FocusOfferCache.offered(item, html: model.body(item)), tell: tell)
        // `…`: the sender (favourites, Unsubscribe, whose mail it is, Open in Mail), then lasting choices.
        if let fav = s.favourite, fav.canStar(item) {
            var pill = fav.menuPill(item); pill.group = .item
            l.add("favourite", pill, .source)
        }
        if let unsub = model.unsubscribeTarget(for: item) {
            l.add("unsubscribe", PillSpec(unsub.label, symbol: "envelope.badge.minus", help: unsub.help) { model.unsubscribe(on: item) }, .source)
        }
        for (i, pill) in model.attributionMenu(item).enumerated() { l.add("attribution\(i)", pill, .source) }
        if let open = OpenInMail.pill(item) { l.add("openInMail", open, .source) }
        if item.inbox, item.bulk || item.category == .newsletter || item.category == .promotion {
            let label = item.category == .promotion ? "Block promotions (keep orders)" : "Block newsletters (keep orders)"
            l.add("block", PillSpec(label, symbol: "hand.raised.slash",
                                    help: "Hold back newsletters/promotions from \(item.from) and archive this mail, while still letting order confirmations and deliveries through") {
                model.blockNewsletters(on: item)
            }, .lasting)
        }
        if item.inbox, item.why != MattersRules.noteToSelf, !item.from.isEmpty {
            l.add("blockSender", PillSpec("Block \(item.from)", symbol: "nosign",
                                          help: "Always hold back mail from \(item.from) and archive this message") {
                model.blockSender(on: item)
            }, .lasting, places: [.bar, .menu])
        }
        return l
    }
}

// MARK: - Feed item

@MainActor public enum FeedCommands {
    /// The commands for a feed item. `reader`: the reader's own lead (Full article, Play) and its state.
    public static func list(_ item: SocialItem, model: SocialModel, services s: ItemCommandServices, reader: ReaderState? = nil) -> ItemCommandList {
        var l = ItemCommandList(kind: .feedItem, title: item.title)
        let p = s.palette
        var browserLeads = false
        // A podcast episode with its audio address: Play leads, everywhere (podcast player §1). Episodes stored before
        // 0.1.1 have none until the next refresh: Open in browser stays the way to them.
        let playsHere = s.podcast != nil && PodcastEpisodeRef.feed(item) != nil
        if let player = s.podcast, let ep = PodcastEpisodeRef.feed(item) {
            l.add("play", PodcastCommands.play(ep, player: player, tint: p.world), .lead, places: [.bar, .menu, .hover])
        }
        if let reader, !playsHere {
            if FeedVideo.of(item) != nil {
                if model.playingItemID == item.id {
                    l.add("video", PillSpec("Close video", symbol: "xmark", help: "Stop the video and show its picture again") { model.stopVideo() },
                          .lead, places: .bar)
                } else if reader.playsVideosHere {
                    l.add("video", PillSpec(FeedReading.hereLabel(item), symbol: "play.fill", primary: p.world,
                                            help: "Play the video here, in YouTube's privacy-enhanced player") { model.play(item) },
                          .lead, places: .bar)
                } else {
                    browserLeads = true         // the only way to the video: Open on YouTube leads
                }
            } else if FeedReading.webURL(item) != nil {
                if model.webItemID == item.id {
                    l.add("web", PillSpec("Back to summary", symbol: "xmark", key: "⎋", primary: p.world,
                                          help: "Close the web page and go back to Counterphase's view of this item (Esc)") { model.webItemID = nil },
                          .lead, places: .bar)
                } else if FeedReading.offersFullArticle(item) || model.alwaysWeb.contains(item.feedID) {
                    l.add("web", PillSpec("Full article", symbol: "doc.richtext", primary: p.world,
                                          help: "Load the whole article from \(item.link?.host() ?? "the website") and read it here, inside Counterphase") {
                        model.webItemID = item.id
                    }, .lead, places: .bar)
                }
            }
        }
        if item.postLink != nil, FeedVideo.of(item) == nil, item.link != nil {
            // A link-blog post: its own page and the article it links to, the one that leads first (W).
            let lead = FeedReading.browserTarget(item)
            let post = PillSpec(FeedReading.postLabel(item), symbol: "safari", key: lead == .post ? "W" : nil,
                                help: "Open this post on \(item.postLink.flatMap(LinkedArticle.bareHost) ?? "its site") in your browser") {
                model.openInBrowser(item, .post)
            }
            let article = PillSpec(FeedReading.articleLabel(item), symbol: "safari", key: lead == .article ? "W" : nil,
                                   help: "Open the article it links to in your browser") {
                model.openInBrowser(item, .article)
            }
            if lead == .post { l.add("browser", post, .more); l.add("browserArticle", article, .more) }
            else { l.add("browser", article, .more); l.add("browserPost", post, .more) }
        } else if item.link != nil || FeedVideo.of(item) != nil {
            let video = FeedVideo.of(item) != nil
            l.add("browser", PillSpec(video ? FeedReading.browserLabel(item) : "Open in browser", symbol: "safari", key: "W",
                                      primary: browserLeads ? p.world : nil,
                                      help: video ? "Open the video on YouTube in your browser" : "Open the page in your browser") {
                model.openInBrowser(item)
            }, browserLeads ? .lead : .more)
        }
        l.add("archive", ActionCommand.archive.spec(help: "Out of Feeds; Undo brings it back") { model.archive(item) }, .finish,
              places: [.bar, .menu, .hover])
        // Reading list (Q): "Watch later" for a video, "Read later" otherwise; once on the list, "In Reading list".
        if let readLater = s.readLater {
            l.add("readLater", readLater.pill(item, tint: ReadingListTab.tint(p)), .keep, places: [.bar, .menu, .hover],
                  marker: readLater.isSaved(item))
        } else if let later = model.saveForLater {
            l.add("readLater", ActionCommand.saveForLater(SavedDraft.kind(item)).spec { later(item) }, .keep, places: [.bar, .menu, .hover])
        }
        l.add("markdown", ActionCommand.save.spec { model.save(item) }, .more)
        // Counterphase: Summarise, Focus, Hand to agent; Ask in the menus; Share…, Add task, Tell…, Highlights.
        let canFocus = model.focusReader != nil && !item.text.isEmpty
        let focus = canFocus ? ActionCommand.focus.spec(help: "Read it in Focus: calm text, highlights, Save to knowledge") { model.focus(item) } : nil
        let tell = model.teach.map { t in ActionCommand.teach.spec(help: "Tell Counterphase what you like about this, or not") { t(item) } }
        l.addCounterphase(.feed(item), s, focus: focus, tell: tell)
        if canFocus {
            l.add("highlights", ActionCommand.highlights.spec(help: "Highlight in Focus; highlights are kept with the item") { model.focus(item) },
                  .counterphaseMore)
        }
        // `…`: the source (favourites, how it opens), then lasting choices (Never…, or Mute on the legacy route).
        let sourceOn = model.isFavourite(.source, item)
        l.add("favouriteSource", PillSpec(FavouriteCopy.title(on: sourceOn, item.sourceTitle), symbol: sourceOn ? "star.slash" : "star",
                                          help: sourceOn ? "New items from it no longer come first" : "New items from it come first in Feeds (*)") {
            model.toggleFavourite(.source, of: item)
        }, .source, places: .menu)
        if FeedFavourites.fold(item.creator) != FeedFavourites.fold(item.sourceName) {
            let on = model.isFavourite(.author, item)
            l.add("favouriteAuthor", PillSpec(FavouriteCopy.title(on: on, item.creator), symbol: on ? "star.slash" : "star",
                                              help: on ? "New items by them no longer come first" : "New items by them come first in Feeds") {
                model.toggleFavourite(.author, of: item)
            }, .source, places: .menu)
        }
        if reader != nil, FeedReading.webURL(item) != nil {
            let always = model.alwaysWeb.contains(item.feedID)
            l.add("alwaysWeb", PillSpec(always ? "Always full article: on" : "Always full article for \(item.sourceName)",
                                        symbol: always ? "checkmark.circle.fill" : "circle",
                                        help: always ? "This source opens on the article's own page. Click to stop that"
                                                     : "Open every article from \(item.sourceName) on its own page, here in Counterphase") {
                model.toggleAlwaysWeb(item)
            }, .source, places: .bar)
        }
        // Automatic summaries off or on for its kind, source or account (Ask about this item always stays).
        for t in model.summaryToggles(item) {
            l.add("summaries." + t.id, PillSpec(t.title, symbol: t.off ? "text.badge.checkmark" : "text.badge.xmark",
                                               help: t.off ? "Counterphase summarises \(t.label) again"
                                                           : "No automatic summaries for \(t.label). Ask about this item still works") {
                model.toggleSummaries(t)
            }, .source)
        }
        if let center = model.taught {
            for (i, pill) in FeedbackMenu.never(item.ruleSubject(), anchor: model.barAnchor(item), center: center).enumerated() {
                l.add("never\(i)", pill, .lasting, places: .bar)
            }
        } else {
            l.add("mute", ActionCommand.mute.spec(help: "Stop showing this feed") { model.muteFeed(of: item) }, .lasting)
            for (i, pill) in SocialActions.muteMore(item, muteBy: { model.mute($0, of: item) }).enumerated() { l.add("mute\(i)", pill, .lasting) }
        }
        // Block a specific author/creator across every feed (even when subscribed to a multi-author site or social feed).
        if !item.creator.isEmpty, FeedFavourites.fold(item.creator) != FeedFavourites.fold(item.sourceName) {
            l.add("blockAuthor", PillSpec("Block \(item.creator)", symbol: "nosign",
                                          help: "Hide posts by \(item.creator) across every feed") {
                model.mute(.creator, of: item)
            }, .lasting, places: [.bar, .menu])
        }
        // Direct unsubscribe / remove feed (RSS, YouTube channel, podcast, etc.) right from the item menu.
        if model.unsubscribeFeed != nil, item.feedID > 0, item.source != .grokResearch {
            l.add("unsubscribeFeed", PillSpec("Unsubscribe from \(item.sourceTitle)", symbol: "minus.circle",
                                              help: "Remove \(item.sourceTitle) and its items from Feeds") {
                model.unsubscribe(from: item)
            }, .lasting, places: [.bar, .menu])
        }
        return l
    }

    /// What the reader shows that the list cannot know.
    public struct ReaderState {
        public var playsVideosHere: Bool
        public init(playsVideosHere: Bool) { self.playsVideosHere = playsVideosHere }
    }
}

/// "Add … to favourites" / "Remove … from favourites": one word for one thing (7 December 2026).
enum FavouriteCopy {
    static func title(on: Bool, _ name: String) -> String {
        on ? "Remove \(name) from favourites" : "Add \(name) to favourites"
    }
}

// MARK: - Saved item

@MainActor public enum SavedCommands {
    public static func list(_ item: SavedItem, model: ReadingListModel, services s: ItemCommandServices) -> ItemCommandList {
        var l = ItemCommandList(kind: .savedItem, title: item.title)
        let tint = ReadingListTab.tint(s.palette)
        let videos = model.videoOpening()
        let route = ReadingOpenRoute.route(item, videos: videos)
        // ↩ plays a video or opens a link-only item; text is already open on the right, so it needs no pill there.
        let openTitle = ReadingDetailPane.openTitle(item, videos: videos)
        // A saved episode with audio: Play leads and Play next is in the menus (podcast player §1, §4).
        let episode = s.podcast.flatMap { player in PodcastEpisodeRef.saved(item).map { (player, $0) } }
        if let (player, ep) = episode, item.status == .saved || player.isLoaded(ep.ref) {
            l.add("play", PodcastCommands.play(ep, player: player, tint: s.palette.world), .lead, places: [.bar, .menu, .hover])
            l.add("playNext", PodcastCommands.playNext(item, model: model), .more, places: .menu)
        }
        switch route {
        case .player, .browser:
            // With Play leading, the browser waits in `…`.
            let lead = episode == nil
            l.add("open", PillSpec(openTitle, symbol: item.kind.isReading || !lead ? "safari" : "play.fill", key: lead ? "↩" : nil,
                                   primary: lead ? tint : nil, help: ReadingDetailActions.openHelp(route)) { model.open(item.id) },
                  lead ? .lead : .more)
        case .mail, .text, .none:
            l.add("open", PillSpec(openTitle, symbol: "doc.text", key: "↩", help: "Open it to read") { model.open(item.id) }, .lead, places: .menu)
        }
        l.add("done", PillSpec(item.status == .done ? "Not done" : "Done", symbol: item.status == .done ? "arrow.uturn.backward.circle" : "checkmark.circle",
                               key: "X", help: item.status == .done ? "Back on your list" : "Finished: it moves to Done. Undo brings it back") {
            model.toggleDone(item.id)
        }, .finish, places: [.bar, .menu, .hover])
        l.add("remove", PillSpec("Remove", symbol: "xmark", key: "⌫", help: "Off your Reading list. Undo brings it back") { model.remove(item.id) }, .keep)
        if let url = item.url, route != .browser(url) {
            l.add("browser", PillSpec("Open in browser", symbol: "safari", key: "W", help: "Open the page in your browser") { model.openURL(url) }, .more)
        }
        let canFocus = model.openFocus != nil && ReadingListModel.canFocus(item)
        let focus = canFocus ? ActionCommand.focus.spec { model.focus(item.id) } : nil
        l.addCounterphase(.saved(item), s, focus: focus)
        if let save = model.saveToKnowledge {
            l.add("knowledge", PillSpec("Save to knowledge", symbol: "books.vertical",
                                        help: "Save the article itself to your Knowledge folder, with your note and highlights. Summarise first if you want a summary saved",
                                        group: .counterphase) { save(item) }, .counterphaseMore)
        }
        if canFocus {
            l.add("highlights", ActionCommand.highlights.spec(help: "Highlight in Focus; highlights are kept with the item") { model.focus(item.id) },
                  .counterphaseMore)
        }
        return l
    }
}

// MARK: - Brief mail card

@MainActor public enum BriefCardCommands {
    public static func list(_ item: MailItem, model: BriefModel, services s: ItemCommandServices) -> ItemCommandList {
        var l = ItemCommandList(kind: .briefCard, title: item.subject)
        let p = s.palette
        let card = BriefCard.mail(item)
        let replyFirst = item.needs == .reply
        // Archive is the suggestion for automated mail (a service, a notification, a newsletter) once there is nothing
        // to reply to or do; never for a person's mail, where filing it is the reader's call.
        let automated = model.insights[item.id]?.chip == "service" || item.kind != .people
        let archiveFirst = !replyFirst && item.needs != .action && automated
        let reply = ActionCommand.reply.spec(primary: replyFirst || !archiveFirst ? p.mail : nil) { model.perform(.reply, on: item) }
        let archive = ActionCommand.archive.spec(primary: archiveFirst ? p.mail : nil, disabled: MailPresentation.archiveRefusal(item)) {
            model.perform(.archive, on: item)
        }
        if archiveFirst {
            l.add("archive", archive, .lead)
            l.add("reply", reply, .finish)
        } else {
            l.add("reply", reply, .lead)
            l.add("archive", archive, .finish)
        }
        l.add("open", PillSpec("Open", symbol: "arrow.up.right.square", key: "↩", help: "Open in Mail (↩)") { model.open(card.id) }, .finish)
        l.add("later", ActionCommand.later.spec { model.beginLater(for: item) }, .defer)
        if let center = model.followUps {
            l.add("track", ActionCommand.track.spec { center.begin(for: item) }, .defer, places: [.menu])
        }
        l.add("pin", (item.pinned ? ActionCommand.unpin : .pin).spec { model.perform(.pin, on: item) }, .keep, marker: item.pinned)
        // The star (*): add the sender to favourites, or remove them (8 December 2026: on the card itself).
        if let f = s.favourite, f.canStar(item) { l.add("favourite", f.pill(item, tint: ChipHue.amber.color(p)), .keep) }
        // Counterphase: Hand to agent right of the divider, as everywhere; Ask opens the reader with the field focused.
        let tell = ActionCommand.teach.spec(help: "Tell Counterphase about mail like this") {
            if let t = s.teach { t.begin(item) } else { model.tune(card.id) }
        }
        l.addCounterphase(.mail(item), s, tell: tell)
        // Without the feedback bar the card shows "Tell Counterphase…" at its right end instead of thumbs.
        if model.taught == nil, let i = l.commands.firstIndex(where: { $0.id == "teach" }) { l.commands[i].places = .menu }
        let anchor = "brief:" + card.id
        for (i, pill) in FeedbackMenu.never(model.subject(for: card), anchor: anchor, center: model.taught).enumerated() {
            l.add("never\(i)", pill, .lasting, places: .bar)
        }
        return l
    }
}

// MARK: - Track

extension MailCommands {
    /// Track (W) beside Later. On the bar only where it helps (the mail is mine, it is an automatic acknowledgement, it
    /// asks for something, or it is already tracked); otherwise in `…`, right-click and W.
    static func addTrack(_ l: inout ItemCommandList, _ item: MailItem, model: MailViewModel, palette p: APPalette) {
        guard let center = model.followUps else { return }
        let root = model.conversations[item.id]
        if let f = center.tracker(for: item, root: root) {
            let day = FollowUpText.day(f.dueAt, calendar: center.calendar)
            l.add("track", ActionCommand.tracking(String(day.split(separator: " ").first ?? "")).spec(primary: p.mail) {
                model.beginTrack(for: item)
            }, .defer, marker: true)
            return
        }
        let facts = ReplyFacts(fromAddr: item.addr, subject: item.subject, snippet: item.snippet, listUnsub: item.bulk)
        let strong = item.mine || item.needs == .action || (!item.mine && item.replied) || AutoReplyDetector.isAutomated(facts)
        l.add("track", ActionCommand.track.spec { model.beginTrack(for: item) }, .defer,
              places: strong ? [.bar, .menu, .hover] : [.menu])
    }
}

// MARK: - Reminder

/// A reminder's commands, the same on every Brief row and in Agenda (8 December 2026). The tick on the row is Done; the
/// hover adds Later (a clock); right-click, "⋯" and the Item menu have everything. Events have their own list below.
@MainActor public enum ReminderCommands {
    /// What the surface does for each verb. `showInAgenda` only on the Brief; `reopen` for a ticked-off one in Agenda.
    public struct Actions {
        public var done: () -> Void
        public var later: () -> Void
        public var open: () -> Void
        public var showInAgenda: (() -> Void)?
        public var reopen: (() -> Void)?
        /// "Delete from Reminders…": opens the details on the delete confirm. Nil without a writer for Reminders.
        public var delete: (() -> Void)?
        public init(done: @escaping () -> Void, later: @escaping () -> Void, open: @escaping () -> Void,
                    showInAgenda: (() -> Void)? = nil, reopen: (() -> Void)? = nil, delete: (() -> Void)? = nil) {
            self.done = done; self.later = later; self.open = open; self.showInAgenda = showInAgenda; self.reopen = reopen
            self.delete = delete
        }
    }

    public static let deleteTitle = "Delete from Reminders…"
    public static let deleteHelp = "Asks first, then removes it from Reminders, repeats included"

    private static func addDelete(_ l: inout ItemCommandList, _ a: Actions) {
        guard let delete = a.delete else { return }
        l.add("delete", PillSpec(deleteTitle, symbol: "trash", help: deleteHelp) { delete() }, .lasting, places: .menu)
    }

    public static let laterHelp = "Move its date in Reminders: this evening, tomorrow, the weekend, next week or a day you pick"

    public static func list(_ r: ReminderItem, done isDone: Bool = false, actions a: Actions, services s: ItemCommandServices) -> ItemCommandList {
        var l = ItemCommandList(kind: .reminder, title: r.title)
        if isDone, let reopen = a.reopen {
            l.add("reopen", PillSpec("Mark not done", symbol: "arrow.uturn.backward.circle", key: "X", help: "Back on your list") { reopen() },
                  .finish, places: .menu)
            l.add("openInReminders", PillSpec("Open in Reminders", symbol: "arrow.up.right.square", key: a.showInAgenda == nil ? "↵" : nil,
                                              help: "Open it in the Reminders app") { a.open() }, .more, places: .menu)
            addDelete(&l, a)
            return l
        }
        l.add("done", PillSpec("Done", symbol: "checkmark.circle", key: "X", help: "Tick it off in Reminders. Z undoes") { a.done() },
              .finish, places: .menu)
        l.add("later", ActionCommand.later.spec(help: laterHelp) { a.later() }, .defer, places: [.menu, .hover])
        if let show = a.showInAgenda {
            l.add("showInAgenda", PillSpec("Show in Agenda", symbol: "calendar", key: "↵", help: "Its day in Agenda") { show() }, .more,
                  places: .menu)
        }
        l.add("openInReminders", PillSpec("Open in Reminders", symbol: "arrow.up.right.square", key: a.showInAgenda == nil ? "↵" : nil,
                                          help: "Open it in the Reminders app") { a.open() }, .more, places: .menu)
        l.addCounterphase(.reminder(r), s, summarise: false)
        addDelete(&l, a)
        return l
    }
}

/// A reminder row's hover set, from its command list: icons beside the row's other quiet buttons (the clock is Later).
struct ReminderHoverIcons: View {
    @Environment(\.apPalette) private var p
    var list: ItemCommandList

    var body: some View {
        ForEach(list.hover) { spec in
            Button(action: spec.action) {
                Image(systemName: spec.symbol ?? "circle")
                    .font(.system(size: 12, weight: .semibold)).foregroundStyle(p.dim)
                    .frame(width: 24, height: 20).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(spec.disabled != nil)
            .apHelp(spec.disabled ?? ItemCommandList.menuTitle(spec, key: true) + (spec.help.map { ": " + $0 } ?? ""))
            .accessibilityLabel(spec.title)
        }
    }
}

// MARK: - Event

/// A calendar event's commands, the same on the Brief's rows (Today, Next up) and in Agenda (7 December 2026). The row
/// shows Join (with a link) and, on hover, Later (a clock, only for an event that is the owner's to move) beside the
/// thumbs and "⋯"; right-click, "⋯" and the Item menu have everything. "Remind me…" (a reminder before the event) lives
/// in the menus, never as a clock, so the clock always means Later.
@MainActor public enum EventCommands {
    /// What the surface does for each verb; nil leaves it out.
    public struct Actions {
        public var join: (() -> Void)?
        /// Later: only when Calendar said the event can move here.
        public var later: (() -> Void)?
        /// The Brief: take it off the Brief (it stays in the calendar).
        public var done: (() -> Void)?
        /// Agenda: hide this event in Counterphase only (Calendar is untouched).
        public var hide: (() -> Void)?
        public var remindMe: (() -> Void)?
        public var runShortcut: (title: String, run: () -> Void)?
        public var changeShortcut: (() -> Void)?
        public var openInCalendar: () -> Void
        /// "No Leave by for this" or "Show Leave by again".
        public var leaveBy: (title: String, help: String, run: () -> Void)?
        /// "Delete from Calendar…" (or "Remove from Calendar…" for an invite): opens the details on the delete confirm.
        /// Nil without a writer, or once the event is known to sit in a calendar that cannot be changed.
        public var delete: (() -> Void)?
        /// The event is an invite: it is removed from your calendar, not deleted.
        public var guest: Bool
        public init(join: (() -> Void)? = nil, later: (() -> Void)? = nil, done: (() -> Void)? = nil, hide: (() -> Void)? = nil,
                    remindMe: (() -> Void)? = nil, runShortcut: (title: String, run: () -> Void)? = nil,
                    changeShortcut: (() -> Void)? = nil, openInCalendar: @escaping () -> Void,
                    leaveBy: (title: String, help: String, run: () -> Void)? = nil,
                    delete: (() -> Void)? = nil, guest: Bool = false) {
            self.join = join; self.later = later; self.done = done; self.hide = hide; self.remindMe = remindMe
            self.runShortcut = runShortcut; self.changeShortcut = changeShortcut; self.openInCalendar = openInCalendar
            self.leaveBy = leaveBy; self.delete = delete; self.guest = guest
        }
    }

    public static func deleteTitle(guest: Bool) -> String { guest ? "Remove from Calendar…" : "Delete from Calendar…" }
    public static func deleteHelp(guest: Bool) -> String {
        guest ? "Asks first, then takes this invite off your calendar"
            : "Asks first. A repeating event lets you remove just this one or all future events"
    }

    public static func list(_ e: BriefEvent, timeZone: TimeZone, actions a: Actions, services s: ItemCommandServices) -> ItemCommandList {
        var l = ItemCommandList(kind: .event, title: e.title)
        if let join = a.join {
            l.add("join", PillSpec("Join", symbol: "video", key: "↵", help: "Open the meeting link") { join() }, .lead, places: .menu)
        }
        if let done = a.done {
            l.add("done", PillSpec("Done", symbol: "checkmark.circle", help: "Take it off the Brief. It stays in your calendar") { done() },
                  .finish, places: .menu)
        }
        if let hide = a.hide {
            l.add("hide", PillSpec("Hide in Counterphase", symbol: "eye.slash", help: "Hides this event in Counterphase only; Calendar is untouched. Z to undo") { hide() },
                  .finish, places: .menu)
        }
        if let later = a.later {
            l.add("later", ActionCommand.later.spec(help: EventLaterModel.help) { later() }, .defer, places: [.menu, .hover])
        }
        if let remind = a.remindMe {
            l.add("remindMe", PillSpec("Remind me… · on your iPhone", symbol: "bell", help: "A reminder before it starts, in Reminders") { remind() },
                  .more, places: .menu)
        }
        if let shortcut = a.runShortcut {
            l.add("runShortcut", PillSpec(shortcut.title, symbol: "square.stack.3d.up", help: "Run a Shortcut with this event") { shortcut.run() },
                  .more, places: .menu)
        }
        if let change = a.changeShortcut {
            l.add("changeShortcut", PillSpec("Change shortcut…", symbol: "square.stack.3d.up", help: "Pick another Shortcut") { change() },
                  .more, places: .menu)
        }
        l.add("openInCalendar", PillSpec("Open in Calendar", symbol: "arrow.up.right.square", key: a.join == nil ? "↵" : nil,
                                         help: "Open the Calendar app") { a.openInCalendar() }, .more, places: .menu)
        l.addCounterphase(.event(e, timeZone: timeZone), s, summarise: false)
        if let leave = a.leaveBy {
            l.add("leaveBy", PillSpec(leave.title, symbol: "car", help: leave.help) { leave.run() }, .source, places: .menu)
        }
        if let delete = a.delete {
            l.add("delete", PillSpec(deleteTitle(guest: a.guest), symbol: "trash", help: deleteHelp(guest: a.guest)) { delete() },
                  .lasting, places: .menu)
        }
        return l
    }
}

// MARK: - Agent answer

@MainActor public enum AgentAnswerCommands {
    public static func list(_ e: AgentExchange, model: AgentsModel) -> ItemCommandList {
        var l = ItemCommandList(kind: .agentAnswer, title: e.prompt)
        guard e.hasAnswer else { return l }
        l.add("followUp", PillSpec("Follow up…", symbol: "arrowshape.turn.up.left", key: "R",
                                   help: "Ask \(e.agentName) again about this, with the same item") { model.followUp(e) }, .lead)
        if model.isArchived(e) {
            l.add("archive", PillSpec("Restore", symbol: "arrow.uturn.backward", help: "Back on \(e.agentName)'s page, in its place, as read") {
                model.restore(requestID: e.id)
            }, .finish)
        } else {
            l.add("archive", PillSpec("Archive", symbol: "archivebox", key: "E", help: "Done reading. The answer stays in \(e.agentName)'s history") {
                model.archive(requestID: e.id)
            }, .finish)
        }
        l.add("copy", PillSpec("Copy", symbol: "doc.on.doc", key: "C", help: "The answer as text") { model.copy(e) }, .keep)
        if e.item?.key != nil {
            l.add("openItem", PillSpec("Open item", symbol: "arrow.up.right.square", key: "O", help: "The item in its own tab") { model.openItem(e) }, .more)
        }
        l.add("readLater", PillSpec("Read later", symbol: ReadingListCopy.symbol, help: "Save the answer to your Reading list") {
            model.saveToReadingList(e)
        }, .more)
        l.add("copyQuestion", PillSpec("Copy with your question", symbol: "doc.on.doc", help: "Your question and the answer, as Markdown") {
            model.copy(e, withQuestion: true)
        }, .more)
        l.add("markUnread", PillSpec("Mark unread", symbol: "envelope.badge", help: "Show it as new again") { model.markNew(requestID: e.id) }, .more)
        l.add("delete", PillSpec("Delete", symbol: "trash", help: "Removes this answer and its History line from this Mac. \(e.agentName) keeps its own copy") {
            model.delete(requestID: e.id)
        }, .lasting)
        return l
    }
}

// MARK: - Menus from the list

/// The complete right-click menu of an item, from its list: item verbs · Counterphase verbs · sender or source ·
/// lasting, with dividers. Surface-specific entries (Move to…, teaching, Rerun) follow in `rest`.
struct ItemCommandMenu<Rest: View>: View {
    var list: ItemCommandList
    /// The menu bar shows the plain keys in the titles; they work in the window, never as menu shortcuts.
    var showsKeys = false
    @ViewBuilder var rest: Rest

    init(_ list: ItemCommandList, showsKeys: Bool = false, @ViewBuilder rest: () -> Rest = { EmptyView() }) {
        self.list = list; self.showsKeys = showsKeys; self.rest = rest()
    }

    var body: some View {
        let sections = list.menuSections
        ForEach(Array(sections.enumerated()), id: \.offset) { n, section in
            if n > 0 { Divider() }
            ForEach(section) { c in
                Button(ItemCommandList.menuTitle(c.spec, key: showsKeys)) { c.spec.action() }
                    .disabled(c.spec.disabled != nil)
                    .help(c.spec.disabled ?? c.spec.help ?? c.spec.title)
            }
        }
        if Rest.self != EmptyView.self {
            Divider()
            rest
        }
    }
}

extension ActionCommand {
    /// Move to Trash: the mail row's close-out when Settings → Mail says Delete. Its own symbol, never Archive's.
    public static let trash = ActionCommand("trash", "Move to Trash", symbol: "trash", key: nil,
                                            help: "Done · Move it to Trash. Z undoes")
}
