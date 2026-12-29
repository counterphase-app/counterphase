// Held back, since you last looked (owner, 4 December 2026): "On the Brief and Mail page we need a very discreet
// indicator that tells the user how many new/unviewed emails are in Held back. A non-distracting but present cue that
// the user HAS received mail, but the app thinks it isn't relevant."
//
// What is counted is mail Counterphase itself held back (the Held back kinds) that arrived after one per-Mac watermark,
// `heldSeenAt`, and is still there: not archived, hidden, handled, put in Later or in Junk. The running total keeps
// growing and turns into noise; this count resets when you look, so it stays meaningful. The watermark moves when Held
// back has really been seen in Mail: its header on screen for about a second, a held group opened, the cue clicked, or
// Archive all / Hide. Opening the Brief never moves it.
//
// `HeldCue` is the one source of the count and its words, so the Mail cue and the Brief line always agree. It is built
// from the Mail list's own Held back groups (already in memory), never from a database query per redraw.

import Foundation
import Observation
import CounterphaseCore

/// The new held-back mail and its words. Pure, so it is tested.
public struct HeldCue: Equatable, Sendable {
    /// One held-back kind and how many new mails it has.
    public struct Kind: Equatable, Sendable {
        public var category: MailCategory
        public var count: Int
    }

    /// The new mail, newest first.
    public var ids: [Int64]
    /// Per kind, most first (ties in Held back's own order).
    public var kinds: [Kind]
    /// How many look written by a person (the safety valve for a wrong call).
    public var people: Int

    public static let none = HeldCue(ids: [], kinds: [], people: 0)

    public var count: Int { ids.count }
    /// Never "0 held back": nothing shows at 0.
    public var shows: Bool { count > 0 }

    // MARK: Counting

    /// The Held back kinds the Categoriser and the lanes put there (not "Older than a week", not Later).
    static let kindKeys = Set(MailFeed.heldKinds.map(\.rawValue))

    /// From the Mail list's groups (`MailFeed.build`): the mail in the Held back kinds that arrived after `since`.
    public static func compute(groups: [MailGroup], since: Date) -> HeldCue {
        let after = since.timeIntervalSince1970
        var found: [MailItem] = []
        var seen = Set<Int64>()
        for g in groups where kindKeys.contains(g.cat) {
            for i in g.items where counts(i, after: after) && !seen.contains(i.id) {
                seen.insert(i.id)
                found.append(i)
            }
        }
        return make(found)
    }

    /// The same count from a list of mail, through the same Held back groups the Mail list builds.
    public static func compute(items: [MailItem], since: Date) -> HeldCue {
        compute(groups: MailFeed.build(items: items, expanded: []).compactMap(\.group), since: since)
    }

    /// Still in Held back as Counterphase put it there, and newer than the watermark. Later and handled mail (replied,
    /// pinned, still to do) and Junk are left out.
    static func counts(_ i: MailItem, after: TimeInterval) -> Bool {
        TimeInterval(i.ts) > after && i.inbox && i.later == nil && !i.replied && !i.pinned && !i.todo && !isJunk(i)
    }

    static func isJunk(_ i: MailItem) -> Bool {
        guard let folder = i.folder?.lowercased() else { return false }
        return folder.contains("junk") || folder.contains("spam")
    }

    /// Written by a person, as far as the sorting knows: the people family, not a list, not a kind of bulk mail.
    static func fromPerson(_ i: MailItem) -> Bool { i.kind == .people && i.category == .other && !i.bulk }

    static func make(_ found: [MailItem]) -> HeldCue {
        let sorted = found.sorted { $0.ts != $1.ts ? $0.ts > $1.ts : $0.id > $1.id }
        var kinds: [Kind] = []
        for c in MailFeed.heldKinds {
            let n = found.lazy.filter { $0.category == c }.count
            if n > 0 { kinds.append(Kind(category: c, count: n)) }
        }
        // Most first; the sort is stable, so ties keep Held back's order.
        kinds = kinds.enumerated().sorted { $0.element.count != $1.element.count ? $0.element.count > $1.element.count : $0.offset < $1.offset }
            .map(\.element)
        return HeldCue(ids: sorted.map(\.id), kinds: kinds, people: found.filter(fromPerson).count)
    }

    // MARK: Words

