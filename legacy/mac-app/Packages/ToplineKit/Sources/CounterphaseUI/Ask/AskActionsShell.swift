// Wires an Ask answer's actions into the verbs that already exist (7 December 2026). Nothing new is built here:
//   - Reply opens the mail in Mail's reader with the reply box (R's path, `startReply`), the draft as the grey
//     proposal the reader accepts or drops; a reply already being written there is kept;
//   - New email opens the New message sheet (`openNewMail`) with To, Subject and the text;
//   - Add event and Add reminder show Agenda's quick-add card, prefilled (`QuickAddModel.present`), with its Add and Undo.
// None of them sends, saves or adds: that stays the reader's own Send or Add.

import Foundation
import NaturalLanguage
import CounterphaseCore
import CounterphaseMail

extension ShellModel {
    func wireAskActions() {
        for ask in actionAsks {
            ask.services.perform = { [weak self, weak ask] action, item in
                guard let self, let ask else { return }
                self.performAskAction(action, item: item, now: ask.now(), calendar: ask.calendar)
            }
            ask.services.actionPeople = { [weak self] cited in await self?.askActionPeople(cited) ?? AskActionPeople() }
            ask.services.quickAdd = { [weak self] in self?.upcoming.quickAdd }
            // A brain-dump from any page's bar opens the window's one review sheet (Upcoming/AgendaReviewModel.swift).
            ask.services.brainDump = { [weak self] text, fallback in
                guard let review = self?.upcoming.agendaReview else { return false }
                review.startDump(text, fallback: fallback)
                return true
            }
            ask.services.composeEmail = { [weak self, weak ask] text, mode in
                guard let self, let ask else { return }
                await self.handleDirectEmail(text: text, mode: mode, ask: ask)
            }
        }
    }

    /// Handles a direct "write/send an email…" request and any natural follow-up turns in Ask:
    /// - Guesses the recipient address from Contacts + mail history (asking to clarify if missing or ambiguous).
    /// - Asks what the user wants to say when no topic was given yet.
    /// - Detects the language usually used in previous exchanges with that person (on-device `NLLanguageRecognizer`).
    /// - Drafts Subject + Body with the assistant model and opens the New message sheet pre-filled for review.
    func handleDirectEmail(text: String, mode: AskActionValidator.DirectEmail?, ask: AskModel) async {
        var pending = ask.pendingEmail ?? AskModel.PendingEmailCompose(
            recipientHint: nil, recipientName: nil, recipientAddress: nil, candidates: [], topic: nil, originalPrompt: text
        )

        if let mode {
            // Fresh compose request
            switch mode {
            case .needsDetails(let hint, let topic, let prompt):
                pending = AskModel.PendingEmailCompose(
                    recipientHint: hint, recipientName: nil, recipientAddress: nil, candidates: [], topic: topic, originalPrompt: prompt
                )
            case .draft(let hint, let topic, let prompt):
                pending = AskModel.PendingEmailCompose(
                    recipientHint: hint, recipientName: nil, recipientAddress: nil, candidates: [], topic: topic, originalPrompt: prompt
                )
            }
            applyRecipientResolution(to: &pending)
        } else {
            // Follow-up answer from the user to our clarifying question
            let reply = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if pending.recipientAddress == nil {
                // Check if the user gave an explicit email, picked a candidate, or wrote "to <person> about <topic>"
                if let addrMatch = reply.range(of: #"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, options: .regularExpression) {
                    let addr = String(reply[addrMatch]).lowercased()
                    pending.recipientAddress = addr
                    let remainder = reply.replacingCharacters(in: addrMatch, with: "")
                        .trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
                    if pending.topic == nil, remainder.count >= 2 { pending.topic = remainder }
                } else if !pending.candidates.isEmpty,
                          let chosen = matchCandidate(reply, in: pending.candidates) {
                    // The pick is learnt: next time this name goes to this address (8 December 2026).
                    if pending.candidates.count > 1 {
                        learnAddressPreference(name: pending.recipientHint ?? chosen.name, address: chosen.address)
                    }
                    pending.recipientName = chosen.name
                    pending.recipientAddress = chosen.address
                    // Strip the chosen name to see if they also included the message
                    let lower = reply.lowercased()
                    if let name = chosen.name?.lowercased(), let r = lower.range(of: name) {
                        let rest = String(reply[r.upperBound...]).trimmingCharacters(in: CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters))
                        if pending.topic == nil, rest.count >= 2 { pending.topic = rest }
                    }
                } else if pending.recipientHint == nil {
                    // User answered "Who do you want to email, and what do you want to say?"
                    let parsed = AskActionValidator.directEmail("write an email to \(reply)")
                    if case .draft(let h, let t, _) = parsed {
                        pending.recipientHint = h
                        if pending.topic == nil { pending.topic = t }
                    } else if case .needsDetails(let h, let t, _) = parsed {
                        pending.recipientHint = h ?? reply
                        if pending.topic == nil { pending.topic = t }
                    } else {
                        pending.recipientHint = reply
                    }
                    applyRecipientResolution(to: &pending)
                } else {
                    // We had a hint with no match; treat their answer as the topic if it doesn't look like an email
                    if pending.topic == nil { pending.topic = reply }
                }
            } else if pending.topic == nil {
                pending.topic = reply
            }
        }

