// A raw message as a document the reader can show without anything leaving the Mac: render.py's `document`,
// `plain_html` and `is_rich`, plus the facts sync stores beside the raw message (kind, rich, attachment names).

import Foundation
import ToplineSources
import CounterphaseCore

public enum MessageRender {
    /// Sent inside every rendered document, ahead of the message's own markup. The reader's content rule list and
    /// navigation policy enforce the same thing again outside the page. With remote images on, the reader's image
    /// scheme is allowed too (`RemoteImages.contentSecurityPolicy`).
    public static let contentSecurityPolicy = RemoteImages.contentSecurityPolicy(remoteImages: false)

    public enum Kind: String, Sendable { case html, plain }

    public struct Document: Sendable, Equatable {
        public var html: String
        public var kind: Kind
        /// Images left out.
        public var blocked: Int
        /// Remote pictures hidden because remote images are off for this mail (what "Load" would show).
        public var hidden: Int = 0
        /// Remote pictures load through the reader's image scheme.
        public var remoteImages = false
    }

    /// What sync stores in `body` beside the raw message: `kind` ("html", "plain" or ""), `rich` (a designed mail with
    /// images or tables, shown as a miniature) and up to 20 attachment names.
    public struct BodyFacts: Sendable, Equatable {
        public var kind: String
        public var rich: Bool
        public var attachments: [String]
    }

    public static func facts(raw: Data) -> BodyFacts { facts(MailMIME.extract(raw)) }

