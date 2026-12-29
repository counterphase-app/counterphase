// The Brief's agent cards: open and a quick reply (Marc, 7 December 2026: "It would be good to have a quick reply
// feature, even if we don't want too much back and forth, it's not the point of the app"). A card opens its agent in
// Agents (click or ↩). A one-line field with Send (⌘↩), and the request's options when it has them, go to whatever the
// agent supports:
//   email    an agent that sends updates by email from a confirmed address: an email in the update's thread, through
//            Mail's writer (AgentEmailSend.swift);
//   runs     a Runs API agent (Hermes): the existing follow-up request naming the question (AgentReplies.swift);
//   t3       a T3 Code chat waiting on a question, with Allow replies on: the existing T3Replier;
//   paste    a finished turn that ends by asking (a closing question, AgentClosingAsks.swift): its app has no way in for
//            a new message, so Send copies the words and opens the app (Ghostty, T3 Code…) to paste them;
//   none     only Open.
// Every route waits out the same undo pause first. After it goes the card says "Replied · 14:05" and leaves on the next
// refresh, as Done does. No thread on the Brief: the conversation is in Agents.

import Foundation
import CounterphaseCore
import CounterphaseMail

/// Where a Brief card's quick reply goes.
public enum QuickReplyRoute: Sendable, Hashable {
    case email(AgentEmailRecipient, thread: AgentEmailThread?)
    /// The existing reply path (Runs API or T3 Code) for this request's single question.
    case answer(ReplyRoute, request: AgentRequest)
    /// Copy the words and open `app`, where the owner pastes them.
    case paste(app: String)

    /// "Muse", "T3 Code": who it goes to.
    var app: String {
        switch self {
        case .email(let r, _): r.name
        case .answer(let route, _): route.app
        case .paste(let app): app
        }
    }

    var isPaste: Bool { if case .paste = self { true } else { false } }

    /// The options shown as pills (the request's single question's).
    var options: [AgentRequestOption] {
        guard case .answer(_, let r) = self, let q = r.questions.first else { return [] }
        return q.options
    }
}

/// What a card shows of its quick reply.
public enum QuickReplyState: Sendable, Equatable {
    /// The undo pause: Undo takes it back.
    case waiting
    case sending
    case replied(Date)
    case failed(String)
}

extension AgentsModel {
    // MARK: Email agents

    /// Who `.email(id)` writes to: an email pairing by its agent id, or a mail assistant ("assistant:<id>").
    public func emailRecipient(_ id: String) -> AgentEmailRecipient? {
        if id.hasPrefix(AgentEmailRecipient.assistantPrefix) {
            let bare = String(id.dropFirst(AgentEmailRecipient.assistantPrefix.count))
            return personal?.assistants.assistants.first { $0.id == bare }.flatMap(AgentEmailRecipient.init)
        }
        return push?.email.pairings[id].flatMap(AgentEmailRecipient.init)
    }

    /// The paired email agents with a confirmed address (Muse, say), as Hand to agent offers them.
    public var pairedEmailRecipients: [AgentEmailRecipient] {
        (push?.email.pairings.values.map { $0 } ?? []).compactMap(AgentEmailRecipient.init)
    }

    /// A mail assistant's question by email (the Brief's "Asks you by email" card) as a status, so it opens and is
    /// answered like the others: keyed "mail:<mail id>".
    public func assistantStatus(_ u: AssistantUpdate) -> AgentStatus {
        AgentStatus(id: Self.assistantAskPrefix + String(u.id), source: .drop, agent: u.assistant.name, project: "",
                    line: u.item.subject, state: .needsYou, detail: "Asks you by email", ts: u.date)
    }

    static let assistantAskPrefix = "mail:"

    private func assistantAsk(_ s: AgentStatus) -> AssistantUpdate? {
        guard s.id.hasPrefix(Self.assistantAskPrefix), let id = Int64(s.id.dropFirst(Self.assistantAskPrefix.count)) else { return nil }
        return personal?.assistants.asks.first { $0.id == id }
    }

