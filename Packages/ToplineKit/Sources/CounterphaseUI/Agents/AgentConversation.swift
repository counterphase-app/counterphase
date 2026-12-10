// One conversation per email agent (Marc, 7 December 2026, build 1084: "Muse interface still a mess. Clicking Dismiss
// does nothing it seems."). Muse's page listed six updates, each greyed "Dismissed" and still there, and, in a separate
// "Sent by email" list, the owner's own messages: two lists that never met, and quiet notes, corrections and replies
// all looking the same.
//
// Now an email agent's page reads like a messages app, oldest at the top, newest at the bottom, the composer under it:
//   mine        the owner's messages (right, tinted), with their receipt: Sent, Delivered, Read by Muse, Muse picked it
//               up, Muse answered; only the furthest one reached shows, the whole trail on hover. Delivered and Read are
//               known only when the agent's mailbox is one of the owner's connected accounts (never guessed).
//   theirs      the agent's updates and its questions once they left Needs you (left, with its icon). An update that
//               answers one of the owner's messages (its In-Reply-To or References name it) sits right under it; a
//               message the owner wrote about an update sits right under that update. Everything else in time order.
//   quiet       held fyi notes and corrections are smaller and dimmer; a correction folds into the update it names.
//   cleared     Clear (E) takes an update off the page at once, with Undo (Z); "Show cleared (N)" brings them back,
//               greyed. Needs you stays pinned above, as before.
// Presentation only: attribution, filing and the intake are unchanged, apart from recording which owner message an
// update answers and the "received" receipt (AgentMailUpdates.swift).

import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// One line of a personal agent's conversation (email agent or Runs API agent).
public struct AgentConversationEntry: Identifiable, Hashable, Sendable {
    public enum Kind: Hashable, Sendable {
        /// The owner's message, sent from Counterphase by email.
        case mine(AgentEmailSend)
        /// The owner's request sent to a Runs API personal agent (e.g. Hermes).
        case request(AgentExchange)
        /// A Runs API personal agent's answer to a request.
        case answer(AgentExchange)
        /// The agent's update (a personal-agent post).
        case post(StoredAgentPost)
        /// The agent's question or result as a row (needs_me updates), once it is not pinned under Needs you.
        case status(AgentStatus)
        /// A mail assistant's email (or the owner's mail to it, `outbound`).
        case mail(AssistantUpdate)
        /// An agent's reply email in the thread of an owner's send that was not ingested as a post (older or plain-text reply).
        case reply(AgentThreadReply)
    }

    public var id: String
    public var kind: Kind
    public var ts: Date
    /// Held by noise cancellation, or a correction: shown smaller and dimmer.
    public var quiet = false
    /// It says an earlier update was not real (AgentMailCorrection); folded into that update when it names one.
    public var correction = false
    /// Cleared from the page (shown only with Show cleared, greyed).
    public var cleared = false
    /// It answers the line above it (a reply in the thread of that message, or the owner's message about that update).
    public var reply = false
    /// The id of the line it answers.
    public var parent: String?
    /// Corrections folded into this update.
    public var corrections: [AgentConversationEntry] = []
    /// A thread's first line: the day separator goes above it when the day changes.
    public var root = true
    /// For the owner's message: an answer bubble from the agent is visible right below it, so the redundant
    /// "<Agent> answered" receipt line is omitted.
    public var hasVisibleAnswer = false

    public var isMine: Bool {
        switch kind {
        case .mine, .request: true
        case .mail(let u): u.outbound
        case .post, .status, .reply, .answer: false
        }
    }

    /// Extracts readable text if raw update JSON ever appears in a stored body or preview; never renders raw JSON.
    public static func cleanText(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        if let ev = AgentMailTransport.unsignedEvent(in: trimmed) {
            return ev.readableText
        }
        return trimmed
    }

    /// Parses a thread reply email into a clean title and body (JSON update, quoted/HTML JSON, or plain text; never raw JSON).
    public static func parseReply(_ r: AgentThreadReply) -> (title: String, text: String?) {
        let own = AgentMailBody.own(r.text)
        let ev = AgentMailBody.unsignedEvent(own: own, full: r.text) ?? AgentMailBody.plainEvent(from: own)
        let subject = AgentMailTransport.cleanSubject(r.subject)
        let title = ev?.title ?? (subject.isEmpty ? "Reply" : subject)
        let body = ev?.readableText.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = (body?.isEmpty == false && body != title) ? body : nil
        return (title, text)
    }

