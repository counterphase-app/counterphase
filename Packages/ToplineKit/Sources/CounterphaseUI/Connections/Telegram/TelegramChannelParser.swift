// R3-C: a Telegram public channel from its web preview (https://t.me/s/<channel>), parsed in pure Swift. No scripts
// run and nothing else on the page is fetched (images, avatars and embeds stay on Telegram's servers). Posts become
// `FeedEntry` values, so they take the same path as any feed item (floor, gist, tiers).

import Foundation

public enum TelegramChannelParser {
    /// Parses the preview page. Throws `notAFeed` when the page is not a channel preview (private channels and
    /// accounts redirect to a plain profile page without posts or the channel header).
    public static func parse(_ data: Data, channel: String) throws -> ParsedFeed {
        guard let html = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) else {
            throw FeedParseError.malformed("unreadable page")
        }
        return try parse(html, channel: channel)
    }

    public static func parse(_ html: String, channel: String) throws -> ParsedFeed {
        let header = MiniHTML.elements(withClass: "tgme_channel_info_header_title", in: html).first
        let messages = MiniHTML.elements(withClass: "tgme_widget_message", in: html)
        guard header != nil || !messages.isEmpty else { throw FeedParseError.notAFeed }
        let title = header.map { FeedParser.plain(String(html[$0.inner])) } ?? ""
        let creator = title.isEmpty ? "@\(channel)" : title
        let entries = messages.compactMap { entry(html, $0, channel: channel, creator: creator) }
        return ParsedFeed(title: title, link: "https://t.me/\(channel)", entries: entries)
    }

    static func entry(_ html: String, _ e: MiniHTML.Element, channel: String, creator: String) -> FeedEntry? {
        guard let post = e.attributes["data-post"], !post.isEmpty else { return nil }
        var body = String(html[e.inner])
        // A reply's quoted message carries its own text block; drop it so the post's own text is read.
        for reply in MiniHTML.elements(withClass: "tgme_widget_message_reply", in: body).reversed() { body.removeSubrange(reply.outer) }

        let forwardedFrom = MiniHTML.elements(withClass: "tgme_widget_message_forwarded_from_name", in: body).first
            .map { FeedParser.plain(String(body[$0.inner])) }
        let text = MiniHTML.elements(withClass: "tgme_widget_message_text", in: body).first
            .map { FeedParser.plain(String(body[$0.inner])) } ?? ""
        let media = mediaLabel(body)

        var published: Date?
        if let time = MiniHTML.elements(withTag: "time", in: body).last, let dt = time.attributes["datetime"] {
            published = FeedParser.date(dt)
        }
        let link = "https://t.me/\(post)"

        var full = text
        if full.isEmpty, let media { full = media }
        if let forwardedFrom, !forwardedFrom.isEmpty { full = "Forwarded from \(forwardedFrom). " + full }
        guard !full.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }   // service messages (pinned, joined)

        let title: String
        if !text.isEmpty {
            title = headline(text)
        } else {
            title = (media ?? "Post") + " from \(creator)"
        }
        return FeedEntry(guid: post, title: title, link: link, author: creator, published: published, text: full)
    }

    /// What a post without text carries.
    static func mediaLabel(_ body: String) -> String? {
        if let poll = MiniHTML.elements(withClass: "tgme_widget_message_poll_question", in: body).first {
            return "Poll: " + FeedParser.plain(String(body[poll.inner]))
        }
        if let doc = MiniHTML.elements(withClass: "tgme_widget_message_document_title", in: body).first {
            return "File: " + FeedParser.plain(String(body[doc.inner]))
        }
        let kinds: [(String, String)] = [
            ("tgme_widget_message_video_player", "Video"), ("tgme_widget_message_roundvideo_player", "Video message"),
            ("tgme_widget_message_voice_player", "Voice message"), ("tgme_widget_message_photo_wrap", "Photo"),
            ("tgme_widget_message_sticker_wrap", "Sticker"), ("tgme_widget_message_location_wrap", "Location"),
            ("tgme_widget_message_link_preview", "Link"),
        ]
        for (cls, label) in kinds where !MiniHTML.elements(withClass: cls, in: body).isEmpty { return label }
        return nil
    }

    /// The first sentence or line, at most 110 characters, cut at a word.
    static func headline(_ text: String) -> String {
        var s = text
        for stop in [". ", "! ", "? "] {
            if let r = s.range(of: stop), s.distance(from: s.startIndex, to: r.lowerBound) >= 20 {
                s = String(s[..<r.lowerBound]) + String(stop.first!)
                break
            }
        }
        guard s.count > 110 else { return s }
        let cut = s.prefix(110)
        let word = cut.lastIndex(of: " ").map { cut[..<$0] } ?? cut
        return word.trimmingCharacters(in: .whitespaces) + "…"
    }
}

// MARK: - A minimal HTML element finder

