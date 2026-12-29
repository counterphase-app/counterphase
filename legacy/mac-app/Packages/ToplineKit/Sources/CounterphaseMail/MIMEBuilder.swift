// Shared MIME message body builder for `ReplyBuilder` and `NewMessageBuilder`.
// Produces 7-bit clean CRLF bodies:
//   - plain text only: text/plain (quoted-printable)
//   - rich text: multipart/alternative (text/plain + text/html, quoted-printable)
//   - inline images / GIFs: multipart/related wrapping the alternative + CID base64 parts
//   - file attachments: multipart/mixed wrapping the body + attachment base64 parts

import CounterphaseStore
import Foundation

/// A file attachment or inline image/GIF carried by an outgoing message.
public struct OutgoingAttachment: Sendable, Hashable, Identifiable {
    public static let maxTotalBytes = 25 * 1024 * 1024

    public var id: UUID
    public var filename: String
    public var mimeType: String
    public var data: Data
    /// Non-nil for inline images/GIFs referenced from HTML via `cid:<contentID>`.
    public var contentID: String?

    public init(id: UUID = UUID(), filename: String, mimeType: String, data: Data, contentID: String? = nil) {
        self.id = id
        self.filename = filename
        self.mimeType = mimeType
        self.data = data
        self.contentID = contentID
    }
}

public enum MIMEBuilder {
    public struct Part {
        public var headers: [String]
        public var body: String
    }

    /// Builds the MIME headers (starting with Content-Type) and CRLF-delimited body for any combination
    /// of plain text, optional HTML, optional inline images/GIFs, and optional file attachments.
    public static func build(plain: String,
                             html: String?,
                             inlineImages: [OutgoingAttachment],
                             attachments: [OutgoingAttachment],
                             makeBoundary: () -> String) -> Part {
        let contentPart = buildContentPart(plain: plain, html: html, inlineImages: inlineImages, makeBoundary: makeBoundary)
        guard !attachments.isEmpty else { return contentPart }

        let mixedBoundary = makeBoundary()
        var sections: [String] = []
        sections.append(renderSubpart(headers: contentPart.headers, body: contentPart.body))
        for file in attachments {
            let safeName = safeHeaderFilename(file.filename)
            let mime = safeMimeType(file.mimeType)
            let headers = [
                "Content-Type: \(mime); name=\"\(safeName)\"",
                "Content-Disposition: attachment; filename=\"\(safeName)\"",
                "Content-Transfer-Encoding: base64",
            ]
            sections.append(renderSubpart(headers: headers, body: base64Lines(file.data)))
        }
        let body = sections.map { "--\(mixedBoundary)\r\n" + $0 }.joined(separator: "\r\n") + "\r\n--\(mixedBoundary)--\r\n"
        return Part(headers: ["Content-Type: multipart/mixed; boundary=\"\(mixedBoundary)\""], body: body)
    }

    private static func buildContentPart(plain: String,
                                         html: String?,
                                         inlineImages: [OutgoingAttachment],
                                         makeBoundary: () -> String) -> Part {
        let altPart: Part
        if let html, !html.isEmpty {
            let altBoundary = makeBoundary()
            let plainSection = renderSubpart(
                headers: ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable"],
                body: ReplyBuilder.quotedPrintable(plain)
            )
            let htmlSection = renderSubpart(
                headers: ["Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: quoted-printable"],
                body: ReplyBuilder.quotedPrintable(html)
            )
            let body = "--\(altBoundary)\r\n\(plainSection)\r\n--\(altBoundary)\r\n\(htmlSection)\r\n--\(altBoundary)--\r\n"
            altPart = Part(headers: ["Content-Type: multipart/alternative; boundary=\"\(altBoundary)\""], body: body)
        } else {
            altPart = Part(
                headers: ["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable"],
                body: ReplyBuilder.quotedPrintable(plain)
            )
        }

        let validInline = inlineImages.filter { $0.contentID != nil && !($0.contentID?.isEmpty ?? true) }
        guard !validInline.isEmpty else { return altPart }

        let relBoundary = makeBoundary()
        var sections = [renderSubpart(headers: altPart.headers, body: altPart.body)]
        for img in validInline {
            let safeName = safeHeaderFilename(img.filename)
            let mime = safeMimeType(img.mimeType)
            let cid = safeContentID(img.contentID ?? UUID().uuidString.lowercased())
            let headers = [
                "Content-Type: \(mime); name=\"\(safeName)\"",
                "Content-ID: <\(cid)>",
                "Content-Disposition: inline; filename=\"\(safeName)\"",
                "Content-Transfer-Encoding: base64",
            ]
            sections.append(renderSubpart(headers: headers, body: base64Lines(img.data)))
        }
        let body = sections.map { "--\(relBoundary)\r\n" + $0 }.joined(separator: "\r\n") + "\r\n--\(relBoundary)--\r\n"
        return Part(headers: ["Content-Type: multipart/related; boundary=\"\(relBoundary)\""], body: body)
    }

    private static func renderSubpart(headers: [String], body: String) -> String {
        headers.joined(separator: "\r\n") + "\r\n\r\n" + body
    }

    public static func base64Lines(_ data: Data) -> String {
        data.base64EncodedString(options: [.lineLength76Characters, .endLineWithCarriageReturn, .endLineWithLineFeed])
    }

    public static func safeHeaderFilename(_ name: String) -> String {
        let cleaned = name.unicodeScalars.filter { $0.value >= 32 && $0.value != 127 && $0 != "\"" && $0 != "\\" }
        let s = String(String.UnicodeScalarView(cleaned)).trimmingCharacters(in: .whitespacesAndNewlines)
        return s.isEmpty ? "attachment" : String(s.prefix(180))
    }

    public static func safeMimeType(_ mime: String) -> String {
        let cleaned = mime.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if cleaned.wholeMatch(of: /[a-z0-9.+-]+\/[a-z0-9.+-]+/) != nil { return cleaned }
        return "application/octet-stream"
    }

    public static func safeContentID(_ cid: String) -> String {
        let cleaned = cid.unicodeScalars.filter { (33...126).contains($0.value) && $0 != "<" && $0 != ">" }
        let s = String(String.UnicodeScalarView(cleaned))
        return s.isEmpty ? UUID().uuidString.lowercased() : s
    }

    public static func escapeHTML(_ text: String) -> String {
        text
            .replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
            .replacingOccurrences(of: "\"", with: "&quot;")
    }

    /// Appends a clean HTML signature block if `signature` is non-empty and not already present.
    public static func appendSignatureHTML(_ html: String, signature: String) -> String {
        let sig = signature.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sig.isEmpty, !html.contains(sig) else { return html }
        let escaped = escapeHTML(sig).replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\n", with: "<br>")
        return html + "<div style=\"margin-top:14px;color:#666;\">-- <br>\(escaped)</div>"
    }

    /// Clean HTML version of the quoted original for rich replies.
    public static func quoteBlockHTML(header: MessageHeader, quoteText: String, timeZone: TimeZone = .current) -> String {
        let who = header.fromName.isEmpty ? header.fromAddr : header.fromName
        let intro = escapeHTML("On \(ReplyBuilder.long(header.ts, timeZone)), \(ReplyBuilder.oneLine(who)) wrote:")
        let quoted = escapeHTML(String(quoteText.prefix(4000)))
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\n", with: "<br>")
        return "<div style=\"margin-top:16px;color:#666;\"><div>\(intro)</div><blockquote style=\"margin:6px 0 0 0;padding-left:12px;border-left:2px solid #ccc;\">\(quoted)</blockquote></div>"
    }
}
