// R4 Personal agents: the engine (rescan, receipts, reads; off the main actor) and the observable model the Agents
// tab, the Brief and Settings share. Actions happen only on a click: Open source, Useful / Not useful, Mute series,
// Dismiss, Answer. Each is stored on this Mac and written to counterphase-out as an opaque feedback event; nothing is
// ever sent back to the agent otherwise, and no action runs by itself.

import Foundation
import Observation
import AppKit
import GRDB
import CounterphaseCore
import CounterphaseConfig
import CounterphaseStore

public struct PersonalSnapshot: Sendable, Hashable {
    public var agents: [PersonalAgent] = []
    /// Newest first.
    public var posts: [StoredAgentPost] = []
    public var items: [StoredAgentItem] = []
    public var series: [AgentSeriesSetting] = []
    public var folders = PersonalAgentFolders()
    public var report: PersonalScanReport?
    /// A problem writing to counterphase-out.
    public var outProblem: String?
    /// Message id (normalised) → mail id, for the message ids agent items name.
    public var mail: [String: Int64] = [:]
    public var filters = PersonalFilters()
    /// Thumbs on agent messages per agent and kind (noise cancellation).
    public var teaching = NoiseTeaching()
    /// Posts pushed through counterphase-agent, with the on-Mac model's Brief line and verdict (PushInbox.swift).
    public var pushed = PushJudgements()
    /// `"agent:postID"` keys for email-agent replies that answer a message the owner sent.
    public var repliedKeys: Set<String> = []
    public init() {}
}

/// Everything that touches the disk, the store or the Keychain. Sendable; runs off the main actor.
public struct PersonalAgentsEngine: Sendable {
    public var store: CounterphaseStore
    /// The agent's key (hex) from the Keychain.
    public var key: @Sendable (String) -> String?
    public var appVersion: String
    public var calendar: Calendar
    /// `[[personal_agents]]` from counterphase.toml: wins over Settings, applied in memory only.
    public var specs: @Sendable () -> [PersonalAgentSpec]

    public init(store: CounterphaseStore, key: @escaping @Sendable (String) -> String?, appVersion: String = PersonalAgentsEngine.bundleVersion,
                calendar: Calendar = .current, specs: @escaping @Sendable () -> [PersonalAgentSpec] = { [] }) {
        self.store = store; self.key = key; self.appVersion = appVersion; self.calendar = calendar; self.specs = specs
    }

    /// Paired agents with the file's names, kinds and limits applied. The file cannot pair or un-revoke anyone.
    public func agents() -> [PersonalAgent] { PersonalAgentOverrides.apply((try? store.personalAgents()) ?? [], specs()) }

    public func seriesSettings() -> [AgentSeriesSetting] { PersonalAgentOverrides.apply((try? store.agentSeries()) ?? [], specs()) }

