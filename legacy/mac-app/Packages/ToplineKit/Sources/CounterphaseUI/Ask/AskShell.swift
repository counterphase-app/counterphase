// Wires the shared Ask models into the shell (5 December 2026):
// - Mail ("Ask about your mail"): retrieves from `mail.items` and, bounded, from stored mail beyond the list (archived
//   mail with a live copy; never Trash, Junk or deleted mail), and opens cited messages in Mail.
//   The Brief's mail candidates reach the store the same way.
// - Agenda ("Ask about your agenda"): retrieves only from `upcoming.index` (and reminders before start), reveals cited items on Agenda.
// - Brief ("Ask anything"): retrieves across every area (mail, agenda, feeds, agents, parcels) and opens each citation in its own area.

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireAsk() {
        wireMailAsk()
        wireAgendaAsk()
        wireAppAsk(brief.ask)
        wireAppAsk(readingList.assistant)   // the Reading list's bar asks across Counterphase, as the Brief does
        wireAskActions()        // what an answer offers to do next (Ask/AskActionsShell.swift)
        wireAskLearning()       // Remember…, aliases, preferences, signals and Reply to a person (Ask/AskLearningShell.swift)
        wireAskForward()        // "forward this to Sam" in every Ask (Ask/AskForwardShell.swift)
        wireOmnibarActions()    // a dump read into one card to confirm (Ask/OmnibarActionShell.swift)
    }

    private func wireMailAsk() {
        let mail = self.mail
        mail.ask.now = { [weak mail] in mail?.clock.now ?? Date() }
        mail.ask.calendar = mail.clock.calendar
        mail.ask.services.retrieve = { [weak mail] question in
            guard let mail else { return [] }
            return MailAsk.candidates(question, mail: mail.ownerItems, now: mail.clock.now)
        }
        mail.ask.services.people = { [weak self] in self?.askPeople() ?? [] }
        mail.ask.services.retrieveMore = { [weak self] question, found in
            await self?.withStoredMail(question, found, now: mail.clock.now, scope: .mail) ?? found
        }
        mail.ask.services.enrich = { [weak self] items in await self?.withMailAddresses(items) ?? items }
        mail.ask.services.openItem = { [weak mail] in
            guard let mail, let item = mail.openItem else { return nil }
            let body = mail.body(item).map(MessageBodyPolicy.plainText) ?? ""
            return MailAsk.item(item, content: body)
        }
        mail.ask.services.loadContent = { [weak mail] items, _ in
            guard let mail else { return [:] }
            return Self.inMemoryMailContent(items, mail: mail)
        }
        mail.ask.services.open = { [weak self] item in
            guard let self, item.area == .mail, let id = MailAsk.mailID(from: item.id) else { return }
            self.openMail(id: id)
        }
    }

    /// Reads in-memory rendered mail bodies (fixtures, previews, or already-opened mail) when no runtime store loader
    /// is attached yet.
    static func inMemoryMailContent(_ items: [AskItem], mail: MailViewModel) -> [String: String] {
        var out: [String: String] = [:]
        var byID: [Int64: MailItem] = Dictionary(mail.ownerItems.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        if let open = mail.openItem { byID[open.id] = open }
        for item in items where item.area == .mail && item.content.isEmpty {
            guard let id = MailAsk.mailID(from: item.id), let m = byID[id],
                  let html = mail.body(m), !html.isEmpty else { continue }
            let plain = MessageBodyPolicy.plainText(html)
            if !plain.isEmpty { out[item.id] = plain }
        }
        return out
    }

    /// Adds stored mail (archived mail the list no longer holds) and inbox mail whose body matched the local FTS5
    /// index to what was found in memory, within Ask's cap. Without a store index (fixtures) the answer is unchanged.
    ///
    /// Search by meaning (8 December 2026; every time since 7 December, build 1106): a question about the owner's mail
    /// is also searched with related words: near-synonyms and word forms on this Mac, close words from the on-device
    /// word embedding, and the terms one small model call gives (other languages, synonyms, likely senders and
    /// domains). That call starts at once, alongside the local pass, and is waited for at most 6 s (cached per
    /// question). The related words search both the last three weeks and every stored message (recipients, Sent text
    /// and drafts included); mail is ranked by how many words it matches, nudged by the sentence embedding's sense of
    /// meaning. Before, the call ran only when the three-week pass found no mail, so any mail saying "Swiss" stopped a
    /// question about the Swiss consulate from finding the mail about the Swiss embassy.
    func withStoredMail(_ question: String, _ found: [AskItem], now: Date, scope: AskScope = .mail) async -> [AskItem] {
        guard let index = mail.searchIndex else { return found }
        // An agent's mail stays out of Ask (and so out of every prompt): left out here and in the store's query.
        var listed = Set(mail.storeItems.map(\.id))
        listed.formUnion(mail.items.map(\.id))
        listed.formUnion(mail.agentMailIDs)
        let agentMail = Set(mail.agentMailIDs)
        let byMeaning = MailAsk.searchesByMeaning(question, scope: scope)
        let expander = askSearchTerms
        let expansion: Task<[String]?, Never>? = byMeaning ? Task { await expander?(question) } : nil

        let bodyHits = await MailAsk.bodyMatchedItems(question, mail: mail.ownerItems, index: index, now: now)
        let stored = await MailAsk.storedItems(question, index: index, excluding: listed, now: now)
        let merged = MailAsk.merged(question, found: found, stored: bodyHits.items + stored, now: now,
                                    bodyMatchedIDs: bodyHits.matchedIDs)
        guard byMeaning || MailAsk.needsReach(question, found: merged, scope: scope), !Task.isCancelled else {
            expansion?.cancel()
            return MailAsk.mattersFirst(merged, inbox: mail.ownerItems)
        }
        let expanded: [String]?
        if let expansion { expanded = await expansion.value } else { expanded = await expander?(question) }
        guard !Task.isCancelled else { return MailAsk.mattersFirst(merged, inbox: mail.ownerItems) }
        let terms = MailAsk.terms(question, expanded: expanded)

        // The related words over the last three weeks (the list and the store), then over every stored message.
        let inList = MailAsk.listMatched(mail.ownerItems, terms: terms, now: now)
        let recent = await MailAsk.storedItems(terms: terms.related, index: index, excluding: listed, now: now)
        let reached = await MailAsk.reachHits(terms: terms.all, index: index, excluding: agentMail).map(MailAsk.storedItem)
        var hitsByTerm: [String: Set<Int64>] = [:]
        for t in terms.all where !Task.isCancelled { hitsByTerm[t] = (try? await index.ids(matching: t)) ?? [] }
        guard !Task.isCancelled else { return MailAsk.mattersFirst(merged, inbox: mail.ownerItems) }

        var seen = Set<String>()
        let pool = (merged.filter { $0.area == .mail } + inList + recent + reached).filter { seen.insert($0.id).inserted }
        let closeness = await AskMeaning.closeness(question, to: pool.map { ($0.id, $0.title + ". " + $0.detail) })
        // Matters now first, then the inbox, then archived mail: all still answered from (8 December 2026).
        let ranked = MailAsk.mattersFirst(MailAsk.ranked(pool, terms: terms, bodyHits: hitsByTerm, closeness: closeness, now: now),
                                          inbox: mail.ownerItems)
        guard !ranked.isEmpty else { return MailAsk.mattersFirst(merged, inbox: mail.ownerItems) }
        let rankedIDs = Set(ranked.map(\.id))
        let others = merged.filter { $0.area != .mail }
        // Mail the list offered without a matching word (a broad question's newest mail) keeps a place after.
        let leftover = merged.filter { $0.area == .mail && !rankedIDs.contains($0.id) }
        let lead = scope == .mail || others.isEmpty || AskMailIntent.isAboutOwnMail(question)
        return Array((lead ? ranked + others + leftover : others + ranked + leftover).prefix(AskRetrieval.cap))
    }

    /// Mail items with their sender's address, recipients and cc from the store (7 December 2026), so Ask can say
    /// who sent it, who it went to and where a follow-up goes. Without a store index the items are unchanged.
    func withMailAddresses(_ items: [AskItem]) async -> [AskItem] {
        guard let index = mail.searchIndex else { return items }
        let ids = items.compactMap { $0.area == .mail ? MailAsk.mailID(from: $0.id) : nil }
        guard !ids.isEmpty, let found = try? await index.addresses(ids: ids), !found.isEmpty else { return items }
        return items.map { item in
            guard item.area == .mail, let id = MailAsk.mailID(from: item.id), let a = found[id] else { return item }
            var out = item
            if out.fromAddress.isEmpty { out.fromAddress = a.from }
            if out.to.isEmpty { out.to = a.to }
            if out.cc.isEmpty { out.cc = a.cc }
            return out
        }
    }

    private func wireAgendaAsk() {
        let upcoming = self.upcoming
        upcoming.ask.now = { [weak upcoming] in upcoming?.now() ?? Date() }
        upcoming.ask.calendar = upcoming.calendar
        upcoming.ask.services.retrieve = { [weak self] question in
            guard let self else { return [] }
            let now = self.upcoming.now(), calendar = self.upcoming.calendar
            return AgendaAsk.candidates(question, items: self.briefAgendaAskItems(now: now, calendar: calendar), now: now, calendar: calendar)
        }
        upcoming.ask.services.openItem = { [weak self] in
            guard let self, let detailID = self.upcoming.detailID else { return nil }
            let target = AgendaAsk.itemID(detailID)
            return self.briefAgendaAskItems(now: self.upcoming.now(), calendar: self.upcoming.calendar).first { $0.id == target }
        }
        upcoming.ask.services.open = { [weak upcoming] item in
            guard let upcoming, item.area == .agenda else { return }
            upcoming.reveal(itemID: AgendaAsk.upcomingID(from: item.id))
        }
    }

    /// "Ask anything": every area, each citation opened in its own (the Brief's Ask and the Reading list's bar).
    private func wireAppAsk(_ ask: AskModel) {
        let brief = self.brief
        ask.now = { [weak brief] in brief?.now() ?? Date() }
        ask.calendar = brief.calendar
        ask.services.retrieve = { [weak self] question in
            guard let self else { return [] }
            let now = self.brief.now()
            let cal = self.brief.calendar
            let agenda = self.briefAgendaAskItems(now: now, calendar: cal)
            let trackers = self.tracking.cards.isEmpty ? self.brief.content.trackers : self.tracking.cards.map(\.tracker)
            return BriefAsk.candidates(
                question,
                mail: self.mail.ownerItems,
                agenda: agenda,
                feeds: self.social.items,
                agents: self.agents.tiers.flatMap(\.items),
                trackers: trackers,
                now: now,
                calendar: cal,
                people: self.askPeople()
            )
        }
        ask.services.people = { [weak self] in self?.askPeople() ?? [] }
        ask.services.blockedPerson = { [weak self] question in
            guard let self else { return nil }
            let now = self.brief.now()
            let readable = MailAsk.items(self.mail.ownerItems) + BriefAsk.feedsItems(self.social.items, now: now)
            return BriefAsk.blockedPersonLine(question, feeds: self.social.items, readable: readable, now: now,
                                              people: self.askPeople())
        }
        ask.services.retrieveMore = { [weak self] question, found in
            guard let self else { return found }
            // Day/week overview questions need the full multi-week agenda index (even before the Agenda tab is opened)
            // and must not run stored-mail FTS expansion that would evict calendar events and reminders.
            if BriefAsk.isDayOverviewQuestion(question) {
                if self.upcoming.index.loadedDays == 0 {
                    await self.upcoming.start()
                    await self.upcoming.settle()
                    let now = self.brief.now()
                    let cal = self.brief.calendar
                    let agenda = self.briefAgendaAskItems(now: now, calendar: cal)
                    let trackers = self.tracking.cards.isEmpty ? self.brief.content.trackers : self.tracking.cards.map(\.tracker)
                    return BriefAsk.candidates(
                        question,
                        mail: self.mail.ownerItems,
                        agenda: agenda,
                        feeds: self.social.items,
                        agents: self.agents.tiers.flatMap(\.items),
                        trackers: trackers,
                        now: now,
                        calendar: cal,
                        people: self.askPeople()
                    )
                }
                return found
            }
            return await self.withStoredMail(question, found, now: self.brief.now(), scope: .brief)
        }
        ask.services.enrich = { [weak self] items in await self?.withMailAddresses(items) ?? items }
        ask.services.loadContent = { [weak self] items, _ in
            guard let self else { return [:] }
            return Self.inMemoryMailContent(items, mail: self.mail)
        }
        ask.services.open = { [weak self] item in
            guard let self else { return }
            self.openAskItem(item)
        }
    }

    /// Favourite people with their @handles (written as "@handle" among their other names), for questions about them.
    func askPeople() -> [AskPerson] {
        brief.favourites.people().map { p in
            let raw = p.aliases.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { $0.hasPrefix("@") }
            return AskPerson(name: p.name, handles: GrokHandles.list(raw.joined(separator: ", ")).handles)
        }
    }

    /// Agenda items available to the Brief's "Ask anything": uses `upcoming.index` once loaded, falling back to
    /// `brief.inputs` so Brief Ask still covers today's events and reminders before the Agenda tab has been opened.
    func briefAgendaAskItems(now: Date, calendar: Calendar) -> [AskItem] {
        if upcoming.index.loadedDays > 0 { return AgendaAsk.items(from: upcoming.index, now: now, calendar: calendar) }
        let briefEvents: [BriefEvent]
        switch brief.inputs.calendar {
        case .events(let list): briefEvents = list
        case .raw, .unavailable: briefEvents = brief.content.events
        }
        let reminders = upcoming.reminders.items.isEmpty ? brief.inputs.reminders : upcoming.reminders.items
        let parcels = tracking.cards.isEmpty ? brief.content.trackers : tracking.cards.map(\.tracker)
        return AgendaAsk.items(events: briefEvents, reminders: reminders, parcels: parcels, now: now, calendar: calendar)
    }

    /// Navigates to any cited `AskItem` in its owning area.
    func openAskItem(_ item: AskItem) {
        switch item.area {
        case .mail:
            if let id = MailAsk.mailID(from: item.id) { openMail(id: id) }
        case .agenda:
            let target = AgendaAsk.upcomingID(from: item.id)
            select(.reminders)
            Task { [upcoming] in
                await upcoming.start()
                upcoming.reveal(itemID: target)
            }
        case .feeds:
            if let id = BriefAsk.feedID(from: item.id) {
                select(.social)
                social.reveal(id)
            }
        case .agents:
            select(.agents)
        case .trackers:
            let key = BriefAsk.trackerKey(from: item.id)
            if let t = tracking.cards.first(where: { $0.tracker.key == key })?.tracker
                ?? brief.content.trackers.first(where: { $0.key == key }) {
                openTracker(t)
            }
        }
    }
}