    /// Its title (the agent's own, or the first line of the owner's message).
    public var title: String {
        switch kind {
        case .mine(let s): return s.body ?? s.title
        case .request(let ex): return ex.prompt
        case .answer(let ex):
            if ex.state == .finished { return "\(ex.agentName) finished without a written answer." }
            if let line = ex.line, !line.isEmpty { return line }
            return ex.replyFirstLine ?? ex.title
        case .post(let p): return AgentMailTransport.cleanSubject(p.post?.title ?? "")
        case .status(let s): return AgentMailTransport.cleanSubject(s.line)
        case .mail(let u): return AgentMailTransport.cleanSubject(u.item.subject)
        case .reply(let r): return Self.parseReply(r).title
        }
    }

    /// Its words below the title, if any.
    public var text: String? {
        switch kind {
        case .mine, .request: return nil
        case .answer(let ex):
            guard ex.state != .finished, let raw = ex.reply?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
            return raw == title ? nil : raw
        case .post(let p):
            return p.post?.body.flatMap {
                let c = Self.cleanText($0)
                return c.isEmpty ? nil : c
            }
        case .status(let s):
            let words = s.requests.first?.questions.first?.text ?? s.question
            guard let words else { return nil }
            let c = Self.cleanText(words)
            return c.isEmpty || c == title ? nil : c
        case .mail(let u):
            let c = Self.cleanText(u.previewLine)
            return c.isEmpty || c == title ? nil : c
        case .reply(let r):
            return Self.parseReply(r).text
        }
    }

    /// What can be cleared individually: agent updates/questions/answers/replies, failed sends, and non-waiting Runs API requests.
    public var clearable: Bool {
        switch kind {
        case .post, .status, .reply, .mail: true
        case .mine(let s): s.state == .failed
        case .request(let ex), .answer(let ex): ex.state != .waiting
        }
    }

    /// What can be cleared by bulk tidy-up: anything not currently in flight.
    public var isBulkClearable: Bool {
        switch kind {
        case .request(let ex), .answer(let ex): ex.state != .waiting
        case .mine(let s): s.state != .waiting && s.state != .sending
        case .post, .status, .reply, .mail: true
        }
    }

    /// Effective timestamp for tidy-up cutoffs: a Runs API exchange uses its latest time (`answered ?? asked`) so a pair
    /// spanning midnight is never split.
    public var tidyDate: Date {
        switch kind {
        case .request(let ex), .answer(let ex): ex.ts
        default: ts
        }
    }
}

/// Counts for the conversation's tidy-up menu, computed in one pass.
public struct AgentTidyCounts: Sendable, Equatable {
    public var olderThanToday: Int = 0
    public var olderThan7Days: Int = 0
    public var all: Int = 0
    public var cleared: Int = 0
}

/// The page's conversation: its lines in order, and how many are cleared.
public struct AgentConversation: Sendable, Hashable {
    /// In reading order (oldest first); cleared lines only when shown.
    public var entries: [AgentConversationEntry]
    public var clearedCount: Int
    public var showsCleared: Bool
    public init(entries: [AgentConversationEntry] = [], clearedCount: Int = 0, showsCleared: Bool = false) {
        self.entries = entries; self.clearedCount = clearedCount; self.showsCleared = showsCleared
    }

    /// Counts of non-cleared entries eligible for each tidy-up option, in one pass.
    public func tidyCounts(now: Date, calendar: Calendar) -> AgentTidyCounts {
        let startOfToday = calendar.startOfDay(for: now)
        let sevenDaysAgo = calendar.date(byAdding: .day, value: -7, to: now) ?? now.addingTimeInterval(-7 * 86_400)
        var counts = AgentTidyCounts(cleared: clearedCount)
        for e in entries where !e.cleared && e.isBulkClearable {
            counts.all += 1
            if e.tidyDate < startOfToday { counts.olderThanToday += 1 }
            if e.tidyDate < sevenDaysAgo { counts.olderThan7Days += 1 }
        }
        return counts
    }

    /// Orders lines as a messages app does: threads by their first line's time, and each answer right after the line it
    /// answers (its own answers after it). Pure.
    public static func order(_ all: [AgentConversationEntry]) -> [AgentConversationEntry] {
        let ids = Set(all.map(\.id))
        var children: [String: [AgentConversationEntry]] = [:]
        var roots: [AgentConversationEntry] = []
        for e in all {
            if let p = e.parent, p != e.id, ids.contains(p) { children[p, default: []].append(e) } else { roots.append(e) }
        }
        let byTime: (AgentConversationEntry, AgentConversationEntry) -> Bool = { ($0.ts, $0.id) < ($1.ts, $1.id) }
        var out: [AgentConversationEntry] = []
        var seen: Set<String> = []
        func walk(_ e: AgentConversationEntry, depth: Int) {
            guard seen.insert(e.id).inserted else { return }
            var e = e
            e.root = depth == 0
            e.reply = depth > 0
            if depth == 0 { e.parent = nil }
            out.append(e)
            for c in (children[e.id] ?? []).sorted(by: byTime) { walk(c, depth: depth + 1) }
        }
        for r in roots.sorted(by: byTime) { walk(r, depth: 0) }
        // A loop (two lines naming each other) never loses a line.
        for e in all.sorted(by: byTime) where !seen.contains(e.id) { walk(e, depth: 0) }
        return out
    }

