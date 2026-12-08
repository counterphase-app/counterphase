// Feed articles as typeset text (3 December 2026): a feed item's HTML (content:encoded, Atom content, a JSON Feed's
// content_html) read into blocks that keep their inline marks: paragraphs, headings, nested lists, block quotes, code,
// images, captions, rules and footnotes, with links, emphasis, inline code and superscript footnote markers inside.
//
// Safe by construction: it reads the markup with the sanitiser's tokenizer and never produces HTML, so nothing it
// returns can run. Scripts, styles, iframes, forms and hidden text are dropped (ReaderExtract's lists); links are kept
// only for http, https and mailto; images go through the reader's image rules (https or data: only, tracking pixels,
// spacers, icons and share buttons left out). Nothing here fetches anything. Unlike mail, no boilerplate phrases are
// cut: an article's "©" or "privacy" sentence is part of the article.

import Foundation

/// A run of text with its inline marks.
public struct ArticleRun: Sendable, Equatable {
    public var text: String
    public var bold = false
    public var italic = false
    public var code = false
    public var superscript = false
    public var strike = false
    /// http, https or mailto only.
    public var link: URL?

    public init(_ text: String, bold: Bool = false, italic: Bool = false, code: Bool = false, superscript: Bool = false,
                strike: Bool = false, link: URL? = nil) {
        self.text = text; self.bold = bold; self.italic = italic; self.code = code; self.superscript = superscript
        self.strike = strike; self.link = link
    }

    func sameMarks(_ o: ArticleRun) -> Bool {
        bold == o.bold && italic == o.italic && code == o.code && superscript == o.superscript && strike == o.strike && link == o.link
    }
}

public struct ArticleBlock: Sendable, Equatable {
    public enum Kind: Sendable, Equatable {
        case paragraph
        case heading(level: Int)
        /// `index` counts from 1 within its list; unordered items use 0.
        case listItem(ordered: Bool, index: Int)
        /// Pre-formatted text; its runs keep their line breaks.
        case code
        case image(ReaderImage)
        case caption
        case rule
        /// A note from the article's footnotes list, numbered from 1 (0: a further paragraph of the note above).
        case footnote(Int)
    }

    public var kind: Kind
    public var runs: [ArticleRun]
    /// Block-quote nesting (0 outside any quote).
    public var quote: Int
    /// List nesting (1 for a top-level item; 0 outside lists).
    public var depth: Int

    public init(_ kind: Kind, runs: [ArticleRun] = [], quote: Int = 0, depth: Int = 0) {
        self.kind = kind; self.runs = runs; self.quote = quote; self.depth = depth
    }

    /// The block's text without marks.
    public var plain: String { runs.map(\.text).joined() }
}

public struct ArticleDocument: Sendable, Equatable {
    public var blocks: [ArticleBlock]
    public init(blocks: [ArticleBlock]) { self.blocks = blocks }
    public var isEmpty: Bool { blocks.isEmpty }
    public var wordCount: Int { blocks.reduce(0) { $0 + ReadingTime.words(in: $1.plain) } }
}

public enum ArticleExtract {
    /// Markup longer than this is read only up to here (a feed's article, not a book).
    public static let maxBytes = 400_000

    /// The blocks of an article's HTML. Relative links and image addresses resolve against `base` (the item's link).
    public static func extract(html: String, base: URL? = nil) -> ArticleDocument {
        var b = Builder(base: base)
        let bytes = Array(html.utf8.prefix(maxBytes))
        HTMLTokenizer.run(bytes) { b.handle($0) }
        b.flush()
        return ArticleDocument(blocks: clean(b.blocks))
    }

    /// Plain text (a feed that gives no markup): paragraphs at blank lines.
    public static func extract(plain: String) -> ArticleDocument {
        let paras = plain.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n\n")
            .map { ReaderExtract.collapse($0) }.filter { !$0.isEmpty }
        return ArticleDocument(blocks: paras.map { ArticleBlock(.paragraph, runs: [ArticleRun($0)]) })
    }

