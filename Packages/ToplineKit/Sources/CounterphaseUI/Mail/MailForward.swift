// Forward (8 December 2026): ⇧F, the reader's `…` and right-click → Forward, and "forward this to Sam" in Ask. Opens
// the New message sheet with "Fwd: <subject>", the forwarded header block and the original text
// (`MailForwardBuilder`), sent from the account the mail arrived at. Review first: nothing is sent until the reader's
// own Send. Attachments are not carried over yet (the sheet says so when the mail has some).

import Foundation
import CounterphaseCore

/// One completed forward of a mail item, kept locally so the list row and email thread show who it was forwarded to.
public struct MailForwardRecord: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var itemID: Int64
    public var to: [String]
    public var at: Date
    public var note: String?

    public init(id: String = UUID().uuidString, itemID: Int64, to: [String], at: Date, note: String? = nil) {
        self.id = id
        self.itemID = itemID
        self.to = to
        self.at = at
        self.note = note
    }

    public var recipientsLine: String { to.joined(separator: ", ") }
}

/// Lightweight local persistence for forwarded-mail markers (capped at 200 entries).
public enum MailForwardStore {
    private static let key = "counterphase.mail.forwards.v1"
    private static let cap = 200

    public static func load(defaults: UserDefaults = .standard) -> [Int64: [MailForwardRecord]] {
        guard let data = defaults.data(forKey: key),
              let list = try? JSONDecoder().decode([MailForwardRecord].self, from: data) else { return [:] }
        var map: [Int64: [MailForwardRecord]] = [:]
        for rec in list { map[rec.itemID, default: []].append(rec) }
        return map
    }

    public static func save(_ map: [Int64: [MailForwardRecord]], defaults: UserDefaults = .standard) {
        let flat = map.values.flatMap { $0 }.sorted { $0.at > $1.at }.prefix(cap)
        if let data = try? JSONEncoder().encode(Array(flat)) {
            defaults.set(data, forKey: key)
        }
    }
}

extension MailViewModel {
    /// Recorded forwards for this mail item, oldest first.
    public func forwards(for itemID: Int64) -> [MailForwardRecord] {
        (forwardedRecords[itemID] ?? []).sorted { $0.at < $1.at }
    }

    /// Records a completed forward on `itemID` and persists it locally.
    public func recordForward(itemID: Int64, to: [String], note: String? = nil, at: Date? = nil) {
        guard !to.isEmpty else { return }
        let trimmedNote = note?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rec = MailForwardRecord(itemID: itemID, to: to, at: at ?? wallClock(),
                                    note: (trimmedNote?.isEmpty == false) ? trimmedNote : nil)
        var list = forwardedRecords[itemID] ?? []
        list.append(rec)
        forwardedRecords[itemID] = list
        MailForwardStore.save(forwardedRecords)
    }

    /// Extracts the user's optional intro note above the forwarded message separator.
    static func forwardIntro(from text: String) -> String? {
        guard let range = text.range(of: MailForwardBuilder.separator) else { return nil }
        let intro = text[..<range.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
        return intro.isEmpty ? nil : intro
    }

    /// Opens New message with this mail forwarded. `to` and `intro` come from Ask ("forward this to Sam saying …").
    public func startForward(_ item: MailItem, to: [String] = [], intro: String = "") {
        let ctx = replyContext(item)
        let original = forwardText(item).flatMap { $0.isEmpty ? nil : $0 } ?? item.snippet
        let toLine: String = {
            if let r = recipients(item), !r.to.isEmpty { return r.to.joined(separator: ", ") }
            return item.toLine
        }()
        let body = MailForwardBuilder.body(from: item.from, address: item.addr,
                                           date: Date(timeIntervalSince1970: TimeInterval(item.ts)),
                                           subject: item.subject, to: toLine, originalBody: original, intro: intro,
                                           timeZone: clock.calendar.timeZone)
        openNewMail(to: to, subject: MailForwardBuilder.subject(for: item.subject), text: body,
                    from: ctx?.defaultFrom, account: item.account)
        newCompose?.forwardedItemID = item.id
        if !item.files.isEmpty {
            newCompose?.notice = item.files.count == 1
                ? "The attachment isn't forwarded. Attach it again if it's needed."
                : "The \(item.files.count) attachments aren't forwarded. Attach them again if they're needed."
        }
    }

    /// The New message sheet with the text filled in, sent from `from` (or the first address of `account`) when that is
    /// one of the sending choices. Nothing is saved or sent.
    public func openNewMail(to: [String], subject: String, text: String, from: ReplyFromOption?, account: String? = nil) {
        openNewMail(to: to, subject: subject, text: text)
        guard let options = newCompose?.fromOptions, !options.isEmpty else { return }
        let pick = from.flatMap { f in
            options.first { $0.accountID == f.accountID && $0.address == f.address } ?? options.first { $0.accountID == f.accountID }
        } ?? account.flatMap { a in options.first { $0.accountID == a } }
        if let pick { setNewMailFrom(pick) }
    }
}
