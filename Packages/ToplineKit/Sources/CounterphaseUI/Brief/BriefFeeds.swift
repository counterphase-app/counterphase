// From your feeds (3 December 2026; Marc: "any feed or agent items we think the user will care about need to show on
// the Brief as soon as they come in", then "only what is relevant and important"). A calm, capped section of the feed
// items worth the Brief, each with its reason, grouped by what you do with it (FeedUse: To watch, To read, To listen,
// Posts; Messages never reach the Brief).
//
// The bar is higher than Feeds' For you, so a quiet day shows little or nothing:
//   - scored by the model: a 3, or a 2 that is also from a favourite, mentions what you know (a lift) or comes from a
//     source or topic you have shown you read (learned weight at least `learnedLift`); never what you have shown you skip;
//   - not scored yet, or no model: a favourite source or writer, or a knowledge lift (an interest alone is not enough);
//   - a trending topic that touches what you care about brings its best item only when that item scored 2 or more.
//
// Never held-back items (adverts, beyond a feed's weekly budget), items already seen, covered elsewhere or older than
// Feeds' New window, and never Telegram (its terms keep it to Feeds). At most two from one source, `cap` in all.
// Pure and deterministic over the same signals Feeds' tiers use (FeedRanking.swift), including the model's stored
// relevance scores and what was learned; no model call here. The items come from the Feeds model in memory, so a fetch
// that stores new items reaches the Brief through the "items arrived" signal (Runtime/ItemArrivals.swift).

import SwiftUI
import CounterphaseCore

/// One feed item on the Brief, with why it is there.
public struct BriefFeedPick: Identifiable, Sendable, Hashable {
    public enum Why: String, Sendable, Hashable { case favourite, lift, interest, trending, model }
    public var item: SocialItem
    public var why: Why
    /// The chip: the model's reason, "Favourite source", "Mentions Rowan Vale", "Trending: Heat pumps".
    public var reason: String
    public var id: Int64 { item.id }
    /// What you do with it: the heading it sits under.
    public var use: FeedUse { FeedUse.of(item) }
    /// "12 min", "4 min read", or nil when unknown.
    public var length: String? { FeedUse.length(item) }

    public init(item: SocialItem, why: Why, reason: String) { self.item = item; self.why = why; self.reason = reason }
}

/// Picks under one heading.
public struct BriefFeedGroup: Identifiable, Sendable, Hashable {
    public var use: FeedUse
    public var picks: [BriefFeedPick]
    public var id: String { use.rawValue }
}

public enum BriefFeedPicks {
    /// Items in the section (`[brief.caps] feeds` overrides it).
    public static let cap = 4
    /// Items from one source.
    public static let perSource = 2
    /// A model 2 reaches the Brief when what was learned about its source or topic is at least this.
    public static let learnedLift = 0.5
    /// Below this learned weight (you skip its source or topic) nothing reaches the Brief.
    public static let learnedSkip = -0.5
    /// A favourite ranks a whole step up: a favourite's 2 stands with a 3.
    static let favouriteBonus = 1.0

    /// New, not held back, not Telegram.
    public static func eligible(_ i: SocialItem, favourites: FeedFavourites, now: Date, learning: FeedLearning = .none) -> Bool {
        guard FeedRanking.isNew(i, now: now), FeedRanking.section(i, favourites: favourites, now: now, learning: learning) != .held else { return false }
        switch i.source {
        case .telegramChannel, .telegramMessages: return false
        case .standard, .grokResearch: return true
        }
    }

    /// Relevant and important enough for the Brief (the bar above).
    public static func worthy(_ i: SocialItem, favourites: FeedFavourites, learning: FeedLearning = .none) -> Bool {
        // More in the Brief (a Brief rule) is enough on its own.
        if i.taught?.effect == .more { return true }
        let learned = FeedRanking.learned(i, learning)
        guard learned > learnedSkip else { return false }
        let favourite = favourites.contains(i)
        guard let score = i.relevance else { return favourite || i.lift != nil }
        if score >= 3 { return true }
        return score == 2 && (favourite || i.lift != nil || learned >= learnedLift)
    }

    /// A trending topic touches your interests when one of its items is from a favourite or carries a lift or interest.
    static func touches(_ t: FeedTopic, byID: [Int64: SocialItem], favourites: FeedFavourites, learning: FeedLearning = .none) -> Bool {
        t.itemIDs.contains { id in byID[id].map { favourites.contains($0) || FeedRanking.isPick($0, learning: learning) } ?? false }
    }

