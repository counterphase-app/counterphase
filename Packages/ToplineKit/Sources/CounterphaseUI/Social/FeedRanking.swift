// Feeds like Mail (owner, 3 December 2026): the list in tiers, top to bottom.
//   Favourites  new items from a starred source or author;
//   For you     items Counterphase thinks you want: what you know mentions (an interest lift, a favourite person or
//               topic) or an interest from Settings → You, each with its reason ("Mentions Ben Thompson");
//   Earlier     favourites and likely-interesting items that are older or already seen, one rank below;
//   More        earlier picks and everything else, as one collapsed row per group (by source, topic or type).
//   Held back   adverts and what is beyond a feed's weekly budget, folded.
// A calmer list (3 December 2026): the two tiers show at most five items, and a run from one source folds into
// "4 more from …"; below them only group rows, opened in place; Quiet hides Held back and keeps groups closed.
// Model-ranked (3 December 2026): For you is chosen by the assistant model's relevance score (0–3, cached per item,
// written in the background after a fetch; FeedRelevanceStore.swift) plus what Counterphase learnt from how you read
// (FeedLearning: per-source and per-topic weights, 30-day half-life) plus the knowledge lift. Until an item is scored, or
// with no model, today's rules decide (a lift or an interest). Pure and deterministic: the scores and weights are inputs,
// never a model call here. The list, the tests and the parallel AI layer read the same rows.

import Foundation
import CounterphaseCore

// MARK: - Signals

/// What the knowledge index found in an item: "Mentions Ben Thompson", "By Rowan Vale", "About Rust".
public struct FeedLift: Sendable, Hashable {
    public var text: String
    /// The interest or list member's name.
    public var name: String
    /// Strength of the evidence (MentionHit.score); higher ranks first.
    public var score: Int
    /// Strongest field where the mention appeared; `nil` for synthetic lifts without a place.
    public var place: MatchPlace?

    public init(text: String, name: String, score: Int, place: MatchPlace? = nil) {
        self.text = text; self.name = name; self.score = score; self.place = place
    }
}

public enum FeedLifts {
    /// Each item's best mention in the knowledge index (interests, lists, favourite writers, names from Settings → You).
    /// The owner's own posts are never a suggestion, and a topic named only in the text is too weak alone, as in Mail.
    public static func apply(_ items: [SocialItem], index: AliasIndex) -> [SocialItem] {
        guard !index.isEmpty else { return items }
        return items.map { item in
            var i = item
            i.lift = lift(for: item, index: index)
            return i
        }
    }

    public static func lift(for item: SocialItem, index: AliasIndex) -> FeedLift? {
        let fields: [(MatchPlace, String)] = [(.author, item.creator), (.subject, item.title), (.body, FeedStore.matchText(item, limit: 1500, title: false))]
        let hits = index.match(fields).compactMap { h -> MentionHit? in
            guard h.record == KnowledgeRecord.ownerID else { return h }
            var h = h
            h.places = h.places.filter { $0 != .author }
            return h.places.isEmpty ? nil : h
        }
        guard let best = hits.max(by: { $0.score != $1.score ? $0.score < $1.score : $0.name > $1.name }) else { return nil }
        if best.category == .topic && best.places == [.body] && hits.count == 1 { return nil }
        if best.record == KnowledgeRecord.ownerID { return FeedLift(text: "Mentions you", name: "you", score: best.score, place: best.bestPlace) }
        return FeedLift(text: verb(best.bestPlace) + " " + best.name, name: best.name, score: best.score, place: best.bestPlace)
    }

    static func verb(_ place: MatchPlace) -> String {
        switch place {
        case .sender, .author: "By"
        case .subject: "About"
        case .link: "Links to"
        case .body: "Mentions"
        }
    }
}

/// Starred sources and authors, as the shared favourites store keeps them (`Favourites.creators`, matched folded).
public struct FeedFavourites: Sendable, Hashable {
    public var matches: Set<String>

    public init(_ matches: some Sequence<String> = [String]()) {
        self.matches = Set(matches.map(Self.fold).filter { !$0.isEmpty })
    }

    public static func fold(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    public func isSource(_ i: SocialItem) -> Bool {
        let title = Self.fold(i.sourceTitle)
        return !title.isEmpty && matches.contains(title)
    }

    /// The author, when it is not just the source's own name.
    public func isAuthor(_ i: SocialItem) -> Bool {
        let who = Self.fold(i.creator)
        return !who.isEmpty && matches.contains(who)
    }

    public func contains(_ i: SocialItem) -> Bool { isSource(i) || isAuthor(i) }

    public mutating func set(_ match: String, _ on: Bool) {
        let m = Self.fold(match)
        guard !m.isEmpty else { return }
        if on { matches.insert(m) } else { matches.remove(m) }
    }
}

/// A small stable palette for sources and topics: the same name gets the same hue in every session.
public enum FeedTheme {
    /// Grey is left out: it reads as "no colour".
    public static let palette: [ChipHue] = [.coral, .amber, .violet, .blue, .green, .teal, .sand]

    public static func hue(for key: String) -> ChipHue {
        palette[Int(fnv1a(FeedFavourites.fold(key)) % UInt64(palette.count))]
    }

    /// FNV-1a, 64 bit: Swift's `hashValue` changes every launch, this does not.
    static func fnv1a(_ s: String) -> UInt64 {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for b in s.utf8 { h = (h ^ UInt64(b)) &* 0x0000_0100_0000_01B3 }
        return h
    }
}

// MARK: - Rows

public enum FeedSection: String, Sendable, Hashable, CaseIterable {
    case favourites, forYou, earlier, more, held, results

    public var title: String {
        switch self {
        case .favourites: "Favourites"
        case .forYou: "For you"
        case .earlier: "Earlier picks"
        case .more: "More"
        case .held: "Held back"
        case .results: "Results"
        }
    }

    /// Shown on hover over the header (short titles; the explanation on hover).
    public var help: String {
        switch self {
        case .favourites: "New from sources and writers you starred. Star more from a row or the reader."
        case .forYou: "Not starred, but picked for you from what you follow and what you read. The reason is on each row."
        case .earlier: "Favourites and picks you have seen, or from earlier this week."
        case .more: "Everything else, one row per group. Click a group to open it."
        case .held: "Adverts, what is beyond a feed's weekly budget, and what you said never to show."
        case .results: "Matches in titles, sources, authors and summaries."
        }
    }

