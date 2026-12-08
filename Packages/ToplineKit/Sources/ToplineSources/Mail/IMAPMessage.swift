import Foundation
import NIOIMAP
import ToplineCore

extension IMAPSession {
    mutating func htmlBody(uid: UInt32) async throws -> String? {
        let metadata = try await fetch([uid], attributes: "BODYSTRUCTURE")
        let structure = IMAPTextPart.inspect(metadata.first?.structure)
        guard let part = structure.parts.first(where: \.isHTML),
              let body = try await fetch([uid], attributes: "BODY.PEEK[\(part.section)]").first,
              !body.literal.isEmpty else { return nil }
        return MailText.decodeBody(body.literal, charset: part.charset, transferEncoding: part.encoding)
    }

    mutating func summaries(_ uids: [UInt32], validity: UInt32) async throws -> [(UInt32, MailSummary)] {
        let attributes = "FLAGS INTERNALDATE ENVELOPE BODYSTRUCTURE "
            + "BODY.PEEK[HEADER.FIELDS (MESSAGE-ID REFERENCES IN-REPLY-TO LIST-ID LIST-UNSUBSCRIBE)]<0.16384>"
        let metadata = try await fetch(uids, attributes: attributes)
        var results: [UInt32: MailSummary] = [:]
        var parts: [String: [UInt32: IMAPTextPart]] = [:]
        for message in metadata {
            guard let uid = message.uid, let envelope = message.envelope, let flags = message.flags,
                  !flags.contains(.deleted) else { continue }
            let headers = MailText.headers(String(decoding: message.literal, as: UTF8.self))
            let fallback = flags.map(String.init).first(where: IMAPIdentity.isFallback)
                ?? IMAPIdentity.fallback(validity: validity, uid: uid)
            let structure = IMAPTextPart.inspect(message.structure)
            if let part = structure.parts.first(where: { !$0.isHTML }) ?? structure.parts.first {
                parts[part.section, default: [:]][uid] = part
            }
            results[uid] = MailSummary(
                backendID: fallback,
                messageID: message.messageID ?? headers["message-id"].flatMap { MailText.messageIDs(in: $0).first },
                references: MailText.messageIDs(in: headers["references"] ?? ""),
                inReplyTo: MailText.messageIDs(in: headers["in-reply-to"] ?? envelope.inReplyTo.map(String.init) ?? "").first,
                author: Self.people(envelope.from).first,
                recipients: Self.people(envelope.to + envelope.cc),
                subject: MailText.decodeHeader(envelope.subject.map { String(decoding: $0.readableBytesView, as: UTF8.self) } ?? ""),
                timestamp: Self.date(sent: envelope.date, received: message.internalDate),
                receivedAt: message.internalDate.flatMap(Self.date(received:)),
                listID: headers["list-id"], listUnsubscribe: headers["list-unsubscribe"],
                isSeen: flags.contains(.seen), isFlagged: flags.contains(.flagged),
                hasAttachments: structure.hasAttachments
            )
        }
        for (section, byUID) in parts.sorted(by: { $0.key < $1.key }) {
            // The encoded prefix is independently bounded. PEEK preserves the remote read state.
            let wireLimit = 128 * 1024
            let bodies = try await fetch(byUID.keys.sorted(), attributes: "BODY.PEEK[\(section)]<0.\(wireLimit)>")
            for body in bodies {
                guard let uid = body.uid, let part = byUID[uid], !body.literal.isEmpty else { continue }
                let text = MailText.decodeBody(body.literal, charset: part.charset, transferEncoding: part.encoding)
                results[uid]?.body = MailText.plainBody(text, isHTML: part.isHTML)
            }
        }
        return results.sorted(by: { $0.key < $1.key }).map { ($0.key, $0.value) }
    }

    private static func people(_ values: [EmailAddressListElement]) -> [Person] {
        values.flatMap { value -> [EmailAddress] in
            switch value {
            case .singleAddress(let address): [address]
            case .group(let group): group.children
            }
        }.compactMap { value in
            guard let mailbox = value.mailbox, let host = value.host else { return nil }
            let address = [mailbox, host].map { String(decoding: $0.readableBytesView, as: UTF8.self) }.joined(separator: "@")
            let name = value.personName.map { MailText.decodeHeader(String(decoding: $0.readableBytesView, as: UTF8.self)) }
            return Person(name: name, address: address)
        }
    }