    public static var bundleVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "dev"
    }

    /// Imports new posts (when the posts folder is granted), writes receipts (when counterphase-out is granted), reads all.
    /// Agents that push through counterphase-agent are not read from the folder.
    public func rescan(now: Date) -> PersonalSnapshot {
        let folders = PersonalAgentFolders.load(from: store)
        var report: PersonalScanReport?
        if let posts = folders.posts {
            let pushing = PushRegistry.load(from: store).allowed
            let agents = agents().filter { !pushing.contains($0.id) }
            report = posts.withAccess { PersonalAgentIngest.scan(root: $0, store: store, agents: agents, key: key, now: now, calendar: calendar) }
        }
        var snap = read(now: now)
        snap.report = report
        snap.outProblem = writeReceipts(folders, now: now)
        return snap
    }

    public func writeReceipts(_ folders: PersonalAgentFolders? = nil, now: Date) -> String? {
        guard let out = (folders ?? PersonalAgentFolders.load(from: store)).out else { return nil }
        let agents = agents()
        return out.withAccess { PersonalAgentReceipts.write(root: $0, store: store, agents: agents, now: now, calendar: calendar, appVersion: appVersion) }
    }

    public func read(now: Date) -> PersonalSnapshot {
        var s = PersonalSnapshot()
        s.folders = PersonalAgentFolders.load(from: store)
        // Coding agents (Claude Code, Codex…) are rows under Needs you and Recent, never personal-agent cards.
        let coding = PushRegistry.load(from: store).coding
        s.agents = agents().filter { !coding.contains($0.id) }
        s.posts = ((try? store.agentPosts(limit: 500)) ?? []).filter { !coding.contains($0.agent) }
        s.items = ((try? store.agentItems()) ?? []).filter { !coding.contains($0.agent) }
        s.series = seriesSettings()
        s.filters = PersonalFilters((try? FeedStore(store.db).mutes()) ?? FeedMutes())
        s.teaching = ((try? store.setting(NoiseTeaching.settingKey, as: NoiseTeaching.self)) ?? nil) ?? NoiseTeaching()
        s.pushed = PushJudgements.load(from: store)
        let emailBook = EmailPairingBook.load(from: store)
        s.repliedKeys = Set((emailBook.threads ?? [:]).compactMap { $0.value.answers != nil ? $0.key : nil })
        let mids = Set(s.posts.flatMap { $0.post?.items ?? [] }.compactMap { $0.ref?.messageID }.map(PersonalAdmission.messageKey))
        s.mail = Self.mail(for: mids, store: store)
        return s
    }

    /// Mail in the store whose Message-ID an agent item names.
    static func mail(for keys: Set<String>, store: CounterphaseStore) -> [String: Int64] {
        guard !keys.isEmpty else { return [:] }
        let variants = keys.flatMap { [$0, "<" + $0 + ">"] }
        return (try? store.db.read { db -> [String: Int64] in
            var out: [String: Int64] = [:]
            for chunk in stride(from: 0, to: variants.count, by: 400).map({ Array(variants[$0..<min($0 + 400, variants.count)]) }) {
                let marks = chunk.map { _ in "?" }.joined(separator: ",")
                for r in try Row.fetchAll(db, sql: "SELECT id, mid FROM message WHERE lower(mid) IN (\(marks)) ORDER BY ts ASC, id ASC", arguments: StatementArguments(chunk)) {
                    out[PersonalAdmission.messageKey(r["mid"])] = r["id"]
                }
            }
            return out
        }) ?? [:]
    }
}

/// Applies `[[personal_agents]]` over what Settings saved.
public enum PersonalAgentOverrides {
    public static func apply(_ agents: [PersonalAgent], _ specs: [PersonalAgentSpec]) -> [PersonalAgent] {
        let byID = Dictionary(specs.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return agents.map { a in
            guard let s = byID[a.id] else { return a }
            var b = a
            if let n = s.name { b.name = n }
            if let k = s.kinds { b.kinds = k }
            if let d = s.dailyLimit { b.dailyBudget = d }
            return b
        }
    }

    public static func apply(_ series: [AgentSeriesSetting], _ specs: [PersonalAgentSpec]) -> [AgentSeriesSetting] {
        var out = Dictionary(series.map { ($0.agent + ":" + $0.series, $0) }, uniquingKeysWith: { a, _ in a })
        for spec in specs {
            for (name, time) in spec.expected ?? [:] {
                var s = out[spec.id + ":" + name] ?? AgentSeriesSetting(agent: spec.id, series: name)
                s.expected = time
                out[spec.id + ":" + name] = s
            }
        }
        return out.values.sorted { ($0.agent, $0.series) < ($1.agent, $1.series) }
    }

    /// The file sets this field for this agent ("Set in counterphase.toml").
    public static func fromFile(_ specs: [PersonalAgentSpec], agent: String) -> PersonalAgentSpec? { specs.first { $0.id == agent } }
}

@MainActor @Observable
public final class PersonalAgentsModel {
    /// Pushed posts whose short line the on-Mac model is writing now ("agent:post id"): their rows show the dots.
    public var writingLines: Set<String> = []
    public private(set) var snapshot: PersonalSnapshot
    public private(set) var loading = false
    public var notice: String?
    // What you've taught (3 December 2026): More shows these updates, Less keeps them quiet, Never mutes them. The
    // agent still reads Useful / Not useful from counterphase-out, as before.
    @ObservationIgnored public var taught: FeedbackCenter?
    /// Agents' rules in force, best first.
    public private(set) var rules: [KnowledgeRecord] = []
    /// Expanded digest and series rows.
    public var expanded: Set<String> = []
    public var now: () -> Date
    public let calendar: Calendar
    @ObservationIgnored public var engine: PersonalAgentsEngine?
    @ObservationIgnored public var handovers: any HandoverResolving = NoHandovers()
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { AgentLinkOpener.open($0) }
    /// Opens a mail Counterphase holds (merged items).
    @ObservationIgnored public var openMail: (@MainActor (Int64) -> Void)?
    @ObservationIgnored public var openSettings: (@MainActor () -> Void)?
    /// The sorting model, asked about posts that fields and wording leave unsure. Nil with AI off (rules only).
    @ObservationIgnored public var judge: (any NoiseJudge)? { didSet { if judge != nil { consultJudge() } } }
    /// "agent:postID" → what the sorting model said. Kept for this session; a post is asked about once.
    public private(set) var judged: [String: NoiseVerdict] = [:]
    @ObservationIgnored private var asked: Set<String> = []

