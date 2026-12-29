// Reader-mode extraction for focus reading (R2-C): the readable text of a newsletter or article as a flat list of
// blocks (headings, paragraphs, list items, quotes, inline images), with navigation, hidden preheaders, footers and
// unsubscribe boilerplate left out. Pure Swift and offline: it reads the sanitised document the reader already has
// (or any HTML fragment, or the raw HTML part of a message) with the sanitiser's tokenizer; it never runs script and
// never loads anything. Images become blocks that say where they live (a `data:` URI, an attached `cid:` image turned
// into one, or an `https:` address); the focus reader decides whether a remote one may be fetched. Tracking pixels,
// spacers, small icons and share buttons are left out.

import Foundation

public enum ReaderBlock: Sendable, Equatable {
    case heading(level: Int, text: String)
    case paragraph(String)
    case quote(String)
    /// `index` counts from 1 within its list; unordered items use 0.
    case listItem(ordered: Bool, index: Int, text: String)
    /// Always exactly one U+FFFC in the text, whatever it shows, so highlight offsets never move.
    case image(ReaderImage)
    /// A figure's caption, shown small under its image.
    case caption(String)
    case rule

    /// The text this block shows. Focus reading lays the blocks out one paragraph each, joined by "\n", so highlight
    /// offsets are offsets into `ReaderDocument.text`.
    public var displayText: String {
        switch self {
        case .heading(_, let t), .paragraph(let t), .quote(let t), .caption(let t): t
        case .listItem(let ordered, let index, let t): (ordered ? "\(index).\u{2002}" : "•\u{2002}") + t
        case .image: "\u{FFFC}"
        case .rule: "·  ·  ·"
        }
    }

    var words: Int {
        switch self {
        case .heading(_, let t), .paragraph(let t), .quote(let t), .listItem(_, _, let t), .caption(let t): ReadingTime.words(in: t)
        case .image, .rule: 0
        }
    }
}

/// An image in reader text: where it lives and the size its markup declares (0 when unknown), so the reader can keep
/// its place before it loads.
public struct ReaderImage: Sendable, Equatable, Hashable {
    /// A `data:` URI (inline or attached) or an `https:` address.
    public var src: String
    public var alt: String
    public var width: Int
    public var height: Int
    /// Other `https:` addresses for the same picture, tried in turn when `src` is slow or fails (ReaderImages.swift).
    public var fallbacks: [String]

    public init(src: String, alt: String = "", width: Int = 0, height: Int = 0, fallbacks: [String] = []) {
        self.src = src; self.alt = alt; self.width = width; self.height = height; self.fallbacks = fallbacks
    }

    /// Fetching it would reach the sender's server.
    public var isRemote: Bool { src.hasPrefix("https://") }
    public var url: URL? { isRemote ? URL(string: src) : nil }
    /// `url`, then the fallbacks.
    public var urls: [URL] { isRemote ? ([src] + fallbacks).compactMap { URL(string: $0) } : [] }
    /// Width over height, when the markup gives both.
    public var aspect: Double? { width > 0 && height > 0 ? Double(width) / Double(height) : nil }
}

public struct ReaderDocument: Sendable, Equatable {
    public var blocks: [ReaderBlock]
    public init(blocks: [ReaderBlock]) { self.blocks = blocks }

    /// Every block's text joined by newlines: the coordinate space for highlights.
    public var text: String { blocks.map(\.displayText).joined(separator: "\n") }
    public var wordCount: Int { blocks.reduce(0) { $0 + $1.words } }
    public var isEmpty: Bool { blocks.isEmpty }
    public var images: [ReaderImage] { blocks.compactMap { if case .image(let i) = $0 { i } else { nil } } }
    public var hasRemoteImages: Bool { images.contains(where: \.isRemote) }

    /// Where each block starts in `text`, in UTF-16 units (NSString offsets, as the text view counts).
    public var offsets: [Int] {
        var out: [Int] = []
        var at = 0
        for b in blocks {
            out.append(at)
            at += (b.displayText as NSString).length + 1
        }
        return out
    }
}

public enum ReadingTime {
    /// A calm reading pace for prose on screen.
    public static let wordsPerMinute = 230

    public static func words(in text: String) -> Int {
        text.split(whereSeparator: { $0.isWhitespace }).filter { $0.contains(where: { $0.isLetter || $0.isNumber }) }.count
    }

    /// Whole minutes, rounded up; at least one for any text, zero for none.
    public static func minutes(words: Int, wordsPerMinute wpm: Int = wordsPerMinute) -> Int {
        guard words > 0, wpm > 0 else { return 0 }
        return (words + wpm - 1) / wpm
    }

    /// Minutes left once `fraction` (0…1) has been read, rounded up.
    public static func minutesLeft(words: Int, fraction: Double, wordsPerMinute wpm: Int = wordsPerMinute) -> Int {
        let left = Int((Double(words) * (1 - min(max(fraction, 0), 1))).rounded(.up))
        return minutes(words: left, wordsPerMinute: wpm)
    }

