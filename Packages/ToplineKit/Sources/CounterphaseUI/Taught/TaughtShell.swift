// The feedback center on the shell: every area gives its gestures to it, and gets its own destination's rules back.
// Mail re-sorts through the runtime's reload (the knowledge engine reads the store); Feeds, the Brief and Agents take
// the rules in memory and re-pick at once. The Brief's rules sort mail too (8 December 2026), so a Brief change re-sorts
// Mail, and a rule taught on a mail moves it in Mail and the Brief in the same tick (MailTaughtMoves.swift). Status
// lines go to the area the gesture came from.

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireTaught() {
        let taught = taught
        mail.taught = taught
        social.taught = taught
        brief.taught = taught
        taught.changed = { [weak self] dests in self?.taughtChanged(dests) }
        taught.notice = { [weak self] d, line in self?.taughtNotice(d, line) }
        taught.showRule = { [weak self] id in
            TaughtLink.rule = id
            self?.openSettings?(.taught)
        }
        upcoming.showRule = { id in taught.showRule(id) }       // Agenda's "Why is this hidden?"
        taught.finished = { [weak self] anchor in self?.mail.teachDone(anchor: anchor) }
        taught.finishedEffect = { [weak self] anchor, effect in self?.brief.teachDone(anchor: anchor, effect: effect) }
        taught.mailTaught = { [weak self] moves in self?.mail.applyTaught(moves) }
        // A thumbs down takes the item off its list at once; Undo puts it back (7 December 2026).
        taught.itemLeaves = { [weak self] anchor in
            guard let self else { return false }
            if anchor.hasPrefix("brief:") { return self.brief.leaveOnThumbsDown(anchor: anchor) }
            return self.social.leaveOnThumbsDown(anchor: anchor)
        }
        taught.itemReturns = { [weak self] anchor in
            guard let self else { return }
            if anchor.hasPrefix("brief:") { self.brief.returnAfterThumbsDown(anchor: anchor) } else { self.social.returnAfterThumbsDown(anchor: anchor) }
        }
        taught.onUndoBatches = { [weak self] batches in
            self?.mail.revertTaught(for: batches)
            self?.mail.clearDragSortOverlay(for: batches)
            self?.social.clearDragSortUndo(for: batches)
            self?.brief.clearDragSortOverlay(for: batches)
        }
        pushRules(Set(RuleDestination.allCases))
    }

    /// Feeds, the Brief and Agents re-pick from memory; Mail is re-sorted by whoever owns the store (the runtime).
    func taughtChanged(_ dests: Set<RuleDestination>) {
        pushRules(dests, offMain: true)
        if dests.contains(.mail) { mail.taughtChanged() }
    }

    /// `offMain`: after a bar closed, Feeds ranks off the main actor (the bar never waits on the re-sort).
    func pushRules(_ dests: Set<RuleDestination>, offMain: Bool = false) {
        let rules = taught.rules
        if dests.contains(.feeds) { social.setRules(rules, offMain: offMain) }
        if dests.contains(.brief) {
            // The same tick: the Brief re-picks and Agenda dims (weekday rules, EventWeekdays.swift).
            brief.setRules(rules)
            upcoming.setRules(rules)
        }
        if dests.contains(.agents) { agents.personal?.setRules(rules) }
    }

    func taughtNotice(_ d: RuleDestination, _ line: String) {
        switch d {
        case .mail: mail.status = line
        case .feeds: social.say(line)
        case .brief: brief.status = line
        case .agents: agents.personal?.notice = line
        }
    }
}