    /// Personal agents that reach the owner by email: ChatGPT dots, Claude Duet and the like (MailAssistants.swift).
    public let assistants: MailAssistantsModel

    public init(snapshot: PersonalSnapshot = PersonalSnapshot(), engine: PersonalAgentsEngine? = nil, now: @escaping () -> Date = { Date() },
                calendar: Calendar = .current, assistants: MailAssistantsModel? = nil) {
        self.snapshot = snapshot; self.engine = engine; self.now = now; self.calendar = calendar
        self.assistants = assistants ?? MailAssistantsModel(now: now)
    }

    public var configured: Bool { !snapshot.agents.isEmpty || snapshot.folders.posts != nil || !assistants.assistants.isEmpty }

    // MARK: Refresh

    /// Rescans the posts folder (on launch, wake, the two-minute cycle and the Agents tab's refresh).
    public func refresh() async {
        guard let engine, !loading else { return }
        loading = true
        let t = now()
        snapshot = await Task.detached { engine.rescan(now: t) }.value
        loading = false
        consultJudge()
    }

    /// Asks the sorting model about live posts the rules leave unsure, once each, off the main actor.
    public func consultJudge() {
        guard let judge else { return }
        let byID = Dictionary(snapshot.agents.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let muted = Set(snapshot.series.filter(\.muted).map { $0.agent + ":" + $0.series })
        for p in PersonalAdmission.live(snapshot.posts, agents: byID, mutedSeries: muted, now: now()) {
            let key = p.agent + ":" + p.postID
            // Pushed posts are judged by the on-Mac model when they arrive (PushInbox.swift), not here.
            guard let post = p.post, !asked.contains(key), snapshot.pushed.pushed[key] == nil, AgentNoise.unsure(post) else { continue }
            asked.insert(key)
            let text = AgentNoise.text(post)
            Task { [weak self] in
                let v = await Task.detached { await judge.judge(text) }.value
                if let v { self?.judged[key] = v }
            }
        }
    }

    /// Re-reads the store without rescanning the posts folder: pushed posts were just imported, or the model wrote
    /// their Brief lines.
    public func reloadFromStore() async {
        guard let engine else { return }
        let report = snapshot.report, t = now()
        let snap = await Task.detached { engine.read(now: t) }.value
        snapshot = snap
        snapshot.report = report
    }

    /// Re-reads the store after an action, then rewrites the receipts.
    func reload() {
        guard let engine else { return }
        let report = snapshot.report, t = now()
        snapshot = engine.read(now: t)
        snapshot.report = report
        snapshot.outProblem = engine.writeReceipts(now: t)
    }

    public func show(_ s: PersonalSnapshot) { snapshot = s }

    // MARK: Derived

    public var brief: PersonalBrief {
        var out = PersonalAdmission.compute(agents: snapshot.agents, posts: snapshot.posts, items: snapshot.items, series: snapshot.series,
                                            mail: snapshot.mail, filters: snapshot.filters, handovers: handovers, teaching: snapshot.teaching,
                                            judged: judged, pushed: snapshot.pushed, rules: rules, repliedKeys: snapshot.repliedKeys, now: now(), calendar: calendar)
        let seen = activeBriefSeenPostIDs
        if !seen.isEmpty {
            out.done.removeAll { seen.contains($0.postID) }
            out.digests = out.digests.compactMap { d in
                let kept = d.entries.filter { !seen.contains($0.postID) }
                guard !kept.isEmpty else { return nil }
                var copy = d
                copy.entries = kept
                return copy
            }
        }
        return out
    }

    private static let briefSeenKey = "counterphase.brief.personalAgentSeenPosts.v1"

    /// Post IDs already opened from the Brief (cleared from Brief only; stays visible in the Agents chat thread).
    public private(set) var briefSeenPostIDs: Set<String> = []
    private var loadedBriefSeen = false

    private var activeBriefSeenPostIDs: Set<String> {
        if engine != nil, !loadedBriefSeen {
            return Set(UserDefaults.standard.stringArray(forKey: Self.briefSeenKey) ?? [])
        }
        return briefSeenPostIDs
    }

    public func markSeenOnBrief(postIDs: [String]) {
        if engine != nil, !loadedBriefSeen {
            briefSeenPostIDs.formUnion(UserDefaults.standard.stringArray(forKey: Self.briefSeenKey) ?? [])
            loadedBriefSeen = true
        }
        let fresh = postIDs.filter { !$0.isEmpty && !briefSeenPostIDs.contains($0) }
        guard !fresh.isEmpty else { return }
        briefSeenPostIDs.formUnion(fresh)
        guard engine != nil else { return }
        var saved = UserDefaults.standard.stringArray(forKey: Self.briefSeenKey) ?? []
        saved.append(contentsOf: fresh)
        if saved.count > 200 { saved = Array(saved.suffix(200)) }
        UserDefaults.standard.set(saved, forKey: Self.briefSeenKey)
    }

    public func setRules(_ all: [KnowledgeRecord]) {
        rules = RuleResolver.ordered(all, destination: .agents, now: Timestamp(now().timeIntervalSince1970))
    }

    /// More, Less or Never on an update: an Agents rule now (the bar offers the series, the agent and the kind).
    public func give(_ effect: RuleEffect, on e: PersonalEntry) {
        guard let taught else { rate(e, useful: effect == .more); return }
        if let store = engine?.store, let key = e.item?.key, effect != .never {
            // The agent can still read the verdict (counterphase-out); it is no longer a learned tally here.
            try? store.setAgentItemVerdict(agent: e.agent, series: e.series, key: key, verdict: effect == .more ? "useful" : "not_useful")
            record(effect == .more ? .useful : .not_useful, agent: e.agent, series: e.series, item: key, post: e.postID)
        }
        taught.give(effect, on: e.ruleSubject, anchor: "agent:" + e.id)
    }

    /// Show these or Keep quiet on a held update: More or Less on this agent's kind of update.
    public func give(_ effect: RuleEffect, onQuiet q: QuietUpdate) {
        guard let taught else { teach(q, show: effect == .more); return }
        record(effect == .more ? .useful : .not_useful, agent: q.agent, series: nil, post: q.postID)
        let s = q.ruleSubject(agentName: agentName(q.agent))
        let group = s.targets.filter { $0.kind == .author || $0.kind == .kind }
        taught.give(effect, on: s, anchor: "agentquiet:" + q.postID, group: group)
    }

    public var activeAgents: [PersonalAgent] { snapshot.agents.filter(\.active) }

    public struct SeriesRow: Sendable, Hashable, Identifiable {
        public var agent: String
        public var series: String
        public var name: String
        public var last: StoredAgentPost?
        public var next: String?
        public var held: Int
        public var late: String?
        public var muted: Bool
        public var useful: Int
        public var rated: Int
        public var id: String { agent + ":" + series }
    }

    /// Series of an agent: named series from posts and settings, newest first; one-off posts are grouped under "Other posts".
    public func series(of agent: String) -> [SeriesRow] {
        let t = now()
        let posts = snapshot.posts.filter { $0.agent == agent }
        let settings = Dictionary(snapshot.series.filter { $0.agent == agent }.map { ($0.series, $0) }, uniquingKeysWith: { a, _ in a })
        var names = Set(posts.compactMap { $0.post?.series })
        names.formUnion(settings.keys)
        let items = snapshot.items.filter { $0.agent == agent }
        return names.map { s in
            let mine = posts.filter { $0.post?.series == s }
            let last = mine.first { $0.status == .accepted && !$0.superseded } ?? mine.first { $0.status == .accepted }
            let expected = settings[s]?.expected
            let rated = items.filter { $0.series == s && $0.verdict != nil }
            return SeriesRow(agent: agent, series: s, name: PersonalSeriesHealth.name(s), last: last,
                             next: PersonalSeriesHealth.next(expected: expected, lastEdition: last?.ts, now: t, calendar: calendar),
                             held: mine.filter { $0.status == .held }.count,
                             late: PersonalSeriesHealth.late(series: PersonalSeriesHealth.name(s), expected: expected, lastEdition: last?.ts,
                                                             lastScan: snapshot.report, now: t, calendar: calendar),
                             muted: settings[s]?.muted ?? false, useful: rated.filter { $0.verdict == "useful" }.count, rated: rated.count)
        }
        .sorted { ($0.last?.ts ?? .distantPast) > ($1.last?.ts ?? .distantPast) }
    }

    /// The agent's one-off posts on its Agents page. Dismiss takes a post off the page too, at once, with Undo (Marc,
    /// 7 December 2026: "Clicking Dismiss does nothing": the page only greyed a "Dismissed" label; supersedes keeping
    /// dismissed posts listed). An email agent's page is its conversation (AgentConversation.swift), with Show cleared.
    public func pagePosts(of agent: String) -> [StoredAgentPost] { oneOffs(of: agent) }

    /// The newest post the page can show ("Last post 1 h"): accepted, any series, dismissed or not. Held and refused
    /// posts are not counted, so the time never names a post the page leaves out.
    public func lastPost(of agent: String) -> StoredAgentPost? {
        snapshot.posts.filter { $0.agent == agent && $0.post != nil && $0.status == .accepted }.max { $0.imported < $1.imported }
    }

    /// Accepted posts without a series (one-offs), newest first.
    public func oneOffs(of agent: String) -> [StoredAgentPost] {
        snapshot.posts.filter { $0.agent == agent && $0.post != nil && $0.post?.series == nil && $0.status == .accepted && !$0.dismissed }
    }

    /// The entries of one post, as rows (merged and dismissed items included, marked as such, on the post page).
    public func entries(of post: StoredAgentPost) -> [PersonalEntry] {
        guard let p = post.post, let agent = snapshot.agents.first(where: { $0.id == post.agent }) else { return [] }
        let items = Dictionary(snapshot.items.map { ($0.agent + ":" + $0.series + ":" + $0.key, $0) }, uniquingKeysWith: { a, _ in a })
        return (p.items ?? []).compactMap { i in
            let stored = items[post.agent + ":" + p.seriesKey + ":" + i.key]
            if stored?.state == "dismissed" { return nil }
            return PersonalAdmission.entry(post, post: p, item: i, agentName: agent.name, stored: stored, mail: snapshot.mail)
        }
    }

    public func agentName(_ id: String) -> String { snapshot.agents.first { $0.id == id }?.name ?? id }

    /// Posts noise cancellation held for this agent, newest first ("Quiet updates (N)").
    public func quiet(of agent: String) -> [QuietUpdate] { brief.quiet[agent] ?? [] }

    /// Held posts of today, per agent ("4 more held").
    public func heldToday(_ agent: String) -> Int {
        snapshot.posts.filter { $0.agent == agent && $0.status == .held && calendar.isDate($0.ts, inSameDayAs: now()) }.count
    }

    // MARK: Actions

    private func record(_ e: AgentFeedbackEvent.Event, agent: String, series: String?, item: String? = nil, post: String? = nil, option: String? = nil) {
        guard let store = engine?.store else { return }
        try? store.appendAgentFeedback(AgentFeedbackEvent(agent: agent, ts: now(), event: e, series: series, item: item, post: post, option: option))
    }

    public func open(_ e: PersonalEntry) {
        if let m = e.mailID, let openMail { openMail(m); return }
        guard let link = e.link else { notice = "\(e.agentName) gave no link for this."; return }
        openURL(link)
    }

    public func rate(_ e: PersonalEntry, useful: Bool) {
        guard let store = engine?.store, let key = e.item?.key else { return }
        try? store.setAgentItemVerdict(agent: e.agent, series: e.series, key: key, verdict: useful ? "useful" : "not_useful")
        learn(agent: e.agent, kind: e.kind, show: useful)
        record(useful ? .useful : .not_useful, agent: e.agent, series: e.series, item: key, post: e.postID)
        reload()
        notice = useful ? "Marked useful. \(e.agentName) can read this." : "Marked not useful. \(e.agentName) can read this."
    }

    /// Thumbs on a held post: up "Show these", down "Keep quiet". Teaches this agent and kind; the agent can read it.
    public func teach(_ q: QuietUpdate, show: Bool) {
        learn(agent: q.agent, kind: q.kind, show: show)
        record(show ? .useful : .not_useful, agent: q.agent, series: nil, post: q.postID)
        reload()
        let name = agentName(q.agent), kind = q.kind.title.lowercased()
        notice = show ? "Noted. More \(kind) from \(name) will show." : "Noted. \(name)'s \(kind) like this stay quiet."
    }

    /// The tallies, for What you've taught → Noticed.
    public var teaching: NoiseTeaching { snapshot.teaching }
    public var agentNames: [String: String] { Dictionary(snapshot.agents.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a }) }

