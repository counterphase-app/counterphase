// What you've taught, on the runtime (3 December 2026): the feedback center gets the store, the assistant model for
// the bar's optional words, and full mail subjects (list, byline, area); Settings gets Noticed; and the one-time
// migration turns earlier teaching into rules.
//
// The migration (one batch, action "migrate", reversible until the next release):
//   Mail   thumbs on one mail → More/Less · this mail; the net thumbs on a sender or list → More/Less · sender/list;
//          kind thumbs → More/Less · area. Teaching events up to the migration's watermark stop counting in the
//          pipeline (the rules carry them); the events stay in the feedback table.
//   Feeds  muted feeds, creators and sites → Never · feed/writer/site (the old flags are cleared and kept in the
//          backup); thumbs (liked/disliked signals) → More/Less · feed by name. Word mutes stay as they are.
//   Stars stay in the favourites shared with Mail; new stars are rules. Agents' tallies show under Noticed. The
//   Brief's old Tune notes stay where they were (new ones are rules).
// `TaughtMigration.revert` undoes the batch, restores the old flags and lets the old teaching count again.

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

/// The bar's words, read by the assistant model when one is set up.
struct LiveRuleParser: RuleParsing {
    let store: CounterphaseStore
    let model: @Sendable (CounterphaseStore) throws -> ConfiguredModel?
    let now: @Sendable () -> Date

    func available() async -> Bool { ((try? model(store)) ?? nil) != nil }

    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async
        -> RuleParseResult {
        await parse(sentence: sentence, effect: effect, destination: destination, targets: targets, lists: lists, repeatDays: [])
    }

    func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String],
               repeatDays: [Int]) async -> RuleParseResult {
        guard let m = (try? model(store)) ?? nil else { return .unavailable }
        return await RuleParseEngine(model: m, database: store.db, now: now)
            .parse(sentence: sentence, effect: effect, destination: destination, targets: targets, lists: lists, repeatDays: repeatDays)
    }
}

extension CounterphaseRuntime {
    func configureTaught() {
        let store = store, data = data
        _ = try? TaughtMigration.run(store: store, now: nowStamp)
        let center = shell.taught
        center.now = deps.now
        center.attach(KnowledgeStore(store.db))
        center.parser = LiveRuleParser(store: store, model: deps.summaries, now: deps.now)
        center.undone = { [weak self] ids in self?.restoreTaughtReading(ids) }
        center.mailSubject = { item, d in
            guard let known = (try? data.knowledgeSubjects([item.id]))?[item.id] else { return item.ruleSubject(d) }
            var s = RuleSubject.mail(known, destination: d, sourceName: item.from)
            if d == .brief, let i = s.targets.firstIndex(where: { $0.kind == .item }) { s.targets[i].label = "This card" }
            return s
        }
        shell.mail.unsubscribeInfo = { id in
            guard let h = try? store.message(id: id) else { return ("", false) }
            return (h.listUnsubURL, h.listUnsubPost)
        }
        shell.pushRules(Set(RuleDestination.allCases))
    }

    /// The Learning card on Settings → What Counterphase learnt (7 December 2026): Feeds' signals, the style samples
    /// and card, and the agents' tallies. Read only when the pane opens, off the main actor; the rules come from the
    /// feedback center the page already holds. Nothing on the launch path.
    func learningCounts() -> @MainActor () async -> LearningCounts {
        let store = store, now = deps.now
        let personal = shell.agents.personal
        return {
            let teaching = personal?.teaching, names = personal?.agentNames ?? [:]
            let at = now()
            return await Task.detached(priority: .userInitiated) {
                var c = LearningCounts()
                c.setFeeds((try? FeedStore(store.db).signals(now: at)) ?? [], now: at)
                let styles = StyleStore(store.db)
                c.replies = ((try? styles.counts()) ?? [:]).values.reduce(0, +)
                let cards = ((try? styles.cardRecords()) ?? []).filter { $0.state == .active }.compactMap(\.style)
                c.styleCard = !cards.isEmpty
                c.styleFrom = cards.reduce(0) { $0 + $1.learnedFrom }
                c.styleLearning = ReplyStyleLearner(store: store).settings.learning
                if let teaching { c.setAgents(teaching, names: names) }
                let since = Timestamp(at.timeIntervalSince1970 - LearningCopy.feedWindow)
                c.firedThisMonth = (try? KnowledgeStore(store.db).fired(since: since)) ?? [:]
                return c
            }.value
        }
    }