    /// Folds each correction into the earlier update it names (its event id, or most of its words). Corrections that
    /// name none stay as quiet lines. Pure.
    public static func foldCorrections(_ all: [AgentConversationEntry], eventID: (AgentConversationEntry) -> String?) -> [AgentConversationEntry] {
        var list = all.sorted { ($0.ts, $0.id) < ($1.ts, $1.id) }
        var i = 0
        while i < list.count {
            let e = list[i]
            guard !e.isMine, e.clearable, AgentMailCorrection.isCorrection(title: e.title, summary: e.text ?? "") else { i += 1; continue }
            list[i].correction = true
            list[i].quiet = true
            let words = e.title + " " + (e.text ?? "")
            let target = list[..<i].lastIndex { t in
                !t.isMine && t.clearable && !t.correction
                    && AgentMailCorrection.names(words, request: eventID(t), words: t.title + " " + (t.text ?? ""))
            }
            if let t = target {
                list[t].corrections.append(list[i])
                list.remove(at: i)
            } else {
                i += 1
            }
        }
        return list
    }
}

/// The receipt on one of the owner's messages (7 December 2026): each step with its time when known.
public struct AgentSendReceipt: Sendable, Hashable {
    public enum Step: Int, Sendable, Hashable, Comparable {
        case sent, delivered, read, pickedUp, answered
        public static func < (a: Step, b: Step) -> Bool { a.rawValue < b.rawValue }
    }
    public var name: String
    public var send: AgentEmailSend
    public var delivered: Date?
    public var read: Date?
    public var pickedUp: Date?
    public var answered: Date?
    /// The agent's mailbox is one of the owner's accounts: Delivered and Read can be known.
    public var mailboxConnected: Bool

    /// The furthest step reached (only once it went).
    public var step: Step? {
        guard send.state == .sent || send.state == .uncertain else { return nil }
        if answered != nil { return .answered }
        if pickedUp != nil { return .pickedUp }
        if read != nil { return .read }
        if delivered != nil { return .delivered }
        return .sent
    }

    /// The one line under the bubble: the furthest step reached, or the send's own state.
    @MainActor public func line(now: Date, calendar: Calendar = .current) -> String {
        func at(_ d: Date?) -> String { d.map { " · " + AgentsModel.clock($0, now: now, calendar: calendar) } ?? "" }
        switch send.state {
        case .waiting: return "Sending in a moment"
        case .sending: return "Sending…"
        case .failed: return AgentEmailSend.plainProblem(send.problem).map { "Not sent: " + $0 } ?? "Not sent"
        case .uncertain: return "May have gone: check your Sent folder"
        case .sent: break
        }
        switch step {
        case .answered?: return "\(name) answered" + at(answered)
        case .pickedUp?: return "\(name) picked it up" + at(pickedUp)
        case .read?: return "Read by \(name)" + at(read)
        case .delivered?: return "Delivered" + at(delivered)
        case .sent?, nil: return "Sent" + at(send.at)
        }
    }

    /// The receipt line shown under the owner's bubble: omitted once the agent's answer bubble is visible right below it.
    @MainActor public func visibleLine(now: Date, calendar: Calendar = .current, answerShown: Bool) -> String? {
        if answerShown, send.state == .sent, step == .answered { return nil }
        return line(now: now, calendar: calendar)
    }

    /// The whole trail, on hover: what is known, and what cannot be.
    @MainActor public func trail(now: Date, calendar: Calendar = .current) -> String {
        func at(_ d: Date) -> String { AgentsModel.clock(d, now: now, calendar: calendar) }
        guard send.state == .sent || send.state == .uncertain else {
            return "To \(send.to) from your \(send.account) account. Nothing has reached \(name) yet."
        }
        var lines = ["Sent \(at(send.at)) to \(send.to), from your \(send.account) account."]
        if mailboxConnected {
            lines.append(delivered.map { "Delivered to \(name)'s mailbox \(at($0))." } ?? "Not in \(name)'s mailbox yet.")
            lines.append(read.map { "Read by \(name) \(at($0)) (seen at Counterphase's next check)." } ?? "Not opened by \(name) yet.")
        } else {
            lines.append("Delivery and reading can't be seen: \(name)'s mailbox isn't one of your accounts.")
        }
        lines.append(pickedUp.map { "\(name) said it picked it up \(at($0))." } ?? "\(name) hasn't said it picked it up.")
        lines.append(answered.map { "\(name) answered \(at($0)); the answer is right below." }
                     ?? "\(name) answers when it checks its mail; when is up to \(name), not Counterphase.")
        return lines.joined(separator: "\n")
    }
}

