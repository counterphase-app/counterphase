// "Forward this to Sam" in Ask (8 December 2026): the Brief's and Mail's Ask, and Ask about this mail in the reader.
// `AskForward.intent` reads the request on this Mac; this file finds the email and the person with what Ask already
// uses, then opens New message with the forward filled in (`MailViewModel.startForward`). Review first: nothing is
// sent from Ask, only the reader's own Send sends.
//   - the email: the one open in the reader or the previous answer's for "this"; else "Sam's email" / "the invoice
//     email" finds matches, Matters now first and archived mail last, and several ask "Which email…? 1. … · 2. …";
//   - the person: a remembered alias or preferred address first, then Contacts and mail history; several ask "Which
//     recipient did you mean…?" and the pick is learnt, as "write an email to…" does.

import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore

/// A forward Ask is putting together over a few turns.
public struct AskForwardPending: Equatable, Sendable {
    public var request: AskForward.Request
    /// The email to forward, once known.
    public var mailID: Int64?
    /// Its subject, for the questions.
    public var subject: String = ""
    /// Emails listed in "Which email do you want to forward…?", waiting for a pick. Empty with no `mailID`: Ask asked
    /// which email, and the next words describe it.
    public var mailCandidates: [AskReplyPicker.Candidate] = []
    public var recipientName: String?
    public var recipientAddress: String?
    /// Addresses listed in "Which recipient did you mean…?".
    public var recipientCandidates: [AskContact] = []
    /// A feed or Reading list item to send instead of a mail ("email this to Sam" in Ask about this item).
    public var share: AskShareItem?

    public init(request: AskForward.Request) { self.request = request }
}

/// What one turn of a forward did.
public enum AskForwardStep: Equatable, Sendable {
    /// Ask needs one more answer: show the question and wait.
    case question(String, AskForwardPending)
    /// Finished: New message is open (nil), or a last line to show ("I couldn't find…").
    case done(String?)
    /// Not a forward after all (a new question typed instead of an answer): Ask answers as usual.
    case notHandled
}

/// Where Ask is when the request comes: the email open in the reader and the previous answer's emails.
public struct AskForwardContext: Equatable, Sendable {
    public var openMailID: Int64?
    public var priorMailIDs: [Int64]
    /// The article, post or saved item open in the reader, when "this" is not a mail.
    public var share: AskShareItem?
    public init(openMailID: Int64? = nil, priorMailIDs: [Int64] = [], share: AskShareItem? = nil) {
        self.openMailID = openMailID; self.priorMailIDs = priorMailIDs; self.share = share
    }
}

extension AskModel {
    /// Applies a forward step: true when Ask handled the words (question shown, or New message opened).
    func applyForward(_ step: AskForwardStep) -> Bool {
        switch step {
        case .question(let text, let pending):
            pendingForward = pending
            showComposeQuestion(text)
            return true
        case .done(let line):
            pendingForward = nil
            if let line { showComposeQuestion(line) } else { state = .idle; items = [] }
            return true
        case .notHandled:
            pendingForward = nil
            return false
        }
    }

    /// The email open in the reader and the previous answer's emails (cited first).
    func forwardContext(readerItem: AskItem?, prior: AskPreviousTurn?) -> AskForwardContext {
        let open = readerItem.flatMap { $0.area == .mail ? MailAsk.mailID(from: $0.id) : nil }
        var ids: [Int64] = []
        if let prior {
            let mailItems = Set(prior.items.filter { $0.area == .mail }.map(\.id))
            for id in prior.citedIDs + prior.items.map(\.id) where mailItems.contains(id) {
                if let m = MailAsk.mailID(from: id), !ids.contains(m) { ids.append(m) }
            }
        }
        return AskForwardContext(openMailID: open, priorMailIDs: ids)
    }
}

extension ShellModel {
    func wireAskForward() {
        for ask in actionAsks {
            ask.services.forward = { [weak self] text, request, pending, context in
                guard let self else { return .notHandled }
                return await self.forwardStep(text: text, request: request, pending: pending, context: context)
            }
        }
        itemAsk.forward = { [weak self] subject, text, request, pending in
            guard let self else { return .notHandled }
            switch subject.kind {
            case .mail:
                let id = self.forwardMailID(for: subject)
                return await self.forwardStep(text: text, request: request, pending: pending,
                                              context: AskForwardContext(openMailID: id))
            case .feed, .agent:
                // "email this to Sam": the item's title, short gist and link in New message.
                return await self.forwardStep(text: text, request: request, pending: pending,
                                              context: AskForwardContext(share: self.shareItem(subject)))
            case .event, .reminder:
                return .notHandled
            }
        }
    }

