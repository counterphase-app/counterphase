// The Brief's overview (8 December 2026): the PA's note under Ask, two or three plain sentences on what to handle
// today and what is worth a look later. Built from what the Brief already shows (BriefModel.overviewInput: no store
// read, no fetch), written by the assistant model (BriefOverviewEngine, wired by the runtime), cached with its
// fingerprint in the `setting` table (`brief.overview.v1`) so a relaunch or an unchanged Brief never asks again.
//
// - A new fingerprint (new items, a new day, something taught) asks again, 800 ms after the last change.
// - × hides it for this fingerprint; it is back when the fingerprint changes or on the Brief's Refresh.
// - Refresh asks again whatever the cache says.
// - No assistant model, or nothing on the Brief: no card at all.

import Foundation
import Observation
import CounterphaseCore

/// What the runtime supplies. Nil `route` means no assistant model is chosen or allowed: no overview.
public struct BriefOverviewServices {
    public struct Route: Sendable {
        public var isLocal: Bool
        public var write: @Sendable (BriefOverviewInput) async -> String?
        public init(isLocal: Bool, write: @escaping @Sendable (BriefOverviewInput) async -> String?) {
            self.isLocal = isLocal; self.write = write
        }
    }

    public var route: (@MainActor () -> Route?)?
    public var loadCache: @MainActor () -> BriefOverviewCache = { BriefOverviewCache() }
    public var saveCache: @MainActor (BriefOverviewCache) -> Void = { _ in }
    /// A model on this Mac runs only when nothing interactive needs it (MLXGate).
    public var allowsLocalWork: @MainActor () -> Bool = { true }
    public init() {}
}

/// The last overview written, the fingerprint it was written for, and the fingerprint × hid.
public struct BriefOverviewCache: Codable, Sendable, Hashable {
    public static let settingKey = "brief.overview.v1"
    public var text: String?
    public var fingerprint: String?
    public var dismissed: String?
    public var at: Date?

    public init(text: String? = nil, fingerprint: String? = nil, dismissed: String? = nil, at: Date? = nil) {
        self.text = text; self.fingerprint = fingerprint; self.dismissed = dismissed; self.at = at
    }

    public func encoded() -> String? { (try? JSONEncoder().encode(self)).flatMap { String(data: $0, encoding: .utf8) } }
    public static func decode(_ json: String?) -> BriefOverviewCache {
        guard let json, let c = try? JSONDecoder().decode(BriefOverviewCache.self, from: Data(json.utf8)) else { return BriefOverviewCache() }
        return c
    }
}

@MainActor @Observable
public final class BriefOverviewModel {
    public static let help = "A short note on your day from what's on the Brief, written by your assistant model"

    /// The overview on show, and the fingerprint it was written for (may lag the current one while a call runs).
    public private(set) var text: String?
    public private(set) var textFingerprint: String?
    /// The fingerprint of what the Brief shows now.
    public private(set) var fingerprint = ""
    /// A call is writing.
    public private(set) var isWriting = false
    /// An assistant model is chosen and allowed (as of the last update).
    public private(set) var hasModel = false
    /// Something is on the Brief to sum up.
    public private(set) var hasItems = false
    /// The fingerprint × hid.
    public private(set) var dismissed: String?

    @ObservationIgnored public var services = BriefOverviewServices()
    @ObservationIgnored public var debounce: Duration = .milliseconds(800)
    @ObservationIgnored public var now: @MainActor () -> Date = { Date() }
    /// Model calls started (tests).
    @ObservationIgnored public private(set) var calls = 0

    @ObservationIgnored private var cache: BriefOverviewCache?
    @ObservationIgnored private var input: BriefOverviewInput?
    @ObservationIgnored private var attempted: String?
    @ObservationIgnored private var force = false
    @ObservationIgnored private var runner: Task<Void, Never>?
    @ObservationIgnored private var routeRead: (at: Date, route: BriefOverviewServices.Route?)?

    public init() {}