/// Finds elements by class token or tag name and their balanced extent. Enough for Telegram's server-rendered preview;
/// not a general HTML parser (no scripts, no entities in attribute names, no CDATA).
enum MiniHTML {
    struct Element {
        var tag: String
        var attributes: [String: String]
        /// From `<tag` to the end of its closing tag (or the start tag alone when it never closes).
        var outer: Range<String.Index>
        /// Between the start tag's `>` and the closing tag.
        var inner: Range<String.Index>
    }

    static let voidTags: Set<String> = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]

    static func elements(withClass token: String, in html: String) -> [Element] {
        var out: [Element] = []
        var from = html.startIndex
        while let hit = html.range(of: token, range: from..<html.endIndex) {
            from = hit.upperBound
            guard let open = html[..<hit.lowerBound].lastIndex(of: "<"),
                  html[open..<hit.lowerBound].firstIndex(of: ">") == nil,
                  let start = startTag(html, at: open),
                  (start.attributes["class"] ?? "").split(whereSeparator: \.isWhitespace).contains(where: { $0 == token })
            else { continue }
            let e = close(html, start)
            out.append(e)
            from = e.inner.lowerBound   // nested matches are still found (a message inside a wrap)
            if from <= hit.lowerBound { from = hit.upperBound }
        }
        return out
    }

    static func elements(withTag tag: String, in html: String) -> [Element] {
        var out: [Element] = []
        var from = html.startIndex
        while let hit = html.range(of: "<" + tag, options: .caseInsensitive, range: from..<html.endIndex) {
            from = hit.upperBound
            if let start = startTag(html, at: hit.lowerBound), start.tag == tag { out.append(close(html, start)) }
        }
        return out
    }

    struct StartTag { var tag: String; var attributes: [String: String]; var range: Range<String.Index> }

    /// Parses `<tag a="b" c='d' e>` at `open`.
    static func startTag(_ html: String, at open: String.Index) -> StartTag? {
        var i = html.index(after: open)
        var name = ""
        while i < html.endIndex, html[i].isLetter || html[i].isNumber { name.append(html[i]); i = html.index(after: i) }
        guard !name.isEmpty else { return nil }
        var attrs: [String: String] = [:]
        while i < html.endIndex {
            while i < html.endIndex, html[i].isWhitespace || html[i] == "/" { i = html.index(after: i) }
            guard i < html.endIndex else { return nil }
            if html[i] == ">" {
                return StartTag(tag: name.lowercased(), attributes: attrs, range: open..<html.index(after: i))
            }
            var key = ""
            while i < html.endIndex, !html[i].isWhitespace, !"=>/".contains(html[i]) { key.append(html[i]); i = html.index(after: i) }
            var value = ""
            if i < html.endIndex, html[i] == "=" {
                i = html.index(after: i)
                if i < html.endIndex, html[i] == "\"" || html[i] == "'" {
                    let q = html[i]
                    i = html.index(after: i)
                    while i < html.endIndex, html[i] != q { value.append(html[i]); i = html.index(after: i) }
                    if i < html.endIndex { i = html.index(after: i) }
                } else {
                    while i < html.endIndex, !html[i].isWhitespace, html[i] != ">" { value.append(html[i]); i = html.index(after: i) }
                }
            }
            if key.isEmpty { i = html.index(after: i); continue }
            attrs[key.lowercased()] = FeedParser.decodeEntities(value)
        }
        return nil
    }

    /// The element's extent: same-name tags are counted so nested `<div>`s close at the right place.
    static func close(_ html: String, _ start: StartTag) -> Element {
        let tagEnd = start.range.upperBound
        let selfClosing = html[start.range].hasSuffix("/>")
        if voidTags.contains(start.tag) || selfClosing {
            return Element(tag: start.tag, attributes: start.attributes, outer: start.range, inner: tagEnd..<tagEnd)
        }
        var depth = 1
        var i = tagEnd
        let openToken = "<" + start.tag, closeToken = "</" + start.tag
        while i < html.endIndex, let lt = html[i...].firstIndex(of: "<") {
            let rest = html[lt...]
            if rest.prefix(closeToken.count).lowercased() == closeToken, boundary(rest, closeToken.count) {
                depth -= 1
                if depth == 0 {
                    let end = rest.firstIndex(of: ">").map { html.index(after: $0) } ?? html.endIndex
                    return Element(tag: start.tag, attributes: start.attributes, outer: start.range.lowerBound..<end, inner: tagEnd..<lt)
                }
            } else if rest.prefix(openToken.count).lowercased() == openToken, boundary(rest, openToken.count) {
                if let t = startTag(html, at: lt), !html[t.range].hasSuffix("/>") { depth += 1 }
            }
            i = html.index(after: lt)
        }
        return Element(tag: start.tag, attributes: start.attributes, outer: start.range.lowerBound..<html.endIndex, inner: tagEnd..<html.endIndex)
    }

    private static func boundary(_ s: Substring, _ n: Int) -> Bool {
        guard let c = s.dropFirst(n).first else { return true }
        return c.isWhitespace || c == ">" || c == "/"
    }
}