    public var symbol: String {
        switch self {
        case .favourites: "star.fill"
        case .forYou: "sparkles"
        case .earlier: "clock.arrow.circlepath"
        case .more: "square.stack"
        case .held: "tray"
        case .results: "magnifyingglass"
        }
    }

    /// The header's colour cue; `nil` uses the palette's voice or dim colour in the view.
    public var hue: ChipHue? {
        switch self {
        case .favourites: .amber
        case .forYou: nil          // the voice colour: Counterphase's suggestion
        case .earlier: .sand
        case .more, .held, .results: nil
        }
    }

    /// Folds with its header's chevron. Search results do not: they are the search itself.
    public var foldable: Bool { self != .results }
}

/// A section header's fold (3 December 2026): folded, it still says how many and the newest headline.
public struct FeedSectionFold: Sendable, Hashable {
    public var folded: Bool
    public var count: Int
    /// The newest item's title.
    public var newest: String?

    public init(folded: Bool, count: Int, newest: String?) { self.folded = folded; self.count = count; self.newest = newest }
}

/// How the groups below the tiers are made (a small menu on the More header; remembered on this Mac).
public enum FeedGrouping: String, Sendable, Hashable, CaseIterable {
    case source, topic, type

    public var title: String {
        switch self {
        case .source: "Source"
        case .topic: "Topic"
        case .type: "Type"
        }
    }

    public var help: String {
        switch self {
        case .source: "One group per feed or channel"
        case .topic: "By the feed's label, or the trending topic an item belongs to"
        case .type: "By what you do with it: to read, to watch, to listen, posts and messages"
        }
    }
}

/// What a group row shows at its left: the source's logo, or a symbol for a topic, a type or a bundle.
public enum FeedGroupIcon: Sendable, Hashable {
    case source(host: String?, name: String)
    case symbol(String)
}

/// One picture in a group row's small strip: an item's own picture, or its source's logo.
public enum FeedThumb: Sendable, Hashable {
    case picture(URL)
    case source(host: String?, name: String, hue: ChipHue)
}

/// A collapsed (or opened) group below the tiers: one row standing for many items.
public struct FeedGroup: Sendable, Hashable {
    public var key: String
    public var label: String
    public var hue: ChipHue
    public var icon: FeedGroupIcon
    /// Every item in the group, best first (model score and learned weight in half steps), then newest (Archive all
    /// takes exactly these).
    public var ids: [Int64]
    /// New: unread, not covered, from the last two days.
    public var newCount: Int
    /// The newest item's title.
    public var newest: String
    /// Up to three pictures or logos.
    public var thumbs: [FeedThumb]
    public var open: Bool
}

/// One line in the list.
public struct FeedRow: Identifiable, Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        /// A tier's header: the section and the ids under it (Archive all takes exactly these).
        case section(FeedSection, ids: [Int64])
        /// A group below the tiers; its items follow only when it is open.
        case group(FeedGroup)
        case item(SocialItem, FeedItemContext)
        /// "Show 5 more" under a tier, or the fold line of Held back.
        case more(key: String, hidden: Int, open: Bool)
        /// "4 more from Novara Media": a run from one source folded inside a tier.
        case run(key: String, source: String, hidden: Int)
        /// "More from Tideline (12)" (7 December 2026): everything else from a source that posts a lot, under its best
        /// two in For you. Opened, the posts follow it, best first. `why` is the reason on hover.
        case busy(key: String, source: String, hidden: Int, open: Bool, why: String)
        /// Nothing to show in the list (no feeds, or all caught up), with a sentence.
        case empty(String)
    }

    public var id: String
    public var kind: Kind
    /// A section header's fold (nil for other rows and for search results).
    public var fold: FeedSectionFold? = nil

    public var item: SocialItem? { if case .item(let i, _) = kind { i } else { nil } }
    public var context: FeedItemContext? { if case .item(_, let c) = kind { c } else { nil } }
    public var group: FeedGroup? { if case .group(let g) = kind { g } else { nil } }
    public var isSelectable: Bool {
        switch kind {
        case .item, .more, .run, .busy, .group: true
        // A folded header stands for its rows, as a closed group does: the selection can rest on it.
        case .section: fold?.folded == true
        case .empty: false
        }
    }

    /// The section a header row heads.
    public var section: FeedSection? { if case .section(let s, _) = kind { s } else { nil } }
}

/// How a row draws its item: its section, its reason chip and the source's hue.
public struct FeedItemContext: Sendable, Hashable {
    public var section: FeedSection
    /// The chip, only when it tells something the header and the source line do not ("Mentions Ben Thompson",
    /// "Favourite writer" for a writer on a source you did not star); nil otherwise.
    public var reason: String?
    public var hue: ChipHue
    public var favouriteSource: Bool
    public var favouriteAuthor: Bool
    /// Something new now and then (4 December 2026): the item fills For you's exploration slot; the row shows a quiet
    /// "New to you" tag.
    public var newToYou = false
    /// From a source that posts a lot: why its posts are picked or folded, for the row's hover.
    public var busyWhy: String? = nil
}

/// Gentle exploration in For you (FeedExploration in CounterphaseCore): the day that seeds the choice, the sources and
/// topics turned away explicitly, and today's earlier picks, kept so a refresh does not swap them.
public struct FeedExploreOptions: Sendable, Hashable {
    public var day: String
    public var avoid: Set<String>
    public var keep: Set<Int64>

    public init(day: String, avoid: Set<String> = [], keep: Set<Int64> = []) {
        self.day = day; self.avoid = avoid; self.keep = keep
    }
}

