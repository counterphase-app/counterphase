// Agent questions, slices 4–6 (docs/proposals/2026-12-04-agent-questions-fable.md, sections 1 and 3; MEMORY.md 2026-12-04
// "Agent questions decisions"): answering a question from Counterphase.
//   - Routes: T3 Code questions, only with Settings → Agents → T3 Code → Allow replies (the key in the Keychain); Hermes
//     questions over its Runs API connection, or a posted question's own answer file. Everything else, every approval
//     and every secret request: Open at the question.
//   - Send waits 5 seconds with Undo; nothing goes before. Then a fresh check that the question still waits (gone:
//     "Already answered in T3 Code.", nothing sent), then the reply. On failure the draft is kept, with one line why.
//   - No reply is ever sent automatically: not by a rule, a model, a default option or a timeout.

import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore

/// Where a reply goes.
public enum ReplyRoute: Sendable, Hashable {
    /// T3 Code's local server, for this thread.
    case t3(thread: String)
    /// A follow-up request over the agent's Runs API connection, naming the question's event id.
    case runs(connection: String, agent: String)
    /// A posted question's answer, written to counterphase-out for the agent to pick up.
    case post(agent: String, postID: String)

    /// The route takes the owner's own words as well as a choice.
    var takesText: Bool { if case .post = self { false } else { true } }

    /// "T3 Code", "Hermes".
    var app: String {
        switch self {
        case .t3: "T3 Code"
        case .runs(_, let agent), .post(let agent, _): agent
        }
    }

    /// Canonical routing identity key (connection + destination).
    public var identityKey: String {
        switch self {
        case .t3(let thread): "t3:\(thread)"
        case .runs(let connection, let agent): "runs:\(connection):\(agent)"
        case .post(let agent, let postID): "post:\(agent):\(postID)"
        }
    }
}

/// T3 Code replies, set by the runtime while Allow replies is on (nil otherwise).
public struct T3Replier: Sendable {
    /// Sends the answers; never called before the 5 seconds are over.
    public var respond: @Sendable (_ thread: String, _ request: String, _ answers: [String: T3Answer]) async -> T3ReplyOutcome
    /// Whether the request still waits, read from T3 Code's store just before sending; nil when it cannot be read.
    public var stillWaiting: @Sendable (_ thread: String, _ request: String) async -> Bool?
    /// Sends a follow-up message to a thread (queued after any running turn); nil when this replier cannot.
    public var send: (@Sendable (_ thread: String, _ text: String) async -> T3ReplyOutcome)?
    /// Marks a thread settled or unsettled in T3 Code; nil when this replier cannot.
    public var settle: (@Sendable (_ thread: String, _ settled: Bool) async -> T3ReplyOutcome)?

    public init(respond: @escaping @Sendable (String, String, [String: T3Answer]) async -> T3ReplyOutcome,
                stillWaiting: @escaping @Sendable (String, String) async -> Bool?,
                send: (@Sendable (String, String) async -> T3ReplyOutcome)? = nil,
                settle: (@Sendable (String, Bool) async -> T3ReplyOutcome)? = nil) {
        self.respond = respond; self.stillWaiting = stillWaiting; self.send = send; self.settle = settle
    }
}

extension AgentsModel {
    /// Best-effort sync of archive/undo back to T3 Code (`thread.settle` / `thread.unsettle`).
    /// Silent no-op when T3 replies are not connected or T3 Code is not running.
    @discardableResult
    public func settleT3Thread(_ thread: String, settled: Bool) async -> T3ReplyOutcome? {
        guard let fn = t3Replier?.settle else { return nil }
        return await fn(thread, settled)
    }

    // MARK: Routes

