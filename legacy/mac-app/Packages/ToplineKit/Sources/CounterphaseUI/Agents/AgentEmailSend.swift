// Writing to an email agent (Marc, 7 December 2026). An agent that sends its updates by email from a confirmed address
// (a ChatGPT dot, Muse in Gmail, Hermes without a Runs API here) is answered the same way: a real email to that address,
// from the owner's account, through Mail's own guarded writer, after the same undo pause as a reply. Nothing is copied
// and no other app opens.
//   subject   "[Counterphase] <first line>"; about one of its updates, "Re: <that update's subject>" with In-Reply-To
//             and References, so it lands in the same thread on the agent's side and its answer comes back in it.
//   from      the account that receives its updates (its pairing's account), changeable in the send panel.
//   replies   the agent answers by email with the usual update format (AgentMailSetup says so); the intake files it
//             under the agent, and attribution (MailAttribution `toAgent`) keeps the owner's send and every reply in
//             the thread under the agent, out of the owner's Mail.
//   trail     each send with its state (waiting with Undo, sending, sent, failed, not sure) in Sent to agents and on
//             the agent's page. Only the first line is kept; bodies are never stored, printed or logged.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// An agent that can be written to by email: its confirmed address and the account its updates arrive in.
public struct AgentEmailRecipient: Sendable, Hashable {
    /// The pairing's agent id ("muse").
    public var agent: String
    public var name: String
    /// The address it sends from, confirmed by the owner or learned from its signed mail (lower case).
    public var address: String
    /// The account its updates arrive in: the default From.
    public var account: String?

    public init(agent: String, name: String, address: String, account: String? = nil) {
        self.agent = agent; self.name = name; self.address = address.lowercased(); self.account = account
    }

    /// An email pairing that can be written to: one with a confirmed sending address.
    public init?(_ p: EmailPairing) {
        guard let address = Self.addresses(p.senders).first else { return nil }
        self.init(agent: p.agent, name: p.name, address: address, account: p.account)
    }

    /// A mail assistant (Settings → Agents, by its senders), keyed "assistant:<id>".
    public init?(_ a: MailAssistant) {
        guard let address = Self.addresses(a.senders).first else { return nil }
        self.init(agent: Self.assistantPrefix + a.id, name: a.name, address: address)
    }

    public static let assistantPrefix = "assistant:"

    /// The addresses of these that mail can go to.
    public static func addresses(_ senders: [String]) -> [String] { senders.filter { ReplyBuilder.isAddress($0) } }
}

/// The update a message answers, for threading: its Message-ID, the chain before it and its subject.
public struct AgentEmailThread: Codable, Sendable, Hashable {
    public var messageID: String
    public var references: [String]
    public var subject: String
    /// When the update arrived (kept two weeks).
    public var at: Date?
    /// The owner's message this update answers (its Message-ID), when it came in that message's thread: the Agents page
    /// shows it right under that message.
    public var answers: String?

    public init(messageID: String, references: [String] = [], subject: String, at: Date? = nil, answers: String? = nil) {
        self.messageID = messageID; self.references = references; self.subject = subject; self.at = at; self.answers = answers
    }
}

/// One message to an agent, as the trail keeps it: never its body.
public struct AgentEmailSend: Codable, Sendable, Hashable, Identifiable {
    public enum State: String, Codable, Sendable {
        /// The undo pause: nothing has gone.
        case waiting
        case sending
        case sent
        case failed
        /// It may have gone (the connection dropped mid-send); never sent again automatically.
        case uncertain
    }

    /// The compose session (the writer's idempotency key).
    public var id: String
    public var agent: String
    public var name: String
    /// Its first line, at most 80 characters (used for email subjects and compact previews).
    public var title: String
    /// The full message text sent by the owner, shown in the conversation bubble. Nil on older rows saved before this
    /// field existed (those fall back to `title`).
    public var body: String? = nil
    public var to: String
    public var account: String
    /// Its Message-ID, without brackets: replies are matched to it.
    public var mid: String
    public var threaded: Bool
    /// The status (a Needs you row) it answers, when sent from a card.
    public var about: String?
    public var at: Date
    /// When the undo pause ends.
    public var until: Date?
    public var state: State
    /// Fixed text only: why it did not go.
    public var problem: String?
    /// The title is the whole message (one line, at most 80 characters), so Retry can send it again after a relaunch
    /// without asking for the words (Marc, 7 December 2026: "can't it just send directly?"). Nil on older rows.
    public var whole: Bool?
    /// The thread it was written in (headers only, never a body), so a Retry after a relaunch stays in that thread.
    public var thread: AgentEmailThread?
    /// Receipts (7 December 2026), only when the agent's mailbox is one of the owner's connected accounts: when its copy
    /// arrived there (sync's first sight of it), and when that copy turned \Seen without Counterphase setting it (seen at
    /// the next sync after the agent read it). Nil: not known, never guessed.
    public var delivered: Date?
    public var read: Date?
    /// The names of the files that went with it ("invoice.pdf · 240 KB"), never their contents. Nil: none (and on older
    /// rows).
    public var attachments: [String]?