    /// Noticed in Settings → What you've taught: Feeds' learned weights and the agents' tallies.
    func taughtNoticing() -> TaughtNoticing {
        let store = store, now = deps.now
        let personal = shell.agents.personal
        return TaughtNoticing(
            load: {
                var out = TaughtNoticed.feeds(FeedStore(store.db).learning(now: now()))
                if let t = personal?.teaching { out += TaughtNoticed.agents(t, names: personal?.agentNames ?? [:]) }
                return out
            },
            forget: { s in
                if s.destination == .feeds {
                    try? FeedStore(store.db).forget(s.target)
                    // What the judge said rested on those signals.
                    if s.target.kind == .source { try? FeedStore(store.db).clearWithin() }
                }
                if s.destination == .agents { personal?.forgetTally(s.target.key) }
            },
            resetAll: {
                try? FeedStore(store.db).resetLearning()
                personal?.forgetTally(nil)
            })
    }
}

/// Learned behaviour as Noticed rows, strongest first.
public enum TaughtNoticed {
    /// Weights this strong (−1…1) show; weaker ones are noise.
    public static let threshold = 0.35

    public static func feeds(_ l: FeedLearning) -> [NoticedSignal] {
        var out: [(Double, NoticedSignal)] = []
        for (k, w) in l.sources where abs(w) >= threshold {
            let name = l.names[k] ?? k
            let t = RuleTarget(.source, key: "name:" + k, label: name)
            out.append((abs(w), NoticedSignal(id: "feeds:s:" + k, destination: .feeds, target: t, effect: w > 0 ? .more : .less,
                                              line: w > 0 ? "You often read " + name : "You often skip " + name)))
        }
        // A busy source: said plainly, first, and never offered as a rule (Keep would say "More", the opposite).
        for k in l.busy {
            let name = l.names[k] ?? k
            let t = RuleTarget(.source, key: "name:" + k, label: name)
            out.append((2, NoticedSignal(id: "feeds:b:" + k, destination: .feeds, target: t, effect: .more,
                                         line: BusySourceCopy.noticed(name), keepable: false, help: l.busyReason(name))))
        }
        for (k, w) in l.topics where abs(w) >= threshold {
            let name = l.names["#" + k] ?? k
            let t = RuleTarget(.topic, key: name, label: name)
            out.append((abs(w), NoticedSignal(id: "feeds:t:" + k, destination: .feeds, target: t, effect: w > 0 ? .more : .less,
                                              line: w > 0 ? "You often read about " + name : "You often skip " + name)))
        }
        return out.sorted { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1.id < $1.1.id }.prefix(12).map(\.1)
    }

    public static func agents(_ t: NoiseTeaching, names: [String: String]) -> [NoticedSignal] {
        t.tallies.compactMap { key, tally -> NoticedSignal? in
            guard abs(tally.net) >= NoiseTeaching.threshold else { return nil }
            let parts = key.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return nil }
            let agent = names[parts[0]] ?? parts[0]
            let kind = AgentPostKind(rawValue: parts[1])?.title ?? parts[1]
            let target = RuleTarget(.kind, key: parts[1], label: agent + " · " + kind)
            return NoticedSignal(id: "agents:" + key, destination: .agents, target: target, effect: tally.net > 0 ? .more : .less,
                                 line: (tally.net > 0 ? "You found " : "You kept quiet ") + agent + "'s " + kind.lowercased())
        }.sorted { $0.id < $1.id }
    }
}

extension FeedStore {
    /// Noticed → Forget: the signals behind one learned source or topic go.
    public func forget(_ t: RuleTarget) throws {
        try db.write { db in
            switch t.kind {
            case .source:
                let name = t.key.hasPrefix("name:") ? String(t.key.dropFirst(5)) : t.key
                try db.execute(sql: "DELETE FROM feed_signal WHERE lower(trim(source)) = ?", arguments: [name])
            case .topic:
                try db.execute(sql: "DELETE FROM feed_signal WHERE lower(topics) LIKE ?", arguments: ["%\"" + t.label.lowercased() + "\"%"])
            default:
                break
            }
        }
    }
}