    /// Best first: the model's score, what was learned and the lift (For you's rank), a favourite a step up.
    static func order(_ favourites: FeedFavourites, _ learning: FeedLearning) -> (SocialItem, SocialItem) -> Bool {
        { a, b in
            let ra = FeedRanking.rank(a, learning: learning) + (favourites.contains(a) ? favouriteBonus : 0)
            let rb = FeedRanking.rank(b, learning: learning) + (favourites.contains(b) ? favouriteBonus : 0)
            if abs(ra - rb) > 1e-9 { return ra > rb }
            return FeedRanking.byLift(a, b)
        }
    }

    /// The chip and the reason kind: the model's reason first when it gave one; else the favourite, the lift or the
    /// interest.
    static func explain(_ i: SocialItem, favourites: FeedFavourites) -> (BriefFeedPick.Why, String) {
        let favourite = favourites.contains(i)
        let fallback = FeedRanking.reason(i, favourites: favourites)
        if let t = i.taught, t.effect == .more { return (.model, t.why) }
        if let model = FeedRanking.modelReason(i) { return (favourite ? .favourite : i.lift != nil ? .lift : .model, model) }
        if favourite {
            let writer = favourites.isAuthor(i) && !favourites.isSource(i) && FeedFavourites.fold(i.creator) != FeedFavourites.fold(i.sourceTitle)
            return (.favourite, writer ? "Favourite writer" : "Favourite source")
        }
        if let lift = i.lift { return (.lift, lift.text) }
        if let interest = i.interest { return (.interest, "Touches on " + interest) }
        return (.model, fallback ?? "Picked for you")
    }

    public static func pick(_ items: [SocialItem], favourites: FeedFavourites, topics: [FeedTopic] = [], now: Date,
                            cap: Int = cap, learning: FeedLearning = .none) -> [BriefFeedPick] {
        guard cap > 0 else { return [] }
        let live = items.filter { eligible($0, favourites: favourites, now: now, learning: learning) }
        guard !live.isEmpty else { return [] }
        var candidates: [BriefFeedPick] = []
        for i in live.filter({ worthy($0, favourites: favourites, learning: learning) }).sorted(by: order(favourites, learning)) {
            let (why, reason) = explain(i, favourites: favourites)
            candidates.append(BriefFeedPick(item: i, why: why, reason: reason))
        }
        let byID = Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let liveByID = Dictionary(live.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var taken = Set(candidates.map(\.id))
        for t in topics where t.itemIDs.count >= 2 && touches(t, byID: byID, favourites: favourites, learning: learning) {
            let best = t.itemIDs.compactMap { liveByID[$0] }
                .filter { !taken.contains($0.id) && ($0.relevance ?? 0) >= 2 && FeedRanking.learned($0, learning) > learnedSkip }
                .sorted(by: order(favourites, learning)).first
            guard let best else { continue }
            taken.insert(best.id)
            candidates.append(BriefFeedPick(item: best, why: .trending, reason: "Trending: " + t.name))
        }
        // The article and the YouTube item can both qualify. Keep the best position either earned
        // and show the native video card with its playback metadata.
        var nativeVideos: [String: BriefFeedPick] = [:]
        for c in candidates where c.item.kind == .video {
            if let id = FeedUse.youtubeID(c.item), nativeVideos[id] == nil { nativeVideos[id] = c }
        }
        var takenVideos: Set<String> = []
        var out: [BriefFeedPick] = []
        var perSourceCount: [String: Int] = [:]
        for candidate in candidates {
            let c: BriefFeedPick
            if let id = FeedUse.youtubeID(candidate.item) {
                guard takenVideos.insert(id).inserted else { continue }
                c = nativeVideos[id] ?? candidate
            } else {
                c = candidate
            }
            let source = FeedFavourites.fold(c.item.sourceName)
            guard perSourceCount[source, default: 0] < perSource else { continue }
            perSourceCount[source, default: 0] += 1
            out.append(c)
            if out.count == cap { break }
        }
        return out
    }

    /// The picks under their headings, only the headings with items, in the order of each heading's best pick.
    public static func grouped(_ picks: [BriefFeedPick]) -> [BriefFeedGroup] {
        var groups: [BriefFeedGroup] = []
        for p in picks {
            let use = p.use
            if let n = groups.firstIndex(where: { $0.use == use }) { groups[n].picks.append(p) }
            else { groups.append(BriefFeedGroup(use: use, picks: [p])) }
        }
        return groups
    }
}

// MARK: - The section

/// "From your feeds": up to `cap` rows; each opens in the Feeds reader, and on hover offers Save (Reading list), Archive
/// and Dismiss. Archive and Dismiss go through the Feeds model, so Feeds shows the same at once.
struct BriefFeedsSection: View {
    @Environment(\.apPalette) private var p
    var model: BriefModel
    var picks: [BriefFeedPick]
    var now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ClearableHeader(model: model, section: .feeds(nil)) {
                SectionHeader(icon: .social, title: "From your feeds", subtitle: BriefText.feedsSubtitle(picks), tint: p.world,
                              link: "Feeds", onLink: { model.openOutThere() })
            }
            VStack(alignment: .leading, spacing: 12) {
                ForEach(BriefFeedPicks.grouped(picks)) { group in
                    VStack(alignment: .leading, spacing: 6) {
                        ClearableHeader(model: model, section: .feeds(group.use)) {
                            BriefFeedHeading(use: group.use)
                        }
                        ForEach(group.picks) { pick in
                            let rowID = BriefModel.feedPickID(pick.item.id)
                            BriefFeedRow(pick: pick, now: now, selected: model.selectedID == rowID,
                                         onSelect: { model.select(rowID) },
                                         open: { model.openFeed(pick) }, save: { model.saveFeed(pick) },
                                         archive: { model.archiveFeed(pick) }, dismiss: { model.dismissFeed(pick) },
                                         hovered: { on in
                                             if on { model.hoveredFeedID = pick.id } else if model.hoveredFeedID == pick.id { model.hoveredFeedID = nil }
                                         })
                                .id(rowID)
                                .transition(.opacity)
                        }
                    }
                }
            }
        }
    }
}