/// The list's choices, from the model: how to group, what is open, Quiet.
public struct FeedListOptions: Sendable, Hashable {
    public var grouping: FeedGrouping = .source
    /// Open keys: groups ("source:the verge"), "held", "tier:favourites", runs ("run:favourites:novara media").
    public var expanded: Set<String> = []
    /// Quiet: only the two tiers and the group rows, every group closed unless opened while Quiet is on, no Held back.
    public var quiet = false
    /// Groups opened while Quiet is on (forgotten when it goes off).
    public var quietOpen: Set<String> = []
    /// Item id → the trending topic it belongs to (grouping by topic uses it when the feed has no label).
    public var topics: [Int64: String] = [:]
    /// false opens everything (a trending topic is short and shows all its items).
    public var fold = true
    /// Sections folded under their header (Favourites, For you, More). Held back folds unless "held" is in `expanded`.
    public var folded: Set<FeedSection> = []
    /// What Counterphase learnt from how you read: it shifts each item's rank, and can lift a "maybe" into For you
    /// or drop a "likely" out of it.
    public var learning = FeedLearning.none
    /// Settings → Feeds → "Show something new now and then": nil leaves For you as ranked.
    public var explore: FeedExploreOptions?
    /// Calm / Balanced / Show more: sets tier caps and per-source throttling in Favourites and For you.
    public var calmness: FeedCalmness = .balanced {
        didSet { tierCap = calmness.feedTierCap }
    }
    /// Calm / Balanced / Show more: items Favourites and For you show before "Show N more".
    public var tierCap = FeedRanking.tierCap
    /// Important & recent (the tiers), By topic or By author or source (`FeedRanking.organized`).
    public var organization: FeedOrganizationMode = .importantRecent

    public init(grouping: FeedGrouping = .source, expanded: Set<String> = [], quiet: Bool = false, quietOpen: Set<String> = [],
                topics: [Int64: String] = [:], fold: Bool = true, folded: Set<FeedSection> = [], learning: FeedLearning = .none,
                explore: FeedExploreOptions? = nil, calmness: FeedCalmness = .balanced) {
        self.grouping = grouping; self.expanded = expanded; self.quiet = quiet; self.quietOpen = quietOpen
        self.topics = topics; self.fold = fold; self.folded = folded; self.learning = learning; self.explore = explore
        self.calmness = calmness; self.tierCap = calmness.feedTierCap
    }

    /// Whether a section shows only its header.
    func isFolded(_ s: FeedSection) -> Bool {
        guard fold, s.foldable else { return false }
        // Quiet (the moon): only Favourites and For you stay open; everything else shows as its folded header.
        if quiet, s == .more { return true }
        return s == .held ? !expanded.contains("held") : folded.contains(s)
    }

    func isOpen(group key: String) -> Bool {
        // The By topic / By author groups start open; their key in `expanded` means closed, whatever Quiet says.
        if key.hasPrefix(FeedRanking.organizedPrefix) { return !fold || !expanded.contains(key) }
        return !fold || (quiet ? quietOpen.contains(key) : expanded.contains(key))
    }
}

public enum FeedRanking {
    /// Items shown in Favourites and For you before "Show N more".
    public static let tierCap = 5
    /// Items from one source shown in a row in a tier before the rest fold into "N more from …".
    public static let runShow = 2
    /// Posts from a source that posts a lot shown in For you; the rest sit under "More from … (N)".
    public static let busyShow = 2
    /// New means unread, not covered elsewhere, and from the last two days (Mail's New window).
    public static let newWindow = TimeInterval(Freshness.newWindow)
    /// Earlier picks stay for a week.
    public static let earlierWindow = TimeInterval(Freshness.recentWindow)

    /// Kept while you were away (`FeedRetention`) counts as new until read, whatever its age.
    public static func isNew(_ i: SocialItem, now: Date) -> Bool {
        !i.seen && i.covered == nil && !i.backCatalogue && (i.keptAway || now.timeIntervalSince(i.published) < newWindow)
    }

    /// The chip and reason of an item kept while you were away.
    public static let keptAwayReason = "Kept while you were away"


    /// Model score plus learned weight at or above this is a pick: a 2 stays in unless you have shown you skip its
    /// source or topic; a 1 from a source you always read comes in.
    public static let pickThreshold = 1.75

    /// What Counterphase learnt about this item's source and topics, −1…1.
    public static func learned(_ i: SocialItem, _ learning: FeedLearning) -> Double {
        learning.isEmpty ? 0 : learning.weight(source: i.sourceName, topics: i.signalTopics, within: i.within?.fit.weight)
    }

    /// The judge's verdict, only while the item's source is busy (a verdict cached before the source calmed down, or
    /// after its signals were forgotten, says nothing).
    static func withinFit(_ i: SocialItem, _ learning: FeedLearning) -> FeedWithinFit? {
        guard let w = i.within, learning.isBusy(i.sourceName) else { return nil }
        return w.fit
    }

    /// Likely interesting. Scored by the model: its score plus what was learned reaches `pickThreshold`, or what you
    /// know mentions it (a strong title/creator lift; an explicit AI `0` suppresses weak `.body`-only lifts). Not scored
    /// yet, or no model: today's rules (a lift, or an interest from Settings → You that you have not shown you skip).
    public static func isPick(_ i: SocialItem, learning: FeedLearning = .none) -> Bool {
        if let t = i.taught { return t.effect == .more }
        if let lift = i.lift, i.relevance != 0 || lift.place != .body { return true }
        // A busy source: like what you read there is a pick unless the model rated it 0; like what you dismissed never is.
        switch withinFit(i, learning) {
        case .yes: return i.relevance != 0
        case .no: return false
        case .unsure, nil: break
        }
        if let r = i.relevance { return Double(r) + learned(i, learning) >= pickThreshold }
        return i.interest != nil && learned(i, learning) > -0.5
    }

    /// The rank For you is ordered by, and the Brief's "From your feeds" can pick by: the model's score (or, unscored,
    /// 1.75 for a lift, 1.5 for an interest, 1 otherwise, so a model's 3 stays above the rules' best) plus the learned
    /// weight (−1…1) plus the lift's strength (0…1).
    public static func rank(_ i: SocialItem, learning: FeedLearning = .none) -> Double {
        let base = i.relevance.map(Double.init) ?? (i.lift != nil ? 1.75 : i.interest != nil ? 1.5 : 1)
        let lift = i.lift.map { Double(min(max($0.score, 0), 30)) / 30 } ?? 0
        return base + learned(i, learning) + lift + taughtWeight(i)
    }

    /// A rule you taught: More lifts by 1.5, Less lowers by 1.5 (Never holds it back instead).
    public static func taughtWeight(_ i: SocialItem) -> Double {
        switch i.taught?.effect {
        case .more: 1.5
        case .less: -1.5
        case .never, nil: 0
        }
    }

