// The web links in mailing-list mail, kept beside the mail (5 December 2026). Feeds marks an item "already covered"
// when a newsletter in your mail linked to it. The links were read from the mail's full text each time, and that text
// is pruned once the mail leaves the inbox, so archiving a newsletter made Feeds forget what it had covered. The links
// are now kept in `newsletter_link` when the text is read, and at the latest just before `pruneBodies` removes it.

import Foundation
import GRDB

extension CounterphaseStore {
    static let webLink = try! NSRegularExpression(pattern: #"https?://[^\s<>"'()\[\]]+"#, options: [.caseInsensitive])

    /// The http(s) links in a text, in order, without trailing punctuation.
    public static func webLinks(in text: String) -> [String] {
        let ns = text as NSString
        return webLink.matches(in: text, range: NSRange(location: 0, length: ns.length)).map {
            var s = ns.substring(with: $0.range)
            while let last = s.last, ".,;:!?".contains(last) { s.removeLast() }
            return s
        }
    }

    /// Links kept per mail at most, and the longest link kept.
    static let newsletterLinkCap = 300, newsletterLinkLength = 2000

    /// Keeps the links of every mailing-list mail that has its text and no links kept yet. Returns how many mails were
    /// read. Inside a write.
    @discardableResult
    static func noteNewsletterLinks(_ db: Database) throws -> Int {
        let rows = try Row.fetchAll(db, sql: """
            SELECT b.msg_id, b.text FROM body b JOIN message m ON m.id = b.msg_id
            WHERE m.list_id IS NOT NULL AND TRIM(m.list_id) <> '' AND b.text IS NOT NULL AND b.text <> ''
              AND NOT EXISTS (SELECT 1 FROM newsletter_link k WHERE k.msg_id = b.msg_id)
            """)
        for r in rows {
            let id: Int64 = r["msg_id"]
            var seen = Set<String>()
            let links = webLinks(in: r["text"] ?? "").filter { $0.count <= newsletterLinkLength && seen.insert($0).inserted }
            for link in links.isEmpty ? [""] : Array(links.prefix(newsletterLinkCap)) {
                try db.execute(sql: "INSERT OR IGNORE INTO newsletter_link(msg_id, link) VALUES (?, ?)", arguments: [id, link])
            }
        }
        return rows.count
    }

    /// Whether some mailing-list mail has its text and no links kept yet (a read, so asking writes nothing).
    static func hasUnreadNewsletterLinks(_ db: Database) throws -> Bool {
        try Bool.fetchOne(db, sql: """
            SELECT EXISTS (SELECT 1 FROM body b JOIN message m ON m.id = b.msg_id
              WHERE m.list_id IS NOT NULL AND TRIM(m.list_id) <> '' AND b.text IS NOT NULL AND b.text <> ''
                AND NOT EXISTS (SELECT 1 FROM newsletter_link k WHERE k.msg_id = b.msg_id))
            """) ?? false
    }

    /// The links in mailing-list mail dated at or after `since` that is still mail (`liveMail`: a copy outside Trash
    /// and Junk, not hidden here), whether or not its text is still held. Mail whose text has not been read for links
    /// yet is read first; when there is none nothing is written.
    public static func newsletterLinks(_ db: any DatabaseWriter, since: Int64) throws -> [String] {
        if try db.read(hasUnreadNewsletterLinks) { try db.write { _ = try noteNewsletterLinks($0) } }
        return try db.read { db in
            try String.fetchAll(db, sql: """
                SELECT DISTINCT k.link FROM newsletter_link k JOIN message m ON m.id = k.msg_id
                WHERE k.link <> '' AND m.ts >= ? AND m.list_id IS NOT NULL AND TRIM(m.list_id) <> '' AND \(liveMail)
                """, arguments: [since])
        }
    }
}
