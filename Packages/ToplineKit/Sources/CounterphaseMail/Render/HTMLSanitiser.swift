// The reader's HTML sanitiser, a port of tools/nc/nclib/render.py `Sanitiser` and `scrub_css`.
//
// The output is rebuilt from a whitelist, never passed through: every element is one of `allowed`, every attribute
// one of `attributes` (no event handlers, no href, src or srcset from the message), every value quoted and escaped,
// every text run escaped. Images attached to the message (cid:) or already inline (data: PNG, JPEG, GIF, WebP) are
// kept. Remote pictures load only when `remoteImages` is on (Settings → Mail → Remote images): their https address is
// rewritten to the reader's `counterphase-image:` scheme (RemoteImages), never left as a network URL; tracking pixels,
// spacers and known open-tracking hosts are dropped either way. Otherwise remote images are dropped, leaving a grey
// box when they were large enough to shape the layout. CSS keeps its look but loses url(), image-set(), @import, CSS
// escapes and the old script hooks. Links keep their text and show their target as a tooltip. With `links` (the
// reader's own documents, 3 December 2026), an http or https link with a host and no user info keeps its address so a
// click reaches the reader's navigation policy, which cancels it and lets Counterphase open it (MessageBodyView);
// its tooltip is then the host. Every other scheme still has nothing to follow. The reader adds a CSP and a content
// rule list on top, so a miss here still cannot load anything.

import Foundation
import CounterphaseCore

public enum HTMLSanitiser {
    static let allowed: Set<String> = Set(("a abbr address article b big blockquote br caption center cite code col colgroup dd del div "
        + "dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins label li main mark nav ol p pre q s section "
        + "small span strike strong style sub sup table tbody td tfoot th thead tr tt u ul").split(separator: " ").map(String.init))
    static let void: Set<String> = ["br", "hr", "img", "col", "input", "meta", "link", "area", "base", "embed", "source", "track", "wbr"]
    /// Elements dropped with everything inside them.
    static let skip: Set<String> = ["script", "title", "svg", "math", "template", "object", "iframe", "noscript", "select", "textarea",
                                    "audio", "video", "canvas", "applet", "frameset", "frame", "noembed", "noframes"]
    static let attributes: Set<String> = ["style", "class", "id", "dir", "lang", "title", "align", "valign", "width", "height", "bgcolor",
                                          "color", "border", "cellpadding", "cellspacing", "colspan", "rowspan", "face", "size",
                                          "nowrap", "alt", "role"]

    public struct Output: Sendable, Equatable {
        public var html: String
        /// Images left out, for any reason.
        public var blocked: Int
        /// Remote pictures left out only because remote images are off: what "Load" would show. Pixels and trackers
        /// never count.
        public var hidden: Int
    }

    /// The sanitised fragment and how many images were left out, with remote images off.
    public static func sanitise(_ source: String, cids: [String: MailParts.InlineImage] = [:]) -> (html: String, blocked: Int) {
        let o = sanitise(source, cids: cids, remoteImages: false)
        return (o.html, o.blocked)
    }

    /// The sanitised fragment; with `remoteImages`, remote pictures load through the reader's image scheme. With
    /// `links`, http(s) links keep their address (`LinkSafety.clickable`) for the reader to open on a click.
    public static func sanitise(_ source: String, cids: [String: MailParts.InlineImage] = [:], remoteImages: Bool,
                                links: Bool = false) -> Output {
        var s = State(cids: cids, remoteImages: remoteImages, links: links)
        HTMLTokenizer.run(Array(source.utf8)) { s.handle($0) }
        if s.inStyle { s.out += "</style>" }
        return Output(html: s.out, blocked: s.blocked, hidden: s.hidden)
    }

    struct State {
        let cids: [String: MailParts.InlineImage]
        var remoteImages = false
        var links = false
        var out = ""
        var skipping: String?
        var depth = 0
        var inStyle = false
        var blocked = 0
        var hidden = 0
        var loaded = 0

        mutating func handle(_ token: HTMLToken) {
            switch token {
            case .start(let name, let attrs, let selfClosing):
                start(name, attrs)
                if selfClosing, !HTMLSanitiser.void.contains(name) { end(name) }
            case .end(let name):
                end(name)
            case .text(let text):
                if skipping == nil { out += HTMLEscape.text(text) }
            case .raw(let text):
                guard skipping == nil else { return }
                out += inStyle ? CSSScrubber.scrub(text) : HTMLEscape.all(text)
            }
        }