    public static func section(_ i: SocialItem, favourites: FeedFavourites, now: Date, learning: FeedLearning = .none) -> FeedSection {
        if i.taught?.effect == .never { return .held }
        let fav = favourites.contains(i) && i.taught?.effect != .less
        if (i.commercial || (i.overBudget && !fav)) && i.taught?.effect != .more { return .held }
        if i.backCatalogue { return .more }        // a show's older episodes: under the show only
        let fresh = isNew(i, now: now)
        if fav && fresh { return .favourites }
        let pick = isPick(i, learning: learning)
        if pick && fresh { return .forYou }
        if (fav || pick) && now.timeIntervalSince(i.published) < earlierWindow { return .earlier }
        return .more
    }

    /// The model's reason, when it scored the item a pick (2 or more).
    /// The judge's reason for a post it found like the ones you read from its source.
    static func withinReason(_ i: SocialItem) -> String? {
        guard let w = i.within, w.fit == .yes, !w.why.isEmpty else { return nil }
        return w.why
    }

    static func modelReason(_ i: SocialItem) -> String? {
        guard let r = i.relevance, r >= 2, !i.relevanceWhy.isEmpty else { return nil }
        return i.relevanceWhy
    }

    /// Why an item is here, in full: a favourite first (with the model's reason after it when there is one), else the
    /// model's reason, then what Counterphase found, then the interest. The reader shows this; the list shows
    /// `listReason`.
    public static func reason(_ i: SocialItem, favourites: FeedFavourites) -> String? {
        if let t = i.taught { return [t.why, i.relevanceWhy.isEmpty ? nil : i.relevanceWhy].compactMap { $0 }.joined(separator: " · ") }
        if i.keptAway { return [keptAwayReason, i.relevanceWhy.isEmpty ? nil : i.relevanceWhy].compactMap { $0 }.joined(separator: " · ") }
        let model = withinReason(i) ?? (i.relevanceWhy.isEmpty ? nil : i.relevanceWhy)
        if favourites.isAuthor(i), FeedFavourites.fold(i.creator) != FeedFavourites.fold(i.sourceTitle) {
            return ["Favourite writer", model].compactMap { $0 }.joined(separator: " · ")
        }
        if favourites.isSource(i) || favourites.isAuthor(i) { return ["Favourite source", model].compactMap { $0 }.joined(separator: " · ") }
        if let model { return model }
        if let lift = shownLift(i) { return lift.text }
        if let interest = i.interest { return "Touches on " + interest }
        return nil
    }

    /// The row's chip, only when it adds something: the model's reason for a pick, else what Counterphase found or the
    /// interest it touches. "Favourite source" never shows (the header says Favourites; the source line has its star).
    /// "Favourite writer" shows only in Favourites when the source itself is not starred, since nothing else on the
    /// row says why it is there.
    public static func listReason(_ i: SocialItem, section: FeedSection, favourites: FeedFavourites) -> String? {
        if let t = i.taught, t.effect != .more || !favourites.contains(i) { return t.why }
        if i.keptAway { return keptAwayReason }
        if section == .forYou, let within = withinReason(i) { return within }
        if section != .held, let model = modelReason(i) { return model }
        if let lift = shownLift(i) { return lift.text }
        if let interest = i.interest { return "Touches on " + interest }
        if section == .favourites, !favourites.isSource(i), favourites.isAuthor(i),
           FeedFavourites.fold(i.creator) != FeedFavourites.fold(i.sourceTitle) { return "Favourite writer" }
        return nil
    }

    /// What Counterphase found, unless it only names the row's own source or writer ("By Breaking Points" under
    /// Breaking Points says nothing the source line does not; owner, 3 December 2026).
    static func shownLift(_ i: SocialItem) -> FeedLift? {
        guard let lift = i.lift else { return nil }
        let name = FeedFavourites.fold(lift.name)
        if name == FeedFavourites.fold(i.sourceTitle) || name == FeedFavourites.fold(i.creator) || name == FeedFavourites.fold(i.sourceName) {
            return nil
        }
        return lift
    }

    static func context(_ i: SocialItem, _ section: FeedSection, favourites: FeedFavourites, newToYou: Bool = false,
                        busyWhy: String? = nil) -> FeedItemContext {
        FeedItemContext(section: section, reason: listReason(i, section: section, favourites: favourites), hue: FeedTheme.hue(for: i.sourceName),
                        favouriteSource: favourites.isSource(i), favouriteAuthor: favourites.isAuthor(i), newToYou: newToYou, busyWhy: busyWhy)
    }

    /// A strong knowledge lift: ignores lifts that only name the row's own source/author, and respects an explicit AI 0
    /// overriding a weak `.body`-only mention.
    static func strongLift(_ i: SocialItem) -> FeedLift? {
        guard let lift = shownLift(i) else { return nil }
        if i.relevance == 0 && lift.place == .body { return nil }
        return lift
    }

    /// Whether a favourite item carries an explicit relevance signal beyond simply coming from a starred source:
    /// a specific taught-more rule (not just the source star), a strong knowledge lift, an interest match (not overridden
    /// by AI 0), a top model relevance score (3), a positive within-source verdict for a busy source, or a strong
    /// filter score when unscored.
    public static func hasExplicitFavouriteSignal(_ i: SocialItem, learning: FeedLearning = .none) -> Bool {
        if let t = i.taught, t.effect == .more, !t.isSourceStar { return true }
        if strongLift(i) != nil { return true }
        if i.interest != nil, i.relevance != 0 { return true }
        if let r = i.relevance, r >= 3 { return true }
        if withinFit(i, learning) == .yes, i.relevance != 0 { return true }
        if i.relevance == nil, i.score >= 3.0 { return true }
        return false
    }