struct AgentConversationReceipts {
    var answered: [String: Date]
    var pickups: [String: Date]
    var options: [ReplyFromOption]

    func receipt(_ send: AgentEmailSend) -> AgentSendReceipt {
        let mid = send.mid.lowercased()
        return AgentSendReceipt(name: send.name, send: send, delivered: send.delivered, read: send.read,
                                pickedUp: pickups[mid], answered: answered[mid],
                                mailboxConnected: AgentEmailOutbox.mailboxConnected(send, options: options))
    }
}

extension AgentsModel {
    /// Whether this agent row is a Runs API / HTTP personal agent (like Hermes).
    func isRunsAgent(_ key: String) -> Bool {
        if page.connections.contains(where: { $0.key == key && !$0.dispatch.isEmpty }) { return true }
        if dispatch?.connections.contains(where: { rowKey(dispatch: $0.id) == key }) == true { return true }
        return exchangeIndex.byRow[key] != nil
    }

    /// Whether an agent's page is a single-column chat conversation: email agents (Muse) and Runs API personal agents (Hermes).
    /// Session agents (Claude Code, Codex, T3 Code) stay on their own session page.
    public func isConversation(_ key: String) -> Bool { emailTarget(key) != nil || isRunsAgent(key) }

    /// The personal agents behind a row (their posts are the agent's updates).
    func conversationAgents(_ key: String) -> Set<String> {
        var ids = Set((personal?.snapshot.agents ?? []).filter { AgentConnections.key($0.name) == key }.map(\.id))
        if let id = emailTarget(key), !id.hasPrefix(AgentEmailRecipient.assistantPrefix) { ids.insert(id) }
        return ids
    }

    /// The questions pinned under Needs you on this page: not repeated in the conversation.
    func pinnedIDs(_ key: String) -> Set<String> {
        let t = now()
        var ids = Set(visible.filter { belongs($0, to: key) && AgentTier.of($0, now: t) == .needsYou }.map(\.id))
        for (s, _) in postedQuestions(of: key) { ids.insert(s.thread) }
        return ids
    }

    /// A personal agent's conversation (email or Runs API), as its page shows it. Built once per change and kept per
    /// agent, so switching back to an agent, R, ⋯ and the keys read it instead of building it again.
    public func conversation(of key: String) -> AgentConversation {
        _ = derivedRevision
        return derived.conversation(key).get(now: now()) { buildConversation(of: key) }
    }