    /// Where an answer to `r` on `s` could go; nil when the card offers Open only.
    /// Unsigned email notices (`trustNote != nil`) are never replyable from Counterphase (Slice E).
    public func replyRoute(_ s: AgentStatus, _ r: AgentRequest) -> ReplyRoute? {
        guard r.answerable, r.confirmed, s.trustNote == nil else { return nil }
        switch s.source {
        case .t3:
            return t3Replier == nil ? nil : .t3(thread: s.thread)
        case .claude, .codex:
            return nil                                    // answered in the terminal or the agent's own app
        case .drop:
            // A posted question with options: its answer file.
            if s.id.hasPrefix("post:") {
                // An agent that reads only email never sees an answer file: it is answered by email (the quick reply).
                if emailTarget(AgentConnections.key(s.agent)) != nil { return nil }
                let parts = s.thread.split(separator: ":", maxSplits: 1).map(String.init)
                // Its answer file takes a choice only: a question without options is answered in the agent's own way.
                guard parts.count == 2, r.questions.allSatisfy({ !$0.options.isEmpty }) else { return nil }
                return .post(agent: parts[0], postID: parts[1])
            }
            // A pushed question from a personal agent with a Runs API connection.
            let key = AgentConnections.key(s.agent)
            guard let id = agentRows.first(where: { $0.key == key })?.dispatchIDs.first ?? dispatch?.connections.first(where: {
                AgentConnections.key($0.name) == key })?.id else { return nil }
            return .runs(connection: id, agent: s.agent)
        }
    }

    /// Full reply identity (connection/route + status + thread + request + question revision), or nil when unanswerable.
    public func replyIdentity(_ s: AgentStatus, _ r: AgentRequest) -> AgentReplyIdentity? {
        guard let route = replyRoute(s, r) else { return nil }
        return AgentReplyIdentity(route: route, statusID: s.id, thread: s.thread, requestID: r.id, revision: r.revision)
    }

    /// Why a card offers Open only (hover on its Open button).
    public func openOnlyReason(_ s: AgentStatus, _ r: AgentRequest) -> String {
        if s.trustNote != nil {
            return "Unsigned email notices can't be replied to from Counterphase. Open the email or agent directly."
        }
        switch r.kind {
        case .approval: return "Approvals are answered in \(s.agent) for now. Read it here, then open it there."
        case .secret: return "Counterphase never handles another app's passwords or tokens. Answer it in \(s.agent)."
        case .question:
            if r.clipped { return "Part of this question couldn't be read here. Answer it in \(s.agent)." }
            if !r.confirmed { return "\(s.agent) may be asking this. Answer it there." }
            if s.source == .t3 { return "Turn on Settings → Agents → T3 Code → Allow replies to answer here." }
            return "Answer it where \(s.agent) runs."
        }
    }

    // MARK: Drafts (bound to connection + thread + request + question revision)

    public func draftKey(_ s: AgentStatus, _ r: AgentRequest) -> String {
        replyIdentity(s, r)?.key ?? "unbound|\(s.id)|\(s.thread)|\(r.id)|\(r.revision)"
    }

    /// Resolves the unique status owning `r` when a legacy caller omits `status`. Never merges across two agents.
    private func uniqueStatus(for r: AgentRequest) -> AgentStatus? {
        let matches = allItems.filter { s in s.requests.contains { $0.id == r.id && $0.revision == r.revision } }
        return matches.count == 1 ? matches[0] : nil
    }

    private func resolvedKey(for r: AgentRequest) -> String {
        if let s = uniqueStatus(for: r) { return draftKey(s, r) }
        return "bare|\(r.id)|\(r.revision)"
    }

    public func draft(for s: AgentStatus, _ r: AgentRequest) -> QuestionDraft {
        page.drafts[draftKey(s, r)] ?? QuestionDraft()
    }

    public func draft(_ r: AgentRequest) -> QuestionDraft {
        page.drafts[resolvedKey(for: r)] ?? QuestionDraft()
    }

    /// Choosing selects; it never sends.
    public func choose(_ label: String, question q: AgentRequestQuestion, on s: AgentStatus, in r: AgentRequest) {
        guard !isReplying(s, r) else { return }
        let key = draftKey(s, r)
        var d = page.drafts[key] ?? QuestionDraft()
        d.choose(label, in: q)
        page.drafts[key] = d
    }