        mutating func start(_ tag0: String, _ attrs: [(String, String)]) {
            if let skipping {
                if tag0 == skipping { depth += 1 }
                return
            }
            if HTMLSanitiser.skip.contains(tag0) { skipping = tag0; depth = 1; return }
            let tag = tag0 == "body" ? "div" : tag0
            guard HTMLSanitiser.allowed.contains(tag) else { return }
            if tag == "style" { inStyle = true; out += "<style>"; return }
            var kept: [Attribute] = []
            var raw: [String: String] = [:]
            for (k, v) in attrs where raw[k] == nil {
                raw[k] = v
                guard HTMLSanitiser.attributes.contains(k), !k.hasPrefix("on") else { continue }
                kept.append(k == "style" ? Attribute(k, CSSScrubber.scrub(HTMLEscape.decodeForCSS(v)), decoded: true) : Attribute(k, v))
            }
            if tag == "img" { image(raw, kept); return }
            if tag == "a", links, let target = raw["href"].flatMap({ LinkSafety.clickable(HTMLEscape.decode($0)) }) {
                // A link the reader can open on a click: its address, its host on hover, nothing sent with it.
                kept.removeAll { $0.name == "title" }
                if let host = LinkSafety.hoverHost(target) { kept.append(Attribute("title", host, decoded: true)) }
                kept.append(Attribute("href", target.absoluteString, decoded: true))
                kept.append(Attribute("rel", "noreferrer noopener", decoded: true))
                emit(tag, kept)
                return
            }
            if tag == "a", let href = raw["href"].map({ HTMLEscape.decode($0).trimmingCharacters(in: .whitespacesAndNewlines) }),
               !href.isEmpty, raw["title"] == nil {
                // Where the link goes, shown on hover; there is no href to follow.
                kept.append(Attribute("title", String(href.prefix(200)), decoded: true))
            }
            emit(tag, kept)
        }

        struct Attribute {
            var name: String
            var value: String
            /// Decoded values (style, the link target) are escaped whole; others keep their character references.
            var decoded = false
            init(_ name: String, _ value: String, decoded: Bool = false) { self.name = name; self.value = value; self.decoded = decoded }
        }

        mutating func emit(_ tag: String, _ attrs: [Attribute], src: String? = nil) {
            out += "<" + tag
            for a in attrs {
                out += " \(a.name)=\"\(a.decoded ? HTMLEscape.all(a.value) : HTMLEscape.attribute(a.value))\""
            }
            if let src { out += " src=\"\(HTMLEscape.all(src))\"" }
            out += ">"
        }