    /// The update a status came from, for threading: its email's Message-ID and subject, when it arrived by email.
    public func emailThread(_ s: AgentStatus, agent: String) -> AgentEmailThread? {
        if let u = assistantAsk(s), let mid = NewMessageRequest.cleanID(u.item.mid) {
            return AgentEmailThread(messageID: mid, subject: u.item.subject)
        }
        guard let request = s.request ?? s.lineKey?.split(separator: ":", maxSplits: 1).last.map(String.init) ?? s.requests.first?.id
        else { return nil }
        return push?.email.threads?[agent + ":" + request]
    }

    /// Emails `text` to the agent behind `target` (the Agents page's bar, the Brief's quick reply): the undo pause,
    /// then Mail's writer. `about` threads it to that update. Returns the line to show.
    @discardableResult
    public func sendEmail(_ text: String, to id: String, about s: AgentStatus? = nil, from: ReplyFromOption? = nil,
                          attachments: [AgentAttachment] = []) -> SendOutcome {
        guard let email else { return SendOutcome(kind: .failed, message: "Mail isn't ready yet. Try again in a moment.") }
        guard let r = emailRecipient(id) else { return SendOutcome(kind: .failed, message: "This agent has no address to write to.") }
        let thread = s.flatMap { emailThread($0, agent: r.agent) }
        switch email.send(text, to: r, from: from, thread: thread, about: s?.dismissKey, attachments: attachments) {
        case .success(let row):
            let wait = row.until.map { max(1, Int($0.timeIntervalSince(row.at).rounded())) }
            return SendOutcome(kind: .sent, message: wait.map { "Emailing \(r.name) in \($0) s · Undo" } ?? "Emailing \(r.name)…")
        case .failure(let p):
            return SendOutcome(kind: .failed, message: p.message)
        }
    }

    /// The email row of the selected agent's bar: the newest send to it still in its pause, for Undo.
    public func pendingEmail(to id: String) -> AgentEmailSend? {
        email?.sends.first { $0.agent == id && $0.state == .waiting }
    }

    // MARK: Routes

    /// Where a card's quick reply goes; nil offers Open only.
    public func quickReplyRoute(_ s: AgentStatus) -> QuickReplyRoute? {
        let key = s.source.agentKey ?? AgentConnections.key(s.agent)
        // A question with a reply route (T3 Code with Allow replies, a Runs API agent): one question at a time here.
        if let r = s.requests.first, r.questions.count == 1, let route = replyRoute(s, r) {
            switch route {
            case .t3, .runs: return .answer(route, request: r)
            case .post: break
            }
        }
        if let u = assistantAsk(s), let r = AgentEmailRecipient(u.assistant) {
            return .email(r, thread: emailThread(s, agent: r.agent))
        }
        if s.source == .drop, let id = emailTarget(key), let r = emailRecipient(id) {
            return .email(r, thread: emailThread(s, agent: r.agent))
        }
        if s.guess != nil, s.requests.isEmpty, canOpen(s) { return .paste(app: openName(s)) }
        return nil
    }

    /// "Ghostty", "T3 Code", "the terminal": where Open takes the owner.
    public func openName(_ s: AgentStatus) -> String {
        let host = s.host ?? s.parentID.flatMap { p in allItems.first { $0.id == p }?.host }
        guard let name = host?.name else { return s.agent }
        return name == "its terminal" ? "the terminal" : name
    }

    /// The email agent behind a row key, as its row's Ask would write to it: none when it has a Runs API connection or
    /// is a coding agent (those have their own ways), else its email pairing or mail assistant with an address.
    func emailTarget(_ key: String) -> String? {
        if let c = page.connections.first(where: { $0.key == key }), !c.dispatch.isEmpty || c.known?.handoff != nil { return nil }
        if dispatch?.connections.contains(where: { AgentConnections.key($0.name) == key }) == true { return nil }
        let pairings = (push?.email.pairings.values.map { $0 } ?? []).sorted { $0.agent < $1.agent }
        if let p = pairings.first(where: { AgentConnections.key($0.name) == key || AgentConnections.key($0.agent) == key }),
           !AgentEmailRecipient.addresses(p.senders).isEmpty {
            return p.agent
        }
        if let a = personal?.assistants.assistants.first(where: { AgentConnections.key($0.name) == key }),
           !AgentEmailRecipient.addresses(a.senders).isEmpty {
            return AgentEmailRecipient.assistantPrefix + a.id
        }
        return nil
    }

