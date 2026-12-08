// Ask about this item in the shell (8 December 2026; placement 7 December 2026): A opens or folds the panel for the item
// open in the reader (Mail, Feeds, Reading list), Esc folds it, and right-click or the Item menu opens the reader with
// the field focused (`askAbout`). Without the
// runtime (fixtures, previews) the item's text comes from the Knowledge services and the mail already loaded; the
// runtime replaces `loadSource` with the store's richer reader (RuntimeItemAsk.swift) and sets the model.

import Foundation
import CounterphaseCore
import CounterphaseModels

extension ShellModel {
    func wireItemAsk() {
        let ask = itemAsk
        ask.services.loadSource = { [weak self] subject in
            guard let self else { return nil }
            var source = await self.itemAskSource(subject)
            if subject.kind == .feed, let item = self.itemAskFeedItem(subject) {
                let transcript = self.podcast.transcripts.transcript(for: subject.key)
                let chapters = self.podcast.isLoaded(subject.key) ? self.podcast.chapters : []
                ItemAskFeedText.apply(ItemAskFeedFacts(item, transcript: transcript, chapters: chapters), to: &source, author: subject.author)
            }
            return source
        }
        // The reader has its own Ask line on the summary: Mail's list-column field shows no item chip (7 December 2026).
        mail.ask.services.askInReader = { [weak self] in
            guard let self, let item = self.mail.openItem else { return }
            self.itemAsk.open(.mail(item))
        }
        // One box at a time: Ask opening folds an open Hand-to-agent composer (its text is kept). The reply folds in
        // the reader while Ask is open (MailReaderView).
        ask.willOpen = { [weak self] _ in self?.dispatch?.closeComposer() }
    }

    /// Ask from a row or a menu (right-click, the Item menu, the Brief): the item's reader with the Ask field focused.
    /// With the reader already on it, Ask opens in place.
    public func askAbout(_ subject: KnowledgeSubject) {
        guard subject.aiBlocked == nil, !itemAsk.aiOff else { return }
        if let open = itemAskSubject(), open.key == subject.key { itemAsk.open(subject); return }
        if tab == .saved, let saved = readingList.items.first(where: { KnowledgeSubject.saved($0).key == subject.key }) {
            readingList.select(saved.id)
            itemAsk.open(subject)
            return
        }
        switch subject.kind {
        case .mail:
            if let id = subject.mailID { go(.askMail(id)) }
        case .feed:
            if let item = social.items.first(where: { KnowledgeSubject.feed($0).key == subject.key }) { go(.askFeed(item.id)) }
        case .event, .reminder, .agent:
            break
        }
    }

    /// The item's text and context from the Knowledge services (body, thread, details), else the mail in memory.
    func itemAskSource(_ subject: KnowledgeSubject) async -> ItemAskSource {
        let context = await knowledge.handoverContext(for: subject)
        var text = context.body ?? ""
        if text.isEmpty, subject.kind == .mail, let id = subject.mailID,
           let item = mail.items.first(where: { $0.id == id }) ?? mail.openItem, item.id == id,
           let html = mail.body(item) {
            text = MessageBodyPolicy.plainText(html)
        }
        let details = context.merged(into: subject.details).map { ItemAskField($0.label, $0.value) }
        let thread = context.thread.map { ItemAskThreadMessage(sender: $0.sender, date: $0.date, text: $0.text) }
        return ItemAskSource(text: text, thread: thread, details: details)
    }

    /// The feed item in memory a subject names ("feed:<feed>:<item>"), for its kind and X via Grok payload.
    func itemAskFeedItem(_ subject: KnowledgeSubject) -> SocialItem? {
        guard let ids = StoreKnowledgeServices.feedIDs(subject.key) else { return nil }
        return social.items.first { $0.id == ids.item && $0.feedID == ids.feed }
    }

    /// The item open in the reader of the current tab: the one Ask is about. None while an article's outbound link is
    /// shown (the question must not seem to cover the linked site) or Highlights replaces the Reading list.
    func itemAskSubject() -> KnowledgeSubject? {
        guard !focus.isOpen else { return nil }
        switch tab {
        case .mail: return mail.openItem.map(KnowledgeSubject.mail)
        case .social: return social.linkPage == nil ? social.openItem.map(KnowledgeSubject.feed) : nil
        case .saved: return readingList.showingHighlights ? nil : readingList.selected.map(KnowledgeSubject.saved)
        case .brief, .reminders, .agents: return nil
        }
    }

    /// Whether A asks about something here: an open item whose source allows AI, with AI on. The footer lists A then.
    var itemAskAvailable: Bool {
        guard !itemAsk.aiOff, let subject = itemAskSubject() else { return false }
        return subject.aiBlocked == nil
    }

    /// A: Ask about the open item; Esc folds its panel when the keyboard is elsewhere. Returns whether the key was used.
    func handleItemAskKey(_ key: ShellKey) -> Bool {
        if key == .escape, let subject = itemAskSubject(), itemAsk.isOpen(subject.key) {
            switch tab {
            case .mail where mail.searchFocused || mail.editorFocused: return false
            default: itemAsk.close(subject.key); return true
            }
        }
        guard key == .char("a") else { return false }
        guard !itemAsk.aiOff else { return false }
        // The Brief: A on a selected mail card opens it in Mail with Ask ready, as right-click → Ask does.
        if tab == .brief, !brief.choosingLater, brief.tuningID == nil, case .mail(let m)? = brief.selected {
            askAbout(.mail(m))
            return true
        }
        switch tab {
        case .mail where mail.searchFocused || mail.editorFocused || mail.choosingLater || mail.feedbackPrompt != nil: return false
        default: break
        }
        guard let subject = itemAskSubject() else { return false }
        // A source whose terms restrict AI use (Telegram): the key is taken; the pill says why on hover.
        if subject.aiBlocked != nil { return true }
        itemAsk.toggle(subject)
        return true
    }
}