    public static func facts(_ parts: MailParts) -> BodyFacts {
        let kind = !(parts.html ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "html"
            : !(parts.plain ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "plain" : ""
        return BodyFacts(kind: kind, rich: isRich(parts), attachments: Array(parts.attachments.prefix(20)))
    }

    /// A designed HTML mail gets a rendered miniature; plain mail gets the sender's initials.
    public static func isRich(_ parts: MailParts) -> Bool {
        guard let html = parts.html else { return false }
        return html.range(of: #"<\s*(img|table)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// A message's plain text, as sync stores it: the plain part, else the HTML part as text (7 December 2026: for
    /// conversation turns read from the mailbox on demand).
    public static func plainText(raw: Data) -> String {
        let parts = MailMIME.extract(raw)
        if let plain = parts.plain, !plain.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return MailText.plainBody(plain, isHTML: false)
        }
        return parts.html.map { MailText.plainBody($0, isHTML: true) } ?? ""
    }

    // MARK: Documents

    public static func document(raw: Data, thumbnail: Bool = false, remoteImages: Bool = false) -> Document {
        document(MailMIME.extract(raw), thumbnail: thumbnail, remoteImages: remoteImages)
    }

    /// The HTML part sanitised, or the plain part as escaped text when there is no HTML. Miniatures never load remote
    /// images.
    public static func document(_ parts: MailParts, thumbnail: Bool = false, remoteImages: Bool = false) -> Document {
        if let html = parts.html, !html.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let remote = remoteImages && !thumbnail
            // Links keep their address in the reader (a click is the reader's to handle), never in a miniature.
            let out = HTMLSanitiser.sanitise(html, cids: parts.cids, remoteImages: remote, links: !thumbnail)
            // Quoted earlier mail folds behind "•••" (our own markup, added after sanitising).
            let folded = thumbnail ? out.html : QuoteStripper.foldHTML(out.html)
            return Document(html: wrap(htmlBase + foldCSS, folded, light: true, thumbnail: thumbnail, remoteImages: remote), kind: .html,
                            blocked: out.blocked, hidden: out.hidden, remoteImages: remote)
        }
        return Document(html: plainDocument(parts.plain ?? "", thumbnail: thumbnail), kind: .plain, blocked: 0)
    }

    /// Untrusted HTML (a fragment or a whole page) sanitised and wrapped like a message's HTML part.
    public static func document(untrustedHTML html: String, thumbnail: Bool = false) -> String {
        wrap(htmlBase, HTMLSanitiser.sanitise(html, remoteImages: false, links: !thumbnail).html, light: true, thumbnail: thumbnail)
    }

    public static func plainDocument(_ text: String, thumbnail: Bool = false) -> String {
        guard !thumbnail else { return wrap(plainBase, plainHTML(text), light: false, thumbnail: true) }
        let split = QuoteStripper.split(text)
        guard split.hasFolded else { return wrap(plainBase + foldCSS, plainHTML(text), light: false, thumbnail: false) }
        var body = plainHTML(split.body)
        let rest = [split.signature, split.quote].filter { !$0.isEmpty }.joined(separator: "\n\n")
        body += "<details class=\"\(QuoteStripper.foldClass)\"><summary title=\"Show quoted text and signature\">•••</summary>"
            + plainHTML(rest) + "</details>"
        return wrap(plainBase + foldCSS, body, light: false, thumbnail: false)
    }

    /// The folded quote: a small rounded "•••" chip, as Gmail and Apple Mail show it.
    static let foldCSS = "details.ap-quote{margin:10px 0}details.ap-quote>summary{list-style:none;display:inline-block;cursor:pointer;"
        + "padding:0 9px;border-radius:9px;background:#eceef1;color:#5a6472;font:600 11px/18px -apple-system,sans-serif;letter-spacing:1px}"
        + "details.ap-quote>summary::-webkit-details-marker{display:none}details.ap-quote[open]>summary{margin-bottom:8px}"
        + "@media (prefers-color-scheme: dark){details.ap-quote>summary{background:#2c2e33;color:#a0a5ae}}"

    /// A rendered document with the dates ahead in its text made into quiet links (`InlineDateHTML`; 8 December 2026),
    /// and their style added to its head. Plain mail is set in one `<pre>`, so its text is linked; an HTML mail's code
    /// blocks never are. Anything this process did not render, or a document with no date ahead, comes back as it is.
    public static func linkingDates(_ document: String, now: Date, sent: Date?, calendar: Calendar = .current) -> String {
        guard isRendered(document), let head = document.range(of: "</head>") else { return document }
        let plain = document[..<head.lowerBound].contains(plainBase)
        let linked = InlineDateHTML.link(document, now: now, sent: sent, linkPre: plain, calendar: calendar)
        guard linked.count > 0, let at = linked.html.range(of: "</head>") else { return document }
        var out = linked.html
        out.insert(contentsOf: "<style>\(InlineDateHTML.css)</style>", at: at.lowerBound)
        return out
    }

    /// True only for documents this process rendered: they start with a marker no message can know in advance.
    public static func isRendered(_ s: String) -> Bool { s.hasPrefix(prefix) }

    /// True for a document this process rendered with remote images on: its own head (before any message markup)
    /// allows the reader's image scheme. The reader's web view serves pictures only for such a document.
    public static func loadsRemoteImages(_ s: String) -> Bool {
        guard isRendered(s), let head = s.range(of: "</head>") else { return false }
        return s[..<head.lowerBound].contains(HTMLEscape.all(RemoteImages.contentSecurityPolicy(remoteImages: true)))
    }

    static func plainHTML(_ text: String) -> String {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false)
        let body = lines.map { line -> String in
            let e = HTMLEscape.all(String(line))
            return line.drop(while: { $0 == " " || $0 == "\t" }).hasPrefix(">") ? "<span class=\"q\">\(e)</span>" : e
        }
        return "<pre>" + body.joined(separator: "\n") + "</pre>"
    }

    private static let prefix = "<!doctype html><!-- counterphase-rendered \(UUID().uuidString) -->"

    /// Messages keep their own white page, as senders designed them; plain text follows the app's appearance.
    static let htmlBase = "html{background:#fff;color:#16181c;font:14px/1.5 -apple-system,BlinkMacSystemFont,\"Helvetica Neue\",sans-serif}"
        + "body{margin:0;padding:16px 26px;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}"
        + ".ap-blocked{display:inline-block;max-width:100%;background:#eceef1;border-radius:2px;vertical-align:middle}"
        + ".ap-space{display:inline-block;max-width:100%;vertical-align:middle}"
        + ".ap-alt{color:#6b7078;font-size:12px}a{color:#2a5db0;text-decoration:underline;cursor:help}a[href]{cursor:pointer}"
    static let plainBase = "html{background:#fff;color:#1d1d1f;font:13.5px/1.6 -apple-system,BlinkMacSystemFont,\"Helvetica Neue\",sans-serif}"
        + "body{margin:0;padding:18px 26px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0;max-width:74ch}"
        + ".q{color:#6f747d}"
        + "@media (prefers-color-scheme: dark){html{background:#1c1d20;color:#d7dae0}.q{color:#7d828b}}"
    static let thumbnailCSS = "html{overflow:hidden}"

    private static func wrap(_ css: String, _ body: String, light: Bool, thumbnail: Bool, remoteImages: Bool = false) -> String {
        prefix
            + "<html><head><meta charset=\"utf-8\">"
            + "<meta http-equiv=\"Content-Security-Policy\" "
            + "content=\"\(HTMLEscape.all(RemoteImages.contentSecurityPolicy(remoteImages: remoteImages)))\">"
            + "<meta name=\"referrer\" content=\"no-referrer\">"
            + "<meta name=\"color-scheme\" content=\"\(light ? "light" : "light dark")\">"
            + "<style>\(css)\(thumbnail ? thumbnailCSS : "")</style></head><body>\(body)</body></html>"
    }
}