    /// "7", or "99+" above 99.
    public var countText: String { count > 99 ? "99+" : "\(count)" }

    /// The Mail cue: "7 held back"; nil at 0.
    public var label: String? { shows ? "\(countText) held back" : nil }

    /// Screen readers: "7 new held back, Show".
    public var accessibilityLabel: String { "\(countText) new held back, Show" }

    /// The hover sentence, the same on both pages: "7 arrived since you last looked: 4 newsletters, 2 notifications,
    /// 1 other. Counterphase thinks they can wait. One is from a person."
    public var help: String {
        guard shows else { return "" }
        let list = kinds.map { Self.counted($0.category, $0.count) }.joined(separator: ", ")
        var s = "\(countText) arrived since you last looked: \(list). Counterphase thinks \(count == 1 ? "it" : "they") can wait."
        if let p = peopleSentence { s += " " + p }
        return s
    }

    /// "One is from a person." The mistake worth catching, said plainly.
    public var peopleSentence: String? {
        switch people {
        case 0: nil
        case 1: count == 1 ? "It is from a person." : "One is from a person."
        default: people == count ? "All \(people) are from people." : "\(people) are from people."
        }
    }

    /// The Brief: "Also held back · 7 since this morning".
    public func briefLead(since: String) -> String { "Also held back · \(countText) \(since)" }

    /// The Brief's tail naming the top one or two kinds: "mostly newsletters", "newsletters and notifications",
    /// "newsletters, notifications and more", "all receipts", "a newsletter".
    public var kindsTail: String? {
        guard let top = kinds.first else { return nil }
        if count == 1 { return Self.single(top.category) }
        if kinds.count == 1 { return "all " + Self.plural(top.category) }
        if top.count * 2 > count { return "mostly " + Self.plural(top.category) }
        if kinds.count == 2 { return Self.plural(top.category) + " and " + Self.plural(kinds[1].category) }
        return Self.plural(top.category) + ", " + Self.plural(kinds[1].category) + " and more" 
    }

    /// The Brief's "1 from a person", in a touch stronger ink.
    public var peopleTail: String? {
        switch people {
        case 0: nil
        case 1: "1 from a person"
        default: "\(people) from people"
        }
    }

    /// "4 newsletters", "a newsletter", "1 other".
    static func counted(_ c: MailCategory, _ n: Int) -> String {
        if c == .other { return "\(n) other" }
        return n == 1 ? single(c) : "\(n) \(plural(c))"
    }

    static func single(_ c: MailCategory) -> String {
        switch c {
        case .newsletter: "a newsletter"
        case .notification: "a notification"
        case .promotion: "a promotion"
        case .receipt: "a receipt"
        case .delivery: "a delivery update"
        case .other: "other mail"
        }
    }

    static func plural(_ c: MailCategory) -> String {
        switch c {
        case .newsletter: "newsletters"
        case .notification: "notifications"
        case .promotion: "promotions"
        case .receipt: "receipts"
        case .delivery: "delivery updates"
        case .other: "other mail"
        }
    }

    /// From the watermark, plain and short: "since this morning", "since 14:10", "since yesterday", "since Tuesday",
    /// then "since 28 November".
    public static func since(_ mark: Date, now: Date, calendar: Calendar) -> String {
        if calendar.isDate(mark, inSameDayAs: now) || mark > now {
            let hour = calendar.component(.hour, from: mark)
            if hour < 12 { return "since this morning" }
            return "since " + String(format: "%02d:%02d", hour, calendar.component(.minute, from: mark))
        }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: mark), to: calendar.startOfDay(for: now)).day ?? 0
        if days == 1 { return "since yesterday" }
        let f = DateFormatter()
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = days < 7 ? "EEEE" : "d MMMM"
        return "since " + f.string(from: mark)
    }
}

/// The watermark and the cue, kept by the Mail list (`MailViewModel.heldCue`) and read by the Brief.
@MainActor @Observable
public final class HeldCueModel {
    /// The count and its words, recomputed whenever the Mail list is laid out again.
    public private(set) var cue = HeldCue.none
    /// The watermark: held mail after it is new.
    public private(set) var seenAt: Date
    /// The mail that was new when the watermark last moved, still marked (a dot, "· 3 new") so you can see which they
    /// were, until you leave Mail or the watermark moves past newer mail.
    public private(set) var marked: Set<Int64> = []
    /// Held back's header is on screen in Mail now: the Mail cue would repeat it, so it hides.
    public private(set) var headerOnScreen = false
    /// Bumped to scroll Mail's list to Held back; `scrollPending` until the list has done it.
    public private(set) var scrollRequest = 0
    public private(set) var scrollPending = false