    /// The card shows: a model, something on the Brief, not dismissed, and text or a call writing it.
    public var shows: Bool {
        guard hasModel, hasItems, fingerprint != dismissed else { return false }
        if isWriting { return true }
        guard let text, !text.isEmpty else { return false }
        return textFingerprint != dismissed
    }

    /// The assistant model as Settings has it, read at most every 30 seconds.
    func route() -> BriefOverviewServices.Route? {
        let at = now()
        if let read = routeRead, abs(at.timeIntervalSince(read.at)) < 30 { return read.route }
        let route = services.route?()
        routeRead = (at, route)
        return route
    }

    /// Settings changed the model: read it again at the next update.
    public func forgetSettings() { routeRead = nil }

    /// What the Brief shows now. The cached overview shows at once when its fingerprint matches; otherwise one call,
    /// after the debounce.
    public func update(_ next: BriefOverviewInput) {
        loadCacheIfNeeded()
        input = next
        let fp = next.fingerprint
        if fingerprint != fp { fingerprint = fp }
        let items = !next.isEmpty
        if hasItems != items { hasItems = items }
        let route = route()
        if hasModel != (route != nil) { hasModel = route != nil }
        guard items, route != nil else { force = false; return }
        if !force, let cache, cache.fingerprint == fp, let t = cache.text {
            if text != t { text = t }
            if textFingerprint != fp { textFingerprint = fp }
            return
        }
        if !force, fingerprint == dismissed { return }     // hidden for this fingerprint: no call to write it
        if !force, attempted == fp { return }              // tried and failed: wait for something new or Refresh
        schedule()
    }

    /// × on the card: hidden until the Brief changes or Refresh.
    public func dismiss() {
        dismissed = fingerprint
        save { $0.dismissed = fingerprint }
    }

    /// The Brief's Refresh: back if dismissed, and written again whatever the cache says.
    public func refresh() {
        loadCacheIfNeeded()
        if dismissed != nil {
            dismissed = nil
            save { $0.dismissed = nil }
        }
        routeRead = nil
        force = true
        attempted = nil
        if let input { update(input) } else { force = false }
    }

    private func loadCacheIfNeeded() {
        guard cache == nil else { return }
        let c = services.loadCache()
        cache = c
        dismissed = c.dismissed
    }

    private func save(_ change: (inout BriefOverviewCache) -> Void) {
        var c = cache ?? BriefOverviewCache()
        change(&c)
        cache = c
        services.saveCache(c)
    }

    private func schedule() {
        runner?.cancel()
        let delay = force ? .zero : debounce
        runner = Task { [weak self] in
            if delay > .zero { try? await Task.sleep(for: delay) }
            guard !Task.isCancelled else { return }
            await self?.run()
        }
    }

    private func run() async {
        guard let input, !input.isEmpty, let route = route(), !(route.isLocal && !services.allowsLocalWork()) else {
            isWriting = false; force = false
            return
        }
        let fp = input.fingerprint
        force = false
        attempted = fp
        isWriting = true
        calls += 1
        let written = await route.write(input)
        // A newer pass took over while this one was writing: it sets the state.
        guard !Task.isCancelled else { return }
        isWriting = false
        guard let written else { return }     // failed: keep what showed (hidden if × hid it)
        text = written
        textFingerprint = fp
        save { $0.text = written; $0.fingerprint = fp; $0.at = now() }
    }

    /// Waits for the running pass (tests).
    func settled() async {
        while let r = runner {
            await r.value
            if runner == r { runner = nil }
        }
    }
}

// MARK: - From the Brief