        // Decide whether we still need to ask a natural follow-up question
        let hasTopic = pending.topic.map { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? false
        if pending.recipientAddress == nil && pending.recipientHint == nil && !hasTopic {
            ask.pendingEmail = pending
            ask.showComposeQuestion("Who would you like to email, and what do you want to say?")
            return
        }
        if !pending.candidates.isEmpty && pending.recipientAddress == nil {
            let names = pending.candidates.prefix(4).map { c in
                if let n = c.name, !n.isEmpty, n.lowercased() != c.address.lowercased() {
                    return "\(n) (\(c.address))"
                }
                return c.address
            }.joined(separator: ", ")
            ask.pendingEmail = pending
            if pending.candidates.count == 1 {
                if hasTopic {
                    ask.showComposeQuestion("Did you mean \(names)?")
                } else {
                    ask.showComposeQuestion("Did you mean \(names) — and what would you like to say?")
                }
            } else if hasTopic {
                ask.showComposeQuestion("Which recipient did you mean — \(names)?")
            } else {
                ask.showComposeQuestion("Which recipient did you mean — \(names) — and what would you like to say?")
            }
            return
        }
        if pending.recipientAddress == nil, let hint = pending.recipientHint {
            ask.pendingEmail = pending
            if hasTopic {
                ask.showComposeQuestion("I couldn't find an email address for \(hint). What address should I use?")
            } else {
                ask.showComposeQuestion("I couldn't find an email address for \(hint) in your history. What's their address, and what would you like to say?")
            }
            return
        }
        if !hasTopic {
            ask.pendingEmail = pending
            if let addr = pending.recipientAddress {
                let who = pending.recipientName.map { "\($0) (\(addr))" } ?? addr
                ask.showComposeQuestion("What would you like to say to \(who)?")
            } else {
                ask.showComposeQuestion("What would you like to say in the email?")
            }
            return
        }

        // We have enough to draft! Detect usual language with this recipient locally, draft Subject + Body, and open New message.
        let recipientAddress = pending.recipientAddress
        let rawRecipientName = pending.recipientName ?? pending.recipientHint
        // Never leak a raw email address into the LLM prompt as a display name.
        let safeRecipientName: String? = {
            guard let n = rawRecipientName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty, !n.contains("@") else { return nil }
            return String(n.prefix(80))
        }()
        // What the reader asked Counterphase to remember about this person (8 December 2026): a language a note names
        // wins over the one detected from past mail, and the notes go with the request, bounded.
        let facts = taught.askFacts()
        let names = [rawRecipientName, pending.recipientHint, recipientAddress].compactMap { $0 }.filter { !$0.isEmpty }
        let notes = AskMemory.notes(question: pending.topic ?? "", names: names, in: facts)
        let language = AskMemory.language(for: names, in: facts) ?? recipientAddress.flatMap { detectExchangeLanguage(for: $0) }
        let basePrompt: String = {
            if let topic = pending.topic, !topic.isEmpty {
                return topic
            }
            return pending.originalPrompt
        }()
        let fullPrompt = AskMemory.withNotes(basePrompt, notes: notes)

        ask.pendingEmail = nil
        ask.setComposeWorking(language.map { "Drafting email in \($0)…" } ?? "Drafting email…")
        let draft = await ask.services.draftNewEmail?(fullPrompt, safeRecipientName, language)
        ask.setComposeWorking(nil)
        select(.mail)
        mail.openNewMail(to: recipientAddress.map { [$0] } ?? [],
                         subject: draft?.subject ?? "",
                         text: draft?.body ?? "")
    }

    private func applyRecipientResolution(to pending: inout AskModel.PendingEmailCompose) {
        // A remembered alias or a preferred address wins over Contacts and mail history (8 December 2026).
        if let known = rememberedRecipient(pending.recipientHint) {
            pending.recipientName = known.name
            pending.recipientAddress = known.address
            pending.candidates = []
            return
        }
        let (matches, fromSnippet) = resolveDirectEmailCandidates(pending.recipientHint)
        if !fromSnippet, matches.count == 1, let one = matches.first {
            pending.recipientName = one.name ?? pending.recipientHint
            pending.recipientAddress = one.address
            pending.candidates = []
        } else if !matches.isEmpty {
            // Multiple matches OR a nickname/snippet match: always confirm explicitly before filling To.
            pending.candidates = matches
        }
    }

