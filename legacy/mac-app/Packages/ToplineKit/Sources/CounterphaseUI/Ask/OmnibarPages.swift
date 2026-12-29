// The one bar on each page, wired to that page's own search and Ask (8 December 2026; Ask/OmnibarView.swift).
//   - Mail: typing is Mail's search (the store, operators, the result list); ↩ without a result stepped to asks
//     Mail's Ask.
//   - Feeds: typing filters the feed; a question goes to the feed chat, a request ("add a reminder…", "write to…",
//     "remember that…") to Ask's own routing.
//   - Agenda: typing lists the matching events and reminders under the bar; ↩ asks about the agenda.
//   - Reading list: typing filters the list; ↩ asks.
// Nothing here routes a request itself: that is `AskModel.ask`.

import Foundation
import CounterphaseCore
import CounterphaseStore

extension MailViewModel {
    func makeOmni() -> OmnibarModel {
        let o = OmnibarModel()
        o.onText = { [weak self] text in
            guard let self, !self.ask.awaitingReply else { return }
            // Emptied by hand: the search stays open on "Everything", as the Search box did. ✕ and Esc end it.
            if text.isEmpty { if self.searchText?.isEmpty == false { self.setSearch("") } } else { self.setSearch(text) }
        }
        o.resultCount = { [weak self] in
            guard let self, self.isSearching else { return 0 }
            return self.searchResults.count
        }
        o.move = { [weak self] delta in self?.move(delta) }
        o.open = { [weak self] picked in
            guard let self else { return }
            let stepped = picked ? self.searchResults.first { $0.id == self.openID } : nil
            if let target = stepped ?? self.searchResults.first { self.openResult(target) }
        }
        o.ask = { [weak self] question in
            guard let self else { return }
            // The answer shows over the list; the keyboard stays in the bar for a follow-up.
            let typing = self.searchFocused
            self.endSearch()
            self.searchFocused = typing
            self.ask.submit(question)
        }
        o.awaiting = { [weak self] in self?.ask.awaitingReply ?? false }
        // A long request or a dump: the inbox, not "Everything" under an empty search.
        o.onRelease = { [weak self] in
            guard let self, !self.ask.awaitingReply else { return }
            self.releaseSearch()
        }
        o.onClear = { [weak self] in
            guard let self else { return }
            let typing = self.searchFocused         // Esc clears; the keyboard is still in the bar
            self.endSearch()
            self.searchFocused = typing
        }
        o.onFocus = { [weak self] on in self?.searchFocused = on }
        return o
    }
}

extension SocialModel {
    func makeOmni() -> OmnibarModel {
        let o = OmnibarModel()
        o.onText = { [weak self] text in
            guard let self, !self.assistant.awaitingReply else { return }
            self.searchText = text
        }
        o.resultCount = { [weak self] in
            guard let self, self.isSearching else { return 0 }
            return self.rows.count { $0.item != nil }
        }
        o.move = { [weak self] delta in self?.handle(delta > 0 ? .down : .up) }
        o.open = { [weak self] picked in
            guard let self else { return }
            if !picked, let first = self.rows.first(where: { $0.item != nil }) { self.select(first.id) } else { self.handle(.enter) }
        }
        o.ask = { [weak self] question in
            guard let self else { return }
            self.searchText = ""
            self.omniTask = Task { [weak self] in await self?.omniAsk(question) }
        }
        o.awaiting = { [weak self] in self?.assistant.awaitingReply ?? false }
        o.onClear = { [weak self] in self?.searchText = "" }
        return o
    }