    /// An email agent's questions that left Needs you (dismissed, or answered from a card), newest first, as long as the
    /// pushed rows are kept (two days). Its page still shows them with the quick reply, and its row still takes its line
    /// from them, so the page agrees with what the agent sent (Marc's screenshot, 7 December 2026: Muse's list row was
    /// blank and its page said "Nothing posted yet" after its question was dismissed on the Brief).
    public func earlierAsks(of key: String) -> [AgentStatus] {
        guard emailTarget(key) != nil else { return [] }
        let shown = Set(visible.map(\.id))
        return allItems.map(effective).map(decorate).filter { s in
            s.parentID == nil && s.source == .drop && s.state == .needsYou && !shown.contains(s.id) && belongs(s, to: key)
                && !isArchived(s)
        }
        .sorted { $0.ts > $1.ts }
    }

    /// Clear (E, or the card's pill) on an "Asked earlier" card: off the agent's page, with Undo (7 December 2026:
    /// Muse's old "Approve the draft to Sam" could not be removed). Only on this Mac; the agent isn't told.
    public func clearEarlier(_ s: AgentStatus) {
        let key = AgentArchive.key(turn: s)
        guard page.archived[key] == nil else { return }
        guard setMark(key, on: true) else { page.notice = "Couldn't clear it. Try again."; return }
        page.quickText[s.id] = nil
        showUndo(AgentsUndo(kind: .archive, text: "Cleared from \(s.agent)'s page.", key: key, requestID: nil, wasUnviewed: false,
                            opened: page.opened, serial: 0))
    }

    /// The line an agent's question shows in its row: the model's short line, else its own words, else the card's line.
    func askLine(_ s: AgentStatus) -> String {
        s.briefLine ?? s.question.map { String($0.prefix(120)) } ?? cardLine(s)
    }

    /// What the card shows of its quick reply now; nil when nothing was sent from it.
    public func quickReplyState(_ s: AgentStatus) -> QuickReplyState? {
        if let at = page.quickReplied[s.dismissKey] { return .replied(at) }
        if let p = page.reply, p.statusID == s.id {
            switch p.phase {
            case .waiting: return .waiting
            case .sending: return .sending
            case .sent: return .replied(page.quickReplied[s.dismissKey] ?? now())
            case .failed(let why): return .failed(why)
            }
        }
        if let e = email?.latest(about: s.dismissKey) {
            switch e.state {
            case .waiting: return .waiting
            case .sending: return .sending
            case .sent: return .replied(e.at)
            case .failed: return .failed(e.problem.map { "Not sent: " + $0 } ?? "Not sent.")
            case .uncertain: return .failed("May have gone: check your Sent folder.")
            }
        }
        return nil
    }

    /// The options a card's quick reply offers as pills: the request's single question's. By email a pill puts its
    /// label in the field (Send still sends).
    public func quickOptions(_ s: AgentStatus) -> [AgentRequestOption] {
        switch quickReplyRoute(s) {
        case .answer(_, let r)?: return r.questions.first?.options ?? []
        case .email?:
            guard let r = s.requests.first, r.kind == .question, r.questions.count == 1 else { return [] }
            return r.questions[0].options
        case .paste?, nil: return []
        }
    }

    /// The chosen option on a card, if any.
    public func quickChoice(_ s: AgentStatus) -> String? {
        switch quickReplyRoute(s) {
        case .answer(_, let r)?:
            guard let q = r.questions.first else { return nil }
            return draft(for: s, r).chosen[q.id]?.first
        case .email?:
            let typed = page.quickText[s.id]
            return quickOptions(s).first { $0.label == typed }?.label
        case .paste?, nil: return nil
        }
    }