extension BriefModel {
    /// What the overview reads, from what the Brief shows now: today's agenda still to come, To process, agents
    /// waiting, and the first favourites and feed picks a model may read. Nothing AI may not use (Telegram, X with AI
    /// summaries off) is ever included.
    public func overviewInput() -> BriefOverviewInput {
        let at = now()
        let start = calendar.startOfDay(for: at)
        let endOfDay = Timestamp((calendar.date(byAdding: .day, value: 1, to: start) ?? start.addingTimeInterval(86_400)).timeIntervalSince1970)
        let nowStamp = Timestamp(at.timeIntervalSince1970)
        let time = BriefOverviewFormat.time(calendar)

        var agenda: [BriefOverviewEntry] = content.events
            .filter { $0.start < endOfDay && $0.end > nowStamp }
            .map { e in
                let when = e.allDay ? "all day" : time.string(from: Date(timeIntervalSince1970: TimeInterval(e.start)))
                return BriefOverviewEntry(key: "e:\(e.id)|\(e.start)|\(e.title)", title: e.title, detail: e.location, when: when)
            }
        agenda += content.reminders.map { r in
            BriefOverviewEntry(key: "r:\(r.id)|\(r.title)", title: r.title, detail: r.matters ? "reminder, matters" : "reminder",
                               when: r.dueText)
        }

        let mail = content.mail.map { m in
            let needs = m.needs == .reply ? "needs a reply" : m.needs == .action ? "needs an action" : ""
            let gist = m.summarised ? m.summary : m.why
            return BriefOverviewEntry(key: "m:\(m.id)|\(m.subject)", title: m.subject, who: m.from,
                                      detail: [needs, gist].filter { !$0.isEmpty }.joined(separator: "; "))
        }

        let agents = visibleAgentItems.prefix(BriefAgentsNeedYou.cap).map { a in
            let detail = [a.state.label, a.question.map { String($0.prefix(160)) } ?? a.detail].filter { !$0.isEmpty }.joined(separator: ": ")
            return BriefOverviewEntry(key: "g:\(a.id)|\(a.state.rawValue)|\(a.request ?? "")", title: a.line, who: a.agent, detail: detail)
        }

        var picks: [BriefOverviewEntry] = []
        for row in favourites.visibleShown where !row.group.modelItems.isEmpty {
            guard picks.count < 2 else { break }
            let first = row.group.modelItems[0]
            let detail = row.summary.fromModel ? row.summary.overview : first.gist
            picks.append(BriefOverviewEntry(key: "fav:\(row.group.id)|" + row.group.modelItems.map(\.id).sorted().joined(separator: ","),
                                            title: first.title, who: row.group.name, detail: detail))
        }
        for pick in feedPicks where pick.item.automaticAIAllowed {
            guard picks.count < BriefOverviewInput.caps.picks else { break }
            switch pick.item.source {
            case .telegramChannel, .telegramMessages: continue
            case .standard, .grokResearch: break
            }
            let who = pick.item.creator.isEmpty ? pick.item.sourceTitle : pick.item.creator
            let detail = [pick.item.gist, pick.reason].filter { !$0.isEmpty }.joined(separator: "; ")
            picks.append(BriefOverviewEntry(key: "f:\(pick.item.id)|\(pick.item.title)", title: pick.item.title, who: who,
                                            detail: detail, when: pick.length ?? ""))
        }

        let taught = rules.prefix(BriefOverviewInput.caps.preferences).map(\.says).filter { !$0.isEmpty }
        return BriefOverviewInput(day: BriefOverviewFormat.day(calendar).string(from: at),
                                  dayKey: BriefOverviewFormat.dayKey(calendar).string(from: at),
                                  agenda: agenda, mail: mail, agents: Array(agents), picks: picks, preferences: Array(taught))
    }

    /// The overview again from what the Brief shows (after every re-pick).
    func syncOverview() { overview.update(overviewInput()) }

    /// A clickable source chip under "AT A GLANCE", linking back to the exact Brief item mentioned in the summary.
    public struct OverviewSource: Identifiable {
        public let id: String
        public let label: String
        public let symbol: String
        public let open: @MainActor () -> Void
    }

