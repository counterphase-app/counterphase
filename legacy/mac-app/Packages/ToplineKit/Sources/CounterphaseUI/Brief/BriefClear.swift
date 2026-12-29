// Clear a section of the Brief (owner, 3 December 2026), as Mail and Feeds clear theirs: a quiet "Clear" on the
// header's hover, and on right-click. Each kind clears the way its own row does, and nothing is completed in bulk:
//   - Today / Next up: events are marked done (off the Brief, still in the calendar; `doneEvents`); reminders are only
//     hidden from the Brief until the end of the day, never completed.
//   - To process: the mail shown is archived as one batch through the same guarded path as Mail's Archive all, so Z
//     moves exactly those back. Mail that may not be archived from here stays. (Even with Settings → Mail → Checkmark
//     set to Delete, a clear archives: a batch of deletions could not be undone as one.)
//   - From your feeds, or one of its groups: the picks are dismissed (marked seen; they stay in Feeds).
//   - Your agents: the requests shown are hidden from the Brief for the day; the Agents tab keeps them.
// One status line, and Z undoes the whole batch.

import Foundation
import CounterphaseCore

public enum BriefClearSection: Hashable, Sendable {
    case today, mail, agents
    /// From your feeds; a group (To watch, To read…) or nil for the whole section.
    case feeds(FeedUse?)

    /// The hover text on the Clear button.
    public var help: String {
        switch self {
        case .today: "Clear these from the Brief. Events are marked done and reminders hidden until tomorrow; Calendar and Reminders keep them"
        case .mail: "Clear these from the Brief by archiving them, as one batch. Z moves them back"
        case .feeds: "Clear these from the Brief. They stay in Feeds"
        case .agents: "Clear these from the Brief for today. The Agents tab keeps them"
        }
    }
}

enum BriefClearBatch: Equatable {
    case today(events: [String], reminders: [String])
    case mail(ids: [Int64])
    case feeds([Int64])
    case agents([String])
    /// From your favourites' Mark caught up: feed items marked seen, mail keys hidden here.
    case favourites(feeds: [Int64], mail: [String])
}

enum BriefClearText {
    static func count(_ n: Int, _ one: String, _ many: String) -> String { n == 1 ? "1 " + one : "\(n) " + many }

    static func today(events: Int, reminders: Int) -> String {
        let parts = [events > 0 ? count(events, "event", "events") : nil, reminders > 0 ? count(reminders, "reminder", "reminders") : nil]
            .compactMap { $0 }.joined(separator: " and ")
        return "Cleared \(parts) from the Brief; Calendar and Reminders keep them · Z to undo"
    }

    static func feeds(_ n: Int) -> String { "Cleared \(count(n, "pick", "picks")) from the Brief. They stay in Feeds · Z to undo" }
    static func agents(_ n: Int) -> String { "Cleared \(count(n, "request", "requests")) from the Brief for today. Agents keeps them · Z to undo" }

    static func mail(_ out: BulkArchiveOutcome) -> String {
        let done = out.archived.count
        if done == 0 { return out.firstError ?? "Nothing was archived" }
        var line = "Archived \(count(done, "mail", "mails"))"
        if !out.failed.isEmpty { line += "; \(out.failed.count) stayed in the inbox" }
        return line + (out.undo.isEmpty ? "" : " · Z to undo")
    }
}

extension BriefModel {
    // MARK: What is hidden here

    /// Cleared from the Brief only, and not yet past its day.
    func hides(_ key: String) -> Bool { hiddenHere[key].map { $0 > nowStamp } ?? false }

    /// The saved list at launch; entries past their day are dropped.
    public func loadHiddenHere(_ saved: [String: Timestamp]) {
        hiddenHere = saved.filter { $0.value > nowStamp }
        apply(inputs)
    }

    /// A request is hidden by its id and time, so a new request from the same agent comes back.
    static func agentKey(_ s: AgentStatus) -> String { "a:" + s.id + "@" + String(Int(s.ts.timeIntervalSince1970)) }

    /// Your agents' requests on the Brief, less the ones cleared today.
    public var visibleAgentItems: [AgentStatus] { (agents?.briefItems ?? []).filter { !hides(Self.agentKey($0)) } }

    private var endOfToday: Timestamp {
        let start = calendar.startOfDay(for: now())
        return Timestamp((calendar.date(byAdding: .day, value: 1, to: start) ?? start.addingTimeInterval(86_400)).timeIntervalSince1970)
    }

    private func hide(_ keys: [String]) {
        let until = endOfToday
        hiddenHere = hiddenHere.filter { $0.value > nowStamp }
        for k in keys { hiddenHere[k] = until }
        saveHiddenHere?(hiddenHere)
    }

    // MARK: Clearing

    /// Whether the section has anything to clear.
    public func canClear(_ section: BriefClearSection) -> Bool {
        switch section {
        case .today: !content.agenda.flatMap(\.cards).isEmpty
        case .mail: content.mail.contains { MailPresentation.archiveRefusal($0) == nil }
        case .feeds(let use): feeds != nil && feedPicks.contains { use == nil || $0.use == use }
        case .agents: !visibleAgentItems.isEmpty
        }
    }