    public func choose(_ label: String, question q: AgentRequestQuestion, in r: AgentRequest) {
        if let s = uniqueStatus(for: r) { choose(label, question: q, on: s, in: r); return }
        guard !isReplying(r) else { return }
        let key = resolvedKey(for: r)
        var d = page.drafts[key] ?? QuestionDraft()
        d.choose(label, in: q)
        page.drafts[key] = d
    }

    public func type(_ words: String, question q: AgentRequestQuestion, on s: AgentStatus, in r: AgentRequest) {
        guard !isReplying(s, r) else { return }
        let key = draftKey(s, r)
        var d = page.drafts[key] ?? QuestionDraft()
        d.type(words, in: q)
        page.drafts[key] = d
    }

    public func type(_ words: String, question q: AgentRequestQuestion, in r: AgentRequest) {
        if let s = uniqueStatus(for: r) { type(words, question: q, on: s, in: r); return }
        guard !isReplying(r) else { return }
        let key = resolvedKey(for: r)
        var d = page.drafts[key] ?? QuestionDraft()
        d.type(words, in: q)
        page.drafts[key] = d
    }

    /// A reply to `(s, r)` is in its 5 seconds or going now: the card is locked.
    public func isReplying(_ s: AgentStatus, _ r: AgentRequest) -> Bool {
        guard let p = page.reply else { return false }
        let sameTarget: Bool = if let id = replyIdentity(s, r) { p.identity == id }
            else { p.statusID == s.id && p.requestID == r.id && p.identity.revision == r.revision }
        return sameTarget && (p.phase == .waiting || p.phase == .sending)
    }

    public func isReplying(_ r: AgentRequest) -> Bool {
        if let s = uniqueStatus(for: r) { return isReplying(s, r) }
        guard let p = page.reply, p.requestID == r.id, p.identity.revision == r.revision else { return false }
        return p.phase == .waiting || p.phase == .sending
    }

    /// Send is live: a route, every question answered, and no reply already going.
    public func canSend(_ s: AgentStatus, _ r: AgentRequest) -> Bool {
        replyRoute(s, r) != nil && draft(for: s, r).isComplete(r) && !isReplying(s, r)
    }

    // MARK: Send, with 5 seconds to undo and full identity revalidation

    /// Revalidates that the live agent row, request, question revision, and destination route still match `identity`
    /// after the undo pause. Returns nil when valid, else the failure outcome that aborts the send.
    func revalidateBeforeSend(_ identity: AgentReplyIdentity) -> T3ReplyOutcome? {
        if case .post(let agent, let postID) = identity.route {
            guard let personal, let q = personal.brief.questions.first(where: { $0.agent == agent && $0.postID == postID }) else {
                return .gone
            }
            let currentReq = AgentRequestParse.pushed(id: q.postID, text: q.body.map { q.title + "\n\n" + $0 } ?? q.title,
                                                      options: q.options.map { ($0.id, $0.label) }, asked: q.ts)
            guard currentReq.revision == identity.revision else {
                return .refused("This question changed before sending. Review it again.")
            }
            return nil
        }
        guard let currentStatus = allItems.first(where: { $0.id == identity.statusID && $0.thread == identity.thread }) else {
            return .gone
        }
        guard let currentRequest = currentStatus.requests.first(where: { $0.id == identity.requestID }) else {
            return .gone
        }
        guard currentRequest.revision == identity.revision else {
            return .refused("This question changed before sending. Review it again.")
        }
        guard replyRoute(currentStatus, currentRequest) == identity.route else {
            return .refused("This agent's destination changed before sending. Review it again.")
        }
        return nil
    }

