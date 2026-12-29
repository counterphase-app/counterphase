// Requests in Ask about this item (8 December 2026): the open mail, article or saved item takes the same requests
// the pages' Ask does, about itself. Nothing new is built here; each one opens what already exists, for review:
//   - "add a reminder for 18 Feb", "add to calendar on 23 Feb at 14:00", "remind me to read this Friday": Agenda's
//     quick-add card (`QuickAddModel.submit(about:)`), titled from the item with its source line and link in the notes;
//   - "reply saying Tuesday works" (a mail): the reply box, with the words as the instruction the reply is drafted from;
//   - "email this to Sam" / "forward this to Sam": New message (Ask/AskForwardShell.swift, read before this file);
//   - "write to Sam about…", "reply to Priya", "remember that…": Ask's own routing (`AskModel.ask`), through one
//     AskModel that has nothing to retrieve, so its questions ("Which recipient did you mean…?") show as turns here.
// None of them sends, saves or adds: that stays the reader's own Send or Add.

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireItemAskActions() {
        itemAsk.quickAdd = { [weak self] in self?.upcoming.quickAdd }
        itemAsk.act = { [weak self] subject, text, awaiting in
            await self?.itemAskAction(subject, text: text, awaiting: awaiting) ?? .notHandled
        }
    }

    static let itemCardReadyText = "The card is ready to check. Nothing is added until you press Add."
    static let itemReplyReadyText = "Reply is open. Nothing is sent until you press Send."
    static let itemOpenedText = "Ready for you to check. Nothing is sent until you press Send."

    /// One request about the open item, or the reader's answer to the question the last one asked.
    func itemAskAction(_ subject: KnowledgeSubject, text: String, awaiting: Bool) async -> ItemAskActionStep {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let router = itemAskRouter
        // The router holds one request at a time: another item's unanswered question is dropped.
        if itemAskRouterKey != subject.key { router.clear(); itemAskRouterKey = subject.key }
        if awaiting, router.awaitingReply { return await routed(q) }
        router.clear()

        // A reply to this mail, drafted from the words.
        if subject.kind == .mail, let words = ItemAskIntent.reply(q), let id = forwardMailID(for: subject) {
            taught.recordAsk(.reply)
            openMail(id: id) { [weak self] opened in
                guard let self else { return }
                self.mail.startReply(opened)
                guard !words.isEmpty, self.mail.compose?.itemID == opened.id, self.mail.compose?.bodyEmpty == true else { return }
                self.mail.openInstruction()
                self.mail.compose?.instruction = words
                self.mail.submitInstruction()
            }
            return .done(Self.itemReplyReadyText)
        }
        // A reminder or an event from the item: the quick-add card, on the Ask field.
        if ItemAskIntent.quickAdd(q) {
            guard let quick = upcoming.quickAdd else { return .done("Adding reminders and events isn't available right now.") }
            taught.recordAsk(.reminderEvent)
            quick.text = q
            quick.submit(about: itemQuickAddContext(subject))
            itemAsk.quickAddKey = subject.key
            return .done(Self.itemCardReadyText)
        }
        return await routed(q)
    }

    /// The item as a reminder's or an event's source: its title, who it is from, and an article's link.
    func itemQuickAddContext(_ subject: KnowledgeSubject) -> QuickAddItemContext {
        let from = subject.sourceLine.isEmpty ? subject.address : subject.sourceLine
        let link = subject.kind == .mail ? "" : (subject.url ?? readingList.items.first { $0.ref == subject.key }?.url)?.absoluteString ?? ""
        return QuickAddItemContext(title: subject.title, source: from, link: link)
    }

    /// Ask's own routing for what is not about the item itself, read back as one step.
    private func routed(_ q: String) async -> ItemAskActionStep {
        let router = itemAskRouter
        await router.ask(q)
        defer { if !router.awaitingReply { router.clear() } }
        switch router.state {
        case .answered(let answer):
            let text = AskModel.shownText(answer)
            return router.awaitingReply ? .question(text) : .done(text)
        case .remembered(let line):
            return .done(line + ". See or forget it in Settings → Learning & You.")
        case .idle:
            return .done(Self.itemOpenedText)
        case .failed(let why):
            return .done(why)
        case .notFound, .blocked, .working:
            return .notHandled
        }
    }
}