    /// Noticed → Forget (one "agent:kind" tally) or Reset all (nil).
    public func forgetTally(_ key: String?) {
        var t = snapshot.teaching
        if let key { t.tallies[key] = nil } else { t.tallies = [:] }
        snapshot.teaching = t
        try? engine?.store.setSetting(NoiseTeaching.settingKey, json: t)
    }

    /// Adds one thumb to the teaching tally, stored on this Mac.
    func learn(agent: String, kind: AgentPostKind, show: Bool) {
        var t = snapshot.teaching
        t.record(agent: agent, kind: kind.rawValue, show: show)
        snapshot.teaching = t
        try? engine?.store.setSetting(NoiseTeaching.settingKey, json: t)
    }

    /// What the last Dismiss took away, for its Undo (Z on the Brief, the Agents page's bar): a post, or one item of it
    /// with the state it had.
    public struct Dismissal: Sendable, Hashable {
        public var agent: String
        public var postID: String
        public var series: String
        public var item: String?
        public var previous: String?
    }
    public private(set) var lastDismissal: Dismissal?
    /// After a Dismiss on the Brief: its status line and Z (set by the runtime).
    @ObservationIgnored public var onDismiss: (@MainActor (String) -> Void)?

    /// Dismiss: off the Brief and the agent's page at once, kept on this Mac across refreshes and relaunches (the store),
    /// with Undo (7 December 2026: "Clicking Dismiss does nothing": it only greyed a label on the page).
    public func dismiss(_ e: PersonalEntry) {
        guard let store = engine?.store else { return }
        if let key = e.item?.key {
            let previous = snapshot.items.first { $0.agent == e.agent && $0.series == e.series && $0.key == key }?.state
            try? store.setAgentItemState(agent: e.agent, series: e.series, key: key, state: "dismissed")
            lastDismissal = Dismissal(agent: e.agent, postID: e.postID, series: e.series, item: key, previous: previous)
        } else {
            try? store.setAgentPostDismissed(agent: e.agent, id: e.postID)
            lastDismissal = Dismissal(agent: e.agent, postID: e.postID, series: e.series)
        }
        record(.dismissed, agent: e.agent, series: e.series, item: e.item?.key, post: e.postID)
        reload()
        notice = "Dismissed. A newer edition keeps it hidden."
        onDismiss?(e.agentName)
    }

