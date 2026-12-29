// Ask learns (8 December 2026). Wires Mail's, Agenda's and the Brief's Ask to the knowledge store Settings → Learning
// & You already shows (`taught`, FeedbackCenterAsk.swift):
//   - "Remember…" on a card and "remember that…" typed into Ask save a fact there, with Undo;
//   - a remembered alias ("Mum is priya@example.test") resolves "write an email to mum" and "what did mum say?";
//   - picking one address when Ask asked "Which recipient did you mean?" is kept as that name's preferred address;
//   - the few remembered sentences that bear on a question or an email go with it (bounded), and a language a note
//     names ("Write to Sam in French") sets the draft's language;
//   - the kind of each request (never its words) is counted for the Learning card;
//   - "reply to Priya" lists their recent emails, Matters now first and archived mail last, and opens Reply on the one
//     picked.
// Nothing is sent, saved to a server or added from here; Reply only opens the reply box.

import Foundation
import CounterphaseCore
import CounterphaseStore

extension ShellModel {
    func wireAskLearning() {
        itemAsk.signal = { [weak self] s in self?.taught.recordAsk(s) }
        for ask in actionAsks {
            ask.services.remember = { [weak self] text in self?.taught.rememberFromAsk(text) }
            ask.services.forget = { [weak self] r in self?.taught.forgetFromAsk(r) }
            ask.services.recall = { [weak self] q in self?.askRecall(q) ?? q }
            ask.services.memoryNotes = { [weak self] q, names in self?.askMemoryNotes(q, names: names) ?? [] }
            ask.services.signal = { [weak self] s in self?.taught.recordAsk(s) }
            ask.services.replyTo = { [weak self, weak ask] text, person in
                guard let self, let ask else { return false }
                return await self.handleAskReply(text: text, person: person, ask: ask)
            }
        }
    }

    // MARK: Recall

    /// The question as retrieval reads it: each remembered alias it names ("mum") gains the sender name and address
    /// it stands for ("what did mum say? Priya Shah priya@example.test"). Unchanged when it names none.
    func askRecall(_ question: String) -> String {
        let named = AskMemory.named(in: question, records: taught.askFacts())
        guard !named.isEmpty else { return question }
        var extra: [String] = []
        for a in named.prefix(3) {
            if let name = senderName(for: a.address), !name.isEmpty, !extra.contains(name) { extra.append(name) }
            extra.append(a.address)
        }
        return question + " " + extra.joined(separator: " ")
    }

    /// The remembered sentences that bear on a question: the people it names, their aliases and addresses.
    func askMemoryNotes(_ question: String, names: [String]) -> [String] {
        let facts = taught.askFacts()
        guard !facts.isEmpty else { return [] }
        var all = names
        for a in AskMemory.named(in: question, records: facts) { all += [a.name, a.address] }
        return AskMemory.notes(question: question, names: all, in: facts)
    }

    /// The name mail from `address` goes by, from the list.
    func senderName(for address: String) -> String? {
        let a = address.lowercased()
        return (mail.items + mail.storeItems).first { $0.addr.lowercased() == a && !$0.from.isEmpty }?.from
    }

    /// The remembered address for a name as the reader wrote it, with the name mail from it goes by.
    func rememberedRecipient(_ hint: String?) -> (name: String?, address: String)? {
        guard let hint, !hint.isEmpty, let address = AskMemory.addresses(for: hint, in: taught.askFacts()).first else { return nil }
        return (senderName(for: address) ?? AskMemory.clean(hint), address)
    }

    /// The reader picked one of several addresses for a name: next time it wins.
    func learnAddressPreference(name: String?, address: String) {
        guard let name = name?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty, !name.contains("@") else { return }
        // Already what Ask would choose: nothing to learn.
        if AskMemory.addresses(for: name, in: taught.askFacts()).first == address.lowercased() { return }
        _ = taught.rememberFromAsk(AskMemory.preferenceSentence(name: name, address: address), preferenceFor: name)
    }

    // MARK: Reply to a person