    /// Resolves Brief items mentioned in `text`, ordered by their first appearance in the summary (capped at 6).
    public func overviewSources(for text: String) -> [OverviewSource] {
        let plain = text.replacingOccurrences(of: "**", with: "").lowercased()
        guard !plain.isEmpty else { return [] }

        func position(title: String, who: String = "") -> String.Index? {
            let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if cleanTitle.count >= 4, let r = plain.range(of: cleanTitle) { return r.lowerBound }
            // Check first 3–4 words of a long title (e.g. if the summary shortened or punctuated it slightly).
            let words = cleanTitle.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
            if words.count >= 3 {
                let prefix = words.prefix(3).joined(separator: " ")
                if prefix.count >= 8, let r = plain.range(of: prefix) { return r.lowerBound }
            }
            let cleanWho = who.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if cleanWho.count >= 4, let r = plain.range(of: cleanWho) { return r.lowerBound }
            return nil
        }

        func short(_ s: String, max: Int = 34) -> String {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.count > max ? String(t.prefix(max - 1)) + "…" : t
        }

        var found: [(String.Index, OverviewSource)] = []
        var seen = Set<String>()

        func add(_ pos: String.Index?, id: String, label: String, symbol: String, open: @escaping @MainActor () -> Void) {
            guard let pos, seen.insert(id).inserted else { return }
            found.append((pos, OverviewSource(id: id, label: short(label), symbol: symbol, open: open)))
        }

        for m in content.mail {
            add(position(title: m.subject, who: m.from), id: "m:\(m.id)",
                label: m.subject.isEmpty ? m.from : m.subject, symbol: "envelope") { [weak self] in
                self?.navigate(.mail(m))
            }
        }
        for e in content.events {
            add(position(title: e.title), id: "e:\(e.id)", label: e.title, symbol: "calendar") { [weak self] in
                if let url = URL(string: e.url), url.scheme == "https" { self?.navigate(.url(url)) }
                else { self?.navigate(.remindersTab) }
            }
        }
        for r in content.reminders {
            add(position(title: r.title), id: "r:\(r.id)", label: r.title, symbol: "checklist") { [weak self] in
                self?.navigate(.reminder(r))
            }
        }
        for a in visibleAgentItems.prefix(BriefAgentsNeedYou.cap) {
            add(position(title: a.line, who: a.agent), id: "g:\(a.id)", label: a.agent, symbol: "cpu") { [weak self] in
                self?.agents?.open(a)
            }
        }
        for row in favourites.visibleShown.prefix(4) where !row.group.modelItems.isEmpty {
            let first = row.group.modelItems[0]
            add(position(title: first.title, who: row.group.name), id: "fav:\(first.id)",
                label: row.group.name, symbol: "star.fill") { [weak self] in
                self?.openFavourite(first)
            }
        }
        for pick in feedPicks.prefix(6) {
            let who = pick.item.creator.isEmpty ? pick.item.sourceTitle : pick.item.creator
            add(position(title: pick.item.title, who: who), id: "f:\(pick.item.id)",
                label: pick.item.title.isEmpty ? who : pick.item.title, symbol: "doc.text") { [weak self] in
                self?.openFeed(pick)
            }
        }

        return found.sorted { $0.0 < $1.0 }.prefix(6).map(\.1)
    }
}

/// Formatters for the overview's input, made once per calendar (a re-pick builds the input).
@MainActor
enum BriefOverviewFormat {
    private static var cache: [String: DateFormatter] = [:]

    private static func formatter(_ format: String, _ calendar: Calendar) -> DateFormatter {
        let key = format + "|" + calendar.timeZone.identifier
        if let f = cache[key] { return f }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.calendar = calendar
        f.timeZone = calendar.timeZone
        f.dateFormat = format
        cache[key] = f
        return f
    }

    static func time(_ calendar: Calendar) -> DateFormatter { formatter("HH:mm", calendar) }
    static func day(_ calendar: Calendar) -> DateFormatter { formatter("EEEE d MMMM yyyy", calendar) }
    static func dayKey(_ calendar: Calendar) -> DateFormatter { formatter("yyyy-MM-dd", calendar) }
}