    public func dismiss(question q: PersonalQuestion) {
        guard let store = engine?.store else { return }
        try? store.setAgentPostDismissed(agent: q.agent, id: q.postID)
        lastDismissal = Dismissal(agent: q.agent, postID: q.postID, series: q.series)
        record(.dismissed, agent: q.agent, series: q.series, post: q.postID)
        reload()
        notice = "Dismissed."
        onDismiss?(q.agentName)
    }

    /// Clear on the agent's page (its conversation): the post leaves it at once; the page's Undo brings it back.
    public func clear(post: StoredAgentPost) {
        guard let store = engine?.store else { return }
        try? store.setAgentPostDismissed(agent: post.agent, id: post.postID)
        lastDismissal = Dismissal(agent: post.agent, postID: post.postID, series: post.post?.seriesKey ?? "")
        record(.dismissed, agent: post.agent, series: post.post?.series, post: post.postID)
        reload()
    }

    /// Local-only bulk clear/restore for conversation tidy-up (never writes feedback to counterphase-out).
    public func setPostsDismissed(_ posts: [(agent: String, postID: String)], dismissed: Bool) {
        guard !posts.isEmpty else { return }
        if let store = engine?.store {
            for p in posts {
                try? store.setAgentPostDismissed(agent: p.agent, id: p.postID, dismissed: dismissed)
            }
            reload()
        } else {
            let keys = Set(posts.map { $0.agent + ":" + $0.postID })
            for i in snapshot.posts.indices where keys.contains(snapshot.posts[i].agent + ":" + snapshot.posts[i].postID) {
                snapshot.posts[i].dismissed = dismissed
            }
        }
    }

