// "Tell Counterphase…" (key T) and the small teaching actions around it: the box, the card, Save with the conflict check,
// Undo, and the silences and pauses offered from Why here. Nothing applies until Save. With AI off (no assistant model)
// the chips build the same draft. The model sees the reader's sentence and the mail's metadata only.

import Foundation
import GRDB
import Observation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

/// Turns the reader's sentence into a draft. The live one asks the assistant model; tests pass a fake.
public protocol TeachProposing: Sendable {
    /// Whether a model is set up at all (no: the box opens on the chips).
    func available() async -> Bool
    func propose(sentence: String, item: TeachItem, links: [String], scopeChip: TeachDraft.ScopeChoice?, lists: [String]) async
        -> TeachProposalResult
}

struct LiveTeachProposer: TeachProposing {
    let model: @Sendable () -> ConfiguredModel?
    let database: any DatabaseWriter
    let now: @Sendable () -> Date

    func available() async -> Bool { model() != nil }

    func propose(sentence: String, item: TeachItem, links: [String], scopeChip: TeachDraft.ScopeChoice?, lists: [String]) async
        -> TeachProposalResult {
        guard let m = model() else { return .unavailable }
        let engine = TeachProposalEngine(model: m, database: database, now: now)
        return await Task.detached { await engine.propose(sentence: sentence, item: item, links: links, scopeChip: scopeChip, lists: lists) }.value
    }
}

/// One teaching session: the box, then the card.
@MainActor @Observable
public final class TeachSession: Identifiable {
    public enum Phase: Equatable {
        /// Typing the sentence (or choosing chips).
        case input
        /// The model is writing the proposal.
        case thinking
        /// The card: the rule, what it adds, evidence, fallback, replay.
        case card
        /// Save found a rule on the same scope with the opposite effect.
        case conflict
        /// Saved; Undo is offered.
        case saved
    }

    public let id = UUID()
    public let mail: MailItem
    public var text: String
    /// The scope chip the reader picked before writing (Just this, This sender or list, All newsletters).
    public var scopeChip: TeachDraft.ScopeChoice?
    public var phase: Phase = .input
    /// True when the chips build the draft (AI off, or the reader chose Edit).
    public var chips = false
    public var draft = TeachDraft()
    public private(set) var item: TeachItem?
    public private(set) var plan: TeachPlan?
    public private(set) var evidence = ""
    public private(set) var preview = ""
    public internal(set) var previewing = false
    public private(set) var conflicts: [KnowledgeRecord] = []
    /// A plain note under the box ("No assistant model is set up…", a failure).
    public var note = ""
    public private(set) var savedBatch: String?
    var links: [String] = []
    var body: String?

    init(mail: MailItem, text: String, scopeChip: TeachDraft.ScopeChoice?) {
        self.mail = mail; self.text = text; self.scopeChip = scopeChip
    }

    public var conflictLine: String { conflicts.first.map { KnowledgeConflicts.message($0) } ?? "" }
    public var sentence: String { item.map { draft.sentence(for: $0) } ?? "" }
    public var canSave: Bool { draft.isComplete && item != nil && phase == .card }
}

@MainActor @Observable
public final class TeachModel {
    public private(set) var session: TeachSession?
    @ObservationIgnored let data: RuntimeStore
    @ObservationIgnored let proposer: any TeachProposing
    @ObservationIgnored let now: @Sendable () -> Date
    /// Rebuilds the screens after a change (the runtime's reload).
    @ObservationIgnored public var changed: @MainActor () async -> Void = {}
    /// One line for the status bar ("Saved: … · Undo in the box").
    @ObservationIgnored public var notice: @MainActor (String) -> Void = { _ in }
    /// The last change made from Why here (a pause, a silence), for its Undo.
    public private(set) var lastBatch: String?
    public private(set) var lastLine = ""

    public init(data: RuntimeStore, proposer: any TeachProposing, now: @escaping @Sendable () -> Date = { Date() }) {
        self.data = data; self.proposer = proposer; self.now = now
    }

    var stamp: Timestamp { Timestamp(now().timeIntervalSince1970) }

    // MARK: The box

    /// Opens the box on a mail. `prefill` starts the sentence ("Say why…" passes nothing; the thumb's scope can).
    public func begin(_ mail: MailItem, prefill: String = "", scope: TeachDraft.ScopeChoice? = nil) {
        let s = TeachSession(mail: mail, text: prefill, scopeChip: scope)
        session = s
        let data = data
        Task { [weak self, weak s] in
            let loaded = try? await Task.detached { try data.teachItem(mail) }.value
            guard let s, let loaded else { return }
            s.setLoaded(loaded)
            if await self?.proposer.available() == false {
                s.note = "No assistant model is set up, so build it with the chips."
                self?.useChips()
            }
        }
    }