    /// Relevance × freshness score for items inside Favourites: combines model relevance (or unscored lift, interest and
    /// heuristic score), learned topic/source/within-source weights, explicit taught rules (excluding the source star),
    /// kept-while-away status, and a 48-hour freshness gradient so genuine relevance outranks raw recency while equally
    /// relevant items remain newest-first.
    public static func favouriteRank(_ i: SocialItem, learning: FeedLearning = .none, now: Date) -> Double {
        let lift = strongLift(i)
        let base: Double
        if let r = i.relevance {
            base = Double(r) + (i.interest != nil && r != 0 ? 0.35 : 0) + min(max(i.score, -2), 6) * 0.1
        } else {
            let ruleBase: Double = lift != nil ? 1.85 : i.interest != nil ? 1.75 : 1.0
            base = ruleBase + min(max(i.score, -2), 6) * 0.25
        }
        let liftBonus = lift.map { Double(min(max($0.score, 0), 30)) / 30 } ?? 0
        let taught: Double = i.taught?.isSourceStar == true ? 0 : taughtWeight(i)
        let kept: Double = i.keptAway ? 0.5 : 0
        let ageHours = max(0, now.timeIntervalSince(i.published) / 3600)
        let freshness = max(0, 1.0 - ageHours / 48.0) * 0.5
        return base + liftBonus + learned(i, learning) + taught + kept + freshness
    }

    /// Relevance × freshness order inside Favourites, interleaved round-robin across favourite sources so each source's
    /// best post surfaces before any prolific channel takes a second slot. Quieter favourites stay protected and
    /// interest-matching / high-signal posts lead over generic newest clips.
    public static func favouritesOrder(_ list: [SocialItem], learning: FeedLearning = .none, now: Date) -> [SocialItem] {
        guard list.count > 1 else { return list }
        let cmp = byFavourite(learning, now: now)
        var grouped: [String: [SocialItem]] = [:]
        for item in list {
            grouped[FeedFavourites.fold(item.sourceName), default: []].append(item)
        }
        let queues = grouped.values.map { $0.sorted(by: cmp) }
        var out: [SocialItem] = []
        out.reserveCapacity(list.count)
        var round = 0
        while true {
            var slice: [SocialItem] = []
            for q in queues where round < q.count { slice.append(q[round]) }
            if slice.isEmpty { break }
            slice.sort(by: cmp)
            out += slice
            round += 1
        }
        return out
    }

    static func byFavourite(_ learning: FeedLearning, now: Date) -> (SocialItem, SocialItem) -> Bool {
        { a, b in
            let ra = favouriteRank(a, learning: learning, now: now), rb = favouriteRank(b, learning: learning, now: now)
            if abs(ra - rb) > 1e-9 { return ra > rb }
            return byLift(a, b)
        }
    }

    // MARK: Busy sources (7 December 2026)

    static func busyKey(_ source: String) -> String { "busy:" + FeedLearning.fold(source) }

    /// For a source that posts a lot with at least one pick in For you: its best `cap` stay, and everything else
    /// of it outside Favourites and Held back moves under one fold line, best first. A source with no pick today is
    /// left alone (it stays as its group row under More), and so is everything when nothing is busy, so a fresh install
    /// sees no change. Returns the rest per busy key; `by` loses those items.
    static func foldBusy(_ by: inout [FeedSection: [SocialItem]], learning: FeedLearning, cap: Int = busyShow) -> [String: [SocialItem]] {
        guard !learning.busy.isEmpty else { return [:] }
        let picks = by[.forYou] ?? []
        var rest: [String: [SocialItem]] = [:]
        for key in Set(picks.filter { learning.isBusy($0.sourceName) }.map { busyKey($0.sourceName) }) {
            let mine = { (i: SocialItem) in busyKey(i.sourceName) == key }
            let ranked = picks.filter(mine).sorted(by: byPick(learning))
            let folded = Array(ranked.dropFirst(cap))
                + ((by[.earlier] ?? []) + (by[.more] ?? [])).filter(mine).sorted(by: byBucket(learning))
            guard !folded.isEmpty else { continue }
            let gone = Set(folded.map(\.id))
            for s in [FeedSection.forYou, .earlier, .more] { by[s]?.removeAll { gone.contains($0.id) } }
            rest[key] = folded
        }
        return rest
    }

    // MARK: Something new now and then

    /// May fill the exploration slot: rated at least 2 by the model, no rule taught on it, not kept while away, and
    /// from a source and topics with little or no learned weight, none negative or turned away (FeedExploration).
    static func isExplorable(_ i: SocialItem, learning: FeedLearning, avoid: Set<String>) -> Bool {
        i.taught == nil && !i.keptAway && i.lift == nil
            && FeedExploration.isCandidate(score: i.relevance, source: i.sourceName, topics: i.signalTopics, learning: learning, avoid: avoid)
    }

    /// For you, ranked, with at most one exploration item in each block of ten. Nothing is explored before anything
    /// has been learned: every source is new then, so the tag would say nothing.
    public static func forYouOrder(_ list: [SocialItem], learning: FeedLearning, explore: FeedExploreOptions?) -> (list: [SocialItem], newToYou: Set<Int64>) {
        let ranked = list.sorted(by: byPick(learning))
        guard let explore, !learning.isEmpty else { return (ranked, []) }
        let r = FeedExploration.arrange(ranked, id: \.id, isCandidate: { isExplorable($0, learning: learning, avoid: explore.avoid) },
                                        day: explore.day, keep: explore.keep)
        return (r.list, Set(r.picked))
    }

    /// Best first: the higher rank (model score, learned weight, lift), then the stronger lift, then the filter's
    /// score, then the newer, then the id (stable). With nothing scored or learned this is the rules' order.
    static func byPick(_ learning: FeedLearning) -> (SocialItem, SocialItem) -> Bool {
        { a, b in
            let ra = rank(a, learning: learning), rb = rank(b, learning: learning)
            if abs(ra - rb) > 1e-9 { return ra > rb }
            return byLift(a, b)
        }
    }

    static func byLift(_ a: SocialItem, _ b: SocialItem) -> Bool {
        let la = a.lift?.score ?? 0, lb = b.lift?.score ?? 0
        if la != lb { return la > lb }
        if a.score != b.score { return a.score > b.score }
        if a.published != b.published { return a.published > b.published }
        return a.id > b.id
    }

    static func newestFirst(_ a: SocialItem, _ b: SocialItem) -> Bool {
        a.published != b.published ? a.published > b.published : a.id > b.id
    }

    // MARK: Groups

    /// The type groups: what you do with the item (FeedUse.swift), the same words as the Brief's headings.
    public static func typeName(_ i: SocialItem) -> (key: String, label: String, symbol: String) {
        let use = FeedUse.of(i)
        return (use.rawValue, use.heading, use.symbol)
    }

