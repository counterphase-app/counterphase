// What Counterphase knows, on the runtime (docs/proposals/2026-12-03-knowledge-and-teaching.md, slice 1).
//
//   after the pipeline: `indexKnowledge` reads each new inbox mail's links and bylines once, while its body is here,
//     and matches the alias index against it (mentions, with where they matched); both are kept per mail, so rules
//     and the replay still work after the body is pruned. It returns the mail a rule decides: the classifier skips it.
//   on every reload: `applyKnowledge` places mail by rules and interest lifts after the usual rules and stores, per
//     mail, the records that decided it. Code only; one read of each small table.
//   after sorting: `judgeLifts` asks the assistant model, when one is set up, to confirm or reject new suggestions,
//     off the main thread and cached per mail. Never on scrolling or selection.
//
// The interests also include what the reader already said elsewhere: names (two words or more) and interests from
// Settings → You, and favourite writers with a full name. They are read-only records here (edited where they live).

import Foundation
import GRDB
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore

extension RuntimeStore {
    var knowledge: KnowledgeStore { KnowledgeStore(db) }

    /// The records in force, with the You pane's names and interests and the favourite writers as read-only interests.
    /// Cached per context revision (and per change to those settings).
    public func knowledgeContext() throws -> KnowledgeContext {
        let rev = try knowledge.revision()
        let extra = derivedInterests()
        var h = Hasher()
        for r in extra { h.combine(r.id); h.combine(r.state); h.combine(r.interest?.aliases) }
        return try KnowledgeContextCache.shared.context(owner: store, revision: rev, extraKey: h.finalize()) {
            // Writing-style cards shape replies, not sorting; their changes do not move the revision either.
            try knowledge.records().filter { $0.kind != .style } + extra
        }
    }

    /// Interests the reader gave elsewhere, as records with fixed ids ("you:…", "fav:…").
    func derivedInterests() -> [KnowledgeRecord] {
        let profile = ProfilePreferences.load(from: store)
        var out: [KnowledgeRecord] = []
        for n in profile.names where KnowledgeText.words(n).count >= 2 {
            out.append(KnowledgeRecord(id: "you:name:" + KnowledgeText.slug(n), kind: .interest, says: n + ": someone you named in Settings → Learning & You.",
                                       origin: .told, created: 0, interest: InterestBody(name: n, category: .person)))
        }
        for t in profile.interests where KnowledgeText.fold(t).count >= 4 {
            out.append(KnowledgeRecord(id: "you:topic:" + KnowledgeText.slug(t), kind: .interest, says: t + ": an interest in Settings → Learning & You.",
                                       origin: .told, created: 0, interest: InterestBody(name: t, category: .topic)))
        }
        // The owner's handles: a mail naming one of them "mentions you" (never a writer you like).
        let own = OwnerProfile.load(from: store)?.cleaned ?? OwnerProfile()
        let forms = own.handles.flatMap(OwnAccounts.writtenForms)
        if !forms.isEmpty {
            out.append(KnowledgeRecord(id: KnowledgeRecord.ownerID, kind: .interest, says: "You: your accounts in Settings → Learning & You.",
                                       origin: .told, created: 0, interest: InterestBody(name: "you", category: .person, aliases: forms)))
        }
        let favourites = (try? store.setting(Self.favouritesKey, as: Favourites.self)) ?? Favourites()
        for c in favourites.creators where c.on != false && !own.isMe(Self.senderAddress(skey: c.match)) {
            guard let name = c.name, KnowledgeText.words(name).count >= 2 else { continue }
            out.append(KnowledgeRecord(id: "fav:" + c.match.lowercased(), kind: .interest, says: name + ": a writer you read.",
                                       origin: c.source == "manual" ? .told : .behaviour, created: 0,
                                       confidence: c.source == "manual" ? 1 : 0.6, interest: InterestBody(name: name, category: .writer)))
        }
        for p in ((try? FavouritePeopleStore(db).all()) ?? []) where p.prioritise && !own.isMe(p.address) {
            guard KnowledgeText.words(p.name).count >= 2 || !p.aliases.isEmpty else { continue }
            let aliases = p.aliases.filter { KnowledgeText.words($0).count >= 2 || $0.count >= 4 }
            out.append(KnowledgeRecord(id: "favperson:\(p.id)", kind: .interest,
                                       says: p.name + ": a favourite person in Settings → Learning & You.",
                                       origin: .told, created: 0, confidence: 1,
                                       interest: InterestBody(name: p.name, category: .person, aliases: aliases)))
        }
        return out
    }

