// The Ask component's scopes, as pure builders (5 December 2026): Mail, Agenda and the Brief each turn only their own
// area's items into `AskItem`s and retrieve a bounded set locally before the model runs. Scoping is by construction:
// a mail query never receives feed or agenda items, and an agenda query never receives mail or feed items (tested).
// Full content (mail bodies from the body table or live read-only archived fetches, full newsletter/article text,
// transcripts and notes) is attached only to the bounded retrieved candidates and trimmed to the model's token budget.

import Foundation
import CounterphaseCore
import CounterphaseStore

// MARK: - Mail

public enum MailAsk {
    /// How far back mail questions reach (about three weeks).
    public static let window: TimeInterval = 21 * 24 * 3600

    public static func itemID(_ id: Int64) -> String { "mail:\(id)" }
    public static func mailID(from id: String) -> Int64? {
        id.hasPrefix("mail:") ? Int64(id.dropFirst(5)) : Int64(id)
    }

    public static func item(_ m: MailItem, content: String = "") -> AskItem {
        var parts: [String] = []
        if m.category != .other { parts.append(m.category.rawValue) }
        if m.unread { parts.append("unread") }
        if m.lane == .held { parts.append("held back") }
        else if m.lane == .worthReading { parts.append("worth reading") }
        if m.needs == .reply { parts.append("needs reply") }
        else if m.needs == .action { parts.append("needs action") }
        if m.pinned { parts.append("pinned") }
        if m.replied { parts.append("replied") }
        let body = m.summary.isEmpty ? m.snippet : m.summary
        if !body.isEmpty { parts.append(body) }
        return AskItem(id: itemID(m.id), area: .mail,
                       source: m.from.isEmpty ? m.addr : m.from,
                       title: m.subject,
                       detail: parts.joined(separator: " · "),
                       content: content,
                       published: Date(timeIntervalSince1970: TimeInterval(m.ts)),
                       author: m.from.isEmpty ? m.addr : m.from,
                       fromAddress: m.addr, to: m.mine ? m.toLine : "")
    }

    public static func items(_ mail: [MailItem]) -> [AskItem] {
        mail.map { item($0) }
    }