    /// The group an item below the tiers belongs to. Today's digest gathers unread digest items of the last day under
    /// every grouping; otherwise the source, the topic (the feed's label, else its trending topic, else Other) or the type.
    static func groupKey(_ i: SocialItem, by grouping: FeedGrouping, topics: [Int64: String], now: Date)
        -> (key: String, label: String, icon: FeedGroupIcon) {
        if i.digest && !i.seen && now.timeIntervalSince(i.published) < TimeInterval(Freshness.day) {
            return ("digest", "Today's digest", .symbol("newspaper"))
        }
        switch grouping {
        case .source:
            return ("source:" + FeedFavourites.fold(i.sourceName), i.sourceName, .source(host: i.iconHost, name: i.sourceName))
        case .topic:
            let label = i.label.trimmingCharacters(in: .whitespacesAndNewlines)
            if !label.isEmpty { return ("topic:" + FeedFavourites.fold(label), label, .symbol("number")) }
            if let t = topics[i.id] { return ("topic:" + FeedFavourites.fold(t), t, .symbol("flame")) }
            return (otherKey(.topic), "Other", .symbol("square.stack"))
        case .type:
            let t = typeName(i)
            return ("type:" + t.key, t.label, .symbol(t.symbol))
        }
    }

    static func otherKey(_ grouping: FeedGrouping) -> String { grouping.rawValue + ":*other" }

    /// The groups, ordered: Today's digest first, Other last, otherwise the group with the newest item first. A source
    /// with a single item joins "Other sources", so the list is not a wall of one-item groups.
    static func groups(_ list: [SocialItem], options: FeedListOptions, now: Date) -> [FeedGroup] {
        var groups: [String: (label: String, icon: FeedGroupIcon, items: [SocialItem])] = [:]
        for i in list {
            let g = groupKey(i, by: options.grouping, topics: options.topics, now: now)
            groups[g.key, default: (g.label, g.icon, [])].items.append(i)
        }
        if options.grouping == .source {
            var other: [SocialItem] = []
            for (k, g) in groups where g.items.count == 1 && k.hasPrefix("source:") {
                other += g.items
                groups[k] = nil
            }
            if !other.isEmpty { groups[otherKey(.source), default: ("Other sources", .symbol("square.stack"), [])].items += other }
        }
        let place = { (key: String) in key == "digest" ? 0 : key.hasSuffix(":*other") ? 2 : 1 }
        let byRank = byBucket(options.learning)
        let made = groups.map { key, g -> (group: FeedGroup, newest: Date, best: Double) in
            let items = g.items.sorted(by: newestFirst)
            // Inside a group the model's picks and what you read come first, newest first within each half-step.
            let ordered = g.items.sorted(by: byRank)
            let group = FeedGroup(key: key, label: g.label, hue: FeedTheme.hue(for: g.label), icon: g.icon, ids: ordered.map(\.id),
                                  newCount: items.filter { isNew($0, now: now) }.count, newest: items[0].title,
                                  thumbs: thumbs(items, sourceGroup: options.grouping == .source && key.hasPrefix("source:")),
                                  open: options.isOpen(group: key))
            return (group, items[0].published, bucket(ordered[0], options.learning))
        }
        return made.sorted { a, b in
            let ra = place(a.group.key), rb = place(b.group.key)
            if ra != rb { return ra < rb }
            if a.best != b.best { return a.best > b.best }
            return a.newest != b.newest ? a.newest > b.newest : a.group.key < b.group.key
        }
        .map(\.group)
    }

    /// Earlier and More: the model's score (1 when unscored) plus the learned weight, in half steps, so unscored lists
    /// keep their newest-first order and only a real difference moves an item or a group up.
    static func bucket(_ i: SocialItem, _ learning: FeedLearning) -> Double {
        ((Double(i.relevance ?? 1) + learned(i, learning)) * 2).rounded() / 2
    }

    static func byBucket(_ learning: FeedLearning) -> (SocialItem, SocialItem) -> Bool {
        { a, b in
            let ba = bucket(a, learning), bb = bucket(b, learning)
            return ba != bb ? ba > bb : newestFirst(a, b)
        }
    }

    /// Up to three: the items' own pictures first; in a group of many sources, their logos fill the rest.
    static func thumbs(_ items: [SocialItem], sourceGroup: Bool) -> [FeedThumb] {
        var out: [FeedThumb] = []
        for i in items where out.count < 3 { if let u = i.image, !out.contains(.picture(u)) { out.append(.picture(u)) } }
        guard !sourceGroup else { return out }
        var seen = Set<String>()
        for i in items where out.count < 3 {
            let s = FeedFavourites.fold(i.sourceName)
            guard seen.insert(s).inserted, i.image == nil else { continue }
            out.append(.source(host: i.iconHost, name: i.sourceName, hue: FeedTheme.hue(for: i.sourceName)))
        }
        return out
    }

    // MARK: Tiers

    /// Per-source cap inside a tier before extra posts from that source fold into "N more from …".
    /// Under Calm, Favourites caps each source at 1 top-ranked post, allowing a 2nd only when that 2nd post carries an
    /// explicit relevance match (interest, lift, taught-more rule, top AI score, or positive within-source fit).
    static func sourceCap(for items: [SocialItem], section: FeedSection, options: FeedListOptions) -> Int {
        let base = options.calmness.feedSourceCap
        if section == .favourites, options.calmness == .calm,
           items.count >= 2, hasExplicitFavouriteSignal(items[1], learning: options.learning) {
            return 2
        }
        return base
    }