    private static func date(sent: InternetMessageDate?, received: ServerMessageDate?) -> Date {
        if let sent {
            let text = String(sent).replacing(/\s*\([^()]*\)\s*$/, with: "")
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            for format in ["EEE, d MMM yyyy HH:mm:ss Z", "d MMM yyyy HH:mm:ss Z",
                           "EEE, d MMM yyyy HH:mm Z", "d MMM yyyy HH:mm Z"] {
                formatter.dateFormat = format
                if let date = formatter.date(from: text) { return date }
            }
        }
        return received.flatMap(date(received:)) ?? Date(timeIntervalSince1970: 0)
    }

    /// INTERNALDATE: when the server received the message.
    private static func date(received: ServerMessageDate) -> Date? {
        let parts = received.components
        let date = DateComponents(timeZone: TimeZone(secondsFromGMT: parts.zoneMinutes * 60),
                                  year: parts.year, month: parts.month, day: parts.day, hour: parts.hour,
                                  minute: parts.minute, second: parts.second)
        return Calendar(identifier: .gregorian).date(from: date)
    }
}

extension IMAPSession.Fetch {
    var messageID: String? {
        envelope?.messageID.map(String.init).flatMap { MailText.messageIDs(in: $0).first }
    }
}

struct IMAPTextPart {
    let section: String
    let isHTML: Bool
    let charset: String?
    let encoding: String?

    static func inspect(_ wrapped: MessageAttribute.BodyStructure?) -> (parts: [Self], hasAttachments: Bool) {
        guard case .valid(let tree) = wrapped else { return ([], false) }
        return inspect(tree, path: [], inRelated: false)
    }

    /// `inRelated`: the part sits in a multipart/related container, where Content-ID parts are the
    /// HTML body's embedded images (logos, signatures), not attachments.
    private static func inspect(_ tree: BodyStructure, path: [Int], inRelated: Bool) -> (parts: [Self], hasAttachments: Bool) {
        switch tree {
        case .multipart(let container):
            if container.extension?.dispositionAndLanguage?.disposition?.kind.rawValue.lowercased() == "attachment" {
                return ([], true)
            }
            var parts: [Self] = []
            var hasAttachments = false
            let related = String(container.mediaSubtype).lowercased() == "related"
            for (index, child) in container.parts.enumerated() {
                let result = inspect(child, path: path + [index + 1], inRelated: related)
                parts += result.parts
                hasAttachments = hasAttachments || result.hasAttachments
            }
            return (parts, hasAttachments)
        case .singlepart(let part):
            let disposition = part.extension?.dispositionAndLanguage?.disposition
            let dispositionKind = disposition?.kind.rawValue.lowercased()
            var isText = false
            if case .text = part.kind { isText = true }
            if !isText, inRelated, part.fields.id != nil, dispositionKind != "attachment" { return ([], false) }
            if dispositionKind == "attachment" || disposition?.filename != nil
                || part.fields.parameters.keys.contains(where: { $0.lowercased() == "name" }) {
                return ([], true)
            }
            guard case .text(let text) = part.kind else { return ([], true) }
            let subtype = String(text.mediaSubtype).lowercased()
            guard subtype == "plain" || subtype == "html" else { return ([], false) }
            let section = path.isEmpty ? "TEXT" : path.map(String.init).joined(separator: ".")
            let charset = part.fields.parameters.first { $0.key.lowercased() == "charset" }?.value
            return ([Self(section: section, isHTML: subtype == "html", charset: charset,
                          encoding: part.fields.encoding.map(String.init))], false)
        }
    }
}

enum IMAPIdentity {
    static func fallback(validity: UInt32, uid: UInt32) -> String { "topline-uid-\(validity)-\(uid)" }

    static func isFallback(_ value: String) -> Bool { fallbackParts(value) != nil }

    static func fallbackParts(_ value: String) -> (validity: UInt32, uid: UInt32)? {
        guard let match = value.lowercased().wholeMatch(of: /topline-uid-([0-9]+)-([0-9]+)/),
              let validity = UInt32(match.1), let uid = UInt32(match.2), validity > 0, uid > 0 else { return nil }
        return (validity, uid)
    }
}
