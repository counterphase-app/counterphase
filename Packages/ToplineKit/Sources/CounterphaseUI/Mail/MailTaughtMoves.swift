// Teaching moves mail everywhere at once (Marc, 8 December 2026). A rule taught on a mail, in Mail or on the Brief
// (thumbs, Show / Hold back, or the bar's own words), takes effect when the screens re-sort (the bar closes): the mail
// it was taught on, and inbox mail the rule now decides, take their new lane in the shared `MailOverlay` in the same
// tick, so Mail's lanes, the Brief, Mail's counts and the phone's snapshot agree before the store is read again. The
// runtime's rebuild follows (`taughtChanged`) and re-applies the rule to every mail it loads, saving the decisions;
// the overlay goes once the store agrees, or after that rebuild whatever it says. Undo takes the moves back.

import Foundation
import CounterphaseCore

/// The lane moves one taught rule laid over, and the earlier lane moves they replaced.
struct TaughtLanes {
    var generation: Int
    var batches: [String]
    var applied: [(Int64, MailChange)]
    var restored: [(Int64, [MailChange])]
}

extension MailViewModel {
    /// Rules taught on a mail, as the screens re-sort: the mails they now decide move at once.
    public func applyTaught(_ moves: [TaughtMailMove]) {
        guard let taught, !moves.isEmpty else { return }
        let now = taught.stampNow
        let rules = taught.rules
        for move in moves {
            let r = move.record
            // A condition is checked by the store's rebuild (it reads links and mentions); the Reading list is moved
            // by the runtime (RuntimeReadingRules.swift).
            guard r.ruleCondition == .always, r.rule?.place != .readingList else { continue }
            let onItem = r.targets.contains { $0.kind == .item }
            let candidates = storeItems.filter { m in
                m.inbox && !m.pinned && m.later == nil && m.why != "In Junk" && (onItem ? m.id == move.mail : true)
            }
            var updates: [(Int64, MailChange)] = []
            for m in candidates {
                let s = taught.subject(for: m, in: .mail)
                guard s.matches(all: r.targets), let w = RuleResolver.winner(s, rules: rules, now: now), w.record.id == r.id
                else { continue }
                let lane = RuleResolver.lane(w, from: m.lane, bulk: s.mail?.bulk ?? m.bulk)
                guard lane != m.lane else { continue }
                updates.append((m.id, .lane(lane, why: w.why, now: now, opened: isOpenedHere(m.id))))
            }
            guard !updates.isEmpty else { continue }
            taughtGeneration += 1
            let previous = overlay.applyLaneChanges(updates)
            taughtLanes.append(TaughtLanes(generation: taughtGeneration, batches: move.batches, applied: updates, restored: previous))
        }
    }

    /// Undo took these batches back: their moves go and the lanes they replaced come back.
    public func revertTaught(for batches: [String]) {
        let undone = taughtLanes.filter { !Set($0.batches).isDisjoint(with: batches) }
        guard !undone.isEmpty else { return }
        taughtLanes.removeAll { !Set($0.batches).isDisjoint(with: batches) }
        for t in undone.reversed() { overlay.revertLaneChanges(removing: t.applied, restoring: t.restored) }
    }

    /// The store was rebuilt after these moves: it decides now. Moves it agreed with were already pruned.
    func settleTaught(through generation: Int) {
        let settled = taughtLanes.filter { $0.generation <= generation }
        guard !settled.isEmpty else { return }
        taughtLanes.removeAll { $0.generation <= generation }
        overlay.revertLaneChanges(removing: settled.flatMap(\.applied), restoring: [])
    }
}