    /// "reply to Priya" (`person`), or the reader's pick after "Which email from Priya…?" (`person` nil). True when Ask
    /// handled it (Reply opened, or the question shown); false when nothing of theirs was found or the words are a new
    /// question, so Ask answers as usual.
    func handleAskReply(text: String, person: String?, ask: AskModel) async -> Bool {
        if person == nil, let pending = ask.pendingReply {
            if let chosen = AskReplyPicker.pick(text, among: pending.candidates) {
                ask.finishReply()
                openReply(chosen.id)
                return true
            }
            // Not a pick: a new question (several words) goes on as usual; else ask again, calmly.
            if text.split(whereSeparator: \.isWhitespace).count > 3 { ask.pendingReply = nil; return false }
            ask.askWhichReply(pending, calendar: ask.calendar)
            return true
        }
        guard let person else { return false }
        let found = await replyCandidates(for: person)
        guard !found.isEmpty else { return false }
        if found.count == 1 {
            ask.finishReply()
            openReply(found[0].id)
            return true
        }
        ask.askWhichReply(AskModel.PendingReply(person: displayName(person, found), candidates: Array(found.prefix(AskReplyPicker.shown))),
                          calendar: ask.calendar)
        return true
    }

    /// "Priya" for "priya", "Mum" for "mum"; the sender's first name when the reader wrote their address.
    func displayName(_ person: String, _ found: [AskReplyPicker.Candidate]) -> String {
        if person.contains("@"), let first = found.first?.from.split(separator: " ").first { return String(first) }
        return AskMemory.clean(person)
    }

    /// Recent emails from the person: inbox mail first (Matters now, then the rest), then archived mail from the store;
    /// by name, address or a remembered alias, else a name signed in the preview. Never the owner's own mail.
    func replyCandidates(for person: String) async -> [AskReplyPicker.Candidate] {
        let remembered = AskMemory.addresses(for: person, in: taught.askFacts())
        let own = Set(mail.availableFromOptions().map { $0.address.lowercased() })
        let inbox = mail.ownerItems.filter { !$0.mine && !own.contains($0.addr.lowercased()) }
        func candidate(_ m: MailItem) -> AskReplyPicker.Candidate {
            AskReplyPicker.Candidate(id: m.id, subject: m.subject, from: m.from, address: m.addr, ts: m.ts,
                                     matters: m.lane == .needsYou)
        }
        var found = inbox.filter { AskReplyPicker.matches(person, name: $0.from, address: $0.addr, remembered: remembered) }
            .map(candidate)
        var archived: [AskReplyPicker.Candidate] = []
        if let index = mail.searchIndex {
            var query = MailSearchQuery()
            query.anyTerms = [person] + remembered
            query.ownerOnly = true
            let listed = Set(mail.items.map(\.id)).union(mail.agentMailIDs)
            let hits = (try? await index.stored(query, excluding: listed, limit: 20)) ?? []
            archived = hits.filter { !$0.outbound && !$0.isDraft && !own.contains($0.fromAddr.lowercased())
                && AskReplyPicker.matches(person, name: $0.fromName, address: $0.fromAddr, remembered: remembered) }
                .map { AskReplyPicker.Candidate(id: $0.id, subject: $0.subject, from: $0.fromName, address: $0.fromAddr,
                                                ts: Timestamp($0.ts), archived: !$0.inInbox) }
        }
        found += archived
        if found.isEmpty {
            // A name signed in the preview ("Love, Mum").
            found = inbox.filter { AskReplyPicker.matches(person, name: "", address: "", snippet: $0.snippet) }.map(candidate)
        }
        return AskReplyPicker.ordered(found)
    }

    /// Opens the email in Mail's reader with the reply box (R's own path). Nothing is sent.
    func openReply(_ id: Int64) {
        openMail(id: id) { [weak self] opened in self?.mail.startReply(opened) }
    }
}

extension MailAsk {
    /// Matters now first (8 December 2026): mail in the inbox's Matters now (For you), then the rest of the inbox,
    /// then archived and filed mail, each keeping its own order. Only the mail places move; other areas keep theirs.
    /// Archived mail is still searched and answered from; it is never left out.
    public static func mattersFirst(_ items: [AskItem], inbox: [MailItem]) -> [AskItem] {
        let lanes = Dictionary(inbox.map { (itemID($0.id), $0.lane) }, uniquingKeysWith: { a, _ in a })
        func tier(_ i: AskItem) -> Int {
            guard let lane = lanes[i.id] else { return 2 }
            return lane == .needsYou ? 0 : 1
        }
        let slots = items.indices.filter { items[$0].area == .mail }
        let mail = slots.map { items[$0] }.enumerated()
            .sorted { a, b in tier(a.element) != tier(b.element) ? tier(a.element) < tier(b.element) : a.offset < b.offset }
            .map(\.element)
        var out = items
        for (slot, item) in zip(slots, mail) { out[slot] = item }
        return out
    }
}
