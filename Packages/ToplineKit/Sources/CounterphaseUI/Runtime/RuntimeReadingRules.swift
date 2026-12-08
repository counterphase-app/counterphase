// Show → Reading list (4 December 2026, owner): a third place for Show. Mail a Reading list rule covers is saved to the
// Reading list (the Read later path: `SavedDraft.mail`, `saveForLater`), leaves Mail as Read later does (hidden in
// Counterphase; the mailbox is not touched) and has its summary made in the background, with the working dots on its
// Reading list row. Pinned, snoozed and Junk mail never take a rule (`applyKnowledge` leaves them fixed); a person's
// mail moves only when the rule names that mail or that person (`MailTeach.readingListTakes`); the mail in the open
// teaching bar waits until the bar closes. Every move is kept (`TaughtReadingMove`), so Undo on the bar brings the mail
// back to Mail and takes the save back.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

/// One mail a Reading list rule moved, kept until Undo (or forever, which is a few bytes a mail).
struct TaughtReadingMove: Codable, Sendable, Hashable {
    static let key = "taught.reading-moves"

    struct Mark: Codable, Sendable, Hashable { var msgID: Int64; var how: String; var at: Timestamp }

    var rule: String
    var msgID: Int64
    var ref: String
    /// The Reading list row, and its status before the save (nil: a new row).
    var saved: Int64
    var previous: SavedStatus?
    /// Local marks the hide replaced, put back on Undo.
    var replaced: [Mark]
    var at: Timestamp

    static func load(_ store: CounterphaseStore) -> [TaughtReadingMove] {
        ((try? store.setting(key, as: [TaughtReadingMove].self)) ?? nil) ?? []
    }

    static func save(_ moves: [TaughtReadingMove], to store: CounterphaseStore) {
        // The newest few thousand are enough for Undo; older ones can no longer be undone from a bar.
        try? store.setSetting(key, json: Array(moves.suffix(5_000)))
    }
}

extension CounterphaseRuntime {
    /// Moves the mail Reading list rules cover. Returns true when something moved (Mail is rebuilt once more).
    @discardableResult
    func moveTaughtReading() -> Bool {
        let center = shell.taught
        let now = nowStamp
        let rules = center.rules.filter { $0.inForce(at: now) && $0.destination == .mail && $0.rule?.place == .readingList }
        guard !rules.isEmpty else { return false }
        let byID = Dictionary(rules.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let open = center.bar.flatMap { b in b.destination == .mail ? Int64(b.anchor.split(separator: ":").last ?? "") : nil }
        var moves: [TaughtReadingMove] = []
        var unsummarised: Set<Int64> = []
        for it in shell.mail.items where it.inbox && !it.pinned && it.later == nil && it.id != open {
            guard let reason = it.knowledge.first, reason.kind == .rule, let rule = byID[reason.record] else { continue }
            guard MailTeach.readingListTakes(rule, center.subject(for: it)) else { continue }
            let draft = shell.readingDraft(it)
            guard let outcome = try? store.saveForLater(draft, now: deps.now()) else { continue }
            guard let replaced = try? store.hide(msgIDs: [it.id], at: now) else {
                // Not hidden: take the save back, so nothing is half done.
                if case .saved(let s) = outcome { _ = try? store.setSavedStatus([s.id], to: .dismissed, now: deps.now()) }
                continue
            }
            let previous: SavedStatus? = switch outcome {
            case .saved: nil
            case .already(let s): s.status
            case .restored(_, let p): p
            }
            moves.append(TaughtReadingMove(rule: rule.id, msgID: it.id, ref: draft.ref, saved: outcome.item.id, previous: previous,
                                           replaced: replaced.map { .init(msgID: $0.msgID, how: $0.how, at: $0.at) }, at: now))
            if MailPresentation.gistLine(for: it).isEmpty { unsummarised.insert(it.id) }
        }
        guard !moves.isEmpty else { return false }
        TaughtReadingMove.save(TaughtReadingMove.load(store) + moves, to: store)
        shell.readingList.reload()
        // Mail already summarised carries its gist into the save; the rest is summarised now.
        summariseForReading(moves.filter { unsummarised.contains($0.msgID) })
        return true
    }

    /// Undo on the bar took these rules back: their mail returns to Mail and leaves the Reading list (a row that was
    /// already there keeps its old status).
    func restoreTaughtReading(_ ruleIDs: [String]) {
        let all = TaughtReadingMove.load(store)
        let back = all.filter { ruleIDs.contains($0.rule) }
        guard !back.isEmpty else { return }
        try? store.unhide(msgIDs: back.map(\.msgID),
                          restoring: back.flatMap { $0.replaced.map { CounterphaseStore.HandledMark(msgID: $0.msgID, how: $0.how, at: $0.at) } })
        let fresh = back.filter { $0.previous == nil }.map(\.saved)
        if !fresh.isEmpty { _ = try? store.setSavedStatus(fresh, to: .dismissed, now: deps.now()) }
        var before: [Int64: SavedStatus] = [:]
        for m in back { if let p = m.previous, p != .saved { before[m.saved] = p } }
        if !before.isEmpty { try? store.restoreSavedStatus(before, now: deps.now()) }
        TaughtReadingMove.save(all.filter { !ruleIDs.contains($0.rule) }, to: store)
        shell.readingList.summarising.subtract(back.map(\.ref))
        shell.readingList.reload()
        track { [weak self] in await self?.reload() }
    }

    /// Summaries for mail moved to the Reading list, in the background: the row shows the working dots, then the gist.
    /// With no summaries model the save keeps the mail's opening lines.
    func summariseForReading(_ moves: [TaughtReadingMove]) {
        guard let engine = summaries, !moves.isEmpty else { return }
        let list = shell.readingList
        list.summarising.formUnion(moves.map(\.ref))
        let data = data, store = store
        track { [weak self] in
            self?.shell.activity.set(.mail, "reading-summaries", "Summarising for your Reading list…")
            for m in moves {
                if let input = try? await Task.detached(operation: { try data.summaryInput(m.msgID) }).value,
                   let summary = try? await engine.summarise(input, priority: .recent), !summary.fallback, !summary.refused {
                    try? store.setSavedGist(ref: m.ref, gist: ReadableText.clean(Self.firstSentence(summary.summary)))
                }
                list.summarising.remove(m.ref)
                list.reload()
            }
            self?.shell.activity.set(.mail, "reading-summaries", nil)
        }
    }

    /// The gist line from a summary: its first sentence, as Mail's rows show it.
    static func firstSentence(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if let end = t.firstIndex(where: { ".!?".contains($0) }), t.index(after: end) < t.endIndex { return String(t[...end]) }
        return t
    }
}