// MARK: - The migration

public enum TaughtMigration {
    public static let key = "taught.migrated"

    /// What the migration did, for the pipeline's watermark and for revert.
    public struct Record: Codable, Sendable, Equatable {
        public var batch: String?
        /// Teaching events up to this feedback id are carried by rules.
        public var watermark: Int64
        public var mutedFeeds: [Int64]
        public var creators: [String]
        public var domains: [String]
        public var reverted: Bool
        public var rules: Int
    }

    public static func record(_ store: CounterphaseStore) -> Record? { (try? store.meta(key, as: Record.self)) ?? nil }

    /// The watermark the pipeline honours (0: nothing migrated, or reverted).
    public static func watermark(_ store: CounterphaseStore) -> Int64 {
        guard let r = record(store), !r.reverted else { return 0 }
        return r.watermark
    }

    /// Once: earlier teaching as rules. Does nothing when it ran before (even when reverted).
    @discardableResult
    public static func run(store: CounterphaseStore, now: Timestamp) throws -> Record? {
        guard record(store) == nil else { return nil }
        let plan = try self.plan(store: store, now: now)
        let knowledge = KnowledgeStore(store.db)
        let batch = plan.rules.isEmpty ? nil : try knowledge.save(plan.rules, now: now, action: "migrate")
        let feeds = FeedStore(store.db)
        for id in plan.mutedFeeds { try feeds.setMuted(id, false) }
        for c in plan.creators { try feeds.unmute(.creator, c) }
        for d in plan.domains { try feeds.unmute(.domain, d) }
        let r = Record(batch: batch, watermark: plan.watermark, mutedFeeds: plan.mutedFeeds, creators: plan.creators, domains: plan.domains,
                       reverted: false, rules: plan.rules.count)
        try store.setMeta(key, r)
        return r
    }

    /// Back to the teaching before: the rules the migration made go (edits since included), the old flags return,
    /// and the old teaching counts again.
    public static func revert(store: CounterphaseStore, now: Timestamp) throws {
        guard var r = record(store), !r.reverted else { return }
        if let batch = r.batch { _ = try KnowledgeStore(store.db).undo(batch: batch, now: now) }
        let feeds = FeedStore(store.db)
        for id in r.mutedFeeds { try feeds.setMuted(id, true) }
        let date = Date(timeIntervalSince1970: TimeInterval(now))
        for c in r.creators { try feeds.mute(.creator, c, now: date) }
        for d in r.domains { try feeds.mute(.domain, d, now: date) }
        r.reverted = true
        try store.setMeta(key, r)
    }

    struct Plan {
        var rules: [KnowledgeRecord] = []
        var watermark: Int64 = 0
        var mutedFeeds: [Int64] = []
        var creators: [String] = []
        var domains: [String] = []
    }