    /// Starts the 5 seconds. Nothing goes until they are over; Undo within them sends nothing.
    public func send(_ s: AgentStatus, _ r: AgentRequest) {
        guard canSend(s, r), let identity = replyIdentity(s, r) else { return }
        let route = identity.route
        let d = draft(for: s, r)
        let answers = d.answers(r), line = d.historyLine(r)
        let serial = (page.reply?.serial ?? 0) + 1
        replyTask?.cancel()
        page.reply = PendingReply(identity: identity, app: route.app, phase: .waiting, serial: serial)
        let pause = replyPause
        replyTask = Task { [weak self] in
            try? await Task.sleep(for: pause)
            guard !Task.isCancelled, let self, self.page.reply?.serial == serial, self.page.reply?.phase == .waiting else { return }
            self.page.reply?.phase = .sending
            if let mismatch = self.revalidateBeforeSend(identity) {
                guard self.page.reply?.serial == serial else { return }
                self.finish(mismatch, identity: identity, request: r, status: s, route: route, line: line, serial: serial)
                return
            }
            let outcome = await self.deliver(route, request: r, answers: answers)
            guard self.page.reply?.serial == serial else { return }
            self.finish(outcome, identity: identity, request: r, status: s, route: route, line: line, serial: serial)
        }
    }

    /// Undo inside the 5 seconds: nothing was sent; the card is as it was, choices and text included.
    public func undoReply() {
        guard let r = page.reply, r.canUndo else { return }
        replyTask?.cancel()
        replyTask = nil
        page.reply = nil
    }

    /// The bar's × after an outcome.
    public func clearReplyBar() {
        guard let r = page.reply, r.phase != .waiting, r.phase != .sending else { return }
        page.reply = nil
    }

    /// One reply, after the pause. T3 Code: a fresh check first, so an answer given in T3 Code meanwhile is never
    /// overwritten.
    func deliver(_ route: ReplyRoute, request r: AgentRequest, answers: [String: T3Answer]) async -> T3ReplyOutcome {
        switch route {
        case .t3(let thread):
            guard let t3 = t3Replier else { return .unauthorised }
            if await t3.stillWaiting(thread, r.id) == false { return .gone }
            return await t3.respond(thread, r.id, answers)
        case .runs(let connection, _):
            guard let dispatch else { return .notRunning }
            let prompt = Self.runsReply(request: r, answers: answers)
            let result = await dispatch.sendSetup(to: connection, prompt: prompt)
            switch result.outcome.kind {
            case .sent, .done: return .accepted
            case .waiting: return .refused(result.outcome.message)
            case .failed, .fallback: return .refused(result.outcome.message)
            }
        case .post(let agent, let postID):
            guard let personal, let q = personal.brief.questions.first(where: { $0.agent == agent && $0.postID == postID }),
                  let label = answers.values.first.flatMap({ a -> String? in if case .options(let l) = a { l.first } else { nil } }),
                  let option = q.options.first(where: { $0.label == label }) else { return .gone }
            personal.answer(q, option: option)
            return .accepted
        }
    }

    /// The follow-up request for a Runs API agent: the question's event id, then each answer (an option's id and label,
    /// or the owner's own words). Hermes's skill reads the first line (set-up text, Settings → Agents).
    nonisolated static func runsReply(request r: AgentRequest, answers: [String: T3Answer]) -> String {
        var lines = ["In reply to \(r.id):"]
        for q in r.questions {
            switch answers[q.id] {
            case .options(let labels)?:
                let parts = labels.map { label in
                    let id = q.options.first { $0.label == label }?.id
                    return id.map { "\($0) · \(label)" } ?? label
                }
                lines.append(parts.joined(separator: ", "))
            case .text(let words)?:
                lines.append(words)
            case nil:
                break
            }
        }
        return lines.joined(separator: "\n")
    }