    /// Ids of derived interests are not stored records: they are edited in Settings → You.
    public static func isDerived(_ id: String) -> Bool { id.hasPrefix("you:") || id.hasPrefix("fav:") || id.hasPrefix("favperson:") }

    // MARK: Subjects

    /// Per mail: who sent it, its list, its kind, and what the indexer kept (facts, mentions).
    func knowledgeSubjects(_ ids: some Collection<Int64>) throws -> [Int64: KnownMail] {
        guard !ids.isEmpty else { return [:] }
        let stored = try knowledge.mentions(ids)
        return try db.read { db in
            var out: [Int64: KnownMail] = [:]
            for chunk in stride(from: 0, to: ids.count, by: 500).map({ Array(Array(ids)[$0..<min($0 + 500, ids.count)]) }) {
                for r in try Row.fetchAll(db, sql: """
                    SELECT m.id, m.mid, m.from_name, m.from_addr, m.subject, m.ts, m.list_id, d.category,
                           json_extract(d.detail, '$.bulkStrong') AS bulk, json_extract(d.detail, '$.x.note_self') AS note
                    FROM message m LEFT JOIN decision d ON d.msg_id = m.id WHERE m.id IN (\(chunk.map(String.init).joined(separator: ",")))
                    """) {
                    let id: Int64 = r["id"]
                    let s = stored[id]
                    out[id] = KnownMail(id: id, itemKey: KnownMail.itemKey(mid: r["mid"] ?? "", id: id),
                                               sender: r["from_addr"] ?? "", senderName: r["from_name"] ?? "",
                                               listId: Categoriser.normaliseListId(r["list_id"]), bulk: ((r["bulk"] as Int?) ?? 0) != 0,
                                               category: MailCategory(rawValue: r["category"] ?? "") ?? .other, subject: r["subject"] ?? "",
                                               ts: r["ts"], facts: s?.facts, mentions: s?.mentions ?? [])
                    out[id]?.noteToSelf = ((r["note"] as Double?) ?? 0) != 0
                }
            }
            return out
        }
    }

    // MARK: Index at ingest

    /// Body text kept for matching, at most this many characters (long newsletters are matched on their first part).
    static let matchChars = 20_000