    public static func candidates(_ question: String, mail: [MailItem], now: Date, cap: Int = AskRetrieval.cap,
                                  people: [AskPerson] = []) -> [AskItem] {
        // Category-specific queries ("Which newsletters did I skip this week?"): `newsletter` is a FeedTerms stop word,
        // so filter newsletters locally first and rank unread/held ones at the top.
        if question.lowercased().range(of: #"\bnewsletters?\b"#, options: .regularExpression) != nil {
            let recent = mail.filter {
                now.timeIntervalSince(Date(timeIntervalSince1970: TimeInterval($0.ts))) <= window
                    && ($0.category == .newsletter || $0.bulk)
            }
            let wantsSkipped = question.lowercased().range(of: #"\b(skip|skipped|unread|miss|missed|held)\b"#, options: .regularExpression) != nil
            let ordered = recent.sorted { a, b in
                if wantsSkipped {
                    let aSkipped = a.unread || a.lane == .held
                    let bSkipped = b.unread || b.lane == .held
                    if aSkipped != bSkipped { return aSkipped }
                }
                return (a.ts, a.id) > (b.ts, b.id)
            }
            return items(Array(ordered.prefix(cap)))
        }
        let all = items(mail)
        let found = AskRetrieval.candidates(question, items: all, now: now, cap: cap, window: window, people: people)
        if !found.isEmpty { return found }
        // Broad summary/status questions ("what did I miss?", "anything urgent?") fall back to the newest mail in window.
        guard isBroadMailQuestion(question) else { return [] }
        let recent = all.filter { now.timeIntervalSince($0.published) <= window }
        let pool = recent.isEmpty ? all : recent
        return Array(pool.sorted { ($0.published, $0.id) > ($1.published, $1.id) }.prefix(cap))
    }

    // MARK: Mail beyond the list (5 December 2026)

    /// How far back stored mail is read for a question: the same reach as the list's mail.
    public static let storedWindow: TimeInterval = window
    /// How many of the question's words are looked up in the store (names first).
    public static let storedTerms = 4

    /// The question's words worth a store search: names first, then the longer words; at most `storedTerms`.
    static func storedTerms(_ question: String) -> [String] {
        var seen = Set<String>()
        let terms = FeedTerms.queryTerms(question).filter { $0.key.count >= 3 && seen.insert($0.key).inserted }
        return terms.enumerated().sorted { a, b in
            a.element.isName != b.element.isName ? a.element.isName
                : a.element.key.count != b.element.key.count ? a.element.key.count > b.element.key.count : a.offset < b.offset
        }.prefix(storedTerms).map(\.element.key)
    }

    /// Stored mail beyond the list that a question may be about: archived and filed mail that still has a copy on the
    /// server outside Trash and Junk (the stored search's own rule), within `storedWindow`. One bounded search per
    /// word; a question with no content word reads nothing. `excluding` is the mail the list already offers.
    public static func storedItems(_ question: String, index: any MailSearchIndex, excluding: Set<Int64>, now: Date,
                                   cap: Int = AskRetrieval.cap) async -> [AskItem] {
        await storedItems(terms: storedTerms(question), index: index, excluding: excluding, now: now, cap: cap)
    }

    /// The same bounded search for given words (the related words of a question).
    public static func storedItems(terms: [String], index: any MailSearchIndex, excluding: Set<Int64>, now: Date,
                                   cap: Int = AskRetrieval.cap) async -> [AskItem] {
        let since = Timestamp(now.addingTimeInterval(-storedWindow).timeIntervalSince1970)
        var seen = excluding
        var out: [AskItem] = []
        for term in terms {
            guard !Task.isCancelled else { break }
            var query = MailSearchQuery(terms: [term], since: since)
            query.ownerOnly = true      // an agent's mail never reaches a prompt
            let hits = (try? await index.stored(query, excluding: seen, limit: cap)) ?? []
            for h in hits where seen.insert(h.id).inserted { out.append(storedItem(h)) }
        }
        return out
    }

    // MARK: Reach: all stored mail, by meaning (8 December 2026)

    /// How many stored messages the reach reads before ranking them.
    public static let reachLimit = 60

    /// The words the reach looks for: the model's terms first, then the question's own (names first), generic mail
    /// words left out, at most `AskSearchTerms.maxTerms` + `storedTerms`.
    public static func reachTerms(_ question: String, expanded: [String]?) -> [String] {
        AskSearchTerms.clean((expanded ?? []) + storedTerms(question))
    }

    /// Whether Ask should look through all stored mail for this question: nothing in what was found is mail, and the
    /// question is about mail (always in Mail's own Ask; on the Brief, when it says so or nothing else answered).
    public static func needsReach(_ question: String, found: [AskItem], scope: AskScope) -> Bool {
        guard !found.contains(where: { $0.area == .mail }) else { return false }
        guard !storedTerms(question).isEmpty else { return false }
        switch scope {
        case .mail: return true
        case .brief: return found.isEmpty || AskMailIntent.isAboutOwnMail(question)
        case .agenda, .feed: return false
        }
    }

    /// Every stored message (any date, the same live-mail rule, the owner's only) that matches any of `terms` in its
    /// sender, recipients and cc, subject, preview or indexed text: newest first from the store, then ranked by how many
    /// terms each matches. At most `cap`. `excluding` is an agent's mail.
    public static func reachItems(terms: [String], index: any MailSearchIndex, excluding: Set<Int64>,
                                  cap: Int = AskRetrieval.cap) async -> [AskItem] {
        let hits = await reachHits(terms: terms, index: index, excluding: excluding)
        guard !hits.isEmpty else { return [] }
        var bodyHits: [String: Set<Int64>] = [:]
        for t in terms where !Task.isCancelled { bodyHits[t] = (try? await index.ids(matching: t)) ?? [] }
        func fold(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let scored = hits.map { h -> (StoredMailHit, Int) in
            let hay = fold([h.subject, h.fromName, h.fromAddr, h.toAddrs, h.ccAddrs, h.snippet].joined(separator: " "))
            let n = terms.filter { t in hay.contains(fold(t)) || bodyHits[t]?.contains(h.id) == true }.count
            return (h, n)
        }
        return scored.sorted { a, b in a.1 != b.1 ? a.1 > b.1 : (a.0.ts, a.0.id) > (b.0.ts, b.0.id) }
            .prefix(cap).map { storedItem($0.0) }
    }

    /// Every stored message that matches any of `terms` (the same rule as `reachItems`), newest first, at most
    /// `reachLimit`, unranked.
    static func reachHits(terms: [String], index: any MailSearchIndex, excluding: Set<Int64>) async -> [StoredMailHit] {
        guard !terms.isEmpty, !Task.isCancelled else { return [] }
        var query = MailSearchQuery()
        query.anyTerms = terms
        query.ownerOnly = true
        return (try? await index.stored(query, excluding: excluding, limit: reachLimit)) ?? []
    }

    // MARK: Related words, every time (7 December 2026, build 1106)

    /// A mail question's words: its own, and related ones (near-synonyms and word forms on this Mac, close neighbours
    /// from the on-device word embedding, then the model's search terms when they come).
    public struct Terms: Sendable, Equatable {
        public var own: [String]
        public var related: [String]
        public init(own: [String], related: [String]) { self.own = own; self.related = related }
        public var all: [String] { own + related.filter { !own.contains($0) } }
    }

    /// The most related words a question searches with.
    public static let relatedCap = 16

    /// The question's own words and its local related words. `neighbours` adds the word embedding's close words.
    public static func localTerms(_ question: String, neighbours: Bool = true) -> Terms {
        let own = storedTerms(question)
        var related = AskLocalTerms.related(own)
        if neighbours { related += AskMeaning.neighbours(own) }
        return Terms(own: own, related: AskSearchTerms.clean(related.filter { !own.contains($0) }, limit: relatedCap))
    }

    /// The local terms with the model's added (theirs first: they know the context, ours are generic).
    public static func terms(_ question: String, expanded: [String]?, neighbours: Bool = true) -> Terms {
        var t = localTerms(question, neighbours: neighbours)
        t.related = AskSearchTerms.clean((expanded ?? []) + t.related, limit: relatedCap).filter { !t.own.contains($0) }
        return t
    }

    /// Whether a question searches by meaning every time, not only when nothing was found: Mail's Ask always, and the
    /// Brief for any specific question that isn't about public posts/X or pure calendar/schedule queries (so "swiss
    /// consulate" on the Brief reaches older mail and related words like "embassy" even without saying "email"). A
    /// broad question ("what did I miss?") or one about newsletters keeps the list's own answer.
    public static func searchesByMeaning(_ question: String, scope: AskScope) -> Bool {
        guard !storedTerms(question).isEmpty, !isBroadMailQuestion(question),
              question.lowercased().range(of: #"\bnewsletters?\b"#, options: .regularExpression) == nil else { return false }
        switch scope {
        case .mail: return true
        case .brief:
            if AskMailIntent.isAboutOwnMail(question) { return true }
            if AskMailIntent.isAboutPublicPosts(question) { return false }
            let pureCalendar = question.lowercased().range(
                of: #"\b(calendar|meetings?|schedule|agenda|reminders?)\b"#, options: .regularExpression) != nil
            return !pureCalendar
        case .agenda, .feed: return false
        }
    }

    /// Which of `terms` a mail item matches: in its sender, address, recipients, subject, preview or loaded text, or
    /// in the store's body index (`bodyHits`: term → message ids). A plain word matches a word that starts with it
    /// (four letters or more for the question's own words, five for related ones, else the whole word); a term with
    /// a space, dot or @ matches anywhere.
    static func matched(_ item: AskItem, terms: [String], own: Set<String>, bodyHits: [String: Set<Int64>]) -> Set<String> {
        func fold(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let hay = fold([item.title, item.source, item.author, item.fromAddress, item.to, item.cc, item.detail,
                        String(item.content.prefix(24_000))].joined(separator: " "))
        let words = Set(hay.split { !($0.isLetter || $0.isNumber) }.map(String.init))
        let id = mailID(from: item.id)
        var out = Set<String>()
        for t in terms {
            let f = fold(t)
            let plain = f.allSatisfy { $0.isLetter || $0.isNumber }
            let min = own.contains(t) ? 4 : 5
            let hit = plain
                ? words.contains(f) || (f.count >= min && words.contains { $0.hasPrefix(f) })
                : hay.contains(f)
            if hit || (id.map { bodyHits[t]?.contains($0) == true } ?? false) { out.insert(t) }
        }
        return out
    }

    /// Mail ranked by how many of the question's words it matches (its own words count more than related ones), with
    /// a nudge for meaning (`closeness`, 0–1 from the sentence embedding) and for recent mail. Mail that matches no
    /// word is left out. At most `cap`.
    public static func ranked(_ items: [AskItem], terms: Terms, bodyHits: [String: Set<Int64>] = [:],
                              closeness: [String: Double] = [:], now: Date, cap: Int = AskRetrieval.cap) -> [AskItem] {
        let own = Set(terms.own), all = terms.all
        var seen = Set<String>()
        let scored = items.compactMap { item -> (AskItem, Double)? in
            guard seen.insert(item.id).inserted else { return nil }
            let hit = matched(item, terms: all, own: own, bodyHits: bodyHits)
            guard !hit.isEmpty else { return nil }
            let ownHits = Double(hit.intersection(own).count)
            let relatedHits = Double(hit.count) - ownHits
            let days = max(0, now.timeIntervalSince(item.published)) / 86_400
            let score = 1.5 * ownHits + 1.0 * min(relatedHits, 3) + 0.75 * (closeness[item.id] ?? 0) + 0.5 * exp(-days / 14)
            return (item, score)
        }
        return scored.sorted { a, b in a.1 != b.1 ? a.1 > b.1 : (a.0.published, a.0.id) > (b.0.published, b.0.id) }
            .prefix(cap).map(\.0)
    }

    /// Mail in the list (within `window`) that matches any of the terms.
    static func listMatched(_ mail: [MailItem], terms: Terms, now: Date) -> [AskItem] {
        let own = Set(terms.own), all = terms.all
        return mail.lazy.filter { now.timeIntervalSince(Date(timeIntervalSince1970: TimeInterval($0.ts))) <= window }
            .map { item($0) }
            .filter { !matched($0, terms: all, own: own, bodyHits: [:]).isEmpty }
    }

    /// A stored message as a candidate: where it lives now in place of the list's lane. A draft says so; mail the
    /// owner sent or drafted names who it is to.
    static func storedItem(_ h: StoredMailHit) -> AskItem {
        var parts = [h.isDraft ? "draft (not sent)" : MailSearch.place(h).lowercased()]
        if (h.outbound || h.isDraft), !h.toAddrs.isEmpty { parts.append("to " + h.toAddrs) }
        if h.unread, !h.isDraft { parts.append("unread") }
        if h.pinned { parts.append("pinned") }
        if h.replied { parts.append("replied") }
        if !h.snippet.isEmpty { parts.append(h.snippet) }
        return AskItem(id: itemID(h.id), area: .mail,
                       source: [h.fromName, h.fromAddr].first { !$0.isEmpty } ?? "Unknown sender",
                       title: h.subject.isEmpty ? "(no subject)" : h.subject,
                       detail: parts.joined(separator: " · "),
                       published: Date(timeIntervalSince1970: TimeInterval(h.ts)),
                       author: [h.fromName, h.fromAddr].first { !$0.isEmpty } ?? "",
                       fromAddress: h.fromAddr, to: h.toAddrs, cc: h.ccAddrs)
    }

    /// Mail in the in-memory list whose synced body matched the question's words via the local FTS5 index
    /// (`search_fts`), catching facts that appear only in the body and not in subject/summary/snippet.
    public static func bodyMatchedItems(_ question: String, mail: [MailItem], index: any MailSearchIndex, now: Date,
                                        cap: Int = AskRetrieval.cap) async -> (items: [AskItem], matchedIDs: Set<String>) {
        let terms = storedTerms(question)
        guard !terms.isEmpty else { return ([], []) }
        var hitCounts: [Int64: Int] = [:]
        var allMatchedIDs = Set<String>()
        for term in terms {
            guard !Task.isCancelled else { break }
            let ids = (try? await index.ids(matching: term)) ?? []
            for id in ids {
                hitCounts[id, default: 0] += 1
                allMatchedIDs.insert(itemID(id))
            }
        }
        guard !hitCounts.isEmpty else { return ([], []) }
        let matched = mail.filter { m in
            hitCounts[m.id] != nil && now.timeIntervalSince(Date(timeIntervalSince1970: TimeInterval(m.ts))) <= window
        }.sorted { a, b in
            let ca = hitCounts[a.id] ?? 0, cb = hitCounts[b.id] ?? 0
            if ca != cb { return ca > cb }
            return (a.ts, a.id) > (b.ts, b.id)
        }
        return (items(Array(matched.prefix(cap))), allMatchedIDs)
    }

    /// What the in-memory models found, with stored/archived mail and FTS body matches that match the question: ranked
    /// together, at most `cap` (as Ask always sends). `bodyMatchedIDs` are items confirmed to match `question` in the
    /// local FTS body index so body-only matches survive even when their subject/snippet did not carry the term.
    public static func merged(_ question: String, found: [AskItem], stored: [AskItem], now: Date,
                              cap: Int = AskRetrieval.cap, bodyMatchedIDs: Set<String> = []) -> [AskItem] {
        let queryTerms = FeedTerms.queryTerms(question)
        guard !queryTerms.isEmpty else { return Array(found.prefix(cap)) }
        let headerMatching = AskRetrieval.candidates(question, items: stored, now: now, cap: cap, window: storedWindow)
        let headerIDs = Set(headerMatching.map(\.id))
        let bodyMatching = stored.filter { bodyMatchedIDs.contains($0.id) && !headerIDs.contains($0.id)
            && now.timeIntervalSince($0.published) <= storedWindow }
        let matching = headerMatching + bodyMatching
        guard !matching.isEmpty else { return Array(found.prefix(cap)) }
        let known = Set(found.map(\.id))
        let pool = found + matching.filter { !known.contains($0.id) }
        let ranked = AskRetrieval.candidates(question, items: pool, now: now, cap: cap)
        let taken = Set(ranked.map(\.id))
        let bodyExtra = pool.filter { !taken.contains($0.id) && bodyMatchedIDs.contains($0.id) }
            .sorted { ($0.published, $0.id) > ($1.published, $1.id) }
        let takenWithBody = taken.union(bodyExtra.map(\.id))
        return Array((ranked + bodyExtra + found.filter { !takenWithBody.contains($0.id) }).prefix(cap))
    }

    static func isBroadMailQuestion(_ q: String) -> Bool {
        q.lowercased().range(
            of: #"\b(today|this week|recent|latest|newest|unread|skip|skipped|miss|missed|urgent|important|attention|reply|replies|summary|summarise|summarize)\b"#,
            options: .regularExpression
        ) != nil
    }
}

// MARK: - Agenda

public enum AgendaAsk {
    public static func itemID(_ id: String) -> String { "agenda:\(id)" }
    public static func upcomingID(from id: String) -> String {
        id.hasPrefix("agenda:") ? String(id.dropFirst(7)) : id
    }

    /// Converts the loaded `UpcomingIndex` (still due + upcoming days, with exact day dates and clash flags) into `AskItem`s.
    public static func items(from index: UpcomingIndex, now: Date, calendar: Calendar = .current) -> [AskItem] {
        var out: [AskItem] = []
        var seen = Set<String>()
        for it in index.stillDue where !it.isPast && seen.insert(it.id).inserted {
            out.append(makeItem(it, dayStart: nil, clash: false, now: now, calendar: calendar))
        }
        for day in index.days {
            for it in day.items where !it.isPast {
                // Multi-day all-day events appear on each day they cover; keep distinct per-day ids so each day is searchable.
                let key = it.kind == .allDay ? "\(it.id)@\(day.offset)" : it.id
                guard seen.insert(key).inserted else { continue }
                out.append(makeItem(it, dayStart: day.start, clash: day.clashes.contains(it.id), now: now, calendar: calendar))
            }
        }
        return out
    }

    /// Converts flat `UpcomingItem`s (tests or single-day lists).
    public static func items(_ upcoming: [UpcomingItem], now: Date, calendar: Calendar = .current,
                             clashes: Set<String> = []) -> [AskItem] {
        upcoming.filter { !$0.isPast }.map { it in
            makeItem(it, dayStart: nil, clash: clashes.contains(it.id), now: now, calendar: calendar)
        }
    }

    /// Converts Brief calendar events and reminders when the Agenda tab has not yet been opened.
    public static func items(events: [BriefEvent], reminders: [ReminderItem], parcels: [Tracker] = [],
                             now: Date, calendar: Calendar = .current) -> [AskItem] {
        var out: [AskItem] = []
        for e in events where e.end > Timestamp(now.timeIntervalSince1970) {
            let id = (e.allDay ? "a:" : "e:") + e.id
            let start = Date(timeIntervalSince1970: TimeInterval(e.start))
            let end = Date(timeIntervalSince1970: TimeInterval(e.end))
            let when = e.allDay ? dayLine(start, calendar: calendar) + " · all day" : rangeLine(start: start, end: end, calendar: calendar)
            var parts = [when]
            if !e.location.isEmpty { parts.append(e.location) }
            out.append(AskItem(id: itemID(id), area: .agenda,
                               source: e.calendar.isEmpty ? "Calendar" : e.calendar,
                               title: e.title,
                               detail: parts.filter { !$0.isEmpty }.joined(separator: " · "),
                               published: start))
        }
        for r in reminders where (r.later ?? 0) == 0 {
            guard let due = r.due, due != 0 else { continue }
            let id = "r:" + r.id
            let dueDate = Date(timeIntervalSince1970: TimeInterval(due))
            let allDay = isMidnight(dueDate, calendar: calendar)
            let when = dateLine(start: dueDate, end: nil, allDay: allDay, calendar: calendar)
            var parts = [when, r.note].filter { !$0.isEmpty }
            if dueDate < (allDay ? calendar.startOfDay(for: now) : now) { parts.insert("overdue", at: 0) }
            out.append(AskItem(id: itemID(id), area: .agenda,
                               source: r.list.isEmpty ? "Reminders" : r.list,
                               title: r.title,
                               detail: parts.joined(separator: " · "),
                               content: r.note,
                               published: dueDate))
        }
        for parcel in parcels where parcel.kind == "delivery" && !parcel.delivered {
            guard let eta = UpcomingBuckets.parcelETA(parcel, calendar: calendar) else { continue }
            let item = UpcomingItem(id: "p:" + parcel.key, kind: .parcel,
                                    title: parcel.title.isEmpty ? "A parcel" : parcel.title,
                                    detail: parcel.status, overdue: eta < calendar.startOfDay(for: now), parcel: parcel)
            out.append(makeItem(item, dayStart: eta, clash: false, now: now, calendar: calendar))
        }
        return out
    }

    public static func candidates(_ question: String, index: UpcomingIndex, now: Date,
                                  calendar: Calendar = .current, cap: Int = AskRetrieval.cap) -> [AskItem] {
        candidates(question, items: items(from: index, now: now, calendar: calendar), now: now, calendar: calendar, cap: cap)
    }

    public static func candidates(_ question: String, upcoming: [UpcomingItem], now: Date,
                                  calendar: Calendar = .current, clashes: Set<String> = [], cap: Int = AskRetrieval.cap) -> [AskItem] {
        candidates(question, items: items(upcoming, now: now, calendar: calendar, clashes: clashes), now: now, calendar: calendar, cap: cap)
    }

    static func candidates(_ question: String, items all: [AskItem], now: Date,
                           calendar: Calendar = .current, cap: Int = AskRetrieval.cap) -> [AskItem] {
        // Expand "today" / "tomorrow" into the actual weekday name so day-specific questions match agenda items directly.
        let expanded = expandRelativeDays(question, now: now, calendar: calendar)
        let found = AskRetrieval.candidates(expanded, items: all, now: now, cap: cap)
        if !found.isEmpty { return found }
        // Availability/schedule questions ("when am I free on Thursday afternoon?", "do I have any clashes?") still need
        // the soonest agenda items even if that day is completely free.
        guard isScheduleQuestion(question) else { return [] }
        let soonest = all.sorted { ($0.published, $0.title) < ($1.published, $1.title) }
        return Array(soonest.prefix(cap))
    }

    private static func makeItem(_ it: UpcomingItem, dayStart: Date?, clash: Bool, now: Date, calendar: Calendar) -> AskItem {
        let source: String
        switch it.kind {
        case .event, .allDay: source = it.event?.calendar.isEmpty == false ? it.event!.calendar : "Calendar"
        case .reminder: source = it.reminder?.list.isEmpty == false ? it.reminder!.list : "Reminders"
        case .parcel: source = it.parcel?.carrier.isEmpty == false ? it.parcel!.carrier : "Parcel"
        case .followUp: source = "Mail"
        }
        let reminderDue = it.reminder?.due.map { Date(timeIntervalSince1970: TimeInterval($0)) }
        let parcelETA = it.parcel.flatMap { UpcomingBuckets.parcelETA($0, calendar: calendar) }
        let startDate = it.start.map { Date(timeIntervalSince1970: TimeInterval($0)) } ?? parcelETA ?? reminderDue ?? dayStart
        let endDate = it.end.map { Date(timeIntervalSince1970: TimeInterval($0)) }
        var parts: [String] = []
        if it.overdue { parts.append("overdue") }
        if let startDate {
            let line = dateLine(start: startDate, end: endDate, allDay: it.kind == .allDay || it.kind == .parcel || it.kind == .followUp || (it.kind == .reminder && isMidnight(startDate, calendar: calendar)), calendar: calendar)
            if !line.isEmpty { parts.append(line) }
        }
        if clash { parts.append("clashes with another event") }
        if let loc = it.event?.location, !loc.isEmpty { parts.append(loc) }
        if !it.detail.isEmpty && it.detail != source && it.detail != it.event?.location { parts.append(it.detail) }
        return AskItem(id: itemID(it.id), area: .agenda, source: source, title: it.title,
                       detail: parts.joined(separator: " · "),
                       content: it.reminder?.note ?? "",
                       published: startDate ?? now)
    }

    /// "Thursday 4 Dec · 14:00–15:30" for a timed event, "Thursday 4 Dec · 14:00" for a timed reminder,
    /// "Thursday 4 Dec · all day" for an all-day item. Full weekday name makes weekday queries match locally.
    static func dateLine(start: Date, end: Date?, allDay: Bool, calendar: Calendar) -> String {
        let day = dayLine(start, calendar: calendar)
        if allDay || isMidnight(start, calendar: calendar) {
            return day + (allDay ? " · all day" : "")
        }
        if let end, end > start {
            return rangeLine(start: start, end: end, calendar: calendar)
        }
        return day + " · " + timeLine(start, calendar: calendar)
    }

    static func rangeLine(start: Date, end: Date, calendar: Calendar) -> String {
        dayLine(start, calendar: calendar) + " · " + timeLine(start, calendar: calendar) + "–" + timeLine(end, calendar: calendar)
    }

    private static func dayLine(_ d: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "EEEE d MMM"
        return f.string(from: d)
    }

    private static func timeLine(_ d: Date, calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "HH:mm"
        return f.string(from: d)
    }

    private static func isMidnight(_ d: Date, calendar: Calendar) -> Bool {
        calendar.component(.hour, from: d) == 0 && calendar.component(.minute, from: d) == 0
    }

    private static func expandRelativeDays(_ question: String, now: Date, calendar: Calendar) -> String {
        let lower = question.lowercased()
        var extra: [String] = []
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = calendar.timeZone
        f.dateFormat = "EEEE"
        if lower.range(of: #"\btoday\b"#, options: .regularExpression) != nil {
            extra.append(f.string(from: now))
        }
        if lower.range(of: #"\btomorrow\b"#, options: .regularExpression) != nil,
           let next = calendar.date(byAdding: .day, value: 1, to: now) {
            extra.append(f.string(from: next))
        }
        return extra.isEmpty ? question : question + " " + extra.joined(separator: " ")
    }

    private static func isScheduleQuestion(_ q: String) -> Bool {
        q.lowercased().range(
            of: #"\b(free|busy|clash|clashes|overlap|today|tomorrow|week|morning|afternoon|evening|upcoming|coming|next|schedule|agenda|plans|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b"#,
            options: .regularExpression
        ) != nil
    }
}

// MARK: - Brief (everything)

public enum BriefAsk {
    public static let feedsWindow: TimeInterval = 21 * 24 * 3600
    public static let agentsWindow: TimeInterval = 14 * 24 * 3600

    public static func feedItemID(_ id: Int64) -> String { "feed:\(id)" }
    public static func feedID(from id: String) -> Int64? {
        id.hasPrefix("feed:") ? Int64(id.dropFirst(5)) : Int64(id)
    }

    public static func agentItemID(_ id: String) -> String { "agent:\(id)" }
    public static func trackerItemID(_ key: String) -> String { "parcel:\(key)" }
    public static func trackerKey(from id: String) -> String {
        id.hasPrefix("parcel:") ? String(id.dropFirst(7)) : id
    }

    /// Feed items Ask may read, each with its real author (7 December 2026): an X via Grok card names the person whose
    /// posts it holds and their @handle, and its text goes labelled ("Posts by Alex Example (@alexex) on X…") as in
    /// Ask about this item. Items the reader keeps from AI (`aiBlocked`) never go, nor items with automatic summaries
    /// switched off (9 December 2026): only Ask about this item, asked on the item itself, reads those.
    public static func feedsItems(_ feeds: [SocialItem], now: Date, calendar: Calendar = .current) -> [AskItem] {
        feeds.filter { now.timeIntervalSince($0.published) <= feedsWindow && !$0.commercial && $0.automaticAIAllowed }.map {
            feedItem($0, calendar: calendar)
        }
    }

    static func feedItem(_ i: SocialItem, calendar: Calendar = .current) -> AskItem {
        let (author, handles) = author(of: i)
        // A link-only item: its listing until the loader reads the article (AskContentLoader), never the raw stub.
        var content = i.text.isEmpty ? "" : ReadableText.clean(i.aiExcerpt)
        if let d = i.x?.person {
            content = ItemAskFeedText.personText(d, calendar: calendar)
        } else if let p = i.x?.post {
            content = ItemAskFeedText.postText(p, personName: i.x?.personName, calendar: calendar)
        }
        return AskItem(id: feedItemID(i.id), area: .feeds,
                       source: i.sourceTitle.isEmpty ? i.creator : i.sourceTitle,
                       title: i.title, detail: i.gist, content: content, published: i.published,
                       author: author, handles: handles)
    }

    /// Who wrote a feed item: the person whose X posts it holds (with their handle), else its author. The feed's own
    /// name stands in for the author only when nothing else is known, so it is never credited as a person.
    static func author(of i: SocialItem) -> (String, [String]) {
        if let d = i.x?.person { return (d.displayName, [d.handle]) }
        if let p = i.x?.post {
            let owner = p.kind == .repost ? (p.repostedBy ?? p.handle) : p.handle
            let name = i.x?.personName ?? (p.kind == .repost ? "" : p.name ?? "")
            return (name.isEmpty ? (i.creator == i.sourceTitle ? "" : i.creator) : name, [owner])
        }
        return (i.creator == i.sourceTitle ? "" : i.creator, [])
    }

    /// When the question names a person whose feed items are all kept from AI (and nothing of theirs is readable),
    /// the one line Ask shows instead of answering from someone else's items (7 December 2026).
    public static func blockedPersonLine(_ question: String, feeds: [SocialItem], readable: [AskItem], now: Date,
                                         people: [AskPerson] = []) -> String? {
        let blocked = feeds.filter { now.timeIntervalSince($0.published) <= feedsWindow && $0.aiBlocked != nil }
        guard !blocked.isEmpty else { return nil }
        let blockedItems = blocked.map { feedItem($0) }
        guard let person = AskPersonQuery.resolve(question, items: blockedItems + readable, people: people),
              !readable.contains(where: person.owns) else { return nil }
        let theirs = zip(blocked, blockedItems).filter { person.owns($0.1) }.map(\.0)
        guard let first = theirs.first, let reason = first.aiBlocked else { return nil }
        let name = person.display
        switch reason {
        case SourcePolicy.grokBlockedText:
            return "\(name)'s X posts are here, but Ask can't read them while \u{201C}Allow AI summaries and hand-over\u{201D} is off in Settings → Feeds & Podcasts → X (via Grok)."
        case SourcePolicy.telegramBlockedText:
            return "\(name)'s Telegram messages are here, but Ask can't read them: Telegram's terms. You can allow AI for Telegram in Settings → Feeds & Podcasts."
        default:
            return "\(name)'s items are here, but Ask can't read them: \(reason)."
        }
    }

    public static func agentItems(_ agents: [AgentStatus], now: Date) -> [AskItem] {
        agents.filter { now.timeIntervalSince($0.ts) <= agentsWindow }.map { a in
            var sections: [String] = []
            if let q = a.question, !q.isEmpty { sections.append(q) }
            for req in a.requests {
                for rq in req.questions {
                    let text = [rq.header ?? "", rq.text].filter { !$0.isEmpty }.joined(separator: ": ")
                    if !text.isEmpty, !sections.contains(text) { sections.append(text) }
                }
            }
            if let opening = a.opening, !opening.isEmpty { sections.append("Prompt: " + opening) }
            if !a.tail.isEmpty { sections.append(a.tail.joined(separator: "\n")) }
            return AskItem(id: agentItemID(a.id), area: .agents, source: a.agent, title: a.line,
                           detail: a.question ?? a.summary ?? a.detail,
                           content: sections.joined(separator: "\n\n"),
                           published: a.ts)
        }
    }

    public static func trackerItems(_ trackers: [Tracker]) -> [AskItem] {
        trackers.map {
            AskItem(id: trackerItemID($0.key), area: .trackers,
                    source: $0.carrier.isEmpty ? ($0.merchant.isEmpty ? "Parcel" : $0.merchant) : $0.carrier,
                    title: $0.title.isEmpty ? "A parcel" : $0.title,
                    detail: [$0.status, $0.eta].filter { !$0.isEmpty }.joined(separator: " · "),
                    published: Date(timeIntervalSince1970: TimeInterval($0.ts)))
        }
    }

    /// Everything across all areas, each bounded, then scored and capped. When nothing matches keywords on a broad
    /// overview question ("What needs my attention today?"), a balanced cross-area mix stands in.
    public static func candidates(_ question: String, mail: [MailItem], agenda: [AskItem], feeds: [SocialItem],
                                  agents: [AgentStatus], trackers: [Tracker], now: Date,
                                  calendar: Calendar = .current, cap: Int = AskRetrieval.cap,
                                  people: [AskPerson] = []) -> [AskItem] {
        let mailPool = MailAsk.items(mail).filter { now.timeIntervalSince($0.published) <= MailAsk.window }
        let feedPool = feedsItems(feeds, now: now, calendar: calendar)
        let agentPool = agentItems(agents, now: now)
        let trackerPool = trackerItems(trackers)
        let all = mailPool + agenda + feedPool + agentPool + trackerPool
        let found = AskRetrieval.candidates(question, items: all, now: now, cap: cap, people: people)
        let isDayOverview = isDayOverviewQuestion(question)
        if !found.isEmpty && !isDayOverview { return found }

        guard isDayOverview || isBroadOverviewQuestion(question) else { return [] }

        var mix: [AskItem] = []
        let startOfToday = calendar.startOfDay(for: now)
        let qLower = question.lowercased()
        let asksTomorrowOnly = qLower.contains("tomorrow") && !qLower.contains("today") && !qLower.contains("week")
        let asksMultiDay = qLower.contains("next week") || qLower.contains("this week")
            || qLower.contains("agenda") || qLower.contains("calendar") || qLower.contains("schedule")
            || qLower.range(of: #"\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|upcoming)\b"#, options: .regularExpression) != nil
        let windowStart: Date
        let windowEnd: Date
        if asksTomorrowOnly {
            windowStart = calendar.date(byAdding: .day, value: 1, to: startOfToday) ?? startOfToday.addingTimeInterval(86_400)
            windowEnd = calendar.date(byAdding: .day, value: 2, to: startOfToday) ?? startOfToday.addingTimeInterval(2 * 86_400)
        } else if asksMultiDay {
            windowStart = startOfToday
            windowEnd = calendar.date(byAdding: .day, value: 14, to: startOfToday) ?? startOfToday.addingTimeInterval(14 * 86_400)
        } else {
            windowStart = startOfToday
            windowEnd = calendar.date(byAdding: .day, value: 2, to: startOfToday) ?? startOfToday.addingTimeInterval(2 * 86_400)
        }
        let soonestAgenda = agenda.filter { item in
            let isOverdueReminder = !asksTomorrowOnly && item.id.hasPrefix("agenda:r:") && item.published < startOfToday
            let inWindow = item.published >= windowStart && item.published < windowEnd
            return isOverdueReminder || inWindow
        }.sorted { $0.published < $1.published }
        let agendaCap = isDayOverview ? (asksMultiDay ? 12 : 10) : 5
        mix += soonestAgenda.prefix(agendaCap)
        mix += MailAsk.items(mail.filter(\.matters)).sorted { $0.published > $1.published }.prefix(3)
        mix += found.prefix(3)
        mix += agentItems(agents.filter { $0.state == .needsYou || $0.state == .replied }, now: now).prefix(2)
        mix += trackerItems(trackers.filter { !$0.delivered }).prefix(2)
        if !isDayOverview {
            mix += feedPool.sorted { $0.published > $1.published }.prefix(2)
        }
        var seen = Set<String>()
        return mix.filter { seen.insert($0.id).inserted }.prefix(cap).map { $0 }
    }

    /// Convenience overload accepting `[UpcomingItem]` directly.
    public static func candidates(_ question: String, mail: [MailItem], upcoming: [UpcomingItem], feeds: [SocialItem],
                                  agents: [AgentStatus], trackers: [Tracker], now: Date,
                                  calendar: Calendar = .current, cap: Int = AskRetrieval.cap) -> [AskItem] {
        candidates(question, mail: mail, agenda: AgendaAsk.items(upcoming, now: now, calendar: calendar),
                   feeds: feeds, agents: agents, trackers: trackers, now: now, calendar: calendar, cap: cap)
    }

    /// True when the owner asks for a day/week/task/priority overview ("what do I have to do tomorrow", "what do I need
    /// to do today", "what is on my agenda next week") so calendar events and reminders are always included alongside mail.
    public static func isDayOverviewQuestion(_ q: String) -> Bool {
        let lower = q.lowercased()
        let patterns = [
            #"\bwhat\s+(do\s+i\s+(need|have)(\s+to)?|should\s+i|to)\s+(do|focus)\b"#,
            #"\bwhat\s+do\s+i\s+have\s+(today|tomorrow|this\s+week|next\s+week|on)\b"#,
            #"\bwhat\s+does\s+my\s+(day|week|schedule|agenda)\s+look\s+like\b"#,
            #"\b(my\s+(day|schedule|agenda|calendar|reminders|tasks)|plan\s+my\s+day|on\s+my\s+plate|do\s+first|first\s+thing)\b"#,
            #"\bwhat('?s|\s+is)\s+(on|happening|coming\s+up|left|planned)\s+(for\s+)?(today|tomorrow|this\s+week|next\s+week|my\s+calendar|my\s+agenda)\b"#,
            #"\b(on\s+my\s+(agenda|calendar)|next\s+week|this\s+week)\b"#,
            #"\bwhat\s+needs\s+my\s+attention\b"#,
            #"\b(priorit(y|ies|ise|ize)|today'?s\s+(plan|agenda|schedule|tasks|reminders)|tomorrow'?s\s+(plan|agenda|schedule|tasks|reminders))\b"#,
        ]
        return patterns.contains { lower.range(of: $0, options: .regularExpression) != nil }
    }

    private static func isBroadOverviewQuestion(_ q: String) -> Bool {
        q.lowercased().range(
            of: #"\b(attention|today|tomorrow|this week|miss|missed|away|summary|summarise|summarize|happening|going on|urgent|important|waiting|coming up|overview|update|updates|day|plans|everything)\b"#,
            options: .regularExpression
        ) != nil
    }
}