    /// The trail's word for it.
    public var stateLine: String { stateLine(answered: nil) }

    /// Plain-English reason for a failed send (turns internal fallback strings into something the owner can act on).
    public static func plainProblem(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        let lower = trimmed.lowercased()
        if lower.contains("sending is not available here") || lower.contains("not available here") {
            return "Sending isn't set up for this account"
        }
        return trimmed
    }

    /// The trail's word for it, honest about whose turn it is (Marc, 7 December 2026): once it went, the agent answers
    /// when it checks its mail, which is up to the agent. `answered` is when the agent's first reply in the thread of
    /// this message arrived (its In-Reply-To or References name it); nil when none yet. A later update about something
    /// else is not an answer.
    public func stateLine(answered: Date?) -> String {
        switch state {
        case .waiting: "Sending in a moment · Undo"
        case .sending: "Sending…"
        case .sent: answered != nil ? "Sent · \(name) answered" : "Sent · waiting for \(name) to check its mail"
        case .failed: Self.plainProblem(problem).map { "Not sent: " + $0 } ?? "Not sent"
        case .uncertain: "May have gone: check your Sent folder"
        }
    }
}

/// What Counterphase promises about an email agent, and what it does not (Marc, 7 December 2026): it carries the owner's
/// messages and shows the agent's replies; the agent runs on its own server and answers when it checks its mail.
public enum AgentMailPromise {
    /// The short visible line, where an email agent is added and on its page.
    public static func line(_ name: String) -> String {
        "Async by email — best for updates, reports and one-off requests, not live chat. Many email agents only check mail every 1–2 hours."
    }

    /// The detail on hover.
    public static func help(_ name: String) -> String {
        "\(name) runs on its own server, so how often it checks its inbox and answers is up to \(name), not Counterphase. "
            + "Gmail-connected assistants often check only once or twice every two hours. Use \(name)’s own app for back-and-forth chat."
    }
}

/// What the subject and threading of a message to an agent are. Pure.
public enum AgentEmailRequest {
    /// The first non-empty line, one line, at most 80 characters. A hand-over packet's own heading ("# Instruction")
    /// is skipped, so an item handed to an email agent is titled by the owner's request.
    public static func firstLine(_ text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty && $0 != handoverHeading } ?? ""
        return line.count > 80 ? String(line.prefix(79)) + "…" : line
    }

    /// The first line of a hand-over packet (`HandoverPacket.assemble`).
    static let handoverHeading = "# Instruction"

    /// "[Counterphase] <first line>", or "Re: <the update's subject>" when it answers an update that carries the tag.
    public static func subject(_ text: String, thread: AgentEmailThread?) -> String {
        if let thread, MailAttribution.isAgentSubject(thread.subject) {
            let s = thread.subject.trimmingCharacters(in: .whitespaces)
            return s.lowercased().hasPrefix("re:") ? s : "Re: " + s
        }
        let first = firstLine(text)
        return "[Counterphase]" + (first.isEmpty ? "" : " " + first)
    }

    public static func build(_ text: String, to: String, from: String, messageID: String, thread: AgentEmailThread?,
                             attachments: [AgentAttachment] = []) -> NewMessageRequest {
        NewMessageRequest(to: [to], subject: subject(text, thread: thread), plain: text,
                          attachments: attachments.map(outgoing), fromAddress: from, messageID: messageID,
                          inReplyTo: thread?.messageID, references: thread.map { $0.references + [$0.messageID] } ?? [])
    }

    /// A file as a `multipart/mixed` attachment part.
    public static func outgoing(_ a: AgentAttachment) -> OutgoingAttachment {
        OutgoingAttachment(id: a.id, filename: a.filename, mimeType: a.mimeType, data: a.data)
    }

    /// The words when only files go: "Attached: invoice.pdf, receipt.png".
    public static func attachmentsOnly(_ list: [AgentAttachment]) -> String {
        "Attached: " + list.map(\.filename).joined(separator: ", ")
    }

    /// A fresh Message-ID on the sending address's domain.
    public static func messageID(from address: String, make: () -> String = { UUID().uuidString.lowercased() }) -> String {
        let domain = address.split(separator: "@").last.map(String.init) ?? "counterphase.invalid"
        return "\(make())@\(domain)".lowercased()
    }
}