    public func clear(_ section: BriefClearSection) {
        switch section {
        case .today: clearToday()
        case .mail: clearMail()
        case .feeds(let use): clearFeeds(use)
        case .agents: clearAgents()
        }
    }

    private func clearToday() {
        var events: [String] = []
        let cutoff = nowStamp - 86_400
        doneEvents = doneEvents.filter { $0.value > cutoff }
        // The agenda is capped: events beyond the cap move up as the shown ones leave, so clear until none is left.
        for _ in 0..<20 {
            let shown = content.agenda.flatMap(\.cards).compactMap(\.event).filter { doneEvents[Self.doneKey($0)] == nil }
            guard !shown.isEmpty else { break }
            for e in shown { doneEvents[Self.doneKey(e)] = e.end; events.append(Self.doneKey(e)) }
            apply(inputs)
        }
        // Every reminder the Brief could show today, not only the capped few, so the section really empties.
        let reminders = inputs.reminders.map { "r:" + $0.id }.filter { !hides($0) }
        guard !events.isEmpty || !reminders.isEmpty else { return }
        if !events.isEmpty { saveDoneEvents?(doneEvents) }
        if !reminders.isEmpty { hide(reminders) }
        finishClear(.today(events: events, reminders: reminders),
                    BriefClearText.today(events: events.count, reminders: Set(reminders).count))
        apply(inputs)
    }

    private func clearMail() {
        let targets = content.mail.filter { MailPresentation.archiveRefusal($0) == nil }
        guard !targets.isEmpty else { return }
        let change = MailChange.action(.archive)
        for t in targets { overlay.add(change, to: t.id) }      // they leave at once; any that fail come back
        finishClear(.mail(ids: targets.map(\.id)), "Archiving \(BriefClearText.count(targets.count, "mail", "mails"))…")
        let actions = mailActions, overlay = overlay
        let previous = pending
        pending = Task { [weak self] in
            await previous?.value
            let out = await actions.archiveAll(targets) { _ in }
            for t in targets { overlay.remove(change, from: t.id) }
            guard let self else { return }
            self.clearTokens = out.undo
            if self.lastClear == .mail(ids: targets.map(\.id)) {
                self.status = BriefClearText.mail(out)
                if out.undo.isEmpty { self.lastClear = nil; self.lastUndoable = nil }
            }
            self.refresh()
        }
    }

    private func clearFeeds(_ use: FeedUse?) {
        guard let feeds else { return }
        let picks = feedPicks.filter { use == nil || $0.use == use }
        guard !picks.isEmpty else { return }
        for p in picks { feeds.setSeen(p.item.id) }
        finishClear(.feeds(picks.map(\.item.id)), BriefClearText.feeds(picks.count))
        repickFeeds()
    }

    private func clearAgents() {
        let keys = visibleAgentItems.map(Self.agentKey)
        guard !keys.isEmpty else { return }
        hide(keys)
        finishClear(.agents(keys), BriefClearText.agents(keys.count))
    }

    private func finishClear(_ batch: BriefClearBatch, _ line: String) {
        lastClear = batch
        lastUndoable = .clear
        status = line
    }

    /// Z after a clear: exactly that batch comes back.
    func undoClear() {
        guard let batch = lastClear else { status = "Nothing to undo"; return }
        lastClear = nil
        switch batch {
        case .today(let events, let reminders):
            for k in events { doneEvents[k] = nil }
            for k in reminders { hiddenHere[k] = nil }
            if !events.isEmpty { saveDoneEvents?(doneEvents) }
            if !reminders.isEmpty { saveHiddenHere?(hiddenHere) }
            apply(inputs)
            status = "Back on the Brief"
        case .feeds(let ids):
            feeds?.setUnseen(ids)
            repickFeeds()
            status = "Back on the Brief"
        case .agents(let keys):
            for k in keys { hiddenHere[k] = nil }
            saveHiddenHere?(hiddenHere)
            status = "Back on the Brief"
        case .favourites(let ids, let keys):
            if !ids.isEmpty { feeds?.setUnseen(ids) }
            if !keys.isEmpty {
                for k in keys { hiddenHere[k] = nil }
                saveHiddenHere?(hiddenHere)
            }
            apply(inputs)
            status = "Back on the Brief"
        case .mail(let ids):
            status = "Moving \(BriefClearText.count(ids.count, "mail", "mails")) back…"
            let actions = mailActions
            let previous = pending
            pending = Task { [weak self] in
                await previous?.value              // the archive may still be under way
                guard let self else { return }
                let tokens = self.clearTokens
                self.clearTokens = []
                let out = await actions.undoArchiveAll(tokens)
                self.status = HeldBulk.undoneArchive(out)
                self.refresh()
            }
        }
    }
}