    /// Reads links and bylines of inbox mail not yet indexed, and matches names again where the records changed.
    /// Returns the inbox mail a rule decides (the classifier skips it).
    @discardableResult
    public func indexKnowledge(now: Timestamp) throws -> Set<Int64> {
        let inbox = Set(try store.inboxLocations().keys)
        guard !inbox.isEmpty else { return [] }
        let ctx = try knowledgeContext()
        let have = try knowledge.mentions(inbox)
        // A header can land before its body. Retry those partial rows when the body becomes available.
        let bodyArrived = try db.read { db in
            try Int64.fetchSet(db, sql: """
                SELECT b.msg_id FROM body b JOIN item_mention m ON m.msg_id = b.msg_id WHERE m.facts IS NULL
                """)
        }
        let todo = inbox.filter { id in
            guard let prior = have[id] else { return true }
            return bodyArrived.contains(id) || (prior.rev != ctx.revision && !ctx.index.isEmpty)
        }
        if !todo.isEmpty {
            var rows: [Int64: StoredMentions] = [:]
            let subjects = try knowledgeSubjects(todo)
            for chunk in Array(todo).chunked(100) {
                let bodies = try db.read { db in
                    try Row.fetchAll(db, sql: "SELECT msg_id, text, raw FROM body WHERE msg_id IN (\(chunk.map(String.init).joined(separator: ",")))")
                }
                var byID: [Int64: Row] = [:]
                for b in bodies { byID[b["msg_id"]] = b }
                for id in chunk {
                    guard var s = subjects[id] else { continue }
                    let b = byID[id]
                    let text: String? = b?["text"]
                    var facts = have[id]?.facts
                    if facts == nil, let b {
                        let raw: Data? = b["raw"]
                        let html = ParsedBodyCache.shared.get(id)?.html ?? raw.flatMap { MailMIME.extract($0).html }
                        facts = MailFacts.extract(html: html, text: text)
                    }
                    s.facts = facts
                    var hits = KnowledgeReplay.mentions(s, index: ctx.index, bodyText: text.map { String($0.prefix(Self.matchChars)) })
                    if text == nil {
                        // The body is gone: keep body matches found at ingest for records still known.
                        for h in have[id]?.mentions ?? [] where h.places.contains(.body) && ctx.record(h.record) != nil
                            && !hits.contains(where: { $0.record == h.record && $0.member == h.member }) { hits.append(h) }
                    }
                    rows[id] = StoredMentions(facts: facts, mentions: hits, rev: ctx.revision)
                }
            }
            try knowledge.saveMentions(rows, now: now)
        }
        guard !ctx.rules.isEmpty else { return [] }
        var decided = Set<Int64>()
        // Only a rule that places mail outright (an exact lane, Never, this mail) spares the classifier; More and Less on
        // a sender or list move mail one lane from where the classifier put it.
        for (id, s) in try knowledgeSubjects(inbox) {
            if let w = RuleResolver.winner(RuleSubject.mail(s), rules: ctx.rules, context: ctx, now: now), RuleResolver.decidesOutright(w) {
                decided.insert(id)
            }
        }
        return decided
    }

    // MARK: Placing mail

    /// Rules and interest lifts over the usual decisions. `overrides`: marks on single mails, which stand.
    func applyKnowledge(_ items: inout [MailItem], overrides: [Int64: Override], now: Timestamp, opened: Set<Int64>,
                        windows: FreshnessWindows, calendar: Calendar = .current) throws {
        let ids = Set(items.map(\.id))
        let ctx = try knowledgeContext()
        guard ctx.hasAnything else {
            try knowledge.saveDecisions([:], for: ids, now: now)
            return
        }
        let subjects = try knowledgeSubjects(ids)
        let verdicts = try knowledge.judgements(ids)
        var inputs: [KnowledgeEngine.Input] = []
        for it in items {
            guard let s = subjects[it.id] else { continue }
            let fixed = it.pinned || overrides[it.id] != nil || it.later != nil || it.why == "In Junk"
            let day = Self.day(it.ts, calendar: calendar)
            inputs.append(.init(subject: s, fixed: fixed, lane: it.lane, day: day, judged: verdicts[it.id]?[LiftPrompt.key(s.mentions)]))
        }
        let outcomes = KnowledgeEngine.decide(inputs, in: ctx, calendar: calendar)
        var rows: [Int64: KnowledgeDecisionRow] = [:]
        var fires: [RuleFire] = []
        for i in items.indices {
            guard let o = outcomes[items[i].id] else { continue }
            items[i] = KnowledgeEngine.apply(o, to: items[i], now: now, opened: opened, windows: windows)
            MailHandled.apply(&items[i])
            rows[items[i].id] = KnowledgeDecisionRow(outcome: o.kind.rawValue, lane: o.lane.rawValue, records: o.reason.records, why: o.why)
            if o.kind == .rule, let r = ctx.record(o.reason.record), let s = subjects[items[i].id] { fires.append(RuleFire(r, item: s.itemKey)) }
        }
        try knowledge.saveDecisions(rows, for: ids, now: now)
        // Fired counts: each mail once per rule revision (What you've taught).
        if !fires.isEmpty { _ = try? knowledge.fire(fires, now: now) }
    }

    static func day(_ ts: Timestamp, calendar: Calendar) -> Int {
        let offset = calendar.timeZone.secondsFromGMT(for: Date(timeIntervalSince1970: TimeInterval(ts)))
        return (ts + offset) / 86_400
    }

    // MARK: Teaching