    /// One tier's rows: at most each source's calmness-scaled cap (folding overflow into "N more from …"), then at most
    /// `tierCap` items before "Show N more". Opened, it shows them all.
    static func tierRows(_ list: [SocialItem], _ s: FeedSection, favourites: FeedFavourites, options: FeedListOptions,
                         newToYou: Set<Int64> = [], busy: [String: [SocialItem]] = [:]) -> [FeedRow] {
        func why(_ i: SocialItem) -> String? { busy.isEmpty ? nil : busy[busyKey(i.sourceName)].flatMap { _ in options.learning.busyReason(i.sourceName) } }
        func row(_ i: SocialItem) -> FeedRow {
            FeedRow(id: "i:\(i.id)", kind: .item(i, context(i, s, favourites: favourites, newToYou: newToYou.contains(i.id), busyWhy: why(i))))
        }
        /// The fold line of a busy source, and under it, when opened, the rest. Always there, so what was folded can
        /// always be seen.
        func busyRows(_ key: String, _ source: String, _ rest: [SocialItem]) -> [FeedRow] {
            let open = options.expanded.contains(key)
            let line = FeedRow(id: "m:" + key, kind: .busy(key: key, source: source, hidden: rest.count, open: open,
                                                           why: options.learning.busyReason(source) ?? ""))
            return [line] + (open ? rest.map(row) : [])
        }
        /// Where each busy source's fold line goes: after its last shown post.
        var busyAfter: [Int64: (key: String, source: String)] = [:]
        for (key, _) in busy {
            if let last = list.last(where: { busyKey($0.sourceName) == key }) { busyAfter[last.id] = (key, last.sourceName) }
        }
        let tierKey = "tier:" + s.rawValue
        guard options.fold, !options.expanded.contains(tierKey) else {
            var rows: [FeedRow] = []
            for i in list {
                rows.append(row(i))
                if let b = busyAfter[i.id], let rest = busy[b.key] { rows += busyRows(b.key, b.source, rest) }
            }
            if options.fold, list.count > options.tierCap { rows.append(FeedRow(id: "m:" + tierKey, kind: .more(key: tierKey, hidden: list.count - options.tierCap, open: true))) }
            return rows
        }
        // Per-source throttling: extra posts beyond a source's calmness cap fold into "N more from …".
        // The exploration item never folds into a run: it keeps its slot.
        let runKey = { (i: SocialItem) in newToYou.contains(i.id) ? "new:\(i.id)" : "run:\(s.rawValue):" + FeedFavourites.fold(i.sourceName) }
        var bySource: [String: [SocialItem]] = [:]
        for i in list { bySource[runKey(i), default: []].append(i) }
        var caps: [String: Int] = [:]
        var runs: [String: [SocialItem]] = [:]
        // Calm folds any overflow above a source's cap so a second ordinary clip never slips past cap 1;
        // Balanced and Show more keep the "never fold for just one" rule.
        let minFold = options.calmness == .calm ? 1 : 2
        for (k, items) in bySource {
            let cap = sourceCap(for: items, section: s, options: options)
            caps[k] = cap
            if items.count - cap >= minFold {
                runs[k] = Array(items.dropFirst(cap))
            }
        }
        enum Entry {
            case item(SocialItem)
            case run(String, String, [SocialItem], open: Bool)
            case busy(String, String, [SocialItem])
        }
        var entries: [Entry] = []
        var shown: [String: Int] = [:]
        for i in list {
            let k = runKey(i)
            guard let rest = runs[k], let cap = caps[k] else {
                entries.append(.item(i))
                if let b = busyAfter[i.id], let busyItems = busy[b.key] { entries.append(.busy(b.key, b.source, busyItems)) }
                continue
            }
            guard shown[k, default: 0] < cap else { continue }
            shown[k, default: 0] += 1
            entries.append(.item(i))
            if shown[k] == cap {
                entries.append(.run(k, i.sourceName, rest, open: options.expanded.contains(k)))
            }
        }
        // The cap: count the items drawn; what is left goes behind "Show N more" (never for just one).
        var rows: [FeedRow] = []
        var drawn = 0, cut = entries.count
        for (n, e) in entries.enumerated() {
            if case .item = e {
                if drawn == options.tierCap { cut = n; break }
                drawn += 1
            }
        }
        let hidden = entries[cut...].reduce(0) { sum, e in
            switch e { case .item: sum + 1; case .run(_, _, let items, _), .busy(_, _, let items): sum + items.count }
        }
        let keep = hidden <= 1 ? entries[...] : entries[..<cut]
        for e in keep {
            switch e {
            case .item(let i): rows.append(row(i))
            case .run(let k, let source, let items, let open):
                if open {
                    rows += items.map(row)
                } else {
                    rows.append(FeedRow(id: "m:" + k, kind: .run(key: k, source: source, hidden: items.count)))
                }
            case .busy(let k, let source, let items): rows += busyRows(k, source, items)
            }
        }
        if hidden > 1 { rows.append(FeedRow(id: "m:" + tierKey, kind: .more(key: tierKey, hidden: hidden, open: false))) }
        return rows
    }

    /// The list: Favourites and For you (capped, runs folded), then everything else as group rows by the chosen
    /// grouping, closed unless opened, then Held back folded (not in Quiet).
    public static func build(_ items: [SocialItem], favourites: FeedFavourites, now: Date, options: FeedListOptions = FeedListOptions()) -> [FeedRow] {
        if options.organization != .importantRecent { return organized(items, favourites: favourites, now: now, options: options) }
        var by: [FeedSection: [SocialItem]] = [:]
        let learning = options.learning
        for i in items { by[section(i, favourites: favourites, now: now, learning: learning), default: []].append(i) }
        // Sources that post a lot: their best picks stay in For you, the rest goes under one fold line there.
        let busyRest = options.fold ? foldBusy(&by, learning: learning, cap: options.calmness.feedSourceCap) : [:]
        var rows: [FeedRow] = []
        /// The header, with its count and newest headline for when it is folded.
        func header(_ s: FeedSection, _ ids: [Int64], _ list: [SocialItem]) -> FeedRow {
            let newest = list.max { newestFirst($1, $0) }?.title
            return FeedRow(id: "h:" + s.rawValue, kind: .section(s, ids: ids),
                           fold: FeedSectionFold(folded: options.isFolded(s), count: ids.count, newest: newest))
        }
        func tier(_ s: FeedSection, _ list: [SocialItem], newToYou: Set<Int64> = [], busy: [String: [SocialItem]] = [:]) {
            guard !list.isEmpty else { return }
            // The header counts and archives what sits under a busy source's fold line too.
            let under = busy.keys.sorted().flatMap { busy[$0] ?? [] }
            rows.append(header(s, (list + under).map(\.id), list + under))
            guard !options.isFolded(s) else { return }
            rows += tierRows(list, s, favourites: favourites, options: options, newToYou: newToYou, busy: busy)
        }
        tier(.favourites, favouritesOrder(by[.favourites] ?? [], learning: learning, now: now))
        let forYou = forYouOrder(by[.forYou] ?? [], learning: learning, explore: options.explore)
        tier(.forYou, forYou.list, newToYou: forYou.newToYou, busy: busyRest)

        // Earlier picks and everything else: one row per group.
        let rest = (by[.earlier] ?? []) + (by[.more] ?? [])
        if !rest.isEmpty {
            let sectionOf = Dictionary(uniqueKeysWithValues: rest.map { ($0.id, section($0, favourites: favourites, now: now, learning: learning)) })
            let byID = Dictionary(uniqueKeysWithValues: rest.map { ($0.id, $0) })
            rows.append(header(.more, rest.sorted(by: newestFirst).map(\.id), rest))
            for g in groups(rest, options: options, now: now) where !options.isFolded(.more) {
                rows.append(FeedRow(id: "g:" + g.key, kind: .group(g)))
                guard g.open else { continue }
                for id in g.ids {
                    guard let i = byID[id] else { continue }
                    rows.append(FeedRow(id: "i:\(i.id)", kind: .item(i, context(i, sectionOf[id] ?? .more, favourites: favourites))))
                }
            }
        }

        let held = (by[.held] ?? []).sorted(by: newestFirst)
        if !held.isEmpty, !options.quiet || !options.fold {
            // Held back folds under its header (folded until opened); the header's chevron is the fold line.
            rows.append(header(.held, held.map(\.id), held))
            if !options.isFolded(.held) { for i in held { rows.append(FeedRow(id: "i:\(i.id)", kind: .item(i, context(i, .held, favourites: favourites)))) } }
        }
        return rows
    }