    public func cancel() { session = nil }

    /// Finds a mail by id on the screens (the runtime sets it), for "Say why…" after a thumb.
    @ObservationIgnored public var lookup: @MainActor (Int64) -> MailItem? = { _ in nil }

    /// "Say why…": the box on the mail a thumb was just given to, at the thumb's scope.
    public func begin(id: Int64, scope: TeachDraft.ScopeChoice?) {
        guard let mail = lookup(id) else { return }
        begin(mail, scope: scope)
    }

    /// The thumb's scope as a teaching scope: this mail, or this sender or list; "this kind" has no teaching scope yet.
    public static func scope(_ s: FeedbackScope) -> TeachDraft.ScopeChoice? {
        switch s {
        case .item: .item
        case .sender, .list: .source
        case .kind: nil
        }
    }

    /// Return in the box: the model writes the proposal (or the chips open when there is no model or no sentence).
    public func submit() async {
        guard let s = session else { return }
        let sentence = s.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sentence.isEmpty else { useChips(); return }
        guard let item = await waitForItem(s) else { return }
        s.phase = .thinking
        s.note = ""
        let ctx = (try? await Task.detached { [data] in try data.knowledgeContext() }.value) ?? .empty
        let lists = ctx.records.filter { $0.kind == .list && $0.state != .retired }.compactMap { r in
            r.list.map { $0.name + " (" + $0.members.prefix(8).map(\.name).joined(separator: ", ") + ")" }
        }
        let result = await proposer.propose(sentence: sentence, item: item, links: s.links, scopeChip: s.scopeChip, lists: lists)
        guard session === s else { return }
        switch result {
        case .proposal(let d):
            await setDraft(d)
        case .unavailable:
            s.note = "No assistant model is set up, so build it with the chips."
            useChips()
        case .refused:
            s.note = "The model declined. Build it with the chips instead."
            useChips()
        case .failed(let why):
            s.note = why + ". Build it with the chips instead."
            useChips()
        }
    }

    /// The chips (AI off, or Edit): the same draft, built by hand. Starts from the current draft when there is one.
    public func useChips() {
        guard let s = session else { return }
        s.chips = true
        if s.phase == .input || s.phase == .thinking {
            var d = TeachDraft(kind: .rule, scope: s.scopeChip ?? .source, condition: .always, effect: .worthReading)
            if s.mail.bulk { d.listName = "Writers I like" }
            s.draft = d
        }
        Task { await setDraft(s.draft) }
    }

    /// A changed draft (from the model or a chip): plan, evidence and the replay preview again.
    public func setDraft(_ d: TeachDraft) async {
        guard let s = session, let item = await waitForItem(s) else { return }
        s.draft = d
        let data = data, now = stamp, body = s.body
        let ctx = (try? await Task.detached { try data.knowledgeContext() }.value) ?? .empty
        let plan = d.plan(for: item, in: ctx, origin: s.chips ? .chip : .told, now: now)
        s.setPlan(plan, evidence: d.evidence(for: item, plan: plan, in: ctx, bodyText: body))
        if s.phase != .saved { s.phase = .card }
        guard plan.main.kind == .rule else { s.setPreview(""); return }
        s.previewing = true
        let line = await Task.detached { () -> String in
            let subjects = (try? data.replaySubjects(plan.main.scope, now: now)) ?? []
            return KnowledgeReplay.preview(plan, subjects: subjects, in: ctx).line
        }.value
        guard session === s, s.plan == plan else { return }
        s.setPreview(line)
    }

    /// Save: a rule on the same scope with the opposite effect asks once (Replace, Keep both, Cancel).
    public func save() async {
        guard let s = session, let plan = s.plan, s.draft.isComplete else { return }
        let data = data
        let ctx = (try? await Task.detached { try data.knowledgeContext() }.value) ?? .empty
        let conflicts = plan.main.kind == .rule ? KnowledgeConflicts.conflicts(plan.main, in: ctx) : []
        if !conflicts.isEmpty {
            s.setConflicts(conflicts)
            s.phase = .conflict
            return
        }
        await commit(plan.records)
    }