    /// Undo of the last Dismiss or Clear: exactly as it was. False when there is nothing to undo.
    @discardableResult
    public func undoDismiss() -> Bool {
        guard let d = lastDismissal, let store = engine?.store else { return false }
        lastDismissal = nil
        if let item = d.item {
            try? store.setAgentItemState(agent: d.agent, series: d.series, key: item, state: d.previous)
        } else {
            try? store.setAgentPostDismissed(agent: d.agent, id: d.postID, dismissed: false)
        }
        reload()
        notice = nil
        return true
    }

    public func answer(_ q: PersonalQuestion, option: AgentPostOption) {
        guard let store = engine?.store else { return }
        try? store.setAgentPostAnswer(agent: q.agent, id: q.postID, option: option.id)
        record(.answered, agent: q.agent, series: q.series, post: q.postID, option: option.id)
        reload()
        notice = "Answered “\(option.label)”. \(q.agentName) picks it up from counterphase-out; Counterphase does nothing else."
    }

    public func muteSeries(agent: String, series: String) {
        guard let store = engine?.store else { return }
        var s = snapshot.series.first { $0.agent == agent && $0.series == series } ?? AgentSeriesSetting(agent: agent, series: series)
        s.muted = true
        try? store.saveAgentSeries(s)
        record(.muted, agent: agent, series: series)
        reload()
        notice = "Muted \(PersonalSeriesHealth.name(series)). \(agentName(agent)) is told to stop it."
    }

