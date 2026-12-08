// A reply as an RFC 5322 message. Port of tools/nc/nclib/actions.py `my_address` and `build_reply`.
// Pure: the writer supplies the stored header, body text and known sending addresses. Nothing here sends: the same
// message is saved to Drafts, or (Send, 2 December 2026) handed to the SMTP submitter as `transmit` with its envelope.

import CounterphaseStore
import Foundation

public struct ReplyDraft: Sendable, Hashable {
    /// RFC 5322 bytes with CRLF line ends, 7-bit (quoted-printable body, encoded-word subject). Keeps the Bcc line: this
    /// is the copy for Drafts and for Sent.
    public var raw: Data
    /// The same message without the Bcc line: the bytes SMTP transmits, so Bcc recipients stay hidden.
    public var transmit: Data
    /// Everyone the message goes to (To, Cc and Bcc), for the SMTP envelope.
    public var envelope: [String]
    /// The draft's own Message-ID, lower case, no brackets.
    public var mid: String
    public var from: String
    public var to: String
    public var subject: String
}

/// What the composer asks for. Nil fields take the plain reply's defaults (the sender, "Re: subject").
public struct ReplyRequest: Sendable, Hashable {
    public var text: String
    public var to: [String]?
    public var cc: [String]
    public var bcc: [String]
    public var subject: String?
    /// Added once below the text ("-- " and the signature), unless the text already carries it.
    public var signature: String
    /// Optional sending account override (nil uses the receiving account or its Settings "Reply from" default).
    public var fromAccountID: String?
    /// Optional sending address within the chosen sending account (nil picks from that account's known addresses).
    public var fromAddress: String?
    /// Optional HTML body (rich formatting, links, inline CID images). When nil and no attachments, sends plain text only.
    public var html: String?
    /// File attachments carried with the reply.
    public var attachments: [OutgoingAttachment]
    /// Inline images/GIFs referenced by `cid:` in `html`.
    public var inlineImages: [OutgoingAttachment]

    public init(text: String, to: [String]? = nil, cc: [String] = [], bcc: [String] = [], subject: String? = nil, signature: String = "",
                fromAccountID: String? = nil, fromAddress: String? = nil,
                html: String? = nil, attachments: [OutgoingAttachment] = [], inlineImages: [OutgoingAttachment] = []) {
        self.text = text; self.to = to; self.cc = cc; self.bcc = bcc; self.subject = subject; self.signature = signature
        self.fromAccountID = fromAccountID; self.fromAddress = fromAddress
        self.html = html; self.attachments = attachments; self.inlineImages = inlineImages
    }

    /// The text with the signature added once.
    public var signedText: String {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let sig = signature.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sig.isEmpty, !body.contains(sig) else { return body }
        return body + "\n\n-- \n" + sig
    }
}

public enum ReplyBuilder {
    /// Who a reply goes to. Reply: the Reply-To address, else the sender. Reply all: that, plus everyone else on To, and
    /// Cc as Cc; never one of your own addresses, never twice (case-insensitive). Mail you sent yourself replies to its
    /// recipients instead.
    public static func recipients(header: MessageHeader, known: [String], all: Bool) -> (to: [String], cc: [String]) {
        let mine = Set(known.map { $0.lowercased() })
        func addrs(_ s: String) -> [String] {
            s.split(whereSeparator: { $0 == " " || $0 == "," || $0 == ";" }).map {
                $0.trimmingCharacters(in: CharacterSet(charactersIn: "<>")).lowercased()
            }.filter(isAddress)
        }
        var seen = Set<String>()
        func keep(_ list: [String]) -> [String] {
            list.filter { !mine.contains($0) && seen.insert($0).inserted }
        }
        let primary = addrs(header.replyTo).first ?? addrs(header.fromAddr).first
        let fromMe = primary.map(mine.contains) ?? false
        if fromMe {
            var to = keep(addrs(header.toAddrs))
            if to.isEmpty {
                // Cross-account mail between two of your own addresses (or note to self):
                // reply to the sender address so To is never left blank.
                if let primary { to = [primary] }
                else if let firstTo = addrs(header.toAddrs).first { to = [firstTo] }
            }
            return (to, all ? keep(addrs(header.ccAddrs)) : [])
        }
        var to = keep(primary.map { [$0] } ?? [])
        guard all else { return (to, []) }
        to += keep(addrs(header.toAddrs))
        return (to, keep(addrs(header.ccAddrs)))
    }