    /// Choosing an option selects it; Send sends (never a one-click answer).
    public func quickChoose(_ label: String, on s: AgentStatus) {
        guard case .answer(_, let r)? = quickReplyRoute(s), let q = r.questions.first else {
            page.quickText[s.id] = label
            return
        }
        choose(label, question: q, on: s, in: r)
        if draft(for: s, r).chosen[q.id] != nil { page.quickText[s.id] = nil }
    }

    /// Send is live: words or a choice, and nothing already going from this card.
    public func canQuickReply(_ s: AgentStatus) -> Bool {
        guard let route = quickReplyRoute(s) else { return false }
        if let state = quickReplyState(s), state == .waiting || state == .sending { return false }
        let typed = !(page.quickText[s.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if case .answer(_, let r) = route { return typed || draft(for: s, r).isComplete(r) }
        return typed
    }

    /// Send (⌘↩): through the card's route, after the undo pause. Returns a problem line when it cannot go.
    @discardableResult
    public func quickReply(_ s: AgentStatus) -> String? {
        guard let route = quickReplyRoute(s) else { return "Answer it in Agents." }
        guard canQuickReply(s) else { return nil }
        let text = (page.quickText[s.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        page.quickReplied[s.dismissKey] = nil
        switch route {
        case .email(let r, _):
            let outcome = sendEmail(text, to: r.agent, about: s)
            guard outcome.kind != .failed else { return outcome.message }
            page.quickText[s.id] = nil
            return nil
        case .answer(_, let r):
            guard let q = r.questions.first else { return "Answer it in Agents." }
            if !text.isEmpty { type(text, question: q, on: s, in: r) }
            guard canSend(s, r) else { return "Choose an answer or type one first." }
            page.quickPending.insert(s.dismissKey)
            send(s, r)
            page.quickText[s.id] = nil
            return nil
        case .paste:
            copyText(text)
            open(s)
            page.quickText[s.id] = nil
            page.quickReplied[s.dismissKey] = now()
            return nil
        }
    }

    /// Undo while the pause runs: nothing was sent, the words come back.
    public func undoQuickReply(_ s: AgentStatus) {
        if let p = page.reply, p.statusID == s.id, p.canUndo {
            undoReply()
            page.quickPending.remove(s.dismissKey)
            return
        }
        if let e = email?.latest(about: s.dismissKey), e.state == .waiting, let words = email?.undo(e.id) {
            page.quickText[s.id] = words
        }
    }

    /// Opens a card's agent in Agents, at this item (the card's click and ↩).
    public func openFromBrief(_ s: AgentStatus) {
        showQuestion(s)
    }

    /// A reply from a Brief card went: "Replied · 14:05" until the next refresh.
    /// Whether the reply to `s` came from its Brief card.
    func isQuickReply(_ s: AgentStatus) -> Bool { page.quickPending.contains(s.dismissKey) }

    func noteQuickReplied(_ s: AgentStatus) {
        guard page.quickPending.remove(s.dismissKey) != nil else { return }
        page.quickReplied[s.dismissKey] = now()
    }

    /// The next refresh after a quick reply: those cards leave Needs you, as Done does, until the agent asks again.
    func settleQuickReplies() {
        var settled = page.quickReplied
        for e in email?.sends ?? [] where e.state == .sent {
            if let id = e.about { settled[id] = settled[id] ?? e.at }
        }
        guard !settled.isEmpty else { return }
        let grace: TimeInterval = 3
        let t = now()
        for s in allItems where (settled[s.dismissKey].map { t.timeIntervalSince($0) >= grace } ?? false) && s.state == .needsYou {
            if dismissed[s.dismissKey] == nil { dismissQuietly(s) }
            page.quickReplied[s.dismissKey] = nil
        }
        // A mail assistant's question answered from its card: off Needs you, as Dismiss does (the email stays).
        if let assistants = personal?.assistants {
            for u in assistants.asks {
                let key = assistantStatus(u).dismissKey
                guard let at = settled[key], t.timeIntervalSince(at) >= grace else { continue }
                assistants.dismiss(u)
                page.quickReplied[key] = nil
            }
        }
    }
}