    public static func label(words: Int) -> String {
        let m = minutes(words: words)
        return m <= 1 ? "1 min read" : "\(m) min read"
    }
}

public enum ReaderExtract {
    /// Elements whose whole content is left out.
    static let dropped: Set<String> = ["head", "style", "script", "title", "nav", "footer", "aside", "form", "button", "select",
                                       "noscript", "template", "svg", "math", "iframe", "object"]
    /// class, id or role words that mark navigation and boilerplate containers.
    static let boilerplateMarkers = ["footer", "unsubscribe", "preheader", "preview-text", "previewtext", "social", "share",
                                     "navbar", "nav-", "menu", "sponsor", "advert", "banner-ad", "masthead-links"]
    /// Phrases that mark a short block as mailing-list boilerplate.
    static let boilerplatePhrases = [
        "unsubscribe", "view in browser", "view this email", "view it in your browser", "view online", "trouble viewing",
        "manage preferences", "update your preferences", "email preferences", "manage your subscription",
        "you are receiving this", "you're receiving this", "you received this", "this email was sent to", "sent to you because",
        "no longer wish to receive", "opt out", "all rights reserved", "forward to a friend", "forwarded this email",
        "add us to your address book", "privacy policy", "mailing address", "©", "(c) 20",
    ]
    static let blockTags: Set<String> = ["p", "div", "section", "article", "main", "header", "table", "tbody", "thead", "tfoot", "tr",
                                         "td", "th", "center", "address", "figure", "figcaption", "dl", "dt", "dd", "pre", "caption",
                                         "body", "html"]

    /// The readable blocks of an HTML document or fragment.
    /// `cids` are the message's attached images, so `cid:` references become `data:` images.
    public static func extract(html: String, cids: [String: MailParts.InlineImage] = [:]) -> ReaderDocument {
        var s = Builder(cids: cids)
        HTMLTokenizer.run(Array(html.utf8)) { s.handle($0) }
        s.flush()
        return ReaderDocument(blocks: clean(s.blocks))
    }

    /// Plain text (no HTML part): paragraphs at blank lines, `>` lines as quotes.
    public static func extract(plain: String) -> ReaderDocument {
        ReaderDocument(blocks: clean(plainBlocks(plain)))
    }