    /// ↩ in the bar. A request, a brain-dump, a model-first Omnibar action ("archive this", "save this for later"),
    /// or the answer to the question the last one asked, goes to Ask's own routing; a question about the feed goes to
    /// the feed chat, as "Ask about your feed" did.
    public func omniAsk(_ question: String) async {
        let modelFirst: Bool = {
            guard let engine = assistant.catalogEngine, engine.propose != nil else { return false }
            let mode = engine.routeMode()
            guard mode != .none, mode != .appleOnDevice else { return false }
            return OmnibarRoute.lane(question, local: mode == .local, appleOnDevice: false) == .modelFirst
        }()
        if assistant.awaitingReply
            || Omnibar.isRequest(question)
            || OmnibarActionCatalog.gate(question)
            || OmnibarActionCatalog.directMailProposal(question) != nil
            || Omnibar.dump(question) != nil
            || modelFirst {
            await assistant.ask(question)
            guard assistant.state == .notFound else { return }
            assistant.clear()       // not a request after all ("reply to" someone with no mail, or router said .ask): the chat answers
        }
        await insights.ask(question)
    }
}

extension UpcomingModel {
    static let omniShown = 6

    func makeOmni() -> OmnibarModel {
        let o = OmnibarModel()
        o.onText = { [weak self] text in
            guard let self, !self.ask.awaitingReply else { return }
            self.omniPick = nil
            self.omniMatches = Self.omniFilter(text, items: self.omniItems?() ?? [])
        }
        o.resultCount = { [weak self] in self?.omniMatches.count ?? 0 }
        o.move = { [weak self] delta in
            guard let self, !self.omniMatches.isEmpty else { return }
            let last = self.omniMatches.count - 1
            self.omniPick = min(last, max(0, (self.omniPick ?? (delta > 0 ? -1 : last + 1)) + delta))
        }
        o.open = { [weak self] picked in
            guard let self else { return }
            let n = picked ? self.omniPick ?? 0 : 0
            if self.omniMatches.indices.contains(n) { self.openOmniMatch(self.omniMatches[n]) }
        }
        o.ask = { [weak self] question in
            guard let self else { return }
            self.omniMatches = []; self.omniPick = nil
            self.ask.submit(question)
        }
        o.awaiting = { [weak self] in self?.ask.awaitingReply ?? false }
        o.onClear = { [weak self] in self?.omniMatches = []; self?.omniPick = nil }
        return o
    }

    /// Shows the match on the runway and empties the bar.
    func openOmniMatch(_ item: AskItem) {
        omni.clear()
        ask.services.open?(item)
    }

    /// The events and reminders holding every word typed, soonest first, at most six.
    static func omniFilter(_ text: String, items: [AskItem]) -> [AskItem] {
        guard text.trimmingCharacters(in: .whitespaces).count >= 2 else { return [] }
        return Array(items.filter { Omnibar.matches(text, in: $0.title + " " + $0.detail + " " + $0.source) }
            .sorted { $0.published < $1.published }.prefix(omniShown))
    }
}

extension ReadingListModel {
    func makeOmni() -> OmnibarModel {
        let o = OmnibarModel()
        o.onText = { [weak self] text in
            guard let self, !self.assistant.awaitingReply else { return }
            self.query = text
        }
        o.resultCount = { [weak self] in
            guard let self, !self.query.trimmingCharacters(in: .whitespaces).isEmpty else { return 0 }
            return self.sections.reduce(0) { $0 + $1.items.count }
        }
        o.move = { [weak self] delta in self?.handle(delta > 0 ? .down : .up) }
        o.open = { [weak self] picked in
            guard let self else { return }
            if !picked, let first = self.sections.first?.items.first { self.select(first.id) }
        }
        o.ask = { [weak self] question in
            guard let self else { return }
            self.query = ""
            self.assistant.submit(question)
        }
        o.awaiting = { [weak self] in self?.assistant.awaitingReply ?? false }
        o.onClear = { [weak self] in self?.query = "" }
        return o
    }

    /// A saved item holds every word typed (its title, where it is from, its gist).
    static func matches(_ item: SavedItem, query: String) -> Bool {
        Omnibar.matches(query, in: item.title + " " + item.source + " " + item.gist)
    }
}