    private func buildConversation(of key: String) -> AgentConversation {
        let target = emailTarget(key)
        let runs = isRunsAgent(key)
        guard target != nil || runs else { return AgentConversation() }
        let agents = conversationAgents(key)
        let pinned = pinnedIDs(key)
        let book = push?.email
        var all: [AgentConversationEntry] = []

        // The owner's email messages.
        let sends = target.flatMap { email?.sends(of: $0) } ?? []
        for s in sends {
            let id = "send:" + s.id
            var e = AgentConversationEntry(id: id, kind: .mine(s), ts: s.at)
            e.cleared = page.archived[AgentArchive.key(entry: id)] != nil
            all.append(e)
        }
        // Runs API exchanges (e.g. Hermes): each request is a right-side bubble; its answer sits directly underneath.
        if runs {
            for ex in exchanges(of: key) {
                let cleared = ex.state != .waiting && isArchived(ex)
                let askID = "ask:\(ex.id)"
                var req = AgentConversationEntry(id: askID, kind: .request(ex), ts: ex.asked)
                req.cleared = cleared
                all.append(req)
                if ex.hasAnswer || ex.state == .finished {
                    var ans = AgentConversationEntry(id: "answer:\(ex.id)", kind: .answer(ex), ts: ex.ts)
                    ans.parent = askID
                    ans.cleared = cleared
                    all.append(ans)
                }
            }
        }
        // The agent's updates (posts).
        let quiet = Set(agents.flatMap { personal?.quiet(of: $0) ?? [] }.map { $0.agent + ":" + $0.postID })
        let posts = (personal?.snapshot.posts ?? []).filter { agents.contains($0.agent) && $0.post != nil && $0.status == .accepted }
        var threadOf: [String: AgentEmailThread] = [:]
        for p in posts where !pinned.contains(p.agent + ":" + p.postID) {
            let id = "post:" + p.agent + ":" + p.postID
            var e = AgentConversationEntry(id: id, kind: .post(p), ts: p.ts)
            e.quiet = quiet.contains(p.agent + ":" + p.postID)
            e.cleared = p.dismissed
            if let t = book?.threads?[p.agent + ":" + p.postID] { threadOf[id] = t }
            all.append(e)
        }
        // Its questions and results as rows, once they left Needs you.
        let rows = allItems.map(effective).map(decorate).filter { s in
            s.parentID == nil && s.source == .drop && belongs(s, to: key) && [.needsYou, .done, .replied].contains(s.state)
                && !pinned.contains(s.id)
        }
        for s in rows {
            let id = "status:" + s.id
            var e = AgentConversationEntry(id: id, kind: .status(s), ts: s.ts)
            // Dismissed (here, on the Brief) or cleared: off the page. A question answered from here stays, with the answer.
            let answered = sends.contains { $0.about == s.dismissKey } || page.quickReplied[s.dismissKey] != nil
            let dismissedNow = dismissed[s.dismissKey].map { s.ts.timeIntervalSince1970 <= $0 } ?? false
            e.cleared = isArchived(s) || (dismissedNow && !answered)
            if let target, let t = emailThread(s, agent: target) { threadOf[id] = t }
            all.append(e)
        }
        // A mail assistant's emails.
        if let target, target.hasPrefix(AgentEmailRecipient.assistantPrefix), let assistants = personal?.assistants,
           let a = assistants.assistants.first(where: { AgentEmailRecipient.assistantPrefix + $0.id == target }) {
            let sentMids = Set(sends.map { $0.mid.lowercased() })
            for u in assistants.history(of: a) where !u.asks {
                if u.outbound, let mid = NewMessageRequest.cleanID(u.item.mid), sentMids.contains(mid) { continue }
                let id = "mail:\(u.id)"
                var e = AgentConversationEntry(id: id, kind: .mail(u), ts: u.date)
                e.cleared = page.archived[AgentArchive.key(entry: id)] != nil
                all.append(e)
            }
        }

        // Threading: an update in the thread of the owner's message goes under it; the owner's message about an update
        // (from its card, or in its thread) goes under that update.
        var sendByMid: [String: String] = [:]
        for s in sends { sendByMid[s.mid.lowercased()] = "send:" + s.id }
        let replyParentByMid = target == nil ? [:] : (email?.replyParentByMid ?? [:])
        var replyParentByPostID: [String: String] = [:]
        if target != nil {
            for r in email?.replyMessages ?? [] where !r.mid.isEmpty {
                replyParentByPostID[AgentMailNotice.messageID(raw: r.mid)] = r.answers.lowercased()
                replyParentByPostID[AgentMailNotice.messageID(raw: "<\(r.mid)>")] = r.answers.lowercased()
            }
        }
        var byMessageID: [String: String] = [:]
        var byStatusKey: [String: String] = [:]
        for e in all {
            if let t = threadOf[e.id] { byMessageID[t.messageID.lowercased()] = e.id }
            if case .status(let s) = e.kind { byStatusKey[s.dismissKey] = e.id }
        }
        var matchedReplyMids: Set<String> = []
        var matchedReplyPostIDs: Set<String> = []
        for i in all.indices {
            switch all[i].kind {
            case .mine(let s):
                all[i].parent = s.about.flatMap { byStatusKey[$0] } ?? s.thread.flatMap { byMessageID[$0.messageID.lowercased()] }
            case .post(let p):
                let t = threadOf[all[i].id]
                let answerMid = t?.answers?.lowercased()
                    ?? t.flatMap { replyParentByMid[$0.messageID.lowercased()] }
                    ?? replyParentByPostID[p.postID]
                all[i].parent = answerMid.flatMap { sendByMid[$0] }
                if let mid = t?.messageID.lowercased() { matchedReplyMids.insert(mid) }
                matchedReplyPostIDs.insert(p.postID)
            case .status:
                let t = threadOf[all[i].id]
                let answerMid = t?.answers?.lowercased()
                    ?? t.flatMap { replyParentByMid[$0.messageID.lowercased()] }
                all[i].parent = answerMid.flatMap { sendByMid[$0] }
                if let mid = t?.messageID.lowercased() { matchedReplyMids.insert(mid) }
            case .mail, .reply, .request, .answer: break
            }
            // An answer to the owner's own message is never a quiet note.
            if all[i].parent != nil, !all[i].isMine { all[i].quiet = false }
        }
        // Fold in any thread reply email from the agent that was not already represented by a post or status
        // (e.g. an older plain-text or HTML reply synced before the parser update).
        if target != nil {
            for r in email?.replyMessages ?? [] {
                guard let sendID = sendByMid[r.answers.lowercased()] else { continue }
                let cleanMid = r.mid.lowercased()
                if !cleanMid.isEmpty, matchedReplyMids.contains(cleanMid) { continue }
                if !cleanMid.isEmpty,
                   matchedReplyPostIDs.contains(AgentMailNotice.messageID(raw: cleanMid))
                    || matchedReplyPostIDs.contains(AgentMailNotice.messageID(raw: "<\(cleanMid)>")) { continue }
                let ts = Date(timeIntervalSince1970: TimeInterval(r.ts))
                if all.contains(where: { !$0.isMine && $0.parent == sendID && abs($0.ts.timeIntervalSince(ts)) < 120 }) { continue }
                let id = "reply:\(r.msgID)"
                var e = AgentConversationEntry(id: id, kind: .reply(r), ts: ts)
                e.parent = sendID
                e.quiet = false
                e.cleared = page.archived[AgentArchive.key(entry: id)] != nil
                all.append(e)
            }
        }

        let folded = AgentConversation.foldCorrections(all) { e in
            switch e.kind {
            case .post(let p): p.postID
            case .status(let s): s.request
            default: nil
            }
        }
        let ordered = AgentConversation.order(folded)
        let shows = page.showCleared.contains(key)
        let cleared = ordered.filter(\.cleared).count
        var visibleEntries = shows ? ordered : ordered.filter { !$0.cleared }
        let answeredParents = Set(visibleEntries.filter { !$0.isMine && !$0.cleared }.compactMap(\.parent))
        for i in visibleEntries.indices where visibleEntries[i].isMine {
            visibleEntries[i].hasVisibleAnswer = answeredParents.contains(visibleEntries[i].id)
        }
        return AgentConversation(entries: visibleEntries, clearedCount: cleared, showsCleared: shows)
    }