/// The outbox for messages to email agents: the undo pause, the send through Mail's writer, and the trail.
@MainActor @Observable
public final class AgentEmailOutbox {
    /// Text to put back in an agent's message field (a Retry whose words were lost when Counterphase quit).
    public struct Refill: Equatable, Sendable { public var agent: String; public var text: String }
    public var refill: Refill?
    public private(set) var sends: [AgentEmailSend] = []

    /// Mail's send of a new message (`MailActions.sendNewMessage`); nil until Mail is ready.
    @ObservationIgnored public var transport: (@Sendable (NewMessageRequest, _ account: String, _ session: String) async throws -> MailSendOutcome)?
    /// Mail's Settings: the undo pause in seconds (0 sends at once).
    @ObservationIgnored public var undoSeconds: () -> Int = { UndoSendDelay.defaultSeconds }
    @ObservationIgnored public var pause: @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    /// The owner's sending accounts and addresses (Mail's From options). Reads the store: call it from actions, never
    /// while a view draws; views read `accountOptions`.
    @ObservationIgnored public var fromOptions: () -> [ReplyFromOption] = { [] } {
        didSet { loadedOptions = nil; optionsRevision &+= 1 }
    }
    @ObservationIgnored private var loadedOptions: [ReplyFromOption]?
    private var optionsRevision = 0

    /// The From options as last loaded: read once, then again only after `reloadFromOptions()` (the runtime calls it
    /// after each mail reload, when accounts may have changed). What a view draws from, so a click reads no store.
    public var accountOptions: [ReplyFromOption] {
        _ = optionsRevision
        if let loadedOptions { return loadedOptions }
        let options = fromOptions()
        loadedOptions = options
        return options
    }

    /// Accounts may have changed: read the From options again (only assigned when they differ, so nothing redraws).
    public func reloadFromOptions() {
        let options = fromOptions()
        guard options != loadedOptions else { return }
        loadedOptions = options
        optionsRevision &+= 1
    }
    /// After a send went: the runtime reads mail again, so the thread files under the agent.
    @ObservationIgnored public var didSend: (@MainActor () -> Void)?
    /// One-off callers waiting for a send to end (sent, failed or may have gone), by send id; an Undo drops its own.
    @ObservationIgnored var settled: [String: @MainActor (AgentEmailSend) -> Void] = [:]

    /// Calls `handler` once when the send `id` ends (sent, failed or may have gone); never after an Undo.
    public func onSettled(_ id: String, _ handler: @escaping @MainActor (AgentEmailSend) -> Void) {
        settled[id] = handler
    }

    private func settle(_ id: String) {
        guard let handler = settled.removeValue(forKey: id), let row = sends.first(where: { $0.id == id }) else { return }
        handler(row)
    }
    @ObservationIgnored let store: CounterphaseStore?
    @ObservationIgnored let now: () -> Date
    @ObservationIgnored var tasks: [String: Task<Void, Never>] = [:]
    /// The words of sends that did not go, for Retry while the app runs; never written anywhere.
    @ObservationIgnored var unsent: [String: (text: String, recipient: AgentEmailRecipient, from: ReplyFromOption, thread: AgentEmailThread?,
                                             attachments: [AgentAttachment])] = [:]

    public static let key = "agents.email.sends"
    static let cap = 80

    public init(store: CounterphaseStore? = nil, now: @escaping () -> Date = { Date() }) {
        self.store = store; self.now = now
        var loaded = ((try? store?.setting(Self.key, as: [AgentEmailSend].self)) ?? nil) ?? []
        // The app quit during a pause: nothing went. During a send: it may have.
        loaded.removeAll { $0.state == .waiting }
        for i in loaded.indices where loaded[i].state == .sending { loaded[i].state = .uncertain }
        sends = loaded
        if dropSupersededFailures() { save() }
    }

    /// The From a message to `r` starts on: the account its updates arrive in, else the first that can send.
    public func defaultFrom(for r: AgentEmailRecipient) -> ReplyFromOption? {
        let options = accountOptions.filter(\.canSend)
        return options.first { $0.accountID == r.account } ?? options.first
    }

