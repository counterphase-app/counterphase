// The Mail tab's freshness hierarchy, a port of `buildMail()` in tools/nc/ui/app.js:
// Still to do → New for you (3 cards, "N more new") → Recent (5 rows, "Show N more") → Earlier (one line)
// → Worth reading (rules revision 2: five rows, one per sender, under a week old, never in a count) → Held back by kind
// → Older than a week → Later. A feed stays short; everything else is one click away.

import Foundation
import CounterphaseCore
import CounterphaseStore

public enum MailSection: String, Sendable { case new, recent, reading, held }

/// A collapsible line: "Still to do", "2 more new", "Earlier", "Newsletters" and so on.
public struct MailGroup: Equatable, Sendable {
    public var cat: String
    public var label: String
    public var items: [MailItem]
    /// The quiet text after the label: a count summary, or the first few senders.
    public var peek: String
    public var showsCount: Bool
    public var hue: ChipHue
    public var open: Bool
    /// Some mail in it is unread.
    public var fresh: Bool { items.contains(where: \.unread) }
}

public struct MailRow: Identifiable, Equatable, Sendable {
    /// Where a row sits inside an opened group, so the rows join the group line into one card.
    public enum Attachment: Equatable, Sendable { case none, middle, last }

    public enum Kind: Equatable, Sendable {
        case head(MailSection, empty: String?)
        case group(MailGroup)
        /// Mail that matters, shown as a post.
        case card(MailItem)
        /// A one-line row; `why` adds the violet reason; `solo` makes it its own rounded card (Recent).
        case compact(MailItem, why: Bool, solo: Bool, attachment: Attachment)
    }

    public var id: String
    public var kind: Kind
    /// R2-A: older mail from the same sender and subject folded into this row's card ("2 updates · 15:19"), newest first.
    public var related: [MailItem] = []
    /// R2-A: the count a section header shows ("Held back · 12").
    public var count: Int = 0
    /// The Mail section this row is rendered under when built by `MailFeed.build` (nil for non-section groups like
    /// Still to do, Earlier, Older than a week, Later, or manually constructed rows).
    public var section: MailSection? = nil

    public var isSelectable: Bool { if case .head = kind { false } else { true } }
    /// A compact row can open in place (Space) to show its full summary; a card already shows it.
    public var isPeekable: Bool { if case .compact = kind { true } else { false } }

    public var item: MailItem? {
        switch kind {
        case .card(let it), .compact(let it, _, _, _): it
        default: nil
        }
    }

    public var group: MailGroup? { if case .group(let g) = kind { g } else { nil } }
}

public enum MailFeed {
    public static let caps = (newCards: 3, recentRows: 5, readingRows: 5)

    /// Worth reading's budget: the latest mail in that lane, one per sender, at most `cap`. Older than a week it has
    /// already left (its tier is then "Older than a week"); the rest wait under Held back by kind. An explicit Show
    /// rule for a single mail (`explicitShow`) bypasses the one-per-sender, `cap` and age limits so "Just this one"
    /// moves it out of Held back.
    public static func worthReading(_ items: [MailItem], cap: Int = caps.readingRows, frozen: [Int64: Tier] = [:]) -> [MailItem] {
        var seen = Set<String>(), out: [MailItem] = []
        var budgeted = 0
        let candidates = items.filter { item in
            let t = frozen[item.id] ?? item.tier
            guard item.lane == .worthReading && item.later == nil else { return false }
            if item.explicitShow { return t == .held || t == .heldOld }
            return !item.replied && t == .held
        }.sorted { $0.ts != $1.ts ? $0.ts > $1.ts : $0.id > $1.id }
        for i in candidates {
            let who = MailThreads.senderKey(i)
            if i.explicitShow {
                seen.insert(who)
                out.append(i)
            } else if i.explicitShowSource {
                guard !seen.contains(who) else { continue }
                seen.insert(who)
                out.append(i)
            } else {
                guard budgeted < cap, !seen.contains(who) else { continue }
                seen.insert(who)
                out.append(i)
                budgeted += 1
            }
        }
        return out
    }
    /// `matters.GROUPS`: the held-back kinds, in order.
    public static let heldKinds: [MailCategory] = [.newsletter, .notification, .promotion, .receipt, .delivery, .other]

