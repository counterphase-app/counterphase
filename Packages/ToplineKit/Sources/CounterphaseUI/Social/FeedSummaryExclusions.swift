// Automatic summaries switched off for a kind, a source or an account (9 December 2026; `SummaryExclusions` in
// CounterphaseCore). FeedStore applies the switch as items load (`summaryOff`). What it turns off: the item's gist
// (not shown, counted as tried, so neither the background pass nor the on-screen queue asks for one), and every other
// automatic model pass that would read the item (`SocialItem.automaticAIAllowed`): Favourites summaries and the
// Brief's overview, For you relevance scores, within-source verdicts, Topics, and Ask across feeds. What stays on:
// Ask about this item, which the reader asks on the item itself, and the item itself (it still shows in the feed,
// the Brief and Favourites, without a summary). The reader's `…` menu offers one toggle per scope; Settings → Feeds
// & Podcasts lists what is off.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseStore

public enum SummaryExclusionsStore {
    public static func load(from store: CounterphaseStore) -> SummaryExclusions {
        store.preference(SummaryExclusions.key, default: SummaryExclusions())
    }

    /// The same, inside a database read (FeedStore works on the database alone).
    static func load(_ db: Database) -> SummaryExclusions {
        guard let json = try? String.fetchOne(db, sql: "SELECT value FROM setting WHERE key = ?", arguments: [SummaryExclusions.key]),
              let e = try? JSONDecoder().decode(SummaryExclusions.self, from: Data(json.utf8)) else { return SummaryExclusions() }
        return e
    }

    public static func save(_ e: SummaryExclusions, to store: CounterphaseStore) throws {
        try store.setSetting(SummaryExclusions.key, json: e)
    }
}

/// One switch in the reader's `…` menu.
public struct SummaryToggle: Sendable, Hashable, Identifiable {
    public enum Scope: Sendable, Hashable {
        case type(SummaryContentType)
        case source(key: String, name: String)
        case author(key: String, name: String)
    }
    public var scope: Scope
    /// Summaries are off for this scope now.
    public var off: Bool

    public var id: String {
        switch scope {
        case .type: "type"
        case .source: "source"
        case .author: "author"
        }
    }

    /// "X posts", "The Verge", "@levelsio".
    public var label: String {
        switch scope {
        case .type(let t): t.title
        case .source(_, let name), .author(_, let name): name
        }
    }

    public var title: String { SummaryExclusions.menuTitle(off: off, label) }

    public func applied(to e: SummaryExclusions) -> SummaryExclusions {
        var e = e
        switch scope {
        case .type(let t): e.set(type: t, off: !off)
        case .source(let k, let n): e.set(source: k, name: n, off: !off)
        case .author(let k, let n): e.set(author: k, name: n, off: !off)
        }
        return e
    }
}

public enum SummaryScope {
    /// The item's kind for the switch. Nil for Grok research topics, whose whole text is Grok's summary.
    public static func type(_ i: SocialItem) -> SummaryContentType? {
        if i.isGrokFavourites || i.x?.post != nil || i.x?.person != nil { return .xPosts }
        if i.source == .grokResearch { return nil }
        switch i.kind {
        case .video: return .videos
        case .podcast: return .podcasts
        case .post: return .socialPosts
        case .newsletter: return .newsletters
        case .blog, .hackernews, .topic: return .articles
        }
    }

    /// The account or writer: "@handle" on X, else the item's writer when it is not just the source's own name.
    public static func author(_ i: SocialItem) -> (key: String, name: String)? {
        if let h = i.x?.post.map({ $0.kind == .repost ? ($0.repostedBy ?? $0.handle) : $0.handle }) ?? i.x?.person?.handle, !h.isEmpty {
            return ("@" + h, "@" + h)
        }
        let c = i.creator.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !c.isEmpty, SummaryExclusions.fold(c) != SummaryExclusions.fold(i.sourceTitle) else { return nil }
        return (c, c)
    }