    static func plainBlocks(_ text: String) -> [ReaderBlock] {
        var blocks: [ReaderBlock] = []
        for para in text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n\n") {
            let lines = para.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            var run: [String] = []
            var quoted = false
            func emit() {
                guard !run.isEmpty else { return }
                let t = collapse(run.joined(separator: " "))
                if !t.isEmpty { blocks.append(quoted ? .quote(t) : .paragraph(t)) }
                run = []
            }
            for line in lines {
                let q = line.hasPrefix(">")
                if q != quoted { emit(); quoted = q }
                run.append(q ? String(line.drop(while: { $0 == ">" || $0 == " " })) : line)
            }
            emit()
        }
        return blocks
    }

    // MARK: Building

    struct Builder {
        var cids: [String: MailParts.InlineImage] = [:]
        var blocks: [ReaderBlock] = []
        var buffer = ""
        /// Open elements that matter for context, innermost last.
        var stack: [(tag: String, drop: Bool)] = []
        var dropDepth = 0
        var lists: [(ordered: Bool, count: Int)] = []
        var quoteDepth = 0
        var heading: Int?
        var inPre = false
        var inCaption = false

        mutating func handle(_ token: HTMLToken) {
            switch token {
            case .start(let name, let attrs, let selfClosing):
                start(name, attrs, selfClosing: selfClosing)
            case .end(let name):
                end(name)
            case .text(let t):
                guard dropDepth == 0 else { return }
                buffer += HTMLEscape.decode(t)
            case .raw:
                return
            }
        }

        mutating func start(_ name: String, _ attrs: [(String, String)], selfClosing: Bool) {
            let a = Dictionary(attrs, uniquingKeysWith: { first, _ in first })
            let isVoid = HTMLSanitiser.void.contains(name) || selfClosing
            if dropDepth > 0 {
                if !isVoid { stack.append((name, true)); dropDepth += 1 }
                return
            }
            if ReaderExtract.dropped.contains(name) || ReaderExtract.isBoilerplateContainer(a) || ReaderExtract.isHidden(a["style"]) {
                if !isVoid { flush(); stack.append((name, true)); dropDepth += 1 }
                return
            }
            switch name {
            case "br":
                buffer += "\n"
            case "hr":
                flush()
                blocks.append(.rule)
            case "img":
                if let image = ReaderExtract.image(a, cids: cids) {
                    flush()
                    blocks.append(.image(image))
                }
            case "figcaption":
                flush()
                inCaption = true
            case "h1", "h2", "h3", "h4", "h5", "h6":
                flush()
                heading = Int(String(name.dropFirst())) ?? 2
            case "ul", "ol":
                flush()
                let start = a["start"].flatMap { Int($0) }.map { $0 - 1 } ?? 0
                lists.append((name == "ol", start))
            case "li":
                flush()
                if !lists.isEmpty { lists[lists.count - 1].count += 1 }
            case "blockquote":
                flush()
                quoteDepth += 1
            case "pre":
                flush()
                inPre = true
            default:
                if ReaderExtract.blockTags.contains(name) { flush() }
            }
            if !isVoid { stack.append((name, false)) }
        }

        mutating func end(_ name: String) {
            // Close up to the matching element; a stray end tag is ignored.
            guard let i = stack.lastIndex(where: { $0.tag == name }) else { return }
            while stack.count > i {
                let el = stack[stack.count - 1]
                close(el.tag, dropped: el.drop)   // closes while the element is still on the stack, so a list item knows it is one
                stack.removeLast()
            }
        }

        mutating func close(_ name: String, dropped: Bool) {
            if dropped { dropDepth -= 1; return }
            guard dropDepth == 0 else { return }
            switch name {
            case "h1", "h2", "h3", "h4", "h5", "h6":
                flush()
                heading = nil
            case "ul", "ol":
                flush()
                if !lists.isEmpty { lists.removeLast() }
            case "li":
                flush()
            case "blockquote":
                flush()
                quoteDepth = max(0, quoteDepth - 1)
            case "pre":
                flushPreLines()
                inPre = false
            case "figcaption":
                flush()
                inCaption = false
            default:
                if ReaderExtract.blockTags.contains(name) { flush() }
            }
        }

        /// The buffered text as one block of the current kind.
        mutating func flush() {
            if inPre { flushPreLines(); return }
            let text = ReaderExtract.collapse(buffer)
            buffer = ""
            guard !text.isEmpty else { return }
            if inCaption {
                blocks.append(.caption(text))
            } else if let heading {
                blocks.append(.heading(level: heading, text: text))
            } else if let list = lists.last, stack.contains(where: { $0.tag == "li" && !$0.drop }) {
                blocks.append(.listItem(ordered: list.ordered, index: list.ordered ? list.count : 0, text: text))
            } else if quoteDepth > 0 {
                blocks.append(.quote(text))
            } else {
                blocks.append(.paragraph(text))
            }
        }

        /// Pre-formatted (plain mail) text: paragraphs at blank lines; runs of `>` lines become quotes.
        mutating func flushPreLines() {
            let raw = buffer
            buffer = ""
            blocks += ReaderExtract.plainBlocks(raw)
        }
    }

    // MARK: Boilerplate

    static func isBoilerplateContainer(_ a: [String: String]) -> Bool {
        if (a["role"] ?? "").lowercased() == "navigation" { return true }
        let words = ((a["class"] ?? "") + " " + (a["id"] ?? "")).lowercased()
        guard !words.trimmingCharacters(in: .whitespaces).isEmpty else { return false }
        return boilerplateMarkers.contains { words.contains($0) }
    }

    /// Preheaders and other text the sender hid from view.
    static func isHidden(_ style: String?) -> Bool {
        guard let s = style?.lowercased().replacingOccurrences(of: " ", with: "") else { return false }
        return s.contains("display:none") || s.contains("visibility:hidden") || s.contains("max-height:0") && s.contains("overflow:hidden")
            || s.contains("font-size:0;") || s.hasSuffix("font-size:0") || s.contains("font-size:0px")
            || s.contains("mso-hide:all")
    }

    static func isBoilerplate(_ block: ReaderBlock) -> Bool {
        let text: String
        switch block {
        case .paragraph(let t), .listItem(_, _, let t), .quote(let t), .caption(let t): text = t
        case .heading(_, let t): text = t
        case .image, .rule: return false
        }
        guard text.count <= 240 else { return false }
        let lower = text.lowercased()
        return boilerplatePhrases.contains { lower.contains($0) }
    }

    /// Boilerplate blocks out; once boilerplate appears in the last part of the mail, the rest is footer. Repeated
    /// blocks and rules at either end go too.
    static func clean(_ input: [ReaderBlock]) -> [ReaderBlock] {
        var blocks = input
        if let cut = blocks.indices.first(where: { $0 >= blocks.count * 3 / 5 && isBoilerplate(blocks[$0]) }) {
            blocks.removeSubrange(cut...)
        }
        blocks.removeAll(where: isBoilerplate)
        var out: [ReaderBlock] = []
        for b in blocks {
            if b == .rule, out.last == .rule || out.isEmpty { continue }
            if let last = out.last, last == b, b != .rule { continue }
            out.append(b)
        }
        while out.last == .rule { out.removeLast() }
        return out
    }

    /// Whitespace runs to one space, line breaks kept as spaces; non-breaking and zero-width spaces folded.
    static func collapse(_ s: String) -> String {
        var out = ""
        var space = false
        for ch in s {
            if ch.isWhitespace || ch == "\u{200B}" || ch == "\u{200C}" || ch == "\u{FEFF}" || ch == "\u{034F}" || ch == "\u{00AD}" {
                if ch == "\u{00AD}" || ch == "\u{200C}" || ch == "\u{034F}" || ch == "\u{200B}" || ch == "\u{FEFF}" { continue }
                space = !out.isEmpty
            } else {
                if space { out.append(" "); space = false }
                out.append(ch)
            }
        }
        return out
    }
}