    /// True when Reply all would reach someone Reply does not.
    public static func canReplyAll(header: MessageHeader, known: [String]) -> Bool {
        let one = recipients(header: header, known: known, all: false)
        let all = recipients(header: header, known: known, all: true)
        return all.to.count + all.cc.count > one.to.count + one.cc.count
    }

    /// "Re: subject", without stacking a second "Re:".
    public static func replySubject(_ subject: String) -> String {
        let s = oneLine(subject)
        return s.firstMatch(of: /^\s*[Rr][Ee]\s*:/) != nil ? s : "Re: " + s
    }

    /// The address to answer from: the one the mail was sent to, if it is one he sends from; else the most used one.
    public static func myAddress(header: MessageHeader, known: [String]) throws -> String {
        let mine = known.map { $0.lowercased() }.filter(isAddress)
        for a in (header.toAddrs + " " + header.ccAddrs).split(separator: " ").map({ $0.lowercased() }) where mine.contains(a) {
            return a
        }
        guard let first = mine.first else { throw MailWriteError.noSendingAddress }
        return first
    }

    /// Build the reply. `quoteText` is the stored plain text (or the snippet when there is none).
    public static func build(header: MessageHeader, quoteText: String, text: String, known: [String], now: Date,
                             timeZone: TimeZone = .current, makeID: () -> String = { UUID().uuidString.lowercased() }) throws -> ReplyDraft {
        try build(header: header, quoteText: quoteText, request: ReplyRequest(text: text), known: known, now: now, timeZone: timeZone,
                  makeID: makeID)
    }