        mutating func image(_ raw: [String: String], _ kept: [Attribute]) {
            let src = HTMLEscape.decode(raw["src"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let w = Self.dimension(raw["width"]), h = Self.dimension(raw["height"])
            var data: String?
            if src.lowercased().hasPrefix("cid:") {
                let key = String(src.dropFirst(4))
                if let hit = cids[key.removingPercentEncoding ?? key] ?? cids[key] {
                    data = "data:\(hit.type);base64,\(hit.data.base64EncodedString())"
                }
            } else if src.utf8.count <= 2 * MailMIME.maxInline, Self.isInlineImage(src) {
                data = src
            }
            if let data { emit("img", kept, src: data); return }
            let remote = src.lowercased().hasPrefix("cid:") ? nil : RemoteImages.source(raw)
            if let remote, remoteImages, loaded < RemoteImages.maxPerMessage, let proxied = RemoteImages.proxied(remote) {
                loaded += 1
                emit("img", kept, src: proxied)
                return
            }
            blocked += 1
            if remote != nil { hidden += 1 }
            if remote == nil, w * h > 400 {
                // A spacer or tracker big enough to shape the layout keeps its room, invisibly.
                out += "<span class=\"ap-space\" style=\"width:\(min(w, 1200))px;height:\(min(h, 600))px\"></span>"
            } else if w * h > 400 {
                // Keep the layout; a one-pixel tracker leaves nothing behind.
                out += "<span class=\"ap-blocked\" style=\"width:\(min(w, 1200))px;height:\(min(h, 600))px\"></span>"
            } else if let alt = raw["alt"], !alt.isEmpty, w == 0, h == 0 {
                out += "<span class=\"ap-alt\">\(HTMLEscape.all(String(HTMLEscape.decode(alt).prefix(80))))</span>"
            }
        }

        /// `data:image/(png|jpeg|gif|webp);base64,` followed by base64 only.
        static func isInlineImage(_ src: String) -> Bool {
            let lower = src.lowercased()
            guard let prefix = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/gif;base64,", "data:image/webp;base64,"]
                .first(where: { lower.hasPrefix($0) }) else { return false }
            let payload = src.utf8.dropFirst(prefix.utf8.count)
            return !payload.isEmpty && payload.allSatisfy { b in
                (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || b == 43 || b == 47 || b == 61
                    || b == 32 || b == 9 || b == 10 || b == 13
            }
        }

        /// Up to four digits, optionally `px`; anything else is 0.
        static func dimension(_ v: String?) -> Int {
            guard var s = v?.trimmingCharacters(in: .whitespaces) else { return 0 }
            if s.lowercased().hasSuffix("px") { s = String(s.dropLast(2)).trimmingCharacters(in: .whitespaces) }
            guard (1...4).contains(s.count), s.allSatisfy(\.isASCII), let n = Int(s), n >= 0 else { return 0 }
            return n
        }

        mutating func end(_ tag0: String) {
            if let skipping {
                if tag0 == skipping {
                    depth -= 1
                    if depth <= 0 { self.skipping = nil }
                }
                return
            }
            let tag = tag0 == "body" ? "div" : tag0
            if tag == "style" {
                if inStyle { inStyle = false; out += "</style>" }
                return
            }
            if HTMLSanitiser.allowed.contains(tag), !HTMLSanitiser.void.contains(tag) { out += "</\(tag)>" }
        }
    }
}

/// CSS that cannot fetch anything: `render.py`'s `scrub_css`, hardened against CSS escapes, comments and image-set().
public enum CSSScrubber {
    private static let comments = try! NSRegularExpression(pattern: #"/\*[\s\S]*?(?:\*/|$)"#)
    private static let imports = try! NSRegularExpression(pattern: #"@import[^;]*;?"#, options: [.caseInsensitive])
    private static let urls = try! NSRegularExpression(pattern: #"url\s*\([^)]*\)?"#, options: [.caseInsensitive])
    private static let fetchers = try! NSRegularExpression(
        pattern: #"(?:-webkit-)?image-set\s*\(|(?<![\w-])src\s*\(|(?<![\w-])image\s*\("#, options: [.caseInsensitive])
    private static let hooks = try! NSRegularExpression(
        pattern: #"expression\s*\(|behavior\s*:|-moz-binding"#, options: [.caseInsensitive])
    /// Whatever is left of an address loses its scheme, so no CSS function, known or future, gets a URL to fetch.
    private static let schemes = try! NSRegularExpression(
        pattern: #"(?<![\w.#-])(?:https?|ftp|wss?|file|javascript|vbscript|data|blob|cid)\s*:(?=\s*['"]?\s*[\w/])"#, options: [.caseInsensitive])

    public static func scrub(_ css: String) -> String {
        // Escapes could spell url( without the letters; a backslash has no other use worth keeping in mail CSS.
        var s = css.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "\0", with: "")
        s = replace(comments, in: s, with: " ")
        s = replace(imports, in: s, with: "")
        s = replace(urls, in: s, with: "none")
        s = replace(fetchers, in: s, with: "none(")
        s = replace(hooks, in: s, with: "")
        s = replace(schemes, in: s, with: "").replacingOccurrences(of: "//", with: " ")
        return s.replacingOccurrences(of: "<", with: "")
    }

    private static func replace(_ re: NSRegularExpression, in s: String, with template: String) -> String {
        re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: NSRegularExpression.escapedTemplate(for: template))
    }
}

/// Escaping for rebuilt markup.
enum HTMLEscape {
    /// Text content: `<` and `>` escaped, `&` escaped unless it starts a character reference the browser will decode.
    static func text(_ s: String) -> String { escape(s, quotes: false, keepReferences: true) }
    /// An attribute value kept as the message wrote it (character references intact), inside double quotes.
    static func attribute(_ s: String) -> String { escape(s, quotes: true, keepReferences: true) }
    /// Every special character escaped: for values already decoded and for raw text.
    static func all(_ s: String) -> String { escape(s, quotes: true, keepReferences: false) }

    private static func escape(_ s: String, quotes: Bool, keepReferences: Bool) -> String {
        let b = Array(s.utf8)
        var out: [UInt8] = []
        out.reserveCapacity(b.count + b.count / 8)
        for (i, c) in b.enumerated() {
            switch c {
            case 60: out += Array("&lt;".utf8)
            case 62: out += Array("&gt;".utf8)
            case 34 where quotes: out += Array("&quot;".utf8)
            case 39 where quotes: out += Array("&#39;".utf8)
            case 38: out += keepReferences && startsReference(b, i) ? [38] : Array("&amp;".utf8)
            case 0: out += Array("\u{FFFD}".utf8)
            default: out.append(c)
            }
        }
        return String(decoding: out, as: UTF8.self)
    }

    /// `&name`, `&#123` or `&#x1F`, with or without the semicolon.
    static func startsReference(_ b: [UInt8], _ i: Int) -> Bool {
        var j = i + 1
        guard j < b.count else { return false }
        func isDigit(_ c: UInt8) -> Bool { c >= 48 && c <= 57 }
        func isAlpha(_ c: UInt8) -> Bool { (c | 0x20) >= 97 && (c | 0x20) <= 122 }
        func isHex(_ c: UInt8) -> Bool { isDigit(c) || ((c | 0x20) >= 97 && (c | 0x20) <= 102) }
        if b[j] == 35 {
            j += 1
            if j < b.count, b[j] | 0x20 == 120 { j += 1; return j < b.count && isHex(b[j]) }
            return j < b.count && isDigit(b[j])
        }
        return isAlpha(b[j])
    }

    private static let named: [String: String] = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{A0}",
                                                  "colon": ":", "sol": "/", "bsol": "\\", "lpar": "(", "rpar": ")", "semi": ";",
                                                  "period": ".", "comma": ",", "tab": "\t", "newline": "\n", "num": "#",
                                                  "commat": "@", "equals": "="]

    /// Numeric references and the common named ones decoded, for values the sanitiser inspects (src, href, alt).
    static func decode(_ s: String) -> String { decode(s, dropUnknown: false) }

    /// As `decode`, with any other named reference removed, so CSS cannot spell a function through one.
    static func decodeForCSS(_ s: String) -> String { decode(s, dropUnknown: true) }

    private static func decode(_ s: String, dropUnknown: Bool) -> String {
        guard s.contains("&") else { return s }
        var out = ""
        var i = s.startIndex
        while let amp = s[i...].firstIndex(of: "&") {
            out += s[i..<amp]
            var j = s.index(after: amp)
            var replacement: String?
            if j < s.endIndex, s[j] == "#" {
                j = s.index(after: j)
                let hex = j < s.endIndex && (s[j] == "x" || s[j] == "X")
                if hex { j = s.index(after: j) }
                let digitsStart = j
                while j < s.endIndex, s[j].isASCII, hex ? s[j].isHexDigit : s[j].isNumber { j = s.index(after: j) }
                if j > digitsStart, let n = UInt32(s[digitsStart..<j].prefix(8), radix: hex ? 16 : 10) {
                    replacement = (n == 0 || n > 0x10FFFF) ? "\u{FFFD}" : Unicode.Scalar(n).map { String(Character($0)) } ?? "\u{FFFD}"
                }
            } else {
                while j < s.endIndex, s[j].isASCII, s[j].isLetter || s[j].isNumber { j = s.index(after: j) }
                let name = String(s[s.index(after: amp)..<j])
                if let v = named[name] ?? named[name.lowercased()] {
                    replacement = v
                } else if dropUnknown, !name.isEmpty {
                    replacement = ""
                }
            }
            if let replacement {
                out += replacement
                if j < s.endIndex, s[j] == ";" { j = s.index(after: j) }
                i = j
            } else {
                out += "&"
                i = s.index(after: amp)
            }
        }
        out += s[i...]
        return out
    }
}
