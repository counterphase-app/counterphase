import Foundation
import NIOIMAP

// Plain-Swift views of an IMAP fetch for other targets in this package (Counterphase), so they need not
// import NIOIMAP. Read-only conveniences; no behaviour of IMAPSession changes.

/// One text part of a message, located by its IMAP section ("TEXT" for a single-part message, "1.2" in a tree).
package struct IMAPTextSection: Sendable, Hashable {
    package let section: String
    package let isHTML: Bool
    package let charset: String?
    package let encoding: String?

    /// Decode the bytes of this part (transfer encoding and charset).
    package func decode(_ bytes: Data) -> String {
        MailText.decodeBody(bytes, charset: charset, transferEncoding: encoding)
    }
}

extension IMAPSession.Fetch {
    /// Flags as wire strings, e.g. `\Seen`, `\Flagged`, `$Forwarded`.
    package var flagNames: [String] { (flags ?? []).map(String.init) }

    /// INTERNALDATE as a date: when the server received the message.
    package var receivedAt: Date? {
        guard let parts = internalDate?.components else { return nil }
        let date = DateComponents(timeZone: TimeZone(secondsFromGMT: parts.zoneMinutes * 60),
                                  year: parts.year, month: parts.month, day: parts.day, hour: parts.hour,
                                  minute: parts.minute, second: parts.second)
        return Calendar(identifier: .gregorian).date(from: date)
    }

    /// The text parts from BODYSTRUCTURE, in tree order, and whether the message carries attachments.
    package var textSections: (parts: [IMAPTextSection], hasAttachments: Bool) {
        let found = IMAPTextPart.inspect(structure)
        return (found.parts.map { IMAPTextSection(section: $0.section, isHTML: $0.isHTML, charset: $0.charset, encoding: $0.encoding) },
                found.hasAttachments)
    }
}

extension IMAPSession {
    /// Names of the selectable mailboxes (`LIST "" "*"`, `\Noselect` left out). Read-only by RFC 3501.
    package mutating func selectableMailboxNames() async throws -> [String] {
        try await list().filter { !$0.attributes.containsEffective(.noSelect) }
            .map { String(decoding: $0.path.name.bytes, as: UTF8.self) }
    }

    /// The selectable mailboxes with their attributes, lower-cased (`\\archive`, `\\all`, …), from the same fixed
    /// `LIST "" "*"`. Servers include RFC 6154 special-use attributes in a plain listing (iCloud, Gmail, Outlook do).
    package mutating func selectableMailboxes() async throws -> [(name: String, attributes: Set<String>)] {
        try await list().filter { !$0.attributes.containsEffective(.noSelect) }
            .map { (String(decoding: $0.path.name.bytes, as: UTF8.self), Set($0.attributes.map { String($0).lowercased() })) }
    }
}