    /// Starts a send: the undo pause, then one send through Mail. Returns the trail row, or the reason it cannot go.
    @discardableResult
    public func send(_ raw: String, to r: AgentEmailRecipient, from chosen: ReplyFromOption? = nil, thread: AgentEmailThread? = nil,
                     about: String? = nil, attachments: [AgentAttachment] = []) -> Result<AgentEmailSend, AgentEmailProblem> {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let problem = AgentAttachmentList.validate(attachments) { return .failure(AgentEmailProblem(problem.message)) }
        // Files alone may go: the words name them, so the subject and the bubble say what was sent.
        if text.isEmpty, !attachments.isEmpty { text = AgentEmailRequest.attachmentsOnly(attachments) }
        guard !text.isEmpty else { return .failure(AgentEmailProblem("Write a message first.")) }
        guard ReplyBuilder.isAddress(r.address) else { return .failure(AgentEmailProblem("\(r.name) has no address to write to.")) }
        guard transport != nil else { return .failure(AgentEmailProblem("Mail isn't ready yet. Try again in a moment.")) }
        guard let from = chosen ?? defaultFrom(for: r), from.canSend else {
            return .failure(AgentEmailProblem("Add a mail account that can send (Settings → Accounts) to write to \(r.name)."))
        }
        let session = UUID().uuidString.lowercased()
        let seconds = Double(UndoSendDelay.clamp(undoSeconds()))
        let t = now()
        let row = AgentEmailSend(id: session, agent: r.agent, name: r.name, title: AgentEmailRequest.firstLine(text), to: r.address,
                                 account: from.accountID, mid: AgentEmailRequest.messageID(from: from.address), threaded: thread != nil,
                                 about: about, at: t, until: seconds > 0 ? t.addingTimeInterval(seconds) : nil, state: .waiting)
        var stored = row
        stored.body = text
        stored.whole = row.title == text
        stored.thread = thread
        stored.attachments = attachments.isEmpty ? nil : attachments.map(\.label)
        unsent[session] = (text, r, from, thread, attachments)
        sends.insert(stored, at: 0)
        save()
        let request = AgentEmailRequest.build(text, to: r.address, from: from.address, messageID: row.mid, thread: thread,
                                              attachments: attachments)
        let pause = self.pause
        tasks[session] = Task { [weak self] in
            if seconds > 0 {
                do { try await pause(seconds) } catch { return }
            }
            guard !Task.isCancelled, let self else { return }
            await self.deliver(session, request: request, account: from.accountID)
        }
        return .success(stored)
    }

    /// Undo during the pause: nothing was sent. The words come back to the caller.
    @discardableResult
    public func undo(_ id: String) -> String? { undoWithFiles(id)?.text }

    /// Undo during the pause, with the files that were going with it, so the composer gets both back.
    @discardableResult
    public func undoWithFiles(_ id: String) -> (text: String, attachments: [AgentAttachment])? {
        guard let i = sends.firstIndex(where: { $0.id == id }), sends[i].state == .waiting else { return nil }
        tasks[id]?.cancel()
        tasks[id] = nil
        settled[id] = nil
        sends.remove(at: i)
        save()
        return unsent.removeValue(forKey: id).map { ($0.text, $0.attachments) }
    }

    /// Retry a send that failed (never one that may have gone): a new message with the same words, after the pause.
    @discardableResult
    public func retry(_ id: String) -> Result<AgentEmailSend, AgentEmailProblem> {
        guard let row = sends.first(where: { $0.id == id }), row.state == .failed else {
            return .failure(AgentEmailProblem("Nothing to retry."))
        }
        guard let kept = unsent[id] else {
            // Its files were kept only in memory: never resend the words without them.
            if row.attachments?.isEmpty == false {
                sends.removeAll { $0.id == id }
                save()
                refill = Refill(agent: row.agent, text: row.body ?? row.title)
                return .failure(AgentEmailProblem("Its files were kept only until Counterphase quit. The words are back in the message field; attach the files again."))
            }
            // If we have the full message (either stored `body`, or a one-line message whose `title` is the whole text),
            // resend it straight away in the same thread.
            if let text = row.body ?? (row.whole == true ? row.title : nil) {
                let r = AgentEmailRecipient(agent: row.agent, name: row.name, address: row.to, account: row.account)
                let from = fromOptions().first { $0.accountID == row.account && $0.canSend } ?? defaultFrom(for: r)
                sends.removeAll { $0.id == id }
                return send(text, to: r, from: from, thread: row.thread, about: row.about)
            }
            // The words of a failed send are kept only until Counterphase quits. Put what is shown (its first line) back
            // in the agent's message field, so Retry never silently does nothing.
            sends.removeAll { $0.id == id }
            refill = Refill(agent: row.agent, text: row.title)
            return .failure(AgentEmailProblem("Its words were kept only until Counterphase quit; the first line is back in the message field."))
        }
        sends.removeAll { $0.id == id }
        unsent[id] = nil
        return send(kept.text, to: kept.recipient, from: kept.from, thread: kept.thread, about: row.about, attachments: kept.attachments)
    }