    /// A feed or Reading list item as an email to someone: its title, the short gist the reader already shows and its
    /// link. Nothing of it goes to a model for this.
    func shareItem(_ subject: KnowledgeSubject) -> AskShareItem {
        let saved = readingList.items.first { $0.ref == subject.key }
        let gist = subject.gist.isEmpty ? (saved?.gist ?? "") : subject.gist
        return AskShareItem(title: subject.title, gist: gist, link: (subject.url ?? saved?.url)?.absoluteString ?? "",
                            source: subject.publication.isEmpty ? subject.author : subject.publication)
    }

    /// The mail behind a reader subject.
    func forwardMailID(for subject: KnowledgeSubject) -> Int64? {
        let pool = [mail.openItem].compactMap { $0 } + mail.items + mail.storeItems
        if let m = pool.first(where: { KnowledgeSubject.mailKey($0) == subject.key }) { return m.id }
        return MailAsk.mailID(from: subject.key)
    }

    /// One turn: a fresh request (`request`), or the reader's answer to the last question (`pending`).
    func forwardStep(text: String, request: AskForward.Request?, pending: AskForwardPending?,
                     context: AskForwardContext) async -> AskForwardStep {
        var p: AskForwardPending
        if let request {
            p = AskForwardPending(request: request)
            switch request.source {
            case .current:
                if let share = context.share { p.share = share; p.subject = share.title }
                else if let id = context.openMailID ?? context.priorMailIDs.first { setForwardMail(&p, id: id) }
            case .from(let person):
                let found = await replyCandidates(for: person)
                if found.isEmpty { return .done("I couldn't find an email from \(AskMemory.clean(person)).") }
                chooseForwardMail(&p, found)
            case .about(let topic):
                let found = await forwardCandidates(about: topic)
                if found.isEmpty { return .done("I couldn't find an email about “\(topic)”.") }
                chooseForwardMail(&p, found)
            }
            if let hint = request.recipient { resolveForwardRecipient(&p, hint: hint) }
        } else if var pending {
            let reply = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let isNewQuestion = reply.split(whereSeparator: \.isWhitespace).count > 3
            if pending.share != nil, pending.recipientAddress != nil {
                return .notHandled
            } else if pending.share == nil, pending.mailID == nil, !pending.mailCandidates.isEmpty {
                guard let chosen = AskReplyPicker.pick(reply, among: pending.mailCandidates) else {
                    return isNewQuestion ? .notHandled : nextForwardQuestion(pending)
                }
                setForwardMail(&pending, id: chosen.id, subject: chosen.subject)
                pending.mailCandidates = []
            } else if pending.share == nil, pending.mailID == nil {
                // "Which email should I forward?": the answer describes it (a sender or a word from the subject).
                if AskForward.intent(reply) != nil || isNewQuestion && reply.hasSuffix("?") { return .notHandled }
                var found = await replyCandidates(for: reply)
                if found.isEmpty { found = await forwardCandidates(about: reply) }
                if found.isEmpty { return .done("I couldn't find that email. Open it in Mail and ask again.") }
                chooseForwardMail(&pending, found)
            } else if pending.recipientAddress == nil {
                if let r = reply.range(of: #"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, options: .regularExpression) {
                    pending.recipientAddress = String(reply[r]).lowercased()
                    pending.recipientName = nil
                    pending.recipientCandidates = []
                } else if !pending.recipientCandidates.isEmpty {
                    let pool = pending.recipientCandidates.map { (name: $0.name.isEmpty ? nil : Optional($0.name), address: $0.address) }
                    guard let chosen = matchCandidate(reply, in: pool) else {
                        return isNewQuestion ? .notHandled : nextForwardQuestion(pending)
                    }
                    // The pick is learnt: next time this name goes to this address.
                    if pending.recipientCandidates.count > 1 {
                        learnAddressPreference(name: pending.request.recipient ?? chosen.name, address: chosen.address)
                    }
                    pending.recipientName = chosen.name
                    pending.recipientAddress = chosen.address
                    pending.recipientCandidates = []
                } else {
                    // "Who should I forward it to?" (or no address was found for the name): the answer is the person.
                    if isNewQuestion { return .notHandled }
                    let hint = AskForward.cleanRecipient(reply.replacingOccurrences(of: #"^to\s+"#, with: "", options: [.regularExpression, .caseInsensitive])) ?? reply
                    pending.request.recipient = hint
                    resolveForwardRecipient(&pending, hint: hint)
                }
            }
            p = pending
        } else {
            return .notHandled
        }
        return nextForwardQuestion(p)
    }

    /// Asks for what is still missing, or opens New message when nothing is.
    private func nextForwardQuestion(_ p: AskForwardPending) -> AskForwardStep {
        if p.mailID == nil, p.share == nil {
            if !p.mailCandidates.isEmpty {
                var q = p
                q.mailCandidates = Array(p.mailCandidates.prefix(AskReplyPicker.shown))
                return .question(AskForward.whichEmail(to: p.request.recipient.map(AskMemory.clean), q.mailCandidates,
                                                       calendar: mail.clock.calendar), q)
            }
            return .question("Which email should I forward? Say who it's from or a word from its subject.", p)
        }
        if p.recipientAddress == nil {
            let subject = p.subject.isEmpty ? "it" : "‘" + String(p.subject.prefix(60)) + "’"
            if !p.recipientCandidates.isEmpty {
                let names = p.recipientCandidates.prefix(4).map { c in
                    !c.name.isEmpty && c.name.lowercased() != c.address ? "\(c.name) (\(c.address))" : c.address
                }.joined(separator: ", ")
                return .question(p.recipientCandidates.count == 1 ? "Did you mean \(names)?" : "Which recipient did you mean — \(names)?", p)
            }
            if let hint = p.request.recipient {
                return .question("I couldn't find an email address for \(hint). What's their address?", p)
            }
            return .question("Who would you like to \(p.share == nil ? "forward" : "send") \(subject) to?", p)
        }
        guard let to = p.recipientAddress else { return .notHandled }
        let note = p.request.note
        if let share = p.share {
            select(.mail)
            mail.openNewMail(to: [to], subject: share.subject, text: share.body(note: note))
            return .done(Self.shareOpenedText)
        }
        guard let id = p.mailID else { return .notHandled }
        openMail(id: id) { [weak self] opened in self?.mail.startForward(opened, to: [to], intro: note) }
        return .done(nil)
    }

    /// The line under "email this to Sam" once New message is open.
    static let shareOpenedText = "New message is ready with the title and link. Nothing is sent until you press Send."

    private func setForwardMail(_ p: inout AskForwardPending, id: Int64, subject: String? = nil) {
        p.mailID = id
        p.subject = subject ?? (mail.items + mail.storeItems).first { $0.id == id }?.subject ?? (mail.openItem?.id == id ? mail.openItem?.subject ?? "" : "")
    }

    /// One match is the email; several wait for a pick.
    private func chooseForwardMail(_ p: inout AskForwardPending, _ found: [AskReplyPicker.Candidate]) {
        if found.count == 1 {
            setForwardMail(&p, id: found[0].id, subject: found[0].subject)
            p.mailCandidates = []
        } else {
            p.mailCandidates = Array(found.prefix(AskReplyPicker.shown))
        }
    }

    /// The person, as "write an email to…" finds them: a remembered alias or preferred address, then one sure match
    /// from Contacts and mail history; several (or a name only seen signed in a preview) wait for a pick.
    private func resolveForwardRecipient(_ p: inout AskForwardPending, hint: String) {
        if let known = rememberedRecipient(hint) {
            p.recipientName = known.name
            p.recipientAddress = known.address
            p.recipientCandidates = []
            return
        }
        let (matches, fromSnippet) = resolveDirectEmailCandidates(hint)
        if !fromSnippet, matches.count == 1, let one = matches.first {
            p.recipientName = one.name ?? hint
            p.recipientAddress = one.address
            p.recipientCandidates = []
        } else {
            p.recipientCandidates = matches.map { AskContact(name: $0.name ?? "", address: $0.address) }
        }
    }

    /// Emails about `topic`: every word of it in the subject, sender or preview. Inbox first (Matters now, then the
    /// rest), then archived mail from the store; never the owner's own sent mail.
    func forwardCandidates(about topic: String) async -> [AskReplyPicker.Candidate] {
        let stop: Set<String> = ["the", "a", "an", "my", "our", "last", "latest", "recent", "email", "mail", "message", "from",
                                 "about", "on", "of", "re"]
        let words = AskMemory.fold(topic).split(separator: " ").map(String.init).filter { $0.count >= 2 && !stop.contains($0) }
        guard !words.isEmpty else { return [] }
        func hit(_ text: String) -> Bool {
            let hay = " " + AskMemory.fold(text) + " "
            return words.allSatisfy { hay.contains(" " + $0) }
        }
        let own = Set(mail.availableFromOptions().map { $0.address.lowercased() })
        let inbox = mail.ownerItems.filter { !$0.mine && !own.contains($0.addr.lowercased()) }
        var found = inbox.filter { hit($0.subject + " " + $0.from + " " + $0.addr + " " + $0.snippet) }
            .map { AskReplyPicker.Candidate(id: $0.id, subject: $0.subject, from: $0.from, address: $0.addr, ts: $0.ts,
                                            matters: $0.lane == .needsYou) }
        if let index = mail.searchIndex {
            var query = MailSearchQuery()
            query.anyTerms = words
            query.ownerOnly = true
            let listed = Set(mail.items.map(\.id)).union(mail.agentMailIDs)
            let hits = (try? await index.stored(query, excluding: listed, limit: 20)) ?? []
            found += hits.filter { !$0.outbound && !$0.isDraft && hit($0.subject + " " + $0.fromName + " " + $0.fromAddr) }
                .map { AskReplyPicker.Candidate(id: $0.id, subject: $0.subject, from: $0.fromName, address: $0.fromAddr,
                                                ts: Timestamp($0.ts), archived: !$0.inInbox) }
        }
        return AskReplyPicker.ordered(found)
    }
}