    public func resolve(_ how: KnowledgeConflicts.Resolution) async {
        guard let s = session, let plan = s.plan else { return }
        guard let records = KnowledgeConflicts.resolve(plan, conflicts: s.conflicts, how) else {
            s.phase = .card
            return
        }
        await commit(records)
    }

    func commit(_ records: [KnowledgeRecord]) async {
        guard let s = session else { return }
        let data = data, now = stamp
        do {
            let batch = try await Task.detached { try data.knowledge.save(records, now: now) }.value
            s.saved(batch)
            notice("Saved: " + (s.plan?.main.says ?? "") )
            await changed()
        } catch {
            s.note = "That could not be saved."
        }
    }

    /// Undo after Save: the records go back to how they were.
    public func undoSave() async {
        guard let s = session, let batch = s.savedBatch else { return }
        await undo(batch)
        s.unsave()
    }

    func waitForItem(_ s: TeachSession) async -> TeachItem? {
        for _ in 0..<50 {
            if let i = s.item { return i }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return s.item
    }

    // MARK: From Why here

    public enum SilenceChoice: Sendable, Equatable {
        /// "Not for this": this mail only.
        case notThis
        /// "Not from this sender": no suggestions from this sender or list.
        case notFromSender
        /// "Stop lifting for <name>": that interest or list member, everywhere.
        case stopFor
    }

    /// A silence record for a suggestion, saved at once, with Undo.
    public func silence(_ choice: SilenceChoice, for mail: MailItem) async {
        guard let reason = mail.knowledge.first(where: { $0.kind == .lift }) else { return }
        let data = data, now = stamp
        guard let loaded = try? await Task.detached(operation: { try data.teachItem(mail) }).value else { return }
        let item = loaded.item
        let name = reason.name ?? ""
        let scope: KnowledgeScope
        let body: SilenceBody
        let says: String
        switch choice {
        case .notThis:
            scope = KnowledgeScope(.item, key: item.subject.itemKey, label: "this mail")
            body = SilenceBody(target: nil, name: mail.subject)
            says = "No suggestion for this mail (" + mail.subject + ")."
        case .notFromSender:
            scope = item.isList ? KnowledgeScope(.list, key: item.subject.listId, label: item.sourceName)
                : KnowledgeScope(.sender, key: item.subject.sender, label: item.sourceName)
            body = SilenceBody(target: nil, name: item.sourceName)
            says = "No suggestions from " + item.sourceName + "."
        case .stopFor:
            scope = .all
            body = SilenceBody(target: reason.record, member: reason.member, name: name)
            says = "Stop suggesting mail because it mentions " + name + "."
        }
        let r = KnowledgeRecord(id: KnowledgeRecord.newID(.silence), kind: .silence, says: says, scope: scope, origin: .told, created: now,
                                examples: [KnowledgeExample(mid: item.subject.itemKey, subject: mail.subject, ts: mail.ts)], silence: body)
        await record(try? await Task.detached { try data.knowledge.save([r], now: now) }.value, line: says)
    }

    /// Pause a record from Why here (it stops applying; nothing is lost).
    public func pause(_ id: String) async {
        let data = data, now = stamp
        let batch = try? await Task.detached { try data.knowledge.setState(id, .paused, now: now) }.value
        await record(batch ?? nil, line: "Paused. It no longer applies.")
    }

    /// Undo the last pause or silence made from Why here.
    public func undoLast() async {
        guard let batch = lastBatch else { return }
        await undo(batch)
        lastBatch = nil
        lastLine = "Undone."
        notice("Undone.")
    }

    func record(_ batch: String?, line: String) async {
        guard let batch else { notice("That could not be saved."); return }
        lastBatch = batch
        lastLine = line
        notice(line + " · Undo in Why here")
        await changed()
    }

    func undo(_ batch: String) async {
        let data = data, now = stamp
        _ = try? await Task.detached { try data.knowledge.undo(batch: batch, now: now) }.value
        await changed()
    }
}

extension TeachSession {
    func setLoaded(_ l: (item: TeachItem, links: [String], body: String?)) {
        item = l.item; links = l.links; body = l.body
    }
    func setPlan(_ p: TeachPlan, evidence e: String) { plan = p; evidence = e; preview = ""; conflicts = [] }
    func setPreview(_ line: String) { preview = line; previewing = false }
    func setConflicts(_ c: [KnowledgeRecord]) { conflicts = c }
    func saved(_ batch: String) { savedBatch = batch; phase = .saved }
    func unsave() { savedBatch = nil; phase = .card }
}