    /// Removes a failed send from the trail and returns it so Undo can bring it back.
    @discardableResult
    public func remove(_ id: String) -> AgentEmailSend? {
        guard let i = sends.firstIndex(where: { $0.id == id }), sends[i].state == .failed else { return nil }
        let removed = sends.remove(at: i)
        unsent[id] = nil
        save()
        return removed
    }

    /// Puts a cleared failed send back (Undo).
    public func restore(_ send: AgentEmailSend) {
        guard !sends.contains(where: { $0.id == send.id }) else { return }
        sends.append(send)
        sends.sort { ($0.at, $0.id) > ($1.at, $1.id) }
        save()
    }

    /// Drops any earlier failed send to the same agent with the same first line once a later send succeeded.
    @discardableResult
    private func dropSupersededFailures() -> Bool {
        func key(_ s: AgentEmailSend) -> String {
            s.agent.lowercased() + "|" + s.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
        var latestSent: [String: Date] = [:]
        for s in sends where s.state == .sent {
            let k = key(s)
            if let existing = latestSent[k] { if s.at > existing { latestSent[k] = s.at } } else { latestSent[k] = s.at }
        }
        let before = sends.count
        sends.removeAll { s in
            guard s.state == .failed, let sentAt = latestSent[key(s)] else { return false }
            return sentAt >= s.at
        }
        return sends.count != before
    }

    func deliver(_ id: String, request: NewMessageRequest, account: String) async {
        tasks[id] = nil
        guard let transport, sends.contains(where: { $0.id == id && $0.state == .waiting }) else { return }
        update(id) { $0.state = .sending; $0.until = nil }
        do {
            _ = try await Self.whenWriterFree(pause: pause) { try await transport(request, account, id) }
            update(id) { $0.state = .sent; $0.at = self.now() }
            settle(id)
            if dropSupersededFailures() { save() }
            unsent[id] = nil
            didSend?()
        } catch {
            let message = (error as? MailActionError)?.message ?? "That did not work."
            let uncertain = message.lowercased().contains("may have gone")
            update(id) { $0.state = uncertain ? .uncertain : .failed; $0.problem = uncertain ? nil : message }
            settle(id)
            if uncertain { unsent[id] = nil; didSend?() }
        }
    }

    /// Waits between tries when Mail's writer stayed busy (Marc, 7 December 2026: "Not sent: another change is still
    /// running"). The writer already queues the owner's send behind the change running; this covers a change that
    /// held it past that wait. Busy is refused before anything is sent (the journal is untouched), so trying the same
    /// session again can never send twice.
    static let busyRetries: [Double] = [5, 20, 60]

    /// Runs `send`, trying again after each of `busyRetries` while the writer is busy; any other error ends it.
    static func whenWriterFree<T: Sendable>(pause: @Sendable (Double) async throws -> Void,
                                            _ send: () async throws -> T) async throws -> T {
        var waits = busyRetries[...]
        while true {
            do { return try await send() } catch let e as MailActionError where e.isBusy {
                guard let wait = waits.popFirst() else { throw e }
                try await pause(wait)
            }
        }
    }

    private func update(_ id: String, _ change: (inout AgentEmailSend) -> Void) {
        guard let i = sends.firstIndex(where: { $0.id == id }) else { return }
        change(&sends[i])
        save()
    }

    private func save() {
        if sends.count > Self.cap { sends = Array(sends.prefix(Self.cap)) }
        try? store?.setSetting(Self.key, json: sends.filter { $0.state != .waiting })
    }

    // MARK: Reading

    public func sends(of agent: String) -> [AgentEmailSend] { sends.filter { $0.agent == agent } }

    /// The newest send about a status (a Brief card): "Replied · 14:05".
    public func latest(about statusID: String) -> AgentEmailSend? { sends.first { $0.about == statusID } }

    /// Message-IDs that went (or may have) to each agent: attribution keeps their threads under the agent.
    public var agentMessageIDs: [String: String] {
        Dictionary(sends.filter { $0.state == .sent || $0.state == .uncertain || $0.state == .sending }.map { ($0.mid, $0.agent) },
                   uniquingKeysWith: { a, _ in a })
    }

    /// When the agent answered each sent message in its thread (by Message-ID), read from the store on each rebuild.
    public private(set) var answers: [String: Date] = [:]
    /// The agent's reply emails in the threads of sent messages, for linking existing posts and rendering answers.
    public private(set) var replyMessages: [AgentThreadReply] = []
    /// Reply Message-ID (lower case, no brackets) → owner send Message-ID it answers.
    public var replyParentByMid: [String: String] {
        Dictionary(replyMessages.filter { !$0.mid.isEmpty }.map { ($0.mid.lowercased(), $0.answers.lowercased()) },
                   uniquingKeysWith: { a, _ in a })
    }

    /// The agent's first reply in the thread of `s`, if any.
    public func answered(_ s: AgentEmailSend) -> Date? { answers[s.mid.lowercased()] }

    /// Message-IDs of the agents' "received" notes (the runtime reads them from the pairing book): a receipt, not the
    /// answer, so "answered" waits for the real reply.
    @ObservationIgnored public var receiptMails: () -> Set<String> = { [] }

    /// Reads which sends were answered in their thread, by their recipients' addresses (`threadReplyMessages`), and their
    /// delivery receipts (`deliveredCopies`).
    public func readAnswers() async {
        guard let store else { return }
        let went = sends.filter { $0.state == .sent || $0.state == .uncertain }
        guard !went.isEmpty else {
            if !answers.isEmpty { answers = [:] }
            if !replyMessages.isEmpty { replyMessages = [] }
            return
        }
        let mids = went.map(\.mid), senders = Set(went.map(\.to)), skip = receiptMails()
        let pairs = went.map { (mid: $0.mid, from: $0.account) }
        let (replies, copies) = await Task.detached(priority: .utility) {
            ((try? store.threadReplyMessages(to: mids, from: senders, excluding: skip)) ?? [], (try? store.deliveredCopies(of: pairs)) ?? [:])
        }.value
        var next: [String: Date] = [:]
        for r in replies {
            let d = Date(timeIntervalSince1970: TimeInterval(r.ts))
            if let cur = next[r.answers] { if d < cur { next[r.answers] = d } } else { next[r.answers] = d }
        }
        if next != answers { answers = next }
        if replies != replyMessages { replyMessages = replies }
        noteReceipts(copies)
    }

    /// Delivered and Read from what sync stored (`deliveredCopies`), once each: the first sight of the copy in the agent's
    /// mailbox, then the first sight of it \Seen. A \Seen that Counterphase set never counts as the agent reading it.
    public func noteReceipts(_ copies: [String: DeliveredCopy]) {
        var changed = false
        for i in sends.indices {
            guard let c = copies[sends[i].mid.lowercased()] else { continue }
            if sends[i].delivered == nil {
                sends[i].delivered = c.firstSeen.map { Date(timeIntervalSince1970: TimeInterval($0)) } ?? now()
                changed = true
            }
            if sends[i].read == nil, c.seen, !c.seenByCounterphase {
                sends[i].read = now()
                changed = true
            }
        }
        if changed { save() }
    }

    /// The agent's mailbox is one of the owner's connected accounts (not the one the message went from), so Delivered and
    /// Read can be known. Otherwise those steps are left out, never faked.
    public func mailboxConnected(_ s: AgentEmailSend) -> Bool {
        Self.mailboxConnected(s, options: accountOptions)
    }

    nonisolated static func mailboxConnected(_ s: AgentEmailSend, options: [ReplyFromOption]) -> Bool {
        options.contains { $0.address.lowercased() == s.to.lowercased() && $0.accountID != s.account }
    }

    /// Read again from the store (another window's change).
    public func reload() {
        let stored = ((try? store?.setting(Self.key, as: [AgentEmailSend].self)) ?? nil) ?? []
        let live = sends.filter { $0.state == .waiting }
        let merged = live + stored.filter { s in !live.contains { $0.id == s.id } }
        if merged != sends { sends = merged }
    }
}

/// Why a message to an agent cannot go: fixed text.
public struct AgentEmailProblem: Error, Sendable, Hashable {
    public var message: String
    public init(_ message: String) { self.message = message }
}
