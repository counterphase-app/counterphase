// The runtime's reads and writes on the store: the store half of the prototype's `pipeline.load`/`pipeline.run`,
// `matters.items`, `matters.derive_favourites`, `trackers.collect` and `shadow.pending`. Pure decisions stay in
// CounterphaseCore; this only moves rows in and out. Nothing here logs or returns mail content beyond what the
// screen shows. Every call is synchronous and must run off the main actor.

import Foundation
import GRDB
import CounterphaseConfig
import CounterphaseCore
import CounterphaseStore
import CounterphaseMail
import CounterphaseModels

public struct RuntimeStore: Sendable {
    public let store: CounterphaseStore
    var db: any DatabaseWriter { store.db }

    public init(_ store: CounterphaseStore) { self.store = store }

    public static let favouritesKey = "favourites"
    static let fingerprintKey = "pipeline.fingerprint"
    /// Minimum time between full model refits (20 minutes); changes in between score with stored weights (P2).
    public static let refitInterval: Timestamp = 20 * 60

    // MARK: Pipeline

    public struct PipelineStats: Sendable, Hashable {
        public var inbound = 0
        public var sent = 0
        public var fitted = false
        public var refitted = false
        public var decisionsWritten = 0
        public var decisionsRemoved = 0
        public var favourites = 0
    }

    /// What the decisions depend on: messages, where they sit and their flags, and the teaching events. When it has
    /// not changed since the last run, the stored decisions stand and the model is not refitted.
    func fingerprint() throws -> String {
        let taught = TaughtMigration.watermark(store)
        return try db.read { db in
            let m = try Row.fetchOne(db, sql: "SELECT COUNT(*) AS n, TOTAL(id) AS s FROM message")!
            let l = try Row.fetchOne(db, sql: """
                SELECT COUNT(*) AS n, TOTAL(COALESCE(gone_at, 0)) AS g, TOTAL(length(flags)) AS f, TOTAL(length(labels)) AS b,
                       TOTAL(uid) AS u FROM location
                """)!
            let t = try Row.fetchOne(db, sql: """
                SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS x, COUNT(msg_id) AS r FROM feedback
                WHERE kind IN ('teach_imp', 'teach_not', 'teach_undo')
                """)!
            // `r`: imported teaching attached to its mail later (PrototypeImport.resolvePending) changes the decisions.
            // The rules revision: new rules redo every stored decision once.
            let parts: [any CustomStringConvertible] = [m["n"] as Int, m["s"] as Double, l["n"] as Int, l["g"] as Double, l["f"] as Double,
                                                        l["b"] as Double, l["u"] as Double, t["n"] as Int, t["x"] as Int64, t["r"] as Int,
                                                        "r\(RulesRevision.current.rawValue)", "t\(taught)"]
            return parts.map(\.description).joined(separator: "|")
        }
    }

    /// True when the stored decisions are out of date (new mail, changed flags, mail that left, new teaching).
    public func needsPipeline() throws -> Bool {
        try store.meta(Self.fingerprintKey, as: String.self) != fingerprint()
            || (store.messageCount() > 0 && db.read { try Int.fetchOne($0, sql: "SELECT COUNT(*) FROM decision") ?? 0 } == 0)
    }

    /// Messages with where they are filed, as `pipeline.load` (CounterphaseStore): every role folder the sync reads, Gmail
    /// labels as roles, copies that left.
    func pipelineMessages() throws -> [PipelineMessage] { try store.pipelineMessages() }

    /// Teaching events keyed on the sender key the pipeline's nudges use (`skey`, as the prototype's server writes
    /// them). An event about a message with a decision takes that message's current key, so events written before
    /// keys were used (the bare address) still reach relayed senders; otherwise the stored sender stands.
    ///
    /// After the taught-rules migration (RuntimeTaught.swift), events up to its watermark are carried by rules.
    func teachingEvents() throws -> [TeachingEvent] { try teachingEvents(after: TaughtMigration.watermark(store)) }

    func teachingEvents(after watermark: Int64) throws -> [TeachingEvent] {
        let events = try store.feedback().filter { $0.kind.hasPrefix("teach_") && $0.id > watermark }
        let keys = try store.senderKeys(Set(events.compactMap(\.msgID)))
        // R2-A: feedback given for "just this" message stays an override; it must not nudge the sender. List-wide
        // feedback keeps its list key ("Future issues from this list").
        return events.map { e in
            let scope = StoreMailFeedback.scope(e)
            return TeachingEvent(kind: e.kind, msgId: e.msgID,
                                 sender: scope == "item" ? nil : scope == "list" ? e.sender : e.msgID.flatMap { keys[$0] } ?? e.sender)
        }
    }