enum BriefFeedCopy { static let hideTitle = "Hide from Brief" }

/// A Brief feed row's right-click menu: Open in Feeds, Read later, then Hand to agent and Add task, then Archive and
/// Hide from Brief, then More or Less like this (the Brief's own rules).
struct BriefFeedRowMenu<Agents: View>: View {
    @Environment(\.feedbackCenter) private var center
    var item: SocialItem
    var open: () -> Void
    var save: () -> Void
    var archive: () -> Void
    var dismiss: () -> Void
    @ViewBuilder var agents: Agents

    var body: some View {
        Button("Open in Feeds", action: open)
        Button(SavedDraft.kind(item).saveLabel, action: save)
        Divider()
        agents
        Divider()
        Button("Archive", action: archive)
        Button(BriefFeedCopy.hideTitle, action: dismiss)
        if let center {
            Divider()
            let subject = item.ruleSubject(.brief)
            Button("More like this") { center.give(.more, on: subject, anchor: "brief:f:\(item.id)") }
            Button("Less like this") { center.give(.less, on: subject, anchor: "brief:f:\(item.id)") }
        }
    }
}

/// "To watch", "To read": a small heading over the picks of one kind.
struct BriefFeedHeading: View {
    @Environment(\.apPalette) private var p
    var use: FeedUse

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: use.symbol).font(.system(size: 10, weight: .semibold))
            Text(use.heading).font(.system(size: 11.5, weight: .semibold))
        }
        .foregroundStyle(p.dim)
        .padding(.leading, 2)
        .apHelp(use.help)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(use.heading))
        .accessibilityAddTraits(.isHeader)
    }
}

struct BriefFeedRow: View {
    @Environment(\.apPalette) private var p
    @Environment(\.podcastPlayer) private var podcast
    @State private var hover = false
    @State private var expanded = false
    var pick: BriefFeedPick
    var now: Date
    var selected: Bool = false
    var onSelect: () -> Void = {}
    var open: () -> Void
    var save: () -> Void
    var archive: () -> Void
    var dismiss: () -> Void
    /// The pointer came or went: ⇧A then hands this row over.
    var hovered: (Bool) -> Void = { _ in }