    /// - Parameters:
    ///   - expanded: group keys (`cat`) that are open.
    ///   - frozen: tiers kept while the reader is open, so an opened mail keeps its place.
    ///   - conversations: per mail, its conversation (`MailThreads.conversationRoot`), so a thread is one row.
    /// Matters now with no mail account: what to do, beside an Open Settings → Accounts button (MailFeedList).
    public static let noAccountNote = "No mail account yet. Add one in Settings → Accounts."

    public static func build(items: [MailItem], expanded: Set<String>, frozen: [Int64: Tier] = [:],
                             conversations: [Int64: String] = [:], noAccount: Bool = false, sent: [MailItem] = [],
                             caps: (newCards: Int, recentRows: Int, readingRows: Int) = MailFeed.caps) -> [MailRow] {
        var rows: [MailRow] = []
        func tier(_ i: MailItem) -> Tier { frozen[i.id] ?? i.tier }

        func overflow(_ cat: String, _ label: String, _ list: [MailItem], peek: String?, why: Bool, section: MailSection? = nil) {
            guard !list.isEmpty else { return }
            let open = expanded.contains(cat)
            let showsCount = !(peek != nil && (label.contains("more") || label.contains("Show")))
            rows.append(MailRow(id: "g:" + cat, kind: .group(MailGroup(
                cat: cat, label: label, items: list, peek: peek ?? senders(list), showsCount: showsCount,
                hue: MailPresentation.groupHue(cat), open: open)), section: section))
            if open {
                for (n, i) in list.enumerated() {
                    rows.append(MailRow(id: "i:\(cat):\(i.id)", kind: .compact(i, why: why, solo: false,
                                                                         attachment: n == list.count - 1 ? .last : .middle),
                                        section: section))
                }
            }
        }

        let live = items.filter { $0.later == nil }
        let todo = live.filter(\.todo)
        overflow("todo", "Still to do", todo, peek: MailPresentation.todoPeek, why: true)

        // Same sender, same subject, within a day: one card. The card sits in the best tier any of its mail has.
        let rank: [Tier: Int] = [.new: 0, .recent: 1, .earlier: 2]
        var placed: [Tier: [MailThreads.Cluster]] = [:]
        for c in MailThreads.clusters(live.filter { rank[tier($0)] != nil }, conversations: conversations) {
            let best = c.all.map(tier).min { (rank[$0] ?? 9) < (rank[$1] ?? 9) } ?? tier(c.lead)
            placed[best, default: []].append(c)
        }
        func lead(_ c: MailThreads.Cluster, _ kind: MailRow.Kind, section: MailSection) {
            rows.append(MailRow(id: "i:\(c.lead.id)", kind: kind, related: c.earlier, section: section))
            guard !c.earlier.isEmpty, expanded.contains(MailFeed.threadKey(c.lead.id)) else { return }
            for (n, i) in c.earlier.enumerated() {
                rows.append(MailRow(id: "i:x\(c.lead.id):\(i.id)", kind: .compact(i, why: true, solo: false,
                                                                               attachment: n == c.earlier.count - 1 ? .last : .middle),
                                    section: section))
            }
        }

        let fresh = placed[.new] ?? []
        let emptyNew = fresh.isEmpty
            ? (items.isEmpty ? (noAccount ? noAccountNote : "The inbox is empty, or nothing has been fetched yet.") : "Nothing new needs you.")
            : nil
        rows.append(MailRow(id: "h:new", kind: .head(.new, empty: emptyNew), section: .new))
        for c in fresh.prefix(caps.newCards) { lead(c, .card(c.lead), section: .new) }
        let moreNew = fresh.dropFirst(caps.newCards).flatMap(\.all)
        overflow("newmore", "\(moreNew.count) more new", moreNew, peek: MailPresentation.needCount(moreNew), why: true, section: .new)

        let recent = placed[.recent] ?? []
        if !recent.isEmpty {
            rows.append(MailRow(id: "h:recent", kind: .head(.recent, empty: nil), section: .recent))
            for c in recent.prefix(caps.recentRows) { lead(c, .compact(c.lead, why: true, solo: true, attachment: .none), section: .recent) }
            let moreRecent = recent.dropFirst(caps.recentRows).flatMap(\.all)
            overflow("recentmore", "Show \(moreRecent.count) more", moreRecent, peek: "", why: true, section: .recent)
        }

        let earlier = (placed[.earlier] ?? []).flatMap(\.all)
        overflow("earlier", "Earlier", earlier, peek: MailPresentation.earlierPeek(earlier), why: true)
        // Sent (7 December 2026): what you sent lately, quiet and collapsed under Earlier. Never unread, never counted.
        overflow(sentGroup, "Sent", sent, peek: MailFeed.recipients(sent), why: false)

        let reading = worthReading(live, cap: caps.readingRows, frozen: frozen)
        let shownReading = Set(reading.map(\.id))
        if !reading.isEmpty {
            rows.append(MailRow(id: "h:reading", kind: .head(.reading, empty: nil), section: .reading))
            let explicit = reading.filter { $0.explicitShow }
            let restReading = reading.filter { !$0.explicitShow }
            let remainingCap = max(0, caps.readingRows - explicit.count)
            let readingShown = (explicit + Array(restReading.prefix(remainingCap)))
                .sorted { $0.ts != $1.ts ? $0.ts > $1.ts : $0.id > $1.id }
            for i in readingShown {
                rows.append(MailRow(id: "i:\(i.id)", kind: .compact(i, why: true, solo: true, attachment: .none), section: .reading))
            }
            let readingShownIDs = Set(readingShown.map(\.id))
            let readingMore = reading.filter { !readingShownIDs.contains($0.id) }
            if !readingMore.isEmpty {
                let key = "reading-more"
                let open = expanded.contains(key)
                rows.append(MailRow(id: "g:" + key, kind: .group(MailGroup(cat: key, label: "More worth reading", items: readingMore,
                                                                           peek: senders(readingMore), showsCount: true, hue: .violet, open: open)),
                                    section: .reading))
                if open {
                    for (n, i) in readingMore.enumerated() {
                        rows.append(MailRow(id: "i:\(key):\(i.id)", kind: .compact(i, why: true, solo: false,
                                                                                   attachment: n == readingMore.count - 1 ? .last : .middle),
                                            section: .reading))
                    }
                }
            }
        }

        var first = true
        let kinds = heldKinds.map(\.rawValue) + ["older", "later"]
        for g in kinds {
            let list: [MailItem] = switch g {
            case "later": items.filter { $0.later != nil }
            case "older": live.filter { tier($0) == .heldOld && !shownReading.contains($0.id) }
            default: live.filter { tier($0) == .held && $0.category.rawValue == g && !shownReading.contains($0.id) }
            }
            guard !list.isEmpty else { continue }
            if first {
                let held = items.filter { $0.later != nil }.count
                    + live.filter { (tier($0) == .held || tier($0) == .heldOld) && !shownReading.contains($0.id) }.count
                rows.append(MailRow(id: "h:rest", kind: .head(.held, empty: nil), count: held, section: .held))
                first = false
            }
            let groupSection: MailSection? = (g == "older" || g == "later") ? nil : .held
            let label = g == "older" ? "Older than a week" : MailPresentation.groupLabel(g)
            let open = expanded.contains(g)
            rows.append(MailRow(id: "g:" + g, kind: .group(MailGroup(cat: g, label: label, items: list, peek: senders(list),
                                                                    showsCount: true, hue: MailPresentation.groupHue(g), open: open)),
                                section: groupSection))
            if open {
                for (n, i) in list.enumerated() {
                    rows.append(MailRow(id: "i:\(g):\(i.id)", kind: .compact(i, why: false, solo: false,
                                                                         attachment: n == list.count - 1 ? .last : .middle),
                                        section: groupSection))
                }
            }
        }
        return rows
    }