    func finish(_ outcome: T3ReplyOutcome, identity: AgentReplyIdentity, request r: AgentRequest, status s: AgentStatus, route: ReplyRoute, line: String, serial: Int) {
        let app = route.app
        switch outcome {
        case .accepted:
            page.reply?.phase = .sent
            page.sentAnswers[r.id] = line
            page.drafts.removeValue(forKey: identity.key)
            // From the Brief: "Replied · 14:05" on the card, which leaves on the next refresh.
            let quick = isQuickReply(s)
            noteQuickReplied(s)
            if case .runs = route { recordReplyHandled(r, status: s, line: line, dismiss: !quick) }
            if case .post = route { recordReplyHandled(r, status: s, line: line, dismiss: !quick) }
        case .gone:
            page.reply?.phase = .failed("Already answered in \(app).")
            page.drafts.removeValue(forKey: identity.key)
        case .notRunning:
            page.reply?.phase = .failed("Couldn't send. \(app) isn't running.")
        case .unauthorised:
            page.reply?.phase = .failed("Couldn't send. Turn on Allow replies again in Settings → Agents.")
        case .refused(let why):
            page.reply?.phase = .failed(why.hasPrefix("Couldn't") || why.hasPrefix("Could not") || why.hasPrefix("This ") ? why : "Couldn't send. \(why)")
        case .unclear:
            page.reply?.phase = .failed("Not confirmed. Check in \(app).")
        }
        guard page.reply?.serial == serial else { return }
        // The bar stays a moment, then goes; a failure stays on the card until the owner acts.
        let keep = replyOutcomeSeconds
        Task { [weak self] in
            try? await Task.sleep(for: keep)
            guard let self, self.page.reply?.serial == serial, self.page.reply?.phase == .sent else { return }
            self.page.reply = nil
        }
        Task { [weak self] in await self?.refresh() }
    }

    /// A Runs API or posted question has no store to show it answered: its History line is written at once.
    func recordReplyHandled(_ r: AgentRequest, status s: AgentStatus, line: String, dismiss: Bool = true) {
        let t = now()
        let entry = AgentHistoryEntry(agent: s.source.agentKey ?? AgentConnections.key(s.agent), stream: "question:" + r.id,
                                      day: AgentHistoryEntry.day(t, calendar: calendar), ts: t, line: line,
                                      title: s.isUntitled ? "" : s.ownTitle, ref: s.id)
        page.handledEntries.removeAll { $0.stream == entry.stream }
        page.handledEntries.append(entry)
        page.sentAnswers.removeValue(forKey: r.id)
        // Answered from here: off Needs you until the agent asks again (a Brief card first says it replied).
        if dismiss { dismissQuietly(s) }
    }

    /// The Brief's Answer: the agent's page, at this question (never answered from the Brief).
    public func showQuestion(_ s: AgentStatus) {
        page.history = false
        page.opened = nil
        page.selectedAgent = s.source.agentKey ?? AgentConnections.key(s.agent)
        page.showingDetail = true
        selectedID = s.id
    }

    /// A guessed question as a card: its words, unconfirmed (Open only).
    public func guessRequest(_ s: AgentStatus) -> AgentRequest? {
        guard let g = s.guess else { return nil }
        return AgentRequest(id: guessKey(s), kind: .question, questions: [AgentRequestQuestion(id: "guess", text: g)], asked: s.ts,
                            confirmed: false)
    }

    /// A personal agent's posted question with options, as a status and a request for the same card (answered through
    /// its answer file).
    public func postedQuestions(of key: String) -> [(AgentStatus, AgentRequest)] {
        (personal?.brief.questions ?? []).filter { AgentConnections.key($0.agentName) == key }.map { q in
            var s = AgentStatus(id: "post:" + q.id, source: .drop, thread: q.agent + ":" + q.postID, agent: q.agentName, project: "",
                                line: q.title, state: .needsYou, detail: "Asks a question", ts: q.ts)
            let r = AgentRequestParse.pushed(id: q.postID, text: q.body.map { q.title + "\n\n" + $0 } ?? q.title,
                                             options: q.options.map { ($0.id, $0.label) }, asked: q.ts)
            s.requests = [r]
            return (s, r)
        }
    }

    /// The failure line for a card, while its reply failed.
    public func replyProblem(_ s: AgentStatus, _ r: AgentRequest) -> String? {
        guard let p = page.reply, p.statusID == s.id, p.requestID == r.id, p.identity.revision == r.revision,
              case .failed(let why) = p.phase else { return nil }
        return why
    }

    public func replyProblem(_ r: AgentRequest) -> String? {
        if let s = uniqueStatus(for: r) { return replyProblem(s, r) }
        guard let p = page.reply, p.requestID == r.id, p.identity.revision == r.revision, case .failed(let why) = p.phase else { return nil }
        return why
    }
}