    static func plan(store: CounterphaseStore, now: Timestamp) throws -> Plan {
        var plan = Plan()
        var made = Set<String>()
        func add(_ effect: RuleEffect, _ d: RuleDestination, _ t: RuleTarget, legacy: String, example: KnowledgeExample? = nil) {
            guard !t.key.isEmpty, made.insert(d.rawValue + "|" + t.id).inserted else { return }
            let body = RuleBody.taught(effect, destination: d, targets: [t], now: now, legacy: legacy)
            plan.rules.append(KnowledgeRecord.taught(body, origin: .chip, now: now, examples: example.map { [$0] } ?? []))
        }

        // Mail: thumbs on one mail, on a sender or list, on a kind.
        let events = try store.feedback().filter { $0.kind.hasPrefix("teach_") }
        plan.watermark = events.map(\.id).max() ?? 0
        let data = RuntimeStore(store)
        let teaching = try data.teachingEvents(after: 0)
        let (overrides, nudges) = Pipeline.teaching(teaching)
        let mails = try store.db.read { db -> [Int64: (mid: String, subject: String, ts: Int)] in
            guard !overrides.isEmpty else { return [:] }
            var out: [Int64: (String, String, Int)] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT id, mid, subject, ts FROM message WHERE id IN (\(overrides.keys.map(String.init).joined(separator: ",")))") {
                out[r["id"]] = (r["mid"] ?? "", r["subject"] ?? "", r["ts"])
            }
            return out
        }
        for (id, o) in overrides.sorted(by: { $0.key < $1.key }) {
            guard let m = mails[id] else { continue }
            let key = KnownMail.itemKey(mid: m.mid, id: id)
            add(o == .important ? .more : .less, .mail, RuleTarget(.item, key: key, label: "This mail"), legacy: "thumb",
                example: KnowledgeExample(mid: key, subject: m.subject, ts: m.ts))
        }
        for (k, n) in nudges.sorted(by: { $0.key < $1.key }) where n != 0 {
            let effect: RuleEffect = n > 0 ? .more : .less
            if k.hasPrefix("list:") {
                guard let list = try listID(store, listKey: k) else { continue }
                add(effect, .mail, RuleTarget(.source, key: list.id, label: list.name), legacy: "thumb")
            } else {
                let address = RuntimeStore.senderAddress(skey: k)
                guard !address.isEmpty else { continue }
                add(effect, .mail, RuleTarget(.sender, key: address, label: try senderName(store, address) ?? address), legacy: "thumb")
            }
        }
        for (kind, w) in KindWeights.weights(try store.feedback(kind: StoreMailFeedback.kindEvent)).sorted(by: { $0.key < $1.key }) where w != 0 {
            guard let c = MailCategory(rawValue: kind), c != .other else { continue }
            add(w > 0 ? .more : .less, .mail, RuleTarget(.area, key: c.rawValue, label: c.title), legacy: "thumb")
        }

        // Feeds: mutes, and thumbs on items.
        let feeds = FeedStore(store.db)
        for f in try feeds.feeds() where f.muted {
            plan.mutedFeeds.append(f.id)
            add(.never, .feeds, RuleTarget(.source, key: "feed:\(f.id)", label: f.title.isEmpty ? (f.url.host ?? "This feed") : f.title),
                legacy: "mute")
        }
        let mutes = try feeds.mutes()
        for c in mutes.creators {
            plan.creators.append(c)
            add(.never, .feeds, RuleTarget(.author, key: c, label: c), legacy: "mute")
        }
        for d in mutes.domains {
            plan.domains.append(d)
            add(.never, .feeds, RuleTarget(.source, key: "site:" + d, label: d), legacy: "mute")
        }
        var thumbs: [String: (name: String, net: Int)] = [:]
        for s in try feeds.signals(now: Date(timeIntervalSince1970: TimeInterval(now))) where s.kind == .liked || s.kind == .disliked {
            let k = FeedFavourites.fold(s.source)
            guard !k.isEmpty else { continue }
            thumbs[k, default: (s.source, 0)].net += s.kind == .liked ? 1 : -1
        }
        for (k, t) in thumbs.sorted(by: { $0.key < $1.key }) where t.net != 0 {
            add(t.net > 0 ? .more : .less, .feeds, RuleTarget(.source, key: "name:" + k, label: t.name), legacy: "thumb")
        }
        return plan
    }

    /// The list's normalised List-Id and its name, from a mail the decision gave that list key.
    static func listID(_ store: CounterphaseStore, listKey: String) throws -> (id: String, name: String)? {
        try store.db.read { db in
            guard let r = try Row.fetchOne(db, sql: """
                SELECT m.list_id, m.from_name, m.from_addr FROM message m JOIN decision d ON d.msg_id = m.id
                WHERE json_extract(d.detail, '$.listKey') = ? AND m.list_id IS NOT NULL AND m.list_id <> '' ORDER BY m.ts DESC LIMIT 1
                """, arguments: [listKey]) else { return nil }
            let id = Categoriser.normaliseListId(r["list_id"])
            guard !id.isEmpty else { return nil }
            let name: String = (r["from_name"] as String?).flatMap { $0.isEmpty ? nil : $0 } ?? r["from_addr"] ?? id
            return (id, name)
        }
    }

    static func senderName(_ store: CounterphaseStore, _ address: String) throws -> String? {
        try store.db.read { db in
            try String.fetchOne(db, sql: "SELECT from_name FROM message WHERE lower(from_addr) = ? AND from_name <> '' ORDER BY ts DESC LIMIT 1",
                                arguments: [address.lowercased()])
        }
    }
}
