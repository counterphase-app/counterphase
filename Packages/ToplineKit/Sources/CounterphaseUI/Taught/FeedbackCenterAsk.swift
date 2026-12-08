// What Ask remembers, in the same knowledge store as every rule (8 December 2026): Ask saves and takes back its facts
// here, and Settings → Learning & You lists, edits and forgets them from `remembered`. One store, nothing hidden. The
// kinds of request Ask was given (never its words) are kept beside them (AskLearningStore) for the Learning card.

import Foundation
import CounterphaseCore
import CounterphaseStore

extension FeedbackCenter {
    /// Saves one sentence remembered from Ask. A preference learnt from a pick (`preferenceFor`) replaces any earlier
    /// one for the same name. Returns what was saved, for Undo; nil when nothing could be saved.
    public func rememberFromAsk(_ text: String, preferenceFor name: String? = nil) -> AskRemembered? {
        let record = AskMemory.make(text, now: stamp, preferenceFor: name)
        guard !record.says.isEmpty else { return nil }
        let all = (try? store.records(states: [.active])) ?? []
        // The same sentence already kept: nothing new to save.
        if let same = AskMemory.active(all).first(where: { $0.says.caseInsensitiveCompare(record.says) == .orderedSame }) {
            return AskRemembered(id: same.id, says: same.says, existed: true)
        }
        var replaced: [KnowledgeRecord] = []
        if let name {
            let key = AskMemory.fold(name)
            replaced = all.filter { AskMemory.preferenceName($0) == key }.map { var r = $0; r.state = .retired; return r }
        }
        guard let batch = try? store.save(replaced + [record], now: stamp) else { return nil }
        reload()
        return AskRemembered(id: record.id, says: record.says, batch: batch)
    }

    /// Takes a remembered sentence back: its own save is undone, else it is forgotten.
    public func forgetFromAsk(_ r: AskRemembered) {
        guard !r.existed else { return }
        if let batch = r.batch { _ = try? store.undo(batch: batch, now: stamp) }
        else { _ = forgetRemembered(r.id) }
        reload()
    }

    /// Settings → Forget: the sentence stops applying (Undo brings it back). Returns the batch.
    @discardableResult
    public func forgetRemembered(_ id: String) -> String? {
        guard var r = remembered.first(where: { $0.id == id }) ?? (try? store.record(id)) ?? nil else { return nil }
        r.state = .retired
        let batch = try? store.save([r], now: stamp, action: "delete")
        reload()
        return batch
    }

    /// Settings → Edit: the sentence as rewritten (re-read every time it is used, so the edit changes what Ask does).
    @discardableResult
    public func editRemembered(_ id: String, says: String) -> String? {
        let text = AskMemory.clean(says)
        guard !text.isEmpty, var r = remembered.first(where: { $0.id == id }), r.says != text else { return nil }
        r.says = text
        r.confirmed = stamp
        let batch = try? store.save([r], now: stamp, action: "update")
        reload()
        return batch
    }

    /// The remembered facts in use (for Ask's recall), straight from the store.
    public func askFacts() -> [KnowledgeRecord] {
        AskMemory.active((try? store.records(states: [.active])) ?? [])
    }

    /// Records the kind of an Ask request on this Mac.
    public func recordAsk(_ signal: AskSignal) {
        try? AskLearningStore(store.db).record(signal, now: now())
    }

    /// The Learning card's Ask row: the last 30 days' requests by kind and the facts remembered.
    public func askLearning() -> AskLearning {
        let since = now().addingTimeInterval(-LearningCopy.feedWindow)
        let counts = (try? AskLearningStore(store.db).counts(since: since)) ?? [:]
        return AskLearning(counts: counts, remembered: remembered.count,
                           preferences: remembered.filter { AskMemory.preferenceName($0) != nil }.count)
    }

    /// Settings → Reset: forgets the request counts and the addresses learnt from picks. What you told Ask stays until
    /// you forget it. Returns the batch for the preferences (Undo brings them back; the counts do not come back).
    @discardableResult
    public func resetAskLearning() -> String? {
        try? AskLearningStore(store.db).reset()
        let learnt = remembered.filter { AskMemory.preferenceName($0) != nil }.map { var r = $0; r.state = .retired; return r }
        let batch = learnt.isEmpty ? nil : try? store.save(learnt, now: stamp, action: "delete")
        reload()
        return batch
    }
}