    func matchCandidate(_ reply: String, in candidates: [(name: String?, address: String)]) -> (name: String?, address: String)? {
        let lower = reply.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !lower.isEmpty else { return nil }
        // "Did you mean Sam (sam@…)?" — "yes".
        if candidates.count == 1,
           lower.range(of: #"^(?:yes|yeah|yep|yup|correct|right|that's right|that’s right|ok|okay|sure|that one)\b"#, options: .regularExpression) != nil {
            return candidates[0]
        }
        // 1. Exact full address or full name contained in reply
        if let exact = candidates.first(where: { c in
            lower.contains(c.address.lowercased())
                || (c.name.map { !$0.isEmpty && lower.contains($0.lowercased()) } ?? false)
        }) {
            return exact
        }
        // 2. Ordinal pick ("1", "first", "2", "second", "3", "third")
        let ordinals: [(String, Int)] = [("1", 0), ("first", 0), ("2", 1), ("second", 1), ("3", 2), ("third", 2), ("4", 3), ("fourth", 3)]
        for (word, idx) in ordinals where idx < candidates.count {
            if lower == word || lower.range(of: #"\b\#(word)\b"#, options: .regularExpression) != nil {
                return candidates[idx]
            }
        }
        // 3. Partial token match against address or domain (e.g. "hotmail", "gmail", "work", surname)
        let tokens = lower.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init).filter { $0.count >= 2 }
        for token in tokens {
            let hits = candidates.filter { c in
                c.address.lowercased().contains(token) || (c.name?.lowercased().contains(token) ?? false)
            }
            if hits.count == 1, let one = hits.first { return one }
        }
        return nil
    }

    /// Resolves a recipient hint locally from Contacts/recents AND recent mail history (never sends Contacts to a model).
    /// Returns `(matches, fromSnippet)` so snippet-only matches always ask for confirmation before filling `To`.
    func resolveDirectEmailCandidates(_ hint: String?) -> (matches: [(name: String?, address: String)], fromSnippet: Bool) {
        guard let raw = hint?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return ([], false) }
        if raw.contains("@"), ReplyBuilder.isAddress(raw) {
            return ([(nil, raw.lowercased())], false)
        }
        if mail.quickRecipients.isEmpty { mail.refreshQuickRecipients?() }
        let needle = raw.lowercased()
        let own = Set(mail.availableFromOptions().map { $0.address.lowercased() })

        // Merge quickRecipients + recent mail senders/recipients, deduplicated by lowercase address.
        var seen = Set<String>()
        var pool: [(name: String?, address: String)] = []
        func add(name: String?, address: String) {
            let a = address.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard a.contains("@"), !own.contains(a), seen.insert(a).inserted else { return }
            let cleanName = name?.trimmingCharacters(in: .whitespacesAndNewlines)
            pool.append((cleanName?.isEmpty == true ? nil : cleanName, a))
        }
        for r in mail.quickRecipients where r.kind != .agent {
            add(name: r.name, address: r.address)
        }
        for m in mail.items + mail.storeItems {
            add(name: m.from, address: m.addr)
            for c in AskContact.list(m.toLine) { add(name: c.name, address: c.address) }
        }

        let exact = pool.filter { $0.address == needle || $0.name?.lowercased() == needle }
        if !exact.isEmpty { return (exact, false) }
        let firstWord = pool.filter {
            $0.name?.lowercased().split(whereSeparator: \.isWhitespace).first == Substring(needle)
        }
        if !firstWord.isEmpty { return (firstWord, false) }
        let contains = pool.filter { ($0.name?.lowercased().contains(needle) ?? false) || $0.address.contains(needle) }
        if !contains.isEmpty { return (Array(contains.prefix(5)), false) }

        // Fallback: match a nickname or sign-off name appearing as a whole word in recent email snippets/subjects
        // (e.g. "mum" or "kathy" matching emails signed by that person), newest first.
        let wordPattern = #"\b"# + NSRegularExpression.escapedPattern(for: needle) + #"\b"#
        var snippetMatches: [(name: String?, address: String)] = []
        var snippetSeen = Set<String>()
        let recentMail = (mail.items + mail.storeItems).sorted { $0.ts > $1.ts }
        for m in recentMail {
            let a = m.addr.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard a.contains("@"), !own.contains(a), !snippetSeen.contains(a) else { continue }
            let hay = (m.subject + " " + m.snippet).lowercased()
            if hay.range(of: wordPattern, options: .regularExpression) != nil {
                snippetSeen.insert(a)
                snippetMatches.append((m.from.isEmpty ? nil : m.from, a))
                if snippetMatches.count >= 5 { break }
            }
        }
        return (snippetMatches, true)
    }

    /// Detects the language usually used in previous mail exchanges with `address` using on-device `NLLanguageRecognizer`.
    /// Only the language name (e.g. "French") ever leaves this Mac — never any message text.
    func detectExchangeLanguage(for address: String) -> String? {
        let target = address.lowercased()
        let matching = (mail.items + mail.storeItems).filter { m in
            m.addr.lowercased() == target || m.toLine.lowercased().contains(target)
        }
        let samples = matching.prefix(10).map { "\($0.subject) \($0.snippet)" }.joined(separator: "\n")
        guard samples.count >= 24 else { return nil }
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(samples)
        guard let lang = recognizer.dominantLanguage, lang != .undetermined else { return nil }
        let hypotheses = recognizer.languageHypotheses(withMaximum: 1)
        guard (hypotheses[lang] ?? 0) >= 0.6 else { return nil }
        return Locale(identifier: "en").localizedString(forLanguageCode: lang.rawValue)
    }

    /// Opens what the action is about. Called only from the reader's click on its pill.
    func performAskAction(_ action: AskAction, item: AskItem?, now: Date, calendar: Calendar) {
        switch action.payload {
        case .reply(let body):
            guard let id = MailAsk.mailID(from: action.itemID) else { return }
            openMail(id: id) { [weak self] opened in self?.mail.startReply(opened, proposing: body) }
        case .email(let to, let subject, let body):
            select(.mail)
            mail.openNewMail(to: to.map(\.address), subject: subject, text: body)
        case .event, .reminder:
            guard let quick = upcoming.quickAdd,
                  let draft = action.quickAddDraft(item: item, now: now, calendar: calendar) else { return }
            quick.present(draft)
        }
    }

    /// The people on each cited mail (sender and recipients, without the owner's own addresses) and the owner's
    /// quick recipients (saved people, Mac Contacts, recent correspondents; never email assistants). Read on this Mac
    /// for checking a new email's recipients; none of it goes to a model.
    func askActionPeople(_ cited: [AskItem]) async -> AskActionPeople {
        if mail.quickRecipients.isEmpty { mail.refreshQuickRecipients?() }
        let own = Set(mail.availableFromOptions().map { $0.address.lowercased() })
        var participants: [String: [AskContact]] = [:]
        for item in cited where item.area == .mail {
            guard let id = MailAsk.mailID(from: item.id) else { continue }
            var people: [AskContact] = []
            if let m = mail.items.first(where: { $0.id == id }) ?? mail.storeItems.first(where: { $0.id == id }) {
                people = [AskContact(name: m.from, address: m.addr)] + AskContact.list(m.toLine)
                if m.toLine.isEmpty, let hit = try? await mail.searchIndex?.stored(id: id) {
                    people += AskContact.list(hit.toAddrs) + AskContact.list(hit.ccAddrs)
                }
            } else if let hit = try? await mail.searchIndex?.stored(id: id) {
                people = [AskContact(name: hit.fromName, address: hit.fromAddr)]
                    + AskContact.list(hit.toAddrs) + AskContact.list(hit.ccAddrs)
            }
            participants[item.id] = people.filter { $0.address.contains("@") && !own.contains($0.address) }
        }
        let contacts = mail.quickRecipients.filter { $0.kind != .agent }.map { AskContact(name: $0.name, address: $0.address) }
        return AskActionPeople(participants: participants, contacts: contacts)
    }
}

extension MailViewModel {
    /// Reply (R's own path) with a draft from Ask shown as the grey proposal: Tab or "Use reply" makes it the
    /// reader's text, Esc drops it. A reply the reader already has there is kept and never written over. Nothing is
    /// saved or sent.
    public func startReply(_ item: MailItem, proposing body: String) {
        startReply(item)
        guard var c = compose, c.itemID == item.id, c.isEditable else { return }
        guard c.bodyEmpty else {
            status = "Your reply is already there"
            return
        }
        guard !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        c.ghost = ReplyGhost(text: framed(body, for: item), label: "From Ask")
        c.chosen = nil
        c.instructionOpen = false
        c.styleCard = nil
        c.notice = nil
        compose = c
    }

    /// The New message sheet with the text filled in as well. Nothing is saved or sent.
    public func openNewMail(to: [String], subject: String, text: String) {
        openNewMail(to: to, subject: subject)
        newCompose?.text = text
    }
}