    /// Build the reply the composer asked for: its recipients (each checked), Cc and Bcc, and an edited subject. The
    /// original is quoted below the text, and In-Reply-To/References keep it in the conversation.
    public static func build(header: MessageHeader, quoteText: String, request: ReplyRequest, known: [String], now: Date,
                             timeZone: TimeZone = .current, makeID: () -> String = { UUID().uuidString.lowercased() }) throws -> ReplyDraft {
        let hasText = !request.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard hasText || !request.attachments.isEmpty || !request.inlineImages.isEmpty else { throw MailWriteError.emptyReply }
        let text = request.signedText
        let from: String
        if let askedFrom = request.fromAddress?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !askedFrom.isEmpty {
            let mine = Set(known.map { $0.lowercased() }.filter(isAddress))
            guard isAddress(askedFrom), mine.contains(askedFrom) else { throw MailWriteError.noSendingAddress }
            from = askedFrom
        } else {
            from = try myAddress(header: header, known: known)
        }
        func clean(_ list: [String]) -> [String] {
            var seen = Set<String>()
            return list.map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " <>,;")).lowercased() }
                .filter { isAddress($0) && seen.insert($0).inserted }
        }
        let toList: [String]
        if let asked = request.to {
            toList = clean(asked)
            guard toList.count == asked.filter({ !$0.trimmingCharacters(in: .whitespaces).isEmpty }).count else {
                throw MailWriteError.noReplyAddress
            }
        } else {
            toList = clean([(header.replyTo.split(separator: " ").first.map(String.init) ?? header.fromAddr)])
        }
        guard let to = toList.first, isAddress(to) else { throw MailWriteError.noReplyAddress }
        let cc = clean(request.cc).filter { !toList.contains($0) }
        let bcc = clean(request.bcc).filter { !toList.contains($0) && !cc.contains($0) }

        let asked = request.subject.map(oneLine) ?? ""
        let reSubject = asked.isEmpty ? replySubject(header.subject) : asked
        let domain = from.split(separator: "@").last.map(String.init) ?? "localhost"
        let mid = "\(makeID())@\(domain)".lowercased()

        var lines = [
            "From: \(from)",
            "To: \(toList.joined(separator: ", "))",
        ]
        if !cc.isEmpty { lines.append("Cc: " + cc.joined(separator: ", ")) }
        let bccLine = bcc.isEmpty ? nil : "Bcc: " + bcc.joined(separator: ", ")
        if let bccLine { lines.append(bccLine) }
        lines += [
            "Subject: " + encodeHeader(reSubject),
            "Date: " + rfc5322(now, timeZone),
            "Message-ID: <\(mid)>",
        ]
        if MailIDs.usable(header.mid) {
            lines.append("In-Reply-To: <\(header.mid)>")
            let refs = (header.refs.split(separator: " ").map(String.init) + [header.mid]).filter(MailIDs.usable).suffix(12)
            lines.append("References: " + refs.map { "<\($0)>" }.joined(separator: " "))
        }
        lines.append("MIME-Version: 1.0")

        let plainBody = "\(text.trimmingCharacters(in: .whitespacesAndNewlines))\n\n\(quoteBlock(header: header, quoteText: quoteText, timeZone: timeZone))\n"
        let fullHTML: String? = request.html.flatMap { rawHTML in
            let trimmed = rawHTML.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            let signed = MIMEBuilder.appendSignatureHTML(trimmed, signature: request.signature)
            return signed + MIMEBuilder.quoteBlockHTML(header: header, quoteText: quoteText, timeZone: timeZone)
        }
        var boundaryIndex = 0
        let part = MIMEBuilder.build(
            plain: plainBody,
            html: fullHTML,
            inlineImages: request.inlineImages,
            attachments: request.attachments,
            makeBoundary: {
                boundaryIndex += 1
                return "cp-\(boundaryIndex)-" + makeID().replacingOccurrences(of: "-", with: "")
            }
        )
        lines += part.headers
        let raw = lines.joined(separator: "\r\n") + "\r\n\r\n" + part.body
        let transmit = lines.filter { $0 != bccLine }.joined(separator: "\r\n") + "\r\n\r\n" + part.body
        return ReplyDraft(raw: Data(raw.utf8), transmit: Data(transmit.utf8), envelope: toList + cc + bcc, mid: mid, from: from,
                          to: toList.joined(separator: ", "), subject: reSubject)
    }

    /// The original as the draft quotes it, below the reply: "On 1 December 2026 at 09:30, Patricia wrote:" and the text
    /// with "> " before each line (at most 4,000 characters). The composer shows the same text, folded.
    public static func quoteBlock(header: MessageHeader, quoteText: String, timeZone: TimeZone = .current) -> String {
        let who = header.fromName.isEmpty ? header.fromAddr : header.fromName
        let quoted = String(quoteText.prefix(4000)).replacing("\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false)
            .map { "> " + $0 }.joined(separator: "\n")
        return "On \(long(header.ts, timeZone)), \(oneLine(who)) wrote:\n\(quoted)"
    }

    public static func isAddress(_ s: String) -> Bool {
        s.wholeMatch(of: /[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9.-]+/) != nil
    }

    /// No line breaks or control characters in a header value.
    static func oneLine(_ s: String) -> String {
        String(s.unicodeScalars.map { $0.value < 32 || $0.value == 127 ? " " : Character($0) })
            .split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
    }

    /// RFC 2047 encoded words when the value is not plain ASCII.
    static func encodeHeader(_ s: String) -> String {
        guard !s.unicodeScalars.allSatisfy({ (32...126).contains($0.value) }) else { return s }
        var words: [String] = []
        var chunk = ""
        for c in s {
            if (chunk + String(c)).utf8.count > 45 {
                words.append(chunk)
                chunk = ""
            }
            chunk.append(c)
        }
        if !chunk.isEmpty { words.append(chunk) }
        return words.map { "=?UTF-8?B?\(Data($0.utf8).base64EncodedString())?=" }.joined(separator: "\r\n ")
    }

    /// Quoted-printable (RFC 2045) with CRLF line ends and soft breaks at 76 characters.
    static func quotedPrintable(_ text: String) -> String {
        var out: [String] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let bytes = Array(line.utf8)
            var encoded: [String] = []
            for (i, b) in bytes.enumerated() {
                let last = i == bytes.count - 1
                if (b == 32 || b == 9) && last {
                    encoded.append(String(format: "=%02X", b))
                } else if (33...126).contains(b) && b != 61 || b == 32 || b == 9 {
                    encoded.append(String(UnicodeScalar(b)))
                } else {
                    encoded.append(String(format: "=%02X", b))
                }
            }
            var current = ""
            for piece in encoded {
                if current.count + piece.count > 75 {
                    out.append(current + "=")
                    current = ""
                }
                current += piece
            }
            out.append(current)
        }
        return out.joined(separator: "\r\n")
    }

    static func rfc5322(_ date: Date, _ tz: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = tz
        f.dateFormat = "EEE, d MMM yyyy HH:mm:ss Z"
        return f.string(from: date)
    }

    /// "1 December 2026 at 09:30", as the prototype's `%d %B %Y at %H:%M`.
    static func long(_ ts: Int, _ tz: TimeZone) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.timeZone = tz
        f.dateFormat = "dd MMMM yyyy 'at' HH:mm"
        return f.string(from: Date(timeIntervalSince1970: TimeInterval(ts)))
    }
}