    /// Every name an author switch could have been set by: the @handle(s) and the writer's name.
    static func authorKeys(_ i: SocialItem) -> [String] {
        var out = [i.creator]
        if let a = author(i) { out.append(a.key) }
        if let p = i.x?.post { out.append("@" + p.handle); if let by = p.repostedBy { out.append("@" + by) } }
        if let h = i.x?.person?.handle { out.append("@" + h) }
        return out
    }

    public static func excluded(_ i: SocialItem, by e: SummaryExclusions) -> Bool {
        !e.isEmpty && e.excludes(type: type(i), source: i.feedURL, authors: authorKeys(i))
    }

    /// Marks an excluded item: no gist shown, and none asked for.
    public static func apply(_ e: SummaryExclusions, to item: inout SocialItem) {
        guard excluded(item, by: e) else { return }
        item.summaryOff = true
        item.gist = ""
        item.gistTried = true
    }

    /// The reader's `…` switches for this item: its kind, its source, its account or writer. A source is left out
    /// for the X feed (one feed for every favourite: the kind says the same).
    public static func toggles(_ i: SocialItem, exclusions e: SummaryExclusions) -> [SummaryToggle] {
        var out: [SummaryToggle] = []
        let type = type(i)
        if let type { out.append(SummaryToggle(scope: .type(type), off: e.excludes(type: type))) }
        if type != .xPosts, !i.feedURL.isEmpty {
            let name = i.sourceTitle.isEmpty ? i.sourceName : i.sourceTitle
            out.append(SummaryToggle(scope: .source(key: i.feedURL, name: name), off: e.excludes(source: i.feedURL)))
        }
        if let a = author(i) { out.append(SummaryToggle(scope: .author(key: a.key, name: a.name), off: e.excludes(author: a.key))) }
        return out
    }
}

#if os(macOS)
import SwiftUI

/// Settings → Feeds & Podcasts: what has automatic summaries off, with a switch per kind and Turn on for each source
/// or account switched off from the reader.
struct SummaryExclusionsCard: View {
    @Environment(\.apPalette) private var p
    @Bindable var model: SettingsModel
    var tint: Color
    @State private var e = SummaryExclusions()

    var body: some View {
        GuidedCard {
            GuidedHeading("Automatic summaries", tint: tint)
            GuidedNote("Switch summaries off for a kind of item here, or for one source or account from an item's … menu. Those items still show but are never sent to AI on their own; Ask about this item always works.")
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 24), GridItem(.flexible(), spacing: 24)], alignment: .leading, spacing: 8) {
                ForEach(SummaryContentType.allCases, id: \.self) { t in
                    GuidedSwitchRow("Summarise \(t.title)", on: Binding(get: { !e.excludes(type: t) }, set: { on in change { $0.set(type: t, off: !on) } }))
                }
            }
            ForEach(e.sources, id: \.key) { s in row("Source", s.name) { change { $0.set(source: s.key, name: s.name, off: false) } } }
            ForEach(e.authors, id: \.key) { a in row("Account", a.name) { change { $0.set(author: a.key, name: a.name, off: false) } } }
        }
        .onAppear { e = SummaryExclusionsStore.load(from: model.store) }
    }

    private func row(_ kind: String, _ name: String, on: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Text(kind).font(.system(size: 12)).foregroundStyle(p.dim).frame(width: 64, alignment: .leading)
            Text(name).font(.system(size: 13.5)).foregroundStyle(p.ink).lineLimit(1)
            Spacer()
            QuietButton(title: "Turn on") { on() }.apHelp("Summarise \(name) again")
        }
    }

    private func change(_ edit: (inout SummaryExclusions) -> Void) {
        edit(&e)
        try? SummaryExclusionsStore.save(e, to: model.store)
        model.services.sourcesChanged(.feeds())
    }
}
#endif