    /// Snapshot the evidence once per conversation render. From options are the outbox's loaded list: no store read here.
    func conversationReceipts() -> AgentConversationReceipts {
        var answered = email?.answers ?? [:]
        if let threads = push?.email.threads {
            for post in personal?.snapshot.posts ?? [] {
                guard let mid = threads[post.agent + ":" + post.postID]?.answers?.lowercased() else { continue }
                answered[mid] = min(answered[mid] ?? post.ts, post.ts)
            }
        }
        return AgentConversationReceipts(answered: answered, pickups: push?.email.pickups ?? [:], options: email?.accountOptions ?? [])
    }

    public func receipt(_ s: AgentEmailSend) -> AgentSendReceipt { conversationReceipts().receipt(s) }

    // MARK: Actions

    /// Clear (E) on a line: off the page at once, with Undo (the bar and Z). Only on this Mac; the agent isn't told.
    public func clear(_ e: AgentConversationEntry) {
        let next = page.cursor == e.id ? neighbour(of: e.id) : page.cursor
        switch e.kind {
        case .post(let p):
            guard !p.dismissed, let personal else { return }
            personal.clear(post: p)
            showUndo(AgentsUndo(kind: .post, text: "Cleared from \(agentLabel(e)).", key: p.agent + ":" + p.postID, requestID: nil,
                                wasUnviewed: false, opened: page.opened, serial: 0))
        case .status(let s):
            clearEarlier(s)
        case .mine(let s):
            guard s.state == .failed, let removed = email?.remove(s.id) else { return }
            showUndo(AgentsUndo(kind: .failedSend, text: "Cleared unsent message.", key: s.id, requestID: nil,
                                wasUnviewed: false, opened: page.opened, serial: 0, failedSend: removed))
        case .request(let ex), .answer(let ex):
            guard ex.state != .waiting, !isArchived(ex) else { return }
            if canArchive(ex) {
                archive(requestID: ex.id)
            } else {
                let archiveKey = AgentArchive.key(request: ex.id)
                let wasUnviewed = isUnviewed(ex)
                guard setMark(archiveKey, on: true) else { page.notice = "Couldn't clear it. Try again."; return }
                markSeen(requestID: ex.id)
                showUndo(AgentsUndo(kind: .archive, text: "Cleared from \(ex.agentName)'s page.", key: archiveKey, requestID: ex.id,
                                    wasUnviewed: wasUnviewed, opened: page.opened, serial: 0))
            }
        case .mail, .reply:
            let archiveKey = AgentArchive.key(entry: e.id)
            guard page.archived[archiveKey] == nil else { return }
            guard setMark(archiveKey, on: true) else { page.notice = "Couldn't clear it. Try again."; return }
            showUndo(AgentsUndo(kind: .archive, text: "Cleared from \(agentLabel(e)).", key: archiveKey, requestID: nil,
                                wasUnviewed: false, opened: page.opened, serial: 0))
        }
        page.cursor = next
        if let key = selectedRow?.key, page.replyingTo[key] == e.id { page.replyingTo[key] = nil }
    }

    /// Copy an entry's text to the pasteboard.
    public func copyEntry(_ e: AgentConversationEntry) {
        switch e.kind {
        case .answer(let ex):
            if ex.reply != nil { copy(ex); return }
            copyText(ex.prompt)
            page.notice = "Copied"
        case .request(let ex):
            copyText(ex.prompt)
            page.notice = "Copied"
        default:
            let body = [e.title, e.text].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
            guard !body.isEmpty else { return }
            copyText(body)
            page.notice = "Copied"
        }
    }

    // MARK: Bulk tidy-up

