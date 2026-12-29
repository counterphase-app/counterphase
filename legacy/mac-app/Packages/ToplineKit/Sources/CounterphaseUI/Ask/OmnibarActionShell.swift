// The Omnibar's action catalog on the shell (slice 2, 9 December 2026; Ask/OmnibarActionEngine.swift). One engine for
// every page's bar; its executors are the writers that already exist, and nothing here runs until a card's row is
// clicked:
//   - Archive: Mail's guarded batch archive, with Undo;
//   - Track: FollowUpCenter, which archives through Mail's own path (Track and archive);
//   - Read later: the Reading list's save and Mail's set-aside, one receipt;
//   - events and reminders: Agenda's review sheet (or the quick-add card for one item where there is no sheet);
//   - an email: New message, To found on this Mac (never an address from the model), never sent from here.

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireOmnibarActions() {
        let engine = OmnibarActionEngine()
        engine.names = { [weak self] in
            guard let quick = self?.upcoming.quickAdd else { return ([], []) }
            quick.loadDestinations()
            return (quick.calendars.map(\.title), quick.lists.map(\.title))
        }
        engine.mailItems = { [weak self] in
            guard let mail = self?.mail else { return [] }
            if let filter = mail.accountFilter {
                return mail.items.filter { MailAccountDirectory.matches($0.account, filterID: filter) }
            }
            return mail.items
        }
        engine.openMailItem = { [weak self] in self?.mail.openItem }
        engine.feedItems = { [weak self] in self?.social.items ?? [] }
        engine.openFeedItem = { [weak self] in self?.social.openItem }
        engine.quickAddSettings = { [weak self] in self?.upcoming.quickAdd?.settings ?? QuickAddSettings() }
        engine.archive = { [weak self] mails in
            await self?.mail.archiveFromPlan(mails) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
        }
        engine.archiveFeed = { [weak self] items, label in
            self?.social.archiveFromPlan(items, label: label) ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
        }
        engine.track = { [weak self] item, proposal in
            self?.followUps.trackFromPlan(item, mode: proposal.trackMode, days: proposal.checkInDays)
                ?? OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false)
        }
        engine.readLater = { [weak self] mails in
            guard let self else { return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false) }
            let list = self.readingList
            return await self.mail.readLaterFromPlan(mails) { [weak self] m in
                guard let self else { return nil }
                self.mail.noteNewsletter(.saved, m)
                guard let outcome = list.saveReporting(self.readingDraft(m)).outcome else { return nil }
                return { list.undoSave(outcome) }
            }
        }
        engine.readLaterFeed = { [weak self] items in
            guard let self else { return OmnibarExecution(line: OmnibarCardCopy.unavailable, ok: false) }
            let list = self.readingList
            return self.social.readLaterFromPlan(items) { [weak self] i in
                guard let self else { return nil }
                self.social.note(.saved, i)
                let fav = self.social.isFavourite(.source, i) || self.social.isFavourite(.author, i)
                guard let outcome = list.saveReporting(SavedDraft.feed(i, favourite: fav)).outcome else { return nil }
                return { list.undoSave(outcome) }
            }
        }
        engine.reviewAgenda = { [weak self, weak engine] found in
            self?.reviewAgendaFromPlan(found, words: engine?.lastRequest?.words ?? "")
        }
        engine.openDraft = { [weak self] draft in self?.openDraftFromPlan(draft) }
        for ask in actionAsks where ask !== itemAskRouter { ask.catalogEngine = engine }
    }

    /// Events and reminders from a dump: Agenda's review sheet, where Add is the reader's. Without the sheet (fixtures),
    /// one item opens the quick-add card instead.
    func reviewAgendaFromPlan(_ found: AgendaExtraction, words: String = "") {
        if let review = upcoming.agendaReview {
            review.startReviewDump(found, words: words)
            return
        }
        guard let quick = upcoming.quickAdd, let draft = Self.quickDraft(found, now: upcoming.now(), calendar: upcoming.calendar) else { return }
        select(.reminders)
        quick.present(draft)
    }

    /// The first event or reminder as a quick-add card.
    static func quickDraft(_ found: AgendaExtraction, now: Date, calendar: Calendar) -> QuickAddDraft? {
        if let e = found.events.first, let span = e.interval() {
            let minutes = max(5, Int(span.end.timeIntervalSince(span.start) / 60))
            return QuickAddDraft(kind: .event, title: e.title, hasDate: true, hasTime: !e.allDay && e.startTime != nil,
                                 start: span.start, minutes: minutes, place: e.location)
        }
        if let r = found.reminders.first {
            let due = r.due(zone: calendar.timeZone)
            return QuickAddDraft(kind: .reminder, title: r.title, hasDate: due != nil, hasTime: r.dueTime != nil, start: due ?? now)
        }
        return nil
    }

    /// "Open draft": New message with the subject and text, To found on this Mac when the name has one sure match.
    func openDraftFromPlan(_ draft: OmnibarDraftProposal) {
        var to: [String] = []
        if !draft.to.isEmpty {
            if let known = rememberedRecipient(draft.to) {
                to = [known.address]
            } else {
                let (matches, fromSnippet) = resolveDirectEmailCandidates(draft.to)
                if !fromSnippet, matches.count == 1, let one = matches.first { to = [one.address] }
            }
        }
        select(.mail)
        mail.openNewMail(to: to, subject: draft.subject, text: draft.body)
    }
}