    /// Where the watermark is kept on this Mac (no sync); nil keeps it in memory (tests, fixtures).
    @ObservationIgnored public private(set) var defaults: UserDefaults?
    @ObservationIgnored public var now: @MainActor () -> Date
    /// How long the header must stay on screen to count as seen.
    @ObservationIgnored public var seenDelay: Double = 1
    /// The wait itself (tests replace it).
    @ObservationIgnored public var pause: @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    /// The header's pending "seen", so tests can wait for it.
    @ObservationIgnored public private(set) var pendingSeen: Task<Void, Never>?
    @ObservationIgnored private var groups: [MailGroup] = []

    public static let key = "counterphase.mail.heldSeenAt"

    /// A new watermark starts now, so a new user never sees "2,300 held back".
    public init(now: @escaping @MainActor () -> Date = { Date() }) {
        self.now = now
        seenAt = now()
    }

    /// Keeps the watermark in `defaults`: read back, or set to now the first time.
    public func use(_ defaults: UserDefaults) {
        self.defaults = defaults
        if let saved = defaults.object(forKey: Self.key) as? Date {
            seenAt = saved
        } else {
            defaults.set(seenAt, forKey: Self.key)
        }
        recompute()
    }

    /// Sets the watermark (fixtures, snapshots, tests).
    public func reset(to date: Date) {
        seenAt = date
        marked = []
        defaults?.set(date, forKey: Self.key)
        recompute()
    }

    /// The Mail list's groups, after each layout.
    func update(groups: [MailGroup]) {
        self.groups = groups
        recompute()
    }

    private func recompute() {
        let next = HeldCue.compute(groups: groups, since: seenAt)
        if next != cue { cue = next }
    }

    /// Held back has been seen: the watermark moves to now (or the newest held arrival, if later) and what was new
    /// stays marked.
    public func advance() {
        pendingSeen?.cancel()
        pendingSeen = nil
        let fresh = cue.ids
        var to = now()
        let newest = groups.lazy.filter { HeldCue.kindKeys.contains($0.cat) }.flatMap(\.items).map(\.ts).max()
        if let newest, TimeInterval(newest) > to.timeIntervalSince1970 { to = Date(timeIntervalSince1970: TimeInterval(newest)) }
        if !fresh.isEmpty { marked = Set(fresh) }
        if to > seenAt {
            seenAt = to
            defaults?.set(to, forKey: Self.key)
        }
        recompute()
    }

    /// Mail reports Held back's header on or off screen. On screen for `seenDelay` counts as seen; a fast scroll past
    /// does not.
    public func headerVisible(_ on: Bool) {
        if headerOnScreen != on { headerOnScreen = on }
        pendingSeen?.cancel()
        pendingSeen = nil
        guard on else { return }
        let pause = pause, wait = seenDelay
        pendingSeen = Task { [weak self] in
            do { try await pause(wait) } catch { return }
            guard !Task.isCancelled, let self, self.headerOnScreen else { return }
            self.pendingSeen = nil
            self.advance()
        }
    }

    /// You left Mail: the marks go, and nothing is on screen there any more.
    public func leftMail() {
        headerVisible(false)
        if !marked.isEmpty { marked = [] }
    }

    /// New now, or new when the watermark last moved.
    public var highlighted: Set<Int64> { cue.ids.isEmpty ? marked : marked.union(cue.ids) }

    /// How many of a group's mail are highlighted ("· 3 new").
    public func newCount(in group: MailGroup, highlighted: Set<Int64>) -> Int {
        guard !highlighted.isEmpty, HeldBulk.eligible(group.cat) else { return 0 }
        return group.items.lazy.filter { highlighted.contains($0.id) }.count
    }

    /// Asks Mail's list to scroll to Held back.
    func requestScroll() {
        scrollRequest += 1
        scrollPending = true
    }

    /// The list scrolled (or will now): no longer pending.
    public func scrolled() { if scrollPending { scrollPending = false } }
}