    /// Counts of clearable entries for the agent's tidy-up menu.
    public func tidyCounts(of key: String) -> AgentTidyCounts {
        conversation(of: key).tidyCounts(now: now(), calendar: calendar)
    }

    /// Clears all non-cleared entries dated before the start of today (local-only, with Undo).
    public func clearOlderThanToday(of key: String) {
        let cutoff = calendar.startOfDay(for: now())
        bulkClear(of: key, before: cutoff, label: "Cleared messages older than today.")
    }

    /// Clears all non-cleared entries older than 7 days (local-only, with Undo).
    public func clearOlderThan7Days(of key: String) {
        let cutoff = calendar.date(byAdding: .day, value: -7, to: now()) ?? now().addingTimeInterval(-7 * 86_400)
        bulkClear(of: key, before: cutoff, label: "Cleared messages older than 7 days.")
    }

    /// Clears all non-cleared entries on this agent's page (local-only, with Undo).
    public func clearAll(of key: String) {
        bulkClear(of: key, before: nil, label: "Cleared conversation.")
    }

    private func bulkClear(of key: String, before cutoff: Date?, label: String) {
        let convo = conversation(of: key)
        let targets = convo.entries.filter { e in
            guard !e.cleared && e.isBulkClearable else { return false }
            if let cutoff { return e.tidyDate < cutoff }
            return true
        }
        guard !targets.isEmpty else { return }

        var archiveKeySet: Set<String> = []
        var archiveKeys: [String] = []
        var postSet: Set<AgentsBulkClear.PostKey> = []
        var posts: [AgentsBulkClear.PostKey] = []
        var unviewedSet: Set<String> = []
        var unviewedRequestIDs: [String] = []
        var clearedEntryIDs: Set<String> = []
        var clearedRequestIDs: Set<String> = []

        func addArchiveKey(_ k: String) {
            guard page.archived[k] == nil, archiveKeySet.insert(k).inserted else { return }
            archiveKeys.append(k)
        }

        for e in targets {
            clearedEntryIDs.insert(e.id)
            switch e.kind {
            case .request(let ex), .answer(let ex):
                addArchiveKey(AgentArchive.key(request: ex.id))
                clearedRequestIDs.insert(ex.id)
                if isUnviewed(ex), unviewedSet.insert(ex.id).inserted {
                    unviewedRequestIDs.append(ex.id)
                }
            case .post(let p):
                let pk = AgentsBulkClear.PostKey(agent: p.agent, postID: p.postID)
                if !p.dismissed, postSet.insert(pk).inserted { posts.append(pk) }
            case .status(let s):
                addArchiveKey(AgentArchive.key(turn: s))
            case .mine, .reply, .mail:
                addArchiveKey(AgentArchive.key(entry: e.id))
            }
        }
        guard !archiveKeys.isEmpty || !posts.isEmpty else { return }

        let opened = page.opened
        if !archiveKeys.isEmpty {
            guard setMarks(archiveKeys, on: true) else {
                page.notice = "Couldn't clear it. Try again."
                return
            }
        }
        for id in unviewedRequestIDs { markSeen(requestID: id) }
        if !posts.isEmpty {
            personal?.setPostsDismissed(posts.map { ($0.agent, $0.postID) }, dismissed: true)
        }
        if let opened, clearedRequestIDs.contains(opened) { page.opened = nil }
        if let cursor = page.cursor, clearedEntryIDs.contains(cursor) { page.cursor = nil }
        if let replyID = page.replyingTo[key], clearedEntryIDs.contains(replyID) { page.replyingTo[key] = nil }

        let bulk = AgentsBulkClear(archiveKeys: archiveKeys, posts: posts, unviewedRequestIDs: unviewedRequestIDs)
        showUndo(AgentsUndo(kind: .bulkClear, text: label, key: key, requestID: nil,
                            wasUnviewed: false, opened: opened, serial: 0, bulkClear: bulk))
    }

    private func agentLabel(_ e: AgentConversationEntry) -> String {
        if case .status(let s) = e.kind { return "\(s.agent)'s page" }
        return (selectedRow.map { "\($0.name)'s page" }) ?? "the page"
    }

    /// Show cleared (N) / Hide cleared.
    public func toggleCleared(_ key: String) {
        if page.showCleared.contains(key) { page.showCleared.remove(key) } else { page.showCleared.insert(key) }
    }

    /// R (or Reply on a line): the composer answers that line, in its thread; the keyboard goes to the composer.
    public func replyTo(_ e: AgentConversationEntry, of key: String) {
        switch e.kind {
        case .answer(let ex), .request(let ex):
            followUp(ex)
        default:
            if emailTarget(key) != nil {
                if !e.isMine { page.replyingTo[key] = e.id } else { page.replyingTo[key] = nil }
                page.barFocus += 1
            } else {
                page.barFollowUp = AgentBarFollowUp(agent: key, placeholder: "Reply to \u{201C}\(String(e.title.prefix(40)))\u{201D}…", item: nil)
                page.barFocus += 1
            }
        }
    }