    // MARK: By topic, By author or source (0.1.2)

    /// The organised groups' key prefix; their keys are open unless in `expanded`.
    public static let organizedPrefix = "org:"

    /// An item's group when organised: its topic (the feed's label, else its trending topic, else the model's
    /// one-to-three-word topic; nil for Other), or its author for posts and its source otherwise.
    static func organizedName(_ i: SocialItem, _ mode: FeedOrganizationMode, topics: [Int64: String]) -> String? {
        switch mode {
        case .importantRecent: return nil
        case .byTopic:
            for t in [i.label, topics[i.id] ?? "", i.relevanceTopic] where !t.trimmingCharacters(in: .whitespaces).isEmpty { return t }
            return nil
        case .byAuthor:
            let author = i.creator.trimmingCharacters(in: .whitespaces)
            return i.kind == .post && !author.isEmpty ? author : i.sourceName
        }
    }

    /// Everything but Held back as one group per topic or per author/source, newest group first, newest item first,
    /// Other last; every group opens unless closed. Held back stays folded at the end, as in the tiers.
    static func organized(_ items: [SocialItem], favourites: FeedFavourites, now: Date, options: FeedListOptions) -> [FeedRow] {
        let mode = options.organization
        let sectionOf = Dictionary(items.map { ($0.id, section($0, favourites: favourites, now: now, learning: options.learning)) },
                                   uniquingKeysWith: { a, _ in a })
        let live = items.filter { sectionOf[$0.id] != .held }
        var rows: [FeedRow] = []
        let groups = OrganizedGroups.group(live, name: { (i: SocialItem) -> String? in organizedName(i, mode, topics: options.topics) },
                                           date: { (i: SocialItem) -> Date in i.published }, tie: { (i: SocialItem) -> Int64 in i.id })
        for g in groups {
            let key = organizedPrefix + mode.rawValue + ":" + g.key
            let other = g.key == OrganizedGroups.otherKey
            let first = g.items[0]
            let icon: FeedGroupIcon = other ? .symbol("square.stack")
                : mode == .byTopic ? .symbol("number") : .source(host: first.iconHost, name: g.label)
            let group = FeedGroup(key: key, label: g.label, hue: FeedTheme.hue(for: g.label), icon: icon, ids: g.items.map(\.id),
                                  newCount: g.items.filter { isNew($0, now: now) }.count, newest: first.title,
                                  thumbs: thumbs(g.items, sourceGroup: mode == .byAuthor), open: options.isOpen(group: key))
            rows.append(FeedRow(id: "g:" + key, kind: .group(group)))
            guard group.open else { continue }
            for i in g.items {
                rows.append(FeedRow(id: "i:\(i.id)", kind: .item(i, context(i, sectionOf[i.id] ?? .more, favourites: favourites))))
            }
        }
        let held = items.filter { sectionOf[$0.id] == .held }.sorted(by: newestFirst)
        if !held.isEmpty, !options.quiet || !options.fold {
            rows.append(FeedRow(id: "h:" + FeedSection.held.rawValue, kind: .section(.held, ids: held.map(\.id)),
                                fold: FeedSectionFold(folded: options.isFolded(.held), count: held.count, newest: held.first?.title)))
            if !options.isFolded(.held) { for i in held { rows.append(FeedRow(id: "i:\(i.id)", kind: .item(i, context(i, .held, favourites: favourites)))) } }
        }
        return rows
    }

    /// The tiers with every group closed or open, as before options existed (tests and callers that only fold).
    public static func build(_ items: [SocialItem], favourites: FeedFavourites, now: Date, expanded: Set<String>, fold: Bool = true) -> [FeedRow] {
        build(items, favourites: favourites, now: now, options: FeedListOptions(expanded: expanded, fold: fold))
    }

    /// Search: every word must appear in the title, source, author or summary (case and accents ignored); newest first.
    public static func search(_ items: [SocialItem], query: String, favourites: FeedFavourites) -> [FeedRow] {
        let words = query.split(whereSeparator: \.isWhitespace).map { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        guard !words.isEmpty else { return [] }
        let hits = items.filter { i in
            let hay = [i.title, i.sourceTitle, i.creator, i.gist].joined(separator: " ")
                .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            return words.allSatisfy { hay.contains($0) }
        }.sorted(by: newestFirst)
        guard !hits.isEmpty else { return [FeedRow(id: "empty:search", kind: .empty("Nothing in your feeds matches that."))] }
        return [FeedRow(id: "h:results", kind: .section(.results, ids: hits.map(\.id)))]
            + hits.map { FeedRow(id: "i:\($0.id)", kind: .item($0, context($0, .results, favourites: favourites))) }
    }
}

extension SocialItem {
    /// The source as shown: the feed's title, else the creator (items made outside the store).
    var sourceName: String { sourceTitle.isEmpty ? creator : sourceTitle }
}