    /// The mail as Tell Counterphase sees it: its subject with the stored facts, how its source reads, its main-text
    /// link texts, and its body text while it is still here (for the card's evidence only).
    public func teachItem(_ item: MailItem) throws -> (item: TeachItem, links: [String], body: String?) {
        let s = try knowledgeSubjects([item.id])[item.id]
            ?? KnownMail(id: item.id, itemKey: KnownMail.itemKey(mid: item.mid, id: item.id), sender: item.addr,
                                senderName: item.from, bulk: item.bulk, category: item.category, subject: item.subject, ts: item.ts)
        var subject = s
        subject.bulk = subject.bulk || item.bulk
        let source = subject.senderName.isEmpty ? (subject.listId.isEmpty ? subject.sender : subject.listId) : subject.senderName
        let body = try db.read { try String.fetchOne($0, sql: "SELECT text FROM body WHERE msg_id = ?", arguments: [item.id]) }
        let links = (subject.facts?.links ?? []).filter { $0.zone == .main }.map(\.text)
        return (TeachItem(subject: subject, sourceName: source), links, body.map { String($0.prefix(Self.matchChars)) })
    }

    /// Mail of the last `days` in a scope, for the replay preview (any folder, bodies gone or not).
    public func replaySubjects(_ scope: KnowledgeScope, days: Int = 90, now: Timestamp) throws -> [KnownMail] {
        let since = now - days * 86_400
        var sql = "SELECT id FROM message WHERE ts >= ?"
        var args: [any DatabaseValueConvertible] = [since]
        switch scope.kind {
        case .sender:
            sql += " AND lower(from_addr) = ?"; args.append(scope.key)
        case .list:
            sql += " AND list_id IS NOT NULL AND list_id <> ''"
        case .item:
            sql += " AND (mid = ? OR 'id:' || id = ?)"; args.append(scope.key); args.append(scope.key)
        case .newsletters, .all:
            break
        }
        sql += " ORDER BY ts DESC LIMIT 3000"
        let ids = try db.read { try Int64.fetchAll($0, sql: sql, arguments: StatementArguments(args)) }
        return try knowledgeSubjects(ids).values.filter { scope.matches($0) }.sorted { $0.ts > $1.ts }
    }
}

extension Array {
    fileprivate func chunked(_ size: Int) -> [[Element]] {
        stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}

// MARK: - The lift check on the runtime

extension CounterphaseRuntime {
    /// Suggestions the assistant model has not seen yet, up to 8 per cycle, asked in the background. A rejected
    /// suggestion goes back down on the next reload; a failed call leaves the code match standing.
    func judgeLifts() {
        let candidates = shell.mail.ownerItems.filter(\.suggested).prefix(8)
        guard !candidates.isEmpty else { return }
        let data = data, store = store, deps = deps, now = nowStamp
        track { [weak self] in
            guard let model = (try? deps.summaries(store)) ?? nil else { return }
            let engine = LiftJudgeEngine(model: model, database: store.db, now: deps.now)
            self?.shell.activity.set(.mail, "suggest", "Checking suggestions…")
            defer { self?.shell.activity.set(.mail, "suggest", nil) }
            let changed = await Task.detached { () -> Bool in
                guard let ctx = try? data.knowledgeContext(),
                      let subjects = try? data.knowledgeSubjects(candidates.map(\.id)),
                      let done = try? data.knowledge.judgements(candidates.map(\.id)) else { return false }
                var rejected = false
                for it in candidates {
                    guard let s = subjects[it.id] else { continue }
                    let key = LiftPrompt.key(s.mentions)
                    if done[it.id]?[key] != nil { continue }
                    let ids = Set(s.mentions.map(\.record))
                    guard let (show, reason) = await engine.judge(s, hits: s.mentions, interests: ctx.records.filter { ids.contains($0.id) },
                                                                  snippet: it.snippet) else { continue }
                    try? data.knowledge.saveJudgement(msgID: it.id, key: key, verdict: show, reason: reason, model: model.route.model, now: now)
                    if !show { rejected = true }
                }
                return rejected
            }.value
            if changed { await self?.reload() }
        }
    }
}