    // MARK: By topic, By sender (0.1.2)

    /// The organised groups' key prefix; they start open, and their key in `expanded` means closed.
    public static let organizedPrefix = "org:"

    /// A mail's topic when Mail is organised by topic: its kind of bulk mail (Newsletters, Receipts, …), "People" for
    /// mail from people, otherwise nil (Other).
    public static func topic(_ i: MailItem) -> String? {
        if i.category != .other { return MailPresentation.groupLabel(i.category.rawValue) }
        return i.kind == .people ? "People" : nil
    }

    /// Mail as one open group per topic or per sender: Still to do first (as in the tiers), then the groups newest
    /// first (newest mail first inside), Other last, then Later. Every row is a group line or a compact row, so the
    /// keys, selection and archive work as in the tiers.
    public static func organized(items: [MailItem], mode: MailOrganizationMode, expanded: Set<String>, noAccount: Bool = false) -> [MailRow] {
        guard mode != .importantRecent else { return build(items: items, expanded: expanded, noAccount: noAccount) }
        let live = items.filter { $0.later == nil }
        var rows: [MailRow] = []
        func group(_ cat: String, _ label: String, _ list: [MailItem], open: Bool, hue: ChipHue) {
            guard !list.isEmpty else { return }
            rows.append(MailRow(id: "g:" + cat, kind: .group(MailGroup(cat: cat, label: label, items: list, peek: senders(list),
                                                                      showsCount: true, hue: hue, open: open))))
            guard open else { return }
            for (n, i) in list.enumerated() {
                rows.append(MailRow(id: "i:\(cat):\(i.id)", kind: .compact(i, why: true, solo: false,
                                                                     attachment: n == list.count - 1 ? .last : .middle)))
            }
        }
        group("todo", "Still to do", live.filter(\.todo), open: expanded.contains("todo"), hue: MailPresentation.groupHue("todo"))
        let rest = live.filter { !$0.todo }
        if rest.isEmpty, items.isEmpty {
            rows.append(MailRow(id: "h:new", kind: .head(.new, empty: noAccount ? noAccountNote : "The inbox is empty, or nothing has been fetched yet."),
                                section: .new))
        }
        let byTopic = mode == .byTopic
        let groups = OrganizedGroups.group(rest, name: { (i: MailItem) -> String? in byTopic ? topic(i) : i.from },
                                           date: { (i: MailItem) -> Timestamp in i.ts }, tie: { (i: MailItem) -> Int64 in i.id })
        for g in groups {
            let cat = organizedPrefix + mode.rawValue + ":" + g.key
            group(cat, g.label, g.items, open: !expanded.contains(cat), hue: g.key == OrganizedGroups.otherKey ? .grey : FeedTheme.hue(for: g.label))
        }
        group("later", MailPresentation.groupLabel("later"), items.filter { $0.later != nil }, open: expanded.contains("later"),
              hue: MailPresentation.groupHue("later"))
        return rows
    }