    private var item: SocialItem { pick.item }
    private var tint: Color { pick.why == .favourite ? ChipHue.amber.color(p) : p.voice }
    /// "12 min · 2h": how long it takes, where known, then its age.
    private var meta: String {
        // A started episode says what is left ("32 min left") in place of its length (podcast player §1).
        let left = PodcastEpisodeRef.feed(item).flatMap { ep in podcast.flatMap { $0.timeText(ref: ep.ref, duration: ep.duration) } }
        return [left ?? pick.length, AgeText.short(item.published, now: now)].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            SourceIconView(host: item.iconHost, name: item.sourceName, hue: FeedTheme.hue(for: item.sourceName), size: 26)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(item.sourceName).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.text).lineLimit(1)
                    if FeedFavourites.fold(item.creator) != FeedFavourites.fold(item.sourceName), !item.creator.isEmpty {
                        Text("· " + item.creator).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if hover || selected {
                        // The hover set (7 December 2026): Read later and Hand to agent. Archive, Hide from Brief and
                        // More / Less like this are in right-click.
                        HStack(spacing: 4) {
                            // To listen: Play leads the hover set (podcast player §1). Playing from here does not save.
                            if let podcast, let ep = PodcastEpisodeRef.feed(item) {
                                let spec = PodcastCommands.play(ep, player: podcast, tint: p.world)
                                PillButton(podcast.isPlaying(ep.ref) ? "Pause" : "Play", symbol: spec.symbol, primary: p.world, compact: true,
                                           help: spec.help, action: spec.action)
                            }
                            PillButton("Open", compact: true, help: "Open in Feeds (↩)", action: open)
                            PillButton("Archive", symbol: "archivebox", compact: true,
                                       help: "Archive in Feeds and teach Counterphase (E) · Z to undo", action: archive)
                            PillButton(SavedDraft.kind(item).saveLabel, compact: true, action: save)
                            KnowledgeHandOverButton(.feed(pick))     // R4: one click to an agent (⇧A while the pointer is here)
                            RuleThumbs(subject: item.ruleSubject(.brief), anchor: "brief:f:\(item.id)", tint: p.world)
                        }
                        .fixedSize()
                    }
                    Text(meta).font(APType.time).foregroundStyle(p.faint).fixedSize()
                }
                .frame(minHeight: 20)
                Text(item.title)
                    .font(.system(size: 14, weight: .semibold)).foregroundStyle(p.ink)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                reasonChip
                summaryPreview
                FeedbackBarSlot(anchor: "brief:f:\(item.id)").padding(.top, 4)
                HandoverSlot(.feed(pick), density: .compact, insets: EdgeInsets(top: 6, leading: 0, bottom: 0, trailing: 0))
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 10).padding(.horizontal, 14)
        .contentShape(Rectangle())
        .rowSurface(RowShape(kind: .solo), selected: selected, palette: p)
        .onTapGesture(count: 2, perform: open)
        .onTapGesture {
            onSelect()
            withAnimation(.easeOut(duration: 0.15)) { expanded.toggle() }
        }
        .onHover { hover = $0; hovered($0) }
        .onDisappear { hovered(false) }
        .contextMenu { BriefFeedRowMenu(item: item, open: open, save: save, archive: archive, dismiss: dismiss) { KnowledgeHandOverMenuItem(.feed(pick)); TaskAddMenuItem(.feed(pick)) } }
        .help(expanded ? "Click to fold · double-click or press ↩ to open in Feeds" : "Click to preview · double-click or press ↩ to open in Feeds")
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(item.sourceName): \(item.title). \(pick.reason)" + (pick.length.map { ". " + $0 } ?? "")))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityAction(named: Text("Open in Feeds"), open)
        .accessibilityAction(named: Text(SavedDraft.kind(item).saveLabel), save)
        .accessibilityAction(named: Text("Archive"), archive)
        .accessibilityAction(named: Text(BriefFeedCopy.hideTitle), dismiss)
    }

    @ViewBuilder private var summaryPreview: some View {
        if !item.gist.isEmpty {
            Text(item.gist)
                .font(.system(size: 12.5))
                .foregroundStyle(expanded ? p.text : p.dim)
                .lineLimit(expanded ? nil : 1)
                .fixedSize(horizontal: false, vertical: true)
                .help(item.gist)
        }
        if expanded {
            let excerpt = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !excerpt.isEmpty, excerpt != item.gist {
                Text(String(excerpt.prefix(420)))
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.dim)
                    .lineLimit(6)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, item.gist.isEmpty ? 0 : 2)
            }
        }
    }

    private var reasonChip: some View {
        HStack(spacing: 4) {
            switch pick.why {
            case .favourite: Image(systemName: "star.fill").font(.system(size: 8.5))
            case .trending: Image(systemName: "flame").font(.system(size: 9))
            case .lift, .interest, .model: WaveMark(bars: tint, slash: tint, cut: false).frame(width: 10, height: 10)
            }
            Text(pick.reason).font(.system(size: 11, weight: .semibold)).lineLimit(1).truncationMode(.tail)
        }
        .foregroundStyle(tint)
        .padding(.horizontal, 7).padding(.vertical, 1.5)
        .background(Capsule().fill(tint.opacity(0.13)))
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .help(pick.reason)
    }
}