    /// Scores inbound mail and refreshes favourite writers. Refits the importance model (and backtest) at most once per
    /// `refitInterval` (or when no weights are stored / rules revision changed); otherwise decides with stored weights
    /// (`Pipeline.score`/`decide`). Only rows whose decision changed are written to SQLite (P2, 5 December 2026).
    @discardableResult
    public func runPipeline(now: Timestamp, forceRefit: Bool = false) throws -> PipelineStats {
        let fp = try fingerprint()
        let owner = Set(OwnerProfile.load(from: store)?.cleaned.addresses ?? [])
        // Mail from an address a personal agent writes from is never a note to yourself (4 December 2026).
        let agents = MailAssistantBook.load(from: store).allSenders
        let msgs = try pipelineMessages()
        let events = try teachingEvents()
        let (overrides, _) = Pipeline.teaching(events)

        let storedModel = try store.meta("pipeline.model", as: PipelineModel.self)
        let storedRules = try store.meta("pipeline.rules", as: Int.self)
        let freshModel = storedModel.flatMap { m -> PipelineModel? in
            guard !forceRefit, storedRules == RulesRevision.current.rawValue,
                  now >= m.ts, (now - m.ts) < Self.refitInterval else { return nil }
            return m
        }

        let me: Set<String>
        let inbound: [PipelineMessage]
        let sent: [PipelineMessage]
        let features: [Int64: (FeatureVector, FeatureContext)]
        let decisions: [Int64: Decision]
        let fitted: Bool
        let refitted: Bool

        if let model = freshModel {
            let scored = Pipeline.score(msgs, weights: model.weights, teaching: events, owner: owner, agents: agents)
            me = scored.me; inbound = scored.inbound; sent = scored.sent; features = scored.features; decisions = scored.decisions
            fitted = model.info.fitted
            refitted = false
        } else {
            let run = Pipeline.run(msgs, teaching: events, now: now, owner: owner, agents: agents)
            me = run.me; inbound = run.inbound; sent = run.sent; features = run.features; decisions = run.decisions
            fitted = run.info.fitted
            refitted = true
            try store.setMeta("pipeline.model", PipelineModel(weights: run.weights, info: run.info, ts: now))
            try store.setMeta("pipeline.backtest", run.backtest)
            try store.setMeta("pipeline.rules", RulesRevision.current.rawValue)
        }

        var written = 0
        var removed = 0
        try db.write { db in
            struct Existing { var category: String; var score: Double?; var bucket: String; var detail: String }
            var existing: [Int64: Existing] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT msg_id, category, score, bucket, detail FROM decision") {
                existing[r["msg_id"]] = Existing(category: r["category"], score: r["score"], bucket: r["bucket"], detail: r["detail"])
            }
            var keep: Set<Int64> = []
            keep.reserveCapacity(inbound.count)
            for m in inbound {
                guard let d = decisions[m.id], let (x, ctx) = features[m.id] else { continue }
                keep.insert(m.id)
                let category = ctx.category.rawValue
                let bucket = d.bucket.rawValue
                let detail = try Self.json(DecisionDetail(m, x: x, reasons: d.why, override: overrides[m.id], bulk: ctx.bulk))
                if let old = existing[m.id],
                   old.category == category,
                   old.bucket == bucket,
                   old.detail == detail,
                   let oldScore = old.score, abs(oldScore - d.p) <= 1e-12 {
                    continue
                }
                try db.execute(sql: """
                    INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                    VALUES (?, ?, ?, ?, ?, 0, '', ?)
                    ON CONFLICT(msg_id) DO UPDATE SET
                      category = excluded.category, score = excluded.score, bucket = excluded.bucket,
                      detail = excluded.detail, updated = excluded.updated
                    """, arguments: [m.id, category, d.p, bucket, detail, now])
                written += 1
            }
            let stale = existing.keys.filter { !keep.contains($0) }
            if !stale.isEmpty {
                for chunk in stride(from: 0, to: stale.count, by: 400).map({ Array(stale[$0..<min($0 + 400, stale.count)]) }) {
                    let list = chunk.map(String.init).joined(separator: ",")
                    try db.execute(sql: "DELETE FROM decision WHERE msg_id IN (\(list))")
                }
                removed = stale.count
            }
        }
        try store.setMeta("pipeline.counts", ["inbound": inbound.count, "sent": sent.count, "me": me.count])
        let favourites = try deriveFavourites()
        // Taken before the run, so a change during it shows as out of date next time.
        try store.setMeta(Self.fingerprintKey, fp)
        return PipelineStats(inbound: inbound.count, sent: sent.count, fitted: fitted, refitted: refitted,
                             decisionsWritten: written, decisionsRemoved: removed, favourites: favourites)
    }

    struct PipelineModel: Codable { var weights: Weights; var info: FitInfo; var ts: Timestamp }

    /// What `pipeline.run` keeps per message for the rules, the trackers and the later teaching rescoring.
    struct DecisionDetail: Codable {
        var replied, replied48, read, flagged, kept, junk, ignored, bulk: Bool
        var latency: Int?
        var addressing: String
        var `where`: [String]
        var movedFrom: [String]
        var override: String?
        var skey: String
        var x: [String: Double]
        var reasons: [String]
        /// Rules revision 2: the strong bulk verdict and the list key (`MattersDetail`'s names).
        var bulkStrong: Bool
        var bulkFacts: [String]
        var listKey: String?

        enum CodingKeys: String, CodingKey {
            case replied, replied48, read, flagged, kept, junk, ignored, bulk, latency, addressing, `where`, override, skey, x, reasons
            case bulkStrong, bulkFacts, listKey
            case movedFrom = "moved_from"
        }

        init(_ m: PipelineMessage, x: FeatureVector, reasons: [String], override: Override?, bulk verdict: BulkVerdict? = nil) {
            bulkStrong = verdict?.strong ?? false
            bulkFacts = verdict?.facts ?? []
            listKey = verdict.flatMap { BulkVerdict.listKey(account: m.account, listId: $0.listId) }
            let s = m.signals
            replied = s.replied; replied48 = s.replied48; read = s.read; flagged = s.flagged; kept = s.kept; junk = s.junk
            ignored = s.ignored; bulk = s.bulk; latency = s.latency; addressing = s.addressing; self.where = m.where
            movedFrom = Array(Set(m.gone)).sorted(); self.override = override?.rawValue; skey = s.skey
            self.x = Dictionary(x.map { ($0.key, $0.value) }, uniquingKeysWith: { a, _ in a }); self.reasons = reasons
        }
    }

    /// Newsletter senders he reads, refreshed after every pipeline run. Returns how many are on.
    func deriveFavourites() throws -> Int {
        let rows = try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.from_name, d.detail FROM decision d JOIN message m ON m.id = d.msg_id WHERE d.category = 'newsletter' ORDER BY m.ts, m.id
                """).map { NewsletterRow(fromName: $0["from_name"], detail: Self.detail($0["detail"])) }
        }
        let (_, nudges) = Pipeline.teaching(try teachingEvents())
        let old = try store.setting(Self.favouritesKey, as: Favourites.self) ?? Favourites()
        // The owner's own newsletters are never a writer they like.
        let owner = (try? ownerIdentity()) ?? .unknown
        let mine = rows.filter { !owner.isMe(Self.senderAddress(skey: $0.detail.skey)) }
        let out = MattersRules.deriveFavourites(mine, nudges: nudges, old: old)
        try store.setSetting(Self.favouritesKey, json: out.favourites)
        return out.on
    }

    /// The address part of a sender key ("ada@example.org|ada vale" → "ada@example.org"); "" for a list key.
    static func senderAddress(skey: String?) -> String {
        let first = String((skey ?? "").split(separator: "|", maxSplits: 1).first ?? "")
        return first.contains("@") ? first : ""
    }

    static func detail(_ json: String?) -> MattersDetail {
        json.flatMap { try? JSONDecoder().decode(MattersDetail.self, from: Data($0.utf8)) } ?? MattersDetail()
    }

    static func json(_ value: some Encodable) throws -> String {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return String(decoding: try e.encode(value), as: UTF8.self)
    }

    // MARK: Classification

    /// Inbox mail with no primary row from `classifier`, newest first, as the shortest useful excerpt.
    public func unclassified(_ classifier: ClassifierID, questions: QuestionSet = .v1, limit: Int = 500) throws -> [ClassifierInput] {
        let inbox = try store.inboxLocations()
        guard !inbox.isEmpty else { return [] }
        return try db.read { db in
            let done = Set(try Int64.fetchAll(db, sql: """
                SELECT msg_id FROM classification WHERE classifier = ? AND question_set = ? AND shadow = 0
                """, arguments: [classifier.rawValue, questions.version]))
            let ids = inbox.keys.filter { !done.contains($0) }
            guard !ids.isEmpty else { return [] }
            return try Row.fetchAll(db, sql: """
                SELECT m.id, m.from_name, m.subject, m.snippet, b.text, \(PromptHeaderFacts.columns) FROM message m
                LEFT JOIN body b ON b.msg_id = m.id
                WHERE m.id IN (\(ids.map(String.init).joined(separator: ","))) ORDER BY m.ts DESC, m.id DESC LIMIT ?
                """, arguments: [limit]).map(Self.classifierInput)
        }
    }

    static func classifierInput(_ r: Row) -> ClassifierInput {
        let text = ((r["text"] as String?).flatMap { $0.isEmpty ? nil : $0 } ?? (r["snippet"] as String?) ?? "")
        // Sign-in codes never reach a model (R2-B).
        return ClassifierInput(id: r["id"], from: "\((r["from_name"] as String?) ?? "") <\((r["from_addr"] as String?) ?? "")>",
                               subject: SignInCodes.redact(r["subject"] ?? ""),
                               text: SignInCodes.redact(String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(700))),
                               headerFacts: PromptHeaderFacts.line(r))
    }

    /// Primary classifications of the given messages: the preferred classifier's row, else any other primary row (the
    /// rules floor written while the model was missing).
    func classifications(_ ids: some Collection<Int64>, preferred: ClassifierID?, questions: QuestionSet = .v1) throws -> [Int64: Classification] {
        guard !ids.isEmpty else { return [:] }
        return try db.read { db in
            var out: [Int64: Classification] = [:]
            for r in try Row.fetchAll(db, sql: """
                SELECT * FROM classification WHERE shadow = 0 AND question_set = ? AND msg_id IN (\(ids.map(String.init).joined(separator: ",")))
                """, arguments: [questions.version]) {
                let id: Int64 = r["msg_id"]
                let cid = ClassifierID(r["classifier"] as String)
                if let have = out[id], have.classifier == preferred || cid != preferred { continue }
                guard let answers = try? JSONDecoder().decode([String: [String: Double]].self, from: Data((r["answers"] as String).utf8)) else { continue }
                let abstained = (try? JSONDecoder().decode([String: String].self, from: Data((r["abstained"] as String).utf8))) ?? [:]
                out[id] = Classification(classifier: cid, questionSet: r["question_set"], modelRevision: r["model_revision"],
                                         answers: answers, abstained: abstained, latencyMs: r["latency_ms"])
            }
            return out
        }
    }

    // MARK: Items

    /// Everything in the inbox now, each with its decision, tags and tier (`matters.items`): pinned first, then newest.
    /// `config`: counterphase.toml's freshness windows and favourite writers (the built-in values by default).
    /// `overriding` (Compare, R2-D) replaces the stored classification of those messages and leaves the stored
    /// decisions untouched, so a shadow model's tiers can be computed without changing the screen.
    public func items(now: Timestamp, preferred: ClassifierID?, overriding: [Int64: Classification] = [:], config: ConfigValues = .defaults) throws -> [MailItem] {
        try itemsWithInsights(now: now, preferred: preferred, overriding: overriding, config: config).items
    }

    /// The items with R2-B's extras: the gist as the summary text, the composed why line, and per mail the chip,
    /// trust line and smart actions (`MailInsights`). Decisions stored in `decision` stay the rules' own.
    /// - Parameter summaryModel: the configured summary model; its summaries are preferred over other models'.
    /// - Parameter only: rebuild just these mails (after an open or a summary); a mail no longer in the inbox is absent.
    public func itemsWithInsights(now: Timestamp, preferred: ClassifierID?, summaryModel: String? = nil,
                                  smart: SmartPreferences = SmartPreferences(), timeZone: TimeZone = .current,
                                  overriding: [Int64: Classification] = [:], config: ConfigValues = .defaults,
                                  only: Set<Int64>? = nil)
        throws -> (items: [MailItem], insights: [Int64: MailInsight]) {
        var inbox = try store.inboxLocations()
        if let only { inbox = inbox.filter { only.contains($0.key) } }
        guard !inbox.isEmpty else { return ([], [:]) }
        var favourites = config.favourites(try store.setting(Self.favouritesKey, as: Favourites.self) ?? Favourites())
        if let people = try? FavouritePeopleStore(db).priorityCreators(), !people.isEmpty {
            let existing = Set(favourites.creators.map { $0.match.lowercased() })
            favourites.creators.append(contentsOf: people.filter { !existing.contains($0.match.lowercased()) })
        }
        let (overrides, nudges) = Pipeline.teaching(try teachingEvents())
        let watermark = TaughtMigration.watermark(store)
        let kindWeights = KindWeights.weights(try store.feedback(kind: StoreMailFeedback.kindEvent).filter { $0.id > watermark })
        let categoryOverrides = CategoryOverrides.load(try store.feedback(kind: StoreMailFeedback.categoryEvent))
        // Only the inbox's summaries: old versions and archived mail's rows stay in the table, unread.
        let summaries = try SummaryStore(db).all(model: summaryModel, ids: Set(inbox.keys))
        let later = try store.snoozed(kind: "mail", now: now)
        let handled = try store.handledIDs()
        let hidden = try store.hiddenIDs()
        var classes = try classifications(inbox.keys, preferred: preferred)
        for (id, c) in overriding { classes[id] = c }
        let ids = inbox.keys.map(String.init).joined(separator: ",")
        let (rows, files, opened) = try db.read { db in
            let rows = try Row.fetchAll(db, sql: """
                SELECT m.id, m.mid, m.account, m.from_name, m.from_addr, m.subject, m.ts, m.snippet, d.category, d.bucket, d.detail
                FROM message m JOIN decision d ON d.msg_id = m.id WHERE m.id IN (\(ids))
                """)
            var files: [Int64: [String]] = [:]
            for r in try Row.fetchAll(db, sql: "SELECT msg_id, attachments FROM body WHERE msg_id IN (\(ids))") {
                files[r["msg_id"]] = (r["attachments"] as String?).flatMap { try? JSONDecoder().decode([String].self, from: Data($0.utf8)) }
            }
            let opened = Set(try Int64.fetchAll(db, sql: "SELECT DISTINCT msg_id FROM feedback WHERE kind = 'open' AND msg_id IS NOT NULL"))
            return (rows, files, opened)
        }
        var out: [MailItem] = []
        var history: [Int64: [String: Double]] = [:]
        for r in rows {
            let id: Int64 = r["id"]
            guard let loc = inbox[id], !hidden.contains(id) else { continue }   // hidden in Counterphase: on no screen
            let row = MatterRow(id: id, mid: r["mid"], account: r["account"], fromName: r["from_name"], fromAddr: r["from_addr"],
                                subject: r["subject"], ts: r["ts"], snippet: r["snippet"], category: r["category"], bucket: r["bucket"])
            let summary = summaries[id]
            let detail = Self.detail(r["detail"])
            history[id] = detail.x ?? [:]
            var it = MattersRules.item(row, location: CounterphaseCore.InboxLocation(account: loc.location.account, unread: loc.unread,
                                                                                    pinned: loc.pinned),
                                       detail: detail, tags: TagMapping.tags(classes[id], summary: summary),
                                       favourites: favourites, override: overrides[id], nudges: nudges, attachments: files[id],
                                       later: later[String(id)], now: now, opened: opened, windows: config.freshness)
            // Classifier tags alone are not a summary: the screen shows one only when the summary model wrote it.
            it.summarised = TagMapping.shows(summary)
            if !it.summarised { it.summary = "" }
            if let w = kindWeights[it.category.rawValue] { it = KindWeights.apply(w, to: it, now: now, opened: opened) }
            categoryOverrides.apply(to: &it)
            // Replied: the server's \Answered now, or a reply sent from here that the server may not show yet.
            if loc.replied || handled.contains(id) { it.replied = true }
            // Filed mail (3 December 2026): sorted like the rest, with its folder for the faint chip.
            it.folder = loc.filedIn
            it.filedByLabel = loc.filedByLabel
            MailHandled.apply(&it)
            out.append(it)
        }
        // `decision.matters` and `decision.why` are no longer written here (3 December 2026): nothing reads them, and the
        // per-mail UPDATE ran on every reload. The columns stay; the rules' answers live on the items.
        // What Counterphase knows: explicit rules, then interest lifts, over the usual decisions (RuntimeTeaching.swift).
        if overriding.isEmpty { try applyKnowledge(&out, overrides: overrides, now: now, opened: opened, windows: config.freshness) }
        // R2-B extras, after the rules' decisions are stored. Smart actions only for mail that matters or was opened.
        let wanted = Set(out.filter { $0.matters || opened.contains($0.id) }.map(\.id))
        let facts = try bodyFacts(wanted)
        let owner = (try? ownerIdentity()) ?? .unknown
        var insights: [Int64: MailInsight] = [:]
        for i in out.indices {
            let id = out[i].id
            let insight = MailInsights.apply(&out[i], summary: summaries[id], classifierSender: classes[id]?.top("sender"),
                                             history: history[id] ?? [:], body: facts[id], now: now, opened: opened, preferences: smart,
                                             timeZone: timeZone, owner: owner)
            if insight != MailInsight(gist: insight.gist, contentLocation: insight.contentLocation) || !insight.gist.isEmpty {
                insights[id] = insight
            }
        }
        let sorted = out.sorted { a, b in a.pinned != b.pinned ? a.pinned : a.ts != b.ts ? a.ts > b.ts : a.id > b.id }
        return (sorted, insights)
    }

    /// Body facts for the detectors, from the stored message only. The parsed HTML and calendar flag are cached per
    /// message (the raw message does not change); `b.raw` is only read for uncached messages, and sender/domain lookups
    /// scan `message` once per reload rather than twice per message (P1, 5 December 2026).
    func bodyFacts(_ ids: Set<Int64>) throws -> [Int64: BodyFacts] {
        guard !ids.isEmpty else { return [:] }
        let list = ids.map(String.init).joined(separator: ",")
        return try db.read { db in
            let rows = try Row.fetchAll(db, sql: """
                SELECT m.id, m.ts, m.from_name, m.from_addr, m.list_id, m.list_unsub, m.snippet, b.text
                FROM message m LEFT JOIN body b ON b.msg_id = m.id WHERE m.id IN (\(list))
                """)
            guard !rows.isEmpty else { return [:] }

            var parsedByID: [Int64: ParsedBodyCache.Parsed] = [:]
            var uncached: [Int64] = []
            var wantedNames: Set<String> = []
            var wantedDomains: Set<String> = []
            var domainCache: [String: String?] = [:]

            func registrable(_ addr: String) -> String? {
                guard let at = addr.lastIndex(of: "@") else { return nil }
                let host = addr[addr.index(after: at)...].lowercased()
                if let cached = domainCache[host] { return cached }
                let d = RegistrableDomain.of(address: addr)
                domainCache[host] = d
                return d
            }

            for r in rows {
                let id: Int64 = r["id"]
                if let p = ParsedBodyCache.shared.get(id) {
                    parsedByID[id] = p
                } else {
                    uncached.append(id)
                }
                let name = (r["from_name"] as String?) ?? ""
                if !name.isEmpty { wantedNames.insert(name) }
                if let d = registrable((r["from_addr"] as String?) ?? "") { wantedDomains.insert(d) }
            }

            if !uncached.isEmpty {
                let rawList = uncached.map(String.init).joined(separator: ",")
                for r in try Row.fetchAll(db, sql: "SELECT msg_id, raw FROM body WHERE msg_id IN (\(rawList)) AND raw IS NOT NULL") {
                    let id: Int64 = r["msg_id"]
                    if let raw = r["raw"] as Data? {
                        let p = ParsedBodyCache.Parsed(html: MailMIME.extract(raw).html,
                                                       hasCalendar: MailMIME.calendarText(raw) != nil)
                        ParsedBodyCache.shared.put(id, p)
                        parsedByID[id] = p
                    }
                }
            }

            // One streaming scan over `message` builds both lookups in memory.
            var domainsByName: [String: [String: Int]] = [:]
            var tsByDomain: [String: [Int]] = [:]
            if !wantedNames.isEmpty || !wantedDomains.isEmpty {
                let cursor = try Row.fetchCursor(db, sql: "SELECT from_name, from_addr, ts FROM message")
                while let r = try cursor.next() {
                    let name = (r["from_name"] as String?) ?? ""
                    let addr = (r["from_addr"] as String?) ?? ""
                    let matchName = !name.isEmpty && wantedNames.contains(name)
                    if !matchName && wantedDomains.isEmpty { continue }
                    guard let d = registrable(addr) else { continue }
                    if matchName {
                        domainsByName[name, default: [:]][d, default: 0] += 1
                    }
                    if wantedDomains.contains(d) {
                        tsByDomain[d, default: []].append(r["ts"])
                    }
                }
                for key in tsByDomain.keys {
                    tsByDomain[key]?.sort()
                }
            }

            func countEarlier(_ timestamps: [Int], before ts: Int) -> Int {
                var lo = 0, hi = timestamps.count
                while lo < hi {
                    let mid = (lo + hi) >> 1
                    if timestamps[mid] < ts { lo = mid + 1 } else { hi = mid }
                }
                return lo
            }

            var out: [Int64: BodyFacts] = [:]
            out.reserveCapacity(rows.count)
            for r in rows {
                let id: Int64 = r["id"]
                let parsed = parsedByID[id] ?? ParsedBodyCache.Parsed(html: nil, hasCalendar: false)
                let addr = (r["from_addr"] as String?) ?? ""
                let name = (r["from_name"] as String?) ?? ""
                let ts: Int = r["ts"]
                let ownDomain = registrable(addr)

                var known: Set<String> = []
                if !name.isEmpty, let counts = domainsByName[name] {
                    for (d, count) in counts where count > (d == ownDomain ? 1 : 0) {
                        known.insert(d)
                    }
                }
                let earlier = ownDomain.flatMap { tsByDomain[$0] }.map { countEarlier($0, before: ts) } ?? 0
                let text = (r["text"] as String?).flatMap { $0.isEmpty ? nil : $0 } ?? (r["snippet"] as String?) ?? ""
                out[id] = BodyFacts(text: text, html: parsed.html,
                                    isList: !((r["list_id"] as String?) ?? "").isEmpty || ((r["list_unsub"] as Int?) ?? 0) != 0,
                                    hasCalendar: parsed.hasCalendar, knownDomains: known, earlierFromDomain: earlier)
            }
            return out
        }
    }

    /// Rules revision 2: the last `days` of mail decided again under the prototype's rules and the lanes, measured
    /// against what the reader did (`LaneReplay`). Counts only. Run by the owner from Settings → Models.
    public func replay(now: Timestamp, days: Int = 90, preferred: ClassifierID? = nil) throws -> LaneReplayReport {
        let msgs = try pipelineMessages()
        let ids = msgs.map(\.id)
        let classes = try classifications(ids, preferred: preferred)
        let summaries = try SummaryStore(db).all(model: nil)
        var tags: [Int64: SummaryTags] = [:]
        for id in ids { if let t = TagMapping.tags(classes[id], summary: summaries[id]) { tags[id] = t } }
        let saved = try store.setting(Self.favouritesKey, as: Favourites.self) ?? Favourites()
        let manual = Favourites(creators: saved.creators.filter { $0.source == "manual" }, interests: saved.interests)
        let events = try store.feedback()
        let opened = Set(events.filter { $0.kind == "open" }.compactMap(\.msgID))
        let down = Set(events.filter { $0.kind == "teach_not" }.compactMap(\.msgID))
        return LaneReplay.run(msgs, tags: tags, favourites: manual, opened: opened, thumbsDown: down, now: now, days: days)
    }

    /// R2-A: the reasons the pipeline stored for a decision, for the Why here popover.
    public func reasons(_ id: Int64) throws -> [String] {
        let json = try db.read { try String.fetchOne($0, sql: "SELECT detail FROM decision WHERE msg_id = ?", arguments: [id]) }
        struct Reasons: Decodable { var reasons: [String]? }
        return json.flatMap { try? JSONDecoder().decode(Reasons.self, from: Data($0.utf8)) }?.reasons ?? []
    }

    // MARK: Summaries, the reader, the trackers

    /// Whether a mail can be summarised now (8 December 2026: never summarise a mail with no text to read).
    public enum SummaryInputOutcome: Sendable {
        case ready(SummaryInput)
        /// Its body has not arrived yet: try again on a later pass.
        case waitingForBody
        /// Its body arrived but has no text to read (only pictures, or the text could not be read).
        case noText
    }

    /// What the summary model sees: the text, the attachment names and the link candidates built in code (R2-B).
    /// Sign-in codes are removed later, in the prompt itself. Nil until the body has text to read (`summaryOutcome`).
    public func summaryInput(_ id: Int64, item: MailItem? = nil) throws -> SummaryInput? {
        if case .ready(let input) = try summaryOutcome(id, item: item) { return input }
        return nil
    }

    /// The summary input once the body has arrived with enough text (`SummaryReadiness`). A body stored before the
    /// hidden-text fix whose text was lost is read again from the stored message, so it is summarised properly.
    public func summaryOutcome(_ id: Int64, item: MailItem? = nil) throws -> SummaryInputOutcome {
        let row = try db.read { db in
            try Row.fetchOne(db, sql: """
                SELECT m.id, m.from_name, m.subject, m.ts, m.snippet, b.text, b.attachments, b.msg_id IS NOT NULL AS has_body,
                       COALESCE(length(b.raw), 0) AS raw_len, \(PromptHeaderFacts.columns) FROM message m
                LEFT JOIN body b ON b.msg_id = m.id WHERE m.id = ?
                """, arguments: [id])
        }
        guard let r = row else { return .waitingForBody }
        let files = (r["attachments"] as String?).flatMap { try? JSONDecoder().decode([String].self, from: Data($0.utf8)) } ?? []
        let stored = ((r["has_body"] as Int?) ?? 0) != 0, rawBytes = (r["raw_len"] as Int?) ?? 0
        guard stored else { return .waitingForBody }
        var text: String = (r["text"] as String?) ?? ""
        if !SummaryReadiness.ready(bodyStored: true, text: text, rawBytes: rawBytes, hasAttachments: !files.isEmpty), rawBytes > 0,
           let raw = try db.read({ try Data.fetchOne($0, sql: "SELECT raw FROM body WHERE msg_id = ?", arguments: [id]) }) {
            let again = MessageRender.plainText(raw: raw)
            if again.count > text.count { text = again }
        }
        guard SummaryReadiness.ready(bodyStored: true, text: text, rawBytes: rawBytes, hasAttachments: !files.isEmpty) else {
            return .noText
        }
        let from: String = (r["from_addr"] as String?) ?? ""
        let facts = try bodyFacts([id])[id]
        let links = LinkExtractor.links(html: facts?.html, text: text, senderAddress: from,
                                        knownDomains: facts?.knownDomains ?? [])
        // Reply drafting: mail from a person asks for reply candidates in the same call.
        let wants = item.map {
            ReplyEligibility.wantsCandidates(kind: $0.kind, category: $0.category,
                                             isService: MailInsights.isService(summarySender: nil, address: from), isList: facts?.isList ?? false)
        } ?? false
        let fromName = (r["from_name"] as String?) ?? ""
        // Who wrote it, knowing the owner: the prompt then says when the writer is the reader themselves.
        let writer = ReplyWriter.resolve(text: text, displayName: fromName, address: from, owner: (try? ownerIdentity()) ?? .unknown)
        return .ready(SummaryInput(messageID: r["id"], fromName: fromName, fromAddr: from,
                                   subject: (r["subject"] as String?) ?? "", ts: r["ts"], text: text, attachments: files,
                                   links: links.candidates, wantsReplies: wants && !PromptHeaderFacts.verdict(r).strong,
                                   headerFacts: PromptHeaderFacts.line(r), writer: writer))
    }

    /// The plain text of a mail, for Listen and Save as Markdown.
    public func plainText(_ id: Int64) throws -> String? {
        try db.read { db in
            try Row.fetchOne(db, sql: "SELECT m.snippet, b.text FROM message m LEFT JOIN body b ON b.msg_id = m.id WHERE m.id = ?",
                             arguments: [id]).map { r in
                ReadableText.clean((r["text"] as String?).flatMap { $0.isEmpty ? nil : $0 } ?? r["snippet"] ?? "")
            }
        }
    }

    /// The calendar part of a mail (an invitation or .ics), for Add to Calendar.
    public func calendarText(_ id: Int64) throws -> String? {
        try db.read { try Data.fetchOne($0, sql: "SELECT raw FROM body WHERE msg_id = ?", arguments: [id]) }.flatMap(MailMIME.calendarText)
    }

    /// The message as the reader's sanitised document (Reader hook: MessageRender over the stored raw message), or nil
    /// when the body has not been fetched. A body stored without its raw message falls back to its text.
    public func bodyHTML(_ id: Int64) throws -> String? { try bodyDocument(id, remoteImages: false)?.html }

    /// As `bodyHTML`, with remote pictures loading through the reader's image scheme when `remoteImages` is on, and how
    /// many were hidden when it is off.
    public func bodyDocument(_ id: Int64, remoteImages: Bool) throws -> BodyDocument? {
        guard let row = try db.read({ try Row.fetchOne($0, sql: "SELECT raw, text FROM body WHERE msg_id = ?", arguments: [id]) }) else {
            return nil
        }
        if let raw = row["raw"] as Data?, !raw.isEmpty {
            let doc = MessageRender.document(raw: raw, remoteImages: remoteImages)
            return BodyDocument(html: doc.html, hidden: doc.hidden)
        }
        return (row["text"] as String?).flatMap { $0.isEmpty ? nil : BodyDocument(html: MessageRender.plainDocument($0), hidden: 0) }
    }

    /// The message as focus reading's blocks, read from the stored raw message rather than the sanitised document so
    /// attached (cid:) images and the addresses of remote images survive as image blocks. Nothing is fetched here.
    public func readerDocument(_ id: Int64) throws -> ReaderDocument? {
        guard let row = try db.read({ try Row.fetchOne($0, sql: "SELECT raw, text FROM body WHERE msg_id = ?", arguments: [id]) }) else {
            return nil
        }
        if let raw = row["raw"] as Data?, !raw.isEmpty {
            let parts = MailMIME.extract(raw)
            if let html = parts.html, !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return ReaderExtract.extract(html: html, cids: parts.cids)
            }
            if let plain = parts.plain, !plain.isEmpty { return ReaderExtract.extract(plain: plain) }
        }
        return (row["text"] as String?).flatMap { $0.isEmpty ? nil : ReaderExtract.extract(plain: $0) }
    }

    /// Delivery and receipt mail of the last three weeks, oldest first, for the Tracking panel (`Trackers.collect`), with
    /// each mail's category, own tracking link and ParcelDelivery markup (RuntimeTracking.swift). Excludes messages
    /// whose only live locations are trash (or that have no live location left), so deleted mail does not reappear.
    public func trackerMail(now: Timestamp) throws -> [TrackerMail] {
        let rows = try db.read { db in
            try Row.fetchAll(db, sql: """
                SELECT m.id, m.from_name, m.from_addr, m.subject, m.snippet, m.ts, d.detail, d.category, b.text
                FROM decision d JOIN message m ON m.id = d.msg_id LEFT JOIN body b ON b.msg_id = m.id
                WHERE d.category IN ('delivery', 'receipt') AND m.ts >= ?
                  AND EXISTS (
                      SELECT 1 FROM location l
                      WHERE l.msg_id = m.id AND l.gone_at IS NULL AND l.role <> 'trash'
                  )
                ORDER BY m.ts, m.id
                """, arguments: [now - Trackers.windowDays * 86_400]).map { r in
                TrackerMail(id: r["id"], fromName: r["from_name"], fromAddr: r["from_addr"], subject: r["subject"], snippet: r["snippet"],
                            ts: r["ts"], junk: Self.detail(r["detail"]).junk, text: r["text"], category: r["category"])
            }
        }
        return rows.map { m in
            var m = m
            let extras = trackerExtras(m.id, sender: m.fromAddr ?? "", text: m.text)
            m.trackLink = extras.link
            m.markup = extras.markup
            return m
        }
    }

    /// Records that a mail was opened in Counterphase. Local only; it changes the tier, never the mailbox. The sender is
    /// the message's sender key when it has a decision, else the address given.
    public func recordOpen(_ id: Int64, sender: String?, now: Timestamp) throws {
        try store.appendFeedback(kind: "open", msgID: id, sender: try store.senderKey(msgID: id) ?? sender, now: now)
    }
}

/// Parsed HTML per message, so a reload does not parse every raw message again. Bounded; cleared when full.
final class ParsedBodyCache: @unchecked Sendable {
    struct Parsed { var html: String?; var hasCalendar: Bool }
    static let shared = ParsedBodyCache()
    private let lock = NSLock()
    private var entries: [Int64: Parsed] = [:]

    func get(_ id: Int64) -> Parsed? { lock.withLock { entries[id] } }
    func put(_ id: Int64, _ p: Parsed) {
        lock.withLock {
            if entries.count > 400 { entries.removeAll() }
            entries[id] = p
        }
    }
    func clear() { lock.withLock { entries.removeAll() } }
}