    /// The Sent section's group key; its rows open beyond the list (`MailViewModel.activate`).
    public static let sentGroup = "sent"
    /// The Sent section: the last 14 days, at most 30.
    public static let sentDays = 14
    public static let sentLimit = 30

    /// "Claire, Sam, Studio North…": the first few people mail was sent to.
    static func recipients(_ list: [MailItem]) -> String {
        var names: [String] = []
        for i in list {
            let who = i.from.hasPrefix("To ") ? String(i.from.dropFirst(3)) : i.from
            if !names.contains(who) { names.append(who) }
            if names.count == 4 { break }
        }
        return names.joined(separator: ", ")
    }

    /// One stored sent message as a Sent row: "To <recipient>", the subject, its first line. Opens read-only.
    public static func sentItem(_ r: AttributedMailRow) -> MailItem {
        let to = r.toAddrs.split(separator: " ").map(String.init)
        let who = (to.first ?? "someone") + (to.count > 1 ? ", +\(to.count - 1)" : "")
        var it = MailItem(id: r.id, mid: r.mid, account: r.account, from: "To " + who, addr: to.first ?? "",
                          subject: r.subject.isEmpty ? "(no subject)" : r.subject, ts: r.ts, unread: false, inbox: false,
                          snippet: r.line, tier: .heldOld, lane: .held)
        it.mine = true
        it.toLine = r.toAddrs
        return it
    }

    /// The expanded-set key for a card's folded mail.
    public static func threadKey(_ leadID: Int64) -> String { "x:\(leadID)" }

    /// The first four distinct senders.
    static func senders(_ list: [MailItem]) -> String {
        var names: [String] = []
        for i in list where !names.contains(i.from) {
            names.append(i.from)
            if names.count == 4 { break }
        }
        return names.joined(separator: ", ")
    }
}
