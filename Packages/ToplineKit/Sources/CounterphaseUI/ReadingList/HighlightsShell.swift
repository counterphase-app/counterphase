// The Highlights list on the shell (3 December 2026): a row opens its item in focus reading, the same way the item
// opened when it was highlighted (so the highlights show again); Show in Finder reveals its note in the Highlights
// folder. A highlight made or removed anywhere marks the list for a fresh read.

import Foundation
import CounterphaseCore

extension ShellModel {
    func wireHighlights() {
        let library = readingList.highlights
        library.openItem = { [weak self] entry in self?.openHighlighted(entry) }
        library.noteURL = { [weak self] entry in self?.knowledge.folders.highlightsNote(entry.file) }
        library.reveal = { [weak self] url in self?.knowledge.platform.reveal(url) }
        focus.highlightsChanged = { [weak self] in
            guard let self else { return }
            library.invalidate(visible: self.tab == .saved && self.readingList.showingHighlights)
        }
    }

    /// Focus reading for a highlighted item, keyed as when it was highlighted: a feed item from the feed's markup (or
    /// its kept text), a mail from the store's copy, a Reading list row from its kept text.
    func openHighlighted(_ entry: HighlightEntry) {
        let ts = Int(entry.date.timeIntervalSince1970)
        let writer = entry.author.isEmpty ? entry.source : entry.author
        let library = readingList.highlights
        let parts = entry.key.split(separator: ":")
        if parts.count == 3, parts[0] == "feed", let itemID = Int64(parts[2]) {
            let reading = MailItem(id: -itemID, mid: entry.key, from: writer, subject: entry.title, ts: ts, inbox: false, kind: .content,
                                   snippet: ReadableText.clean(library.keptText(entry.key) ?? ""))
            focus.open(reading, html: social.articleHTML(itemID))
            return
        }
        let mailID = entry.mailID ?? (parts.count == 2 && parts[0] == "mail" ? Int64(parts[1]) : nil)
        if let id = mailID {
            let item = mail.items.first { $0.id == id }
                ?? MailItem(id: id, mid: entry.key, from: writer, subject: entry.title, ts: ts, inbox: false, kind: .content,
                            snippet: ReadableText.clean(library.keptText(entry.key) ?? ""))
            focus.open(item, html: mail.body(item), highlightKey: entry.key)
            return
        }
        let reading = MailItem(id: -1, mid: entry.key, from: writer, subject: entry.title, ts: ts, inbox: false, kind: .content,
                               snippet: ReadableText.clean(library.keptText(entry.key) ?? ""))
        focus.open(reading, html: nil)
    }
}
