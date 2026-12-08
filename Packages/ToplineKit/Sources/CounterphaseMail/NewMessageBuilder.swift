// A new message (not a reply) as RFC 5322 bytes: Share (3 December 2026) sends the item as HTML with a plain-text
// alternative (multipart/alternative, RFC 2046 §5.1.4), both quoted-printable UTF-8, so the bytes stay 7-bit for SMTP.
// Pure, like `ReplyBuilder`: the writer supplies the sending address; nothing here sends.

import CounterphaseStore
import Foundation

/// What a new message carries. `html` nil sends plain text only.
public struct NewMessageRequest: Sendable, Hashable {
    public var to: [String]
    public var cc: [String]
    public var bcc: [String]
    public var subject: String
    public var plain: String
    public var html: String?
    public var attachments: [OutgoingAttachment]
    public var inlineImages: [OutgoingAttachment]
    /// Optional sending address override within the chosen account.
    public var fromAddress: String?
    /// The Message-ID to use (without angle brackets), so the sender knows it before sending (a message to an agent is
    /// matched to its replies by it). Nil makes one.
    public var messageID: String?
    /// Threading (a message to an agent about one of its updates): the message it answers and the chain before it,
    /// without angle brackets.
    public var inReplyTo: String?
    public var references: [String]

    public init(to: [String], cc: [String] = [], bcc: [String] = [], subject: String, plain: String, html: String? = nil,
                attachments: [OutgoingAttachment] = [], inlineImages: [OutgoingAttachment] = [], fromAddress: String? = nil,
                messageID: String? = nil, inReplyTo: String? = nil, references: [String] = []) {
        self.to = to; self.cc = cc; self.bcc = bcc; self.subject = subject; self.plain = plain; self.html = html
        self.attachments = attachments; self.inlineImages = inlineImages; self.fromAddress = fromAddress
        self.messageID = messageID; self.inReplyTo = inReplyTo; self.references = references
    }

    /// Every recipient, each once.
    public var everyone: [String] { to + cc + bcc }
}

extension NewMessageRequest {
    /// A Message-ID without its angle brackets, lower case; nil when it is not one (no "@", spaces or line breaks).
    public static func cleanID(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let id = raw.trimmingCharacters(in: CharacterSet(charactersIn: " <>\t")).lowercased()
        guard id.contains("@"), !id.contains(where: { $0.isWhitespace || $0 == "<" || $0 == ">" }), id.count <= 250 else { return nil }
        return id
    }
}

public enum NewMessageBuilder {
    public static func build(_ request: NewMessageRequest, from: String, now: Date, timeZone: TimeZone = .current,
                             makeID: () -> String = { UUID().uuidString.lowercased() },
                             boundary: String? = nil) throws -> ReplyDraft {
        guard ReplyBuilder.isAddress(from) else { throw MailWriteError.noSendingAddress }
        func clean(_ list: [String]) -> [String] {
            var seen = Set<String>()
            return list.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " <>,;")).lowercased() }
                .filter { SendReadinessAddress.ok($0) && seen.insert($0).inserted }
        }
        let to = clean(request.to)
        guard !to.isEmpty, to.count == request.to.filter({ !$0.trimmingCharacters(in: .whitespaces).isEmpty }).count else {
            throw MailWriteError.invalidRecipient
        }
        let cc = clean(request.cc).filter { !to.contains($0) }
        let bcc = clean(request.bcc).filter { !to.contains($0) && !cc.contains($0) }
        let hasPlain = !request.plain.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard hasPlain || !request.attachments.isEmpty || !request.inlineImages.isEmpty else { throw MailWriteError.emptyReply }

        let subject = ReplyBuilder.oneLine(request.subject)
        let domain = from.split(separator: "@").last.map(String.init) ?? "localhost"
        let mid = NewMessageRequest.cleanID(request.messageID) ?? "\(makeID())@\(domain)".lowercased()
        var lines = ["From: \(from)", "To: \(to.joined(separator: ", "))"]
        if !cc.isEmpty { lines.append("Cc: " + cc.joined(separator: ", ")) }
        let bccLine = bcc.isEmpty ? nil : "Bcc: " + bcc.joined(separator: ", ")
        if let bccLine { lines.append(bccLine) }
        lines += ["Subject: " + ReplyBuilder.encodeHeader(subject), "Date: " + ReplyBuilder.rfc5322(now, timeZone), "Message-ID: <\(mid)>",
                  "MIME-Version: 1.0"]
        if let parent = NewMessageRequest.cleanID(request.inReplyTo) {
            lines.append("In-Reply-To: <\(parent)>")
            var refs = request.references.compactMap(NewMessageRequest.cleanID)
            if refs.last != parent { refs.append(parent) }
            lines.append("References: " + refs.suffix(20).map { "<\($0)>" }.joined(separator: " "))
        }

        var boundaryIndex = 0
        let part = MIMEBuilder.build(
            plain: request.plain,
            html: request.html,
            inlineImages: request.inlineImages,
            attachments: request.attachments,
            makeBoundary: {
                boundaryIndex += 1
                if boundaryIndex == 1, let boundary { return boundary }
                return "cp-" + (boundaryIndex > 1 ? "\(boundaryIndex)-" : "") + makeID().replacingOccurrences(of: "-", with: "")
            }
        )
        lines += part.headers
        let raw = lines.joined(separator: "\r\n") + "\r\n\r\n" + part.body
        let transmit = lines.filter { $0 != bccLine }.joined(separator: "\r\n") + "\r\n\r\n" + part.body
        return ReplyDraft(raw: Data(raw.utf8), transmit: Data(transmit.utf8), envelope: to + cc + bcc, mid: mid, from: from,
                          to: to.joined(separator: ", "), subject: subject)
    }
}