    public func unmuteSeries(agent: String, series: String) {
        guard let store = engine?.store, var s = snapshot.series.first(where: { $0.agent == agent && $0.series == series }) else { return }
        s.muted = false
        try? store.saveAgentSeries(s)
        reload()
    }

    public func toggle(_ id: String) { if expanded.contains(id) { expanded.remove(id) } else { expanded.insert(id) } }

    // MARK: Fixtures

    /// Invented agents and posts for the fixture shell, previews and screenshots. No real data.
    public static func fixtures(now: Date = Date(timeIntervalSince1970: 1_780_000_000), calendar: Calendar = .current) -> PersonalAgentsModel {
        let t = { (m: Double) in now.addingTimeInterval(-m * 60) }
        let iso = { (d: Date) in AgentPostDates.iso(d) }
        let hermes = PersonalAgent(id: "hermes", name: "Hermes", created: t(10_000))
        let home = PersonalAgent(id: "home", name: "Home", kinds: [.alert, .note], created: t(9_000))
        let morning = AgentPost(agent: "hermes", id: "morning-1", kind: .brief, title: "Six messages overnight, two need a reply", ts: iso(t(90)),
                                series: "morning-messages", replaces: "series-day", items: [
            AgentPostItem(key: "tg-anna-lunch", title: "Anna asks about Saturday lunch", gist: "She suggests 12:30 at the usual place.",
                          source: "telegram", from: "Anna", suggest: "reply", why: "she is waiting for a yes or no"),
            AgentPostItem(key: "wa-club-fees", title: "Swim club fees are due", gist: "The termly fee is due on Friday.", source: "mail",
                          from: "Riverside Swim Club", ref: AgentPostRef(messageID: "<f4@example.org>"), suggest: "pay"),
            AgentPostItem(key: "tg-ben-photos", title: "Ben shared photos from the walk", source: "telegram", from: "Ben", suggest: "read"),
            AgentPostItem(key: "sig-plumber", title: "Plumber confirms Thursday 8 am", gist: "Asks for the side gate to be open.",
                          source: "signal", from: "Plumber", suggest: "reply"),
        ])
        let parcel = AgentPost(agent: "home", id: "parcel-7", kind: .alert, title: "Parcel delayed to tomorrow", ts: iso(t(30)), items: [
            AgentPostItem(key: "parcel-7", title: "Garden hose delivery moved to tomorrow", gist: "Courier says a missed sort; new window 9–13.",
                          source: "web", ref: AgentPostRef(url: "https://track.example.com/p/7"), due: iso(now.addingTimeInterval(3 * 3600)),
                          why: "the delivery window is today"),
        ])
        let question = AgentPost(agent: "hermes", id: "q-dinner", kind: .question, title: "Book the table for Friday?", ts: iso(t(12)),
                                 body: "The restaurant holds **two** times. Pick one and I will reply to them.",
                                 options: [AgentPostOption(id: "1900", label: "19:00"), AgentPostOption(id: "2030", label: "20:30"),
                                           AgentPostOption(id: "skip", label: "Not this week")])
        // Held by noise cancellation: progress chatter and a check-in. Shown only under Quiet updates.
        let progress = AgentPost(agent: "hermes", id: "sync-3", kind: .result, title: "Still working on the receipts sync, step 3 of 5",
                                 ts: iso(t(20)))
        let checkin = AgentPost(agent: "hermes", id: "hb-1", kind: .note, title: "Heartbeat: all inboxes checked", ts: iso(t(45)))
        func stored(_ p: AgentPost, _ minutes: Double) -> StoredAgentPost {
            StoredAgentPost(agent: p.agent, postID: p.id, digest: p.id, status: .accepted, ts: t(minutes), imported: t(minutes), file: p.id + ".json", post: p)
        }
        var snap = PersonalSnapshot()
        snap.agents = [hermes, home]
        snap.posts = [stored(question, 12), stored(progress, 20), stored(parcel, 30), stored(checkin, 45), stored(morning, 90),
                      StoredAgentPost(agent: "hermes", postID: "extra-1", digest: "x", status: .held, reason: "daily limit of 6 posts reached",
                                      ts: t(5), imported: t(5), file: "extra-1.json")]
        snap.series = [AgentSeriesSetting(agent: "hermes", series: "morning-messages", expected: "08:00")]
        snap.folders = PersonalAgentFolders(posts: GrantedPath(path: "/Users/example/Agents/posts"), out: GrantedPath(path: "/Users/example/Agents/counterphase-out"))
        var report = PersonalScanReport(at: t(1))
        report.ok = true
        report.pending = [PendingPersonalAgent(id: "muse", files: 2)]
        snap.report = report
        snap.mail = ["f4@example.org": 4]
        return PersonalAgentsModel(snapshot: snap, now: { now }, calendar: calendar, assistants: MailAssistantsModel.fixtures(now: now))
    }
}