    /// What the composer answers now, if anything still shown.
    public func replyTarget(of key: String) -> AgentConversationEntry? {
        guard let id = page.replyingTo[key] else { return nil }
        return conversation(of: key).entries.first { $0.id == id }
    }

    /// Sends the composer's words, in the thread of the line it answers when there is one.
    @discardableResult
    public func sendInConversation(_ text: String, to id: String, key: String, from: ReplyFromOption? = nil,
                                   attachments: [AgentAttachment] = []) -> SendOutcome {
        let target = replyTarget(of: key)
        defer { if target != nil { page.replyingTo[key] = nil } }
        switch target?.kind {
        case .status(let s)?:
            return sendEmail(text, to: id, about: s, from: from, attachments: attachments)
        case .post(let p)?:
            guard let email else { return SendOutcome(kind: .failed, message: "Mail isn't ready yet. Try again in a moment.") }
            guard let r = emailRecipient(id) else { return SendOutcome(kind: .failed, message: "This agent has no address to write to.") }
            let thread = push?.email.threads?[p.agent + ":" + p.postID]
            switch email.send(text, to: r, from: from, thread: thread, about: nil, attachments: attachments) {
            case .success(let row):
                let wait = row.until.map { max(1, Int($0.timeIntervalSince(row.at).rounded())) }
                return SendOutcome(kind: .sent, message: wait.map { "Emailing \(r.name) in \($0) s · Undo" } ?? "Emailing \(r.name)…")
            case .failure(let problem):
                return SendOutcome(kind: .failed, message: problem.message)
            }
        case .reply(let r)?:
            guard let email else { return SendOutcome(kind: .failed, message: "Mail isn't ready yet. Try again in a moment.") }
            guard let rcp = emailRecipient(id) else { return SendOutcome(kind: .failed, message: "This agent has no address to write to.") }
            let thread = r.mid.isEmpty ? nil : AgentEmailThread(messageID: r.mid, subject: r.subject)
            switch email.send(text, to: rcp, from: from, thread: thread, about: nil, attachments: attachments) {
            case .success(let row):
                let wait = row.until.map { max(1, Int($0.timeIntervalSince(row.at).rounded())) }
                return SendOutcome(kind: .sent, message: wait.map { "Emailing \(rcp.name) in \($0) s · Undo" } ?? "Emailing \(rcp.name)…")
            case .failure(let problem):
                return SendOutcome(kind: .failed, message: problem.message)
            }
        default:
            return sendEmail(text, to: id, from: from, attachments: attachments)
        }
    }

    // MARK: Keys

    /// The conversation's keys while the keyboard is on one of its lines: ↑/↓ move, E clears, R replies, Esc and ←
    /// leave it. False: not on a conversation line (the page's own keys apply).
    func handleConversation(_ key: ShellKey, row: AgentListRow) -> Bool {
        guard isConversation(row.key) else { return false }
        let entries = conversation(of: row.key).entries
        guard let cursor = page.cursor, let i = entries.firstIndex(where: { $0.id == cursor }) else {
            // → or Return on a conversation agent puts the keyboard on its newest line.
            if key == .right || key == .enter, page.showingDetail || !page.single, let last = entries.last {
                page.showingDetail = true
                page.cursor = last.id
                return true
            }
            // R: write to the agent (or follow up on the latest answer for a Runs API agent).
            if key == .char("r") || key == .char("R") {
                if emailTarget(row.key) == nil, let entry = latest(of: row.key), entry.hasAnswer {
                    followUp(entry)
                } else {
                    page.replyingTo[row.key] = nil
                    page.barFocus += 1
                }
                return true
            }
            return false
        }
        switch key {
        case .up, .char("k"): page.cursor = entries[max(0, i - 1)].id
        case .down, .char("j"): page.cursor = entries[min(entries.count - 1, i + 1)].id
        case .char("c"), .char("C"): copyEntry(entries[i])
        case .char("e"), .char("E"):
            guard entries[i].clearable, !entries[i].cleared else { return true }
            clear(entries[i])
        case .char("r"), .char("R"): replyTo(entries[i], of: row.key)
        case .escape, .left: page.cursor = nil
        default: return false
        }
        return true
    }

    /// The line that takes this one's place once it is cleared: the next, else the one before.
    func neighbour(of id: String) -> String? {
        guard let key = selectedRow?.key else { return nil }
        let entries = conversation(of: key).entries.filter { !$0.cleared || $0.id == id }
        guard let i = entries.firstIndex(where: { $0.id == id }) else { return nil }
        return entries.indices.contains(i + 1) ? entries[i + 1].id : (i > 0 ? entries[i - 1].id : nil)
    }
}