    /// Markup worth reading as an article: it has tags (a description that is already plain text is not).
    public static func looksLikeHTML(_ s: String) -> Bool {
        s.range(of: "<(p|br|div|h[1-6]|ul|ol|li|blockquote|img|a|em|strong|pre|figure|iframe)\\b", options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Iframe sources and anchor destinations, without loading or rendering the markup.
    package static func videoLinkCandidates(in html: String) -> [String] {
        var links: [String] = []
        HTMLTokenizer.run(Array(html.utf8.prefix(maxBytes))) { token in
            guard case .start(let tag, let attributes, _) = token else { return }
            if tag == "iframe" {
                for (key, value) in attributes where key == "src" || key == "data-src" || key == "data-lazy-src" {
                    links.append(value)
                }
            } else if tag == "a" {
                if let link = attributes.first(where: { $0.0 == "href" })?.1 { links.append(link) }
            }
        }
        return links
    }

    // MARK: Building

    struct Builder {
        var base: URL?
        var blocks: [ArticleBlock] = []
        var runs: [ArticleRun] = []
        /// Open elements, innermost last; `drop` marks a dropped subtree, `inline` the marks it set.
        var stack: [(tag: String, drop: Bool)] = []
        var dropDepth = 0
        var bold = 0, italic = 0, code = 0, sup = 0, strike = 0
        var links: [URL?] = []
        var lists: [(ordered: Bool, count: Int)] = []
        var quoteDepth = 0
        var heading: Int?
        var inPre = false
        var inCaption = false
        /// Depth of the footnotes container (0 outside it) and the notes numbered so far.
        var footnotesAt: Int?
        var footnoteCount = 0
        /// An in-page anchor (#…): its text stays, without a link; a back-reference arrow is dropped.
        var inPageAnchor = 0
        /// A list item's marker not drawn yet: its first block takes it, later ones are indented paragraphs.
        var markerPending = false
        /// Inside a `<picture>`: the first `<source>`'s srcset, for an `<img>` that gives none.
        var pictureSrcset: String?

        init(base: URL?) { self.base = base }

        mutating func handle(_ token: HTMLToken) {
            switch token {
            case .start(let name, let attrs, let selfClosing): start(name, attrs, selfClosing: selfClosing)
            case .end(let name): end(name)
            case .text(let t):
                guard dropDepth == 0 else { return }
                append(ArticleExtract.decode(t))
            case .raw: return
            }
        }

        // MARK: Text

        mutating func append(_ raw: String) {
            var text = raw
            if inPageAnchor > 0 {
                let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if ["↩", "↩︎", "↩\u{FE0E}", "⤴", "↑", "^"].contains(t) { return }
            }
            if !inPre {
                text = Self.fold(text)
                // One space between words, none at the start of a block.
                let last = runs.last?.text.last
                if text.hasPrefix(" "), last == nil || last == " " || last == "\n" { text.removeFirst() }
                if text.isEmpty { return }
            }
            var run = ArticleRun(text, bold: bold > 0, italic: italic > 0, code: code > 0,
                                 superscript: sup > 0, strike: strike > 0, link: inPageAnchor > 0 ? nil : links.last ?? nil)
            if inPre { run.code = true }
            if let last = runs.last, last.sameMarks(run) { runs[runs.count - 1].text += run.text } else { runs.append(run) }
        }

        /// Whitespace runs to one space; zero-width and soft hyphens out.
        static func fold(_ s: String) -> String {
            var out = ""
            var space = false
            for ch in s {
                if ch == "\u{00AD}" || ch == "\u{200B}" || ch == "\u{200C}" || ch == "\u{FEFF}" || ch == "\u{034F}" { continue }
                if ch.isWhitespace { space = true; continue }
                if space { out.append(" "); space = false }
                out.append(ch)
            }
            if space { out.append(" ") }
            return out
        }

        // MARK: Elements

        mutating func start(_ name: String, _ attrs: [(String, String)], selfClosing: Bool) {
            let a = Dictionary(attrs, uniquingKeysWith: { first, _ in first })
            let isVoid = HTMLSanitiser.void.contains(name) || selfClosing
            if dropDepth > 0 {
                if !isVoid { stack.append((name, true)); dropDepth += 1 }
                return
            }
            let classes = ((a["class"] ?? "") + " " + (a["id"] ?? "")).lowercased()
            let isFootnoteBackref = name == "a" && (classes.contains("backref") || classes.contains("reversefootnote")
                                                    || (a["href"] ?? "").lowercased().hasPrefix("#fnref"))
            let footnotes = footnotesAt == nil && !isVoid && ArticleExtract.isFootnotes(name: name, a)
            if !footnotes, ReaderExtract.dropped.contains(name) || ReaderExtract.isHidden(a["style"]) || ArticleExtract.isChrome(a)
                || isFootnoteBackref {
                if !isVoid { if !Self.inline.contains(name) { flush() }; stack.append((name, true)); dropDepth += 1 }
                return
            }
            if footnotes {
                flush()
                footnotesAt = stack.count
            }
            switch name {
            case "br":
                if inPre { append("\n") } else if !runs.isEmpty { trimTrailingSpace(); runs.append(ArticleRun("\n")) }
            case "hr":
                flush()
                blocks.append(ArticleBlock(.rule, quote: quoteDepth))
            case "img":
                if let image = ReaderExtract.image(resolvedImage(a), cids: [:]) {
                    flush()
                    blocks.append(ArticleBlock(.image(image), quote: quoteDepth))
                }
            case "source":
                if stack.contains(where: { $0.tag == "picture" }), pictureSrcset == nil {
                    let set = a["srcset"] ?? a["data-srcset"] ?? ""
                    if !set.isEmpty { pictureSrcset = set }
                }
            case "picture":
                pictureSrcset = nil
            case "figcaption":
                flush(); inCaption = true
            case "h1", "h2", "h3", "h4", "h5", "h6":
                flush(); heading = Int(String(name.dropFirst())) ?? 2
            case "ul", "ol":
                flush()
                let start = a["start"].flatMap { Int($0) }.map { $0 - 1 } ?? 0
                lists.append((name == "ol", start))
            case "li":
                flush()
                if !lists.isEmpty { lists[lists.count - 1].count += 1 }
                if footnotesAt != nil { footnoteCount += 1 }
                markerPending = true
            case "blockquote":
                flush(); quoteDepth += 1
            case "pre":
                flush(); inPre = true
            case "b", "strong": bold += 1
            case "i", "em", "cite", "dfn", "var": italic += 1
            case "code", "kbd", "samp", "tt": code += 1
            case "sup": sup += 1
            case "s", "del", "strike": strike += 1
            case "a":
                let href = (a["href"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if href.hasPrefix("#") {
                    inPageAnchor += 1
                    // A footnote reference not already in <sup>: still drawn raised.
                    if classes.contains("footnote") || href.lowercased().hasPrefix("#fn") { sup += 1; stack.append(("a#sup", false)); return }
                    stack.append(("a#", false)); return
                }
                links.append(ArticleExtract.link(href, base: base))
            case "td", "th":
                if !runs.isEmpty, runs.last?.text.hasSuffix(" ") == false { append(" ") }
            default:
                if Self.blockTags.contains(name) { flush() }
            }
            if !isVoid { stack.append((name, false)) }
        }

        mutating func end(_ name: String) {
            let match: (String) -> Bool = { $0 == name || name == "a" && $0.hasPrefix("a#") }
            guard let i = stack.lastIndex(where: { match($0.tag) }) else { return }
            while stack.count > i {
                // Closed while still open, so a list item's text knows it is one.
                let el = stack[stack.count - 1]
                close(el.tag, dropped: el.drop)
                stack.removeLast()
                if let at = footnotesAt, stack.count <= at { flush(); footnotesAt = nil }
            }
        }

        mutating func close(_ name: String, dropped: Bool) {
            if dropped { dropDepth -= 1; return }
            guard dropDepth == 0 else { return }
            switch name {
            case "h1", "h2", "h3", "h4", "h5", "h6": flush(); heading = nil
            case "ul", "ol": flush(); if !lists.isEmpty { lists.removeLast() }
            case "li": flush()
            case "blockquote": flush(); quoteDepth = max(0, quoteDepth - 1)
            case "pre": flush(); inPre = false
            case "figcaption": flush(); inCaption = false
            case "picture": pictureSrcset = nil
            case "b", "strong": bold = max(0, bold - 1)
            case "i", "em", "cite", "dfn", "var": italic = max(0, italic - 1)
            case "code", "kbd", "samp", "tt": code = max(0, code - 1)
            case "sup": sup = max(0, sup - 1)
            case "s", "del", "strike": strike = max(0, strike - 1)
            case "a": if !links.isEmpty { links.removeLast() }
            case "a#": inPageAnchor = max(0, inPageAnchor - 1)
            case "a#sup": inPageAnchor = max(0, inPageAnchor - 1); sup = max(0, sup - 1)
            default: if Self.blockTags.contains(name) { flush() }
            }
        }

        static let inline: Set<String> = ["a", "b", "strong", "i", "em", "span", "code", "sup", "sub", "small", "mark", "s", "del", "u"]
        static let blockTags: Set<String> = ReaderExtract.blockTags.union(["dl", "dt", "dd", "details", "summary"])

        mutating func trimTrailingSpace() {
            while let last = runs.last, last.text.hasSuffix(" ") {
                runs[runs.count - 1].text.removeLast()
                if runs[runs.count - 1].text.isEmpty { runs.removeLast() }
            }
        }

        /// The buffered runs as one block of the current kind.
        mutating func flush() {
            trimTrailingSpace()
            if inPre {
                while let last = runs.last, last.text.hasSuffix("\n") {
                    runs[runs.count - 1].text.removeLast()
                    if runs[runs.count - 1].text.isEmpty { runs.removeLast() }
                }
                while let first = runs.first, first.text.hasPrefix("\n") {
                    runs[0].text.removeFirst()
                    if runs[0].text.isEmpty { runs.removeFirst() }
                }
            }
            while let last = runs.last, last.text == "\n" { runs.removeLast() }
            defer { runs = [] }
            guard runs.contains(where: { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else { return }
            let kind: ArticleBlock.Kind
            if inPre { kind = .code }
            else if inCaption { kind = .caption }
            else if let heading { kind = .heading(level: heading) }
            else if footnotesAt != nil, footnoteCount > 0 { kind = markerPending ? .footnote(footnoteCount) : .paragraph; markerPending = false }
            else if let list = lists.last, markerPending, stack.contains(where: { $0.tag == "li" && !$0.drop }) {
                kind = .listItem(ordered: list.ordered, index: list.ordered ? list.count : 0)
                markerPending = false
            } else { kind = .paragraph }
            var block = ArticleBlock(kind, runs: runs, quote: quoteDepth, depth: lists.count)
            if case .heading = kind { block.runs = block.runs.map { var r = $0; r.bold = true; return r } }
            // A second paragraph inside one list item (or footnote) stays indented with it, without a new marker.
            if case .paragraph = kind, footnotesAt != nil { block.kind = .footnote(0) }
            blocks.append(block)
        }

        /// The picture's addresses (`src`, the lazy-loading ones and every `srcset` candidate) made absolute against the
        /// item's link; a `<picture>`'s `<source>` stands in for a missing `srcset`.
        func resolvedImage(_ a: [String: String]) -> [String: String] {
            var a = a
            if (a["srcset"] ?? "").isEmpty, ReaderExtract.lazySrcsetKeys.allSatisfy({ (a[$0] ?? "").isEmpty }), let s = pictureSrcset {
                a["srcset"] = s
            }
            guard let base else { return a }
            for key in ["src"] + ReaderExtract.lazySourceKeys {
                guard let v = a[key] else { continue }
                let t = HTMLEscape.decode(v).trimmingCharacters(in: .whitespacesAndNewlines)
                if !t.lowercased().hasPrefix("data:"), let u = URL(string: t, relativeTo: base) { a[key] = u.absoluteString }
            }
            for key in ["srcset"] + ReaderExtract.lazySrcsetKeys {
                guard let v = a[key] else { continue }
                a[key] = ReaderExtract.srcsetCandidates(HTMLEscape.decode(v)).map { c -> String in
                    let url = URL(string: c.url, relativeTo: base)?.absoluteString ?? c.url
                    if let w = c.width { return url + " \(w)w" }
                    return url + " " + String(c.density ?? 1) + "x"
                }.joined(separator: ", ")
            }
            return a
        }
    }

    // MARK: Rules

    /// Character references: the sanitiser's (numeric and the markup ones) plus the typographic and accented names
    /// articles use (&rsquo;, &mdash;, &hellip;, &copy;, &eacute;…). An unknown name stays as written.
    static func decode(_ s: String) -> String {
        guard s.contains("&") else { return s }
        var out = ""
        var rest = Substring(s)
        while let amp = rest.firstIndex(of: "&") {
            out += rest[..<amp]
            let after = rest[rest.index(after: amp)...]
            if let semi = after.prefix(10).firstIndex(of: ";"), case let name = after[..<semi],
               name.allSatisfy({ $0.isLetter || $0.isNumber }), let v = typographic[String(name)] {
                out += v
                rest = after[after.index(after: semi)...]
            } else {
                out.append("&")
                rest = after
            }
        }
        out += rest
        return HTMLEscape.decode(out)
    }

    static let typographic: [String: String] = [
        "copy": "©", "reg": "®", "trade": "™", "rsquo": "\u{2019}", "lsquo": "\u{2018}", "rdquo": "\u{201D}", "ldquo": "\u{201C}",
        "sbquo": "\u{201A}", "bdquo": "\u{201E}", "mdash": "\u{2014}", "ndash": "\u{2013}", "hellip": "\u{2026}", "middot": "·",
        "bull": "•", "deg": "°", "times": "×", "divide": "÷", "minus": "\u{2212}", "plusmn": "±", "frac12": "½", "frac14": "¼",
        "frac34": "¾", "sect": "§", "para": "¶", "dagger": "†", "Dagger": "‡", "prime": "′", "Prime": "″", "laquo": "«",
        "raquo": "»", "lsaquo": "‹", "rsaquo": "›", "euro": "€", "pound": "£", "yen": "¥", "cent": "¢", "thinsp": "\u{2009}",
        "ensp": "\u{2002}", "emsp": "\u{2003}", "zwj": "\u{200D}", "zwnj": "\u{200C}", "shy": "\u{00AD}", "larr": "←", "rarr": "→",
        "uarr": "↑", "darr": "↓", "harr": "↔", "crarr": "↵", "check": "✓", "iexcl": "¡", "iquest": "¿", "ordm": "º", "ordf": "ª",
        "aacute": "á", "Aacute": "Á", "agrave": "à", "Agrave": "À", "acirc": "â", "auml": "ä", "Auml": "Ä", "atilde": "ã",
        "aring": "å", "aelig": "æ", "ccedil": "ç", "Ccedil": "Ç", "eacute": "é", "Eacute": "É", "egrave": "è", "Egrave": "È",
        "ecirc": "ê", "euml": "ë", "iacute": "í", "igrave": "ì", "icirc": "î", "iuml": "ï", "ntilde": "ñ", "Ntilde": "Ñ",
        "oacute": "ó", "Oacute": "Ó", "ograve": "ò", "ocirc": "ô", "ouml": "ö", "Ouml": "Ö", "otilde": "õ", "oslash": "ø",
        "uacute": "ú", "ugrave": "ù", "ucirc": "û", "uuml": "ü", "Uuml": "Ü", "szlig": "ß", "yacute": "ý", "yuml": "ÿ",
    ]

    /// A link worth keeping: http(s) (relative ones resolved against `base`) or mailto.
    static func link(_ href: String, base: URL?) -> URL? {
        let h = HTMLEscape.decode(href).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !h.isEmpty, let u = URL(string: h, relativeTo: base)?.absoluteURL else { return nil }
        let scheme = u.scheme?.lowercased() ?? ""
        guard ["http", "https", "mailto"].contains(scheme), scheme == "mailto" || u.host() != nil else { return nil }
        return u
    }

    /// The footnotes list (Markdown's div.footnotes, WordPress's, an epub-style doc-endnotes section).
    static func isFootnotes(name: String, _ a: [String: String]) -> Bool {
        let words = ((a["class"] ?? "") + " " + (a["id"] ?? "")).lowercased()
        let role = (a["role"] ?? "").lowercased()
        return role == "doc-endnotes" || role == "doc-footnotes" || words.split(separator: " ").contains { $0 == "footnotes" || $0 == "footnote-list" }
            || words.contains("footnotes") && ["div", "section", "ol", "footer", "aside"].contains(name)
    }

    /// Share bars, related-post lists, comment forms and similar page furniture some feeds include.
    static func isChrome(_ a: [String: String]) -> Bool {
        if (a["role"] ?? "").lowercased() == "navigation" { return true }
        let words = ((a["class"] ?? "") + " " + (a["id"] ?? "")).lowercased()
        guard !words.trimmingCharacters(in: .whitespaces).isEmpty else { return false }
        return ["sharedaddy", "share-buttons", "social-share", "sharing", "jp-relatedposts", "related-posts", "wp-block-buttons",
                "newsletter-signup", "subscribe-form", "comments"].contains { words.contains($0) }
    }

    /// Rules at either end and doubled rules out; empty blocks never reach here.
    static func clean(_ input: [ArticleBlock]) -> [ArticleBlock] {
        var out: [ArticleBlock] = []
        for b in input {
            if b.kind == .rule, out.isEmpty || out.last?.kind == .rule { continue }
            out.append(b)
        }
        while out.last?.kind == .rule { out.removeLast() }
        return out
    }
}
