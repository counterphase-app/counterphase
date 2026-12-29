// Strips hidden HTML elements before tag stripping and counts the dropped hidden text characters
// (2026-12-06 prompt-injection plan, Slice C & Slice G).
//
// Drops subtrees whose opening tag declares:
//   - `display: none`
//   - `visibility: hidden` (or `collapse`)
//   - `opacity: 0` (0, 0.0, 0%)
//   - `font-size` <= 1px / 1pt / 0em / 0rem / 0% on an inline element (a span, a link, a paragraph). On a layout
//     container (`layoutContainers`: td, div, table…) a tiny font is inherited instead: email builders such as MJML
//     set `font-size:0px` there to close the gaps between columns and every child sets its own size, so only text
//     still at that size is dropped (8 December 2026: a newsletter's whole text was lost to this rule).
//   - identical foreground and background colour (e.g. `color:#fff; background:#fff`, `color:white; background-color:#ffffff`)
//   - HTML `hidden` attribute (`hidden`, `hidden=""`, `hidden="hidden"`, `hidden="until-found"`)
//   - `aria-hidden="true"`
//
// Single-pass linear scan (O(n)) safe to run off the main thread on large messages with zero catastrophic backtracking.

import Foundation

public enum HiddenHTMLStripper {
    public struct Result: Sendable, Hashable {
        /// HTML with hidden subtrees removed (replaced by single spaces so adjacent visible words stay separate).
        public var html: String
        /// Approximate count of visible text characters stripped from inside hidden elements.
        public var droppedCharacters: Int
        /// Number of hidden subtrees dropped.
        public var hiddenBlocks: Int

        public init(html: String, droppedCharacters: Int = 0, hiddenBlocks: Int = 0) {
            self.html = html
            self.droppedCharacters = droppedCharacters
            self.hiddenBlocks = hiddenBlocks
        }
    }

    private static let voidTags: Set<String> = [
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
    ]

    /// Strips hidden HTML elements and returns both the remaining HTML and the count of dropped text characters.
    public static func strip(_ html: String) -> Result {
        guard html.contains("<") else { return Result(html: html) }
        var out = String()
        out.reserveCapacity(html.count)
        var droppedChars = 0
        var hiddenBlocks = 0

        var idx = html.startIndex
        let end = html.endIndex
        var skipStack: [String] = []
        var skippedInner = String()
        // Open elements outside hidden blocks, each with whether its text is at a tiny inherited font size.
        var fonts: [(name: String, tiny: Bool)] = []

        /// Visible text, unless a layout container above it set a tiny font that nothing below reset.
        func emit<S: StringProtocol>(_ text: S) {
            guard fonts.last?.tiny == true else { out.append(contentsOf: text); return }
            let n = visibleTextCount(String(text))
            if n > 0 { droppedChars += n; hiddenBlocks += 1 }
            out.append(" ")
        }

        while idx < end {
            guard let lt = html[idx...].firstIndex(of: "<") else {
                let tail = html[idx...]
                if skipStack.isEmpty { emit(tail) }
                else { skippedInner.append(contentsOf: tail) }
                break
            }
            if lt > idx {
                let text = html[idx..<lt]
                if skipStack.isEmpty { emit(text) }
                else { skippedInner.append(contentsOf: text) }
            }

            // HTML comment: keep comments out of tag parsing so a tag inside a comment never opens/closes a skip block.
            if html[lt...].hasPrefix("<!--") {
                if let close = html.range(of: "-->", range: html.index(lt, offsetBy: 4, limitedBy: end).map { $0..<end } ?? end..<end) {
                    if skipStack.isEmpty { out.append(contentsOf: html[lt..<close.upperBound]) }
                    idx = close.upperBound
                    continue
                } else {
                    if skipStack.isEmpty { out.append(contentsOf: html[lt..<end]) }
                    break
                }
            }

            guard let gt = findTagEnd(in: html, from: lt) else {
                if skipStack.isEmpty { out.append(contentsOf: html[lt..<end]) }
                break
            }
            let afterGT = html.index(after: gt)
            let tagSlice = html[lt..<afterGT]

            if let parsed = parseTag(tagSlice) {
                if !skipStack.isEmpty {
                    if parsed.isClosing {
                        if let matchIdx = skipStack.lastIndex(of: parsed.name) {
                            skipStack.removeSubrange(matchIdx..<skipStack.count)
                            if skipStack.isEmpty {
                                droppedChars += visibleTextCount(skippedInner)
                                skippedInner.removeAll(keepingCapacity: true)
                                out.append(" ")
                            }
                        }
                    } else if !parsed.isSelfClosing, !voidTags.contains(parsed.name) {
                        if parsed.name == skipStack.last {
                            skipStack.append(parsed.name)
                        }
                    }
                } else if parsed.isClosing {
                    if let open = fonts.lastIndex(where: { $0.name == parsed.name }) { fonts.removeSubrange(open..<fonts.count) }
                    out.append(contentsOf: tagSlice)
                } else {
                    let verdict = attributeVerdict(parsed.attributes)
                    if verdict.hidden || (verdict.tinyFont == true && !layoutContainers.contains(parsed.name)) {
                        hiddenBlocks += 1
                        if parsed.isSelfClosing || voidTags.contains(parsed.name) {
                            out.append(" ")
                        } else {
                            skipStack.append(parsed.name)
                            skippedInner.removeAll(keepingCapacity: true)
                        }
                    } else {
                        out.append(contentsOf: tagSlice)
                        if !parsed.isSelfClosing, !voidTags.contains(parsed.name) {
                            fonts.append((parsed.name, verdict.tinyFont ?? (fonts.last?.tiny ?? false)))
                        }
                    }
                }
            } else {
                if skipStack.isEmpty { out.append(contentsOf: tagSlice) }
            }
            idx = afterGT
        }

        if !skipStack.isEmpty {
            droppedChars += visibleTextCount(skippedInner)
            out.append(" ")
        }
        return Result(html: out, droppedCharacters: droppedChars, hiddenBlocks: hiddenBlocks)
    }

    /// Finds the closing `>` of a tag, respecting single- and double-quoted attribute values.
    private static func findTagEnd(in html: String, from lt: String.Index) -> String.Index? {
        var i = html.index(after: lt)
        var quote: Character? = nil
        while i < html.endIndex {
            let c = html[i]
            if let q = quote {
                if c == q { quote = nil }
            } else {
                if c == "\"" || c == "'" { quote = c }
                else if c == ">" { return i }
            }
            i = html.index(after: i)
        }
        return nil
    }

    private struct ParsedTag {
        var name: String
        var isClosing: Bool
        var isSelfClosing: Bool
        var attributes: Substring
    }

    private static func parseTag(_ tag: Substring) -> ParsedTag? {
        guard tag.count >= 3, tag.first == "<", tag.last == ">" else { return nil }
        var inner = tag.dropFirst().dropLast()
        while inner.first?.isWhitespace == true { inner = inner.dropFirst() }
        guard let first = inner.first, first != "!" && first != "?" else { return nil }
        let isClosing = first == "/"
        if isClosing {
            inner = inner.dropFirst()
            while inner.first?.isWhitespace == true { inner = inner.dropFirst() }
        }
        let nameEnd = inner.firstIndex(where: { $0.isWhitespace || $0 == "/" }) ?? inner.endIndex
        let rawName = inner[..<nameEnd]
        guard !rawName.isEmpty, rawName.first?.isLetter == true else { return nil }
        let name = rawName.lowercased()
        var rest = inner[nameEnd...]
        let trimmedRest = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        let isSelfClosing = !isClosing && trimmedRest.hasSuffix("/")
        if isSelfClosing, let slash = rest.lastIndex(of: "/") {
            rest = rest[..<slash]
        }
        return ParsedTag(name: name, isClosing: isClosing, isSelfClosing: isSelfClosing, attributes: rest)
    }

    /// Elements where a tiny font size is a layout trick, inherited by children that set their own, not a hidden block.
    static let layoutContainers: Set<String> = [
        "html", "body", "div", "table", "tbody", "thead", "tfoot", "tr", "td", "th", "center", "section", "article", "main",
        "header", "footer", "ul", "ol", "li", "blockquote",
    ]

    /// Evaluates tag attributes for hidden-text hiding patterns (`hidden`, `aria-hidden`, inline CSS `style`).
    static func isHiddenAttributes(_ rawAttrs: Substring) -> Bool {
        let v = attributeVerdict(rawAttrs)
        return v.hidden || v.tinyFont == true
    }

    /// Hidden by anything but the font size, and the font size's own verdict (nil: no font size set).
    static func attributeVerdict(_ rawAttrs: Substring) -> (hidden: Bool, tinyFont: Bool?) {
        let attrs = parseAttributes(rawAttrs)
        if attrs.isEmpty { return (false, nil) }

        // 1. HTML `hidden` attribute (boolean attribute; hidden="false" is treated as non-hidden defensively).
        if let hiddenVal = attrs["hidden"] {
            if hiddenVal.lowercased() != "false" { return (true, nil) }
        }

        // 2. `aria-hidden="true"`
        if let aria = attrs["aria-hidden"], aria.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "true" {
            return (true, nil)
        }

        // 3. Inline `style="..."` CSS checks
        if let style = attrs["style"] { return styleVerdict(style) }
        return (false, nil)
    }

    private static func parseAttributes(_ raw: Substring) -> [String: String] {
        var out: [String: String] = [:]
        var i = raw.startIndex
        let end = raw.endIndex
        while i < end {
            while i < end, raw[i].isWhitespace { i = raw.index(after: i) }
            if i >= end { break }
            let nameStart = i
            while i < end, !raw[i].isWhitespace, raw[i] != "=" { i = raw.index(after: i) }
            let name = raw[nameStart..<i].lowercased()
            guard !name.isEmpty else { break }
            while i < end, raw[i].isWhitespace { i = raw.index(after: i) }
            if i < end, raw[i] == "=" {
                i = raw.index(after: i)
                while i < end, raw[i].isWhitespace { i = raw.index(after: i) }
                if i < end, raw[i] == "\"" || raw[i] == "'" {
                    let q = raw[i]
                    i = raw.index(after: i)
                    let valStart = i
                    while i < end, raw[i] != q { i = raw.index(after: i) }
                    out[name] = String(raw[valStart..<i])
                    if i < end { i = raw.index(after: i) }
                } else {
                    let valStart = i
                    while i < end, !raw[i].isWhitespace { i = raw.index(after: i) }
                    out[name] = String(raw[valStart..<i])
                }
            } else {
                out[name] = ""
            }
        }
        return out
    }

    static func isHiddenStyle(_ rawStyle: String) -> Bool {
        let v = styleVerdict(rawStyle)
        return v.hidden || v.tinyFont == true
    }

    static func styleVerdict(_ rawStyle: String) -> (hidden: Bool, tinyFont: Bool?) {
        // Strip CSS comments /* ... */ and unescape basic entities like &#58; or &quot;
        let decoded = rawStyle
            .replacingOccurrences(of: #"\/\*[\s\S]*?\*\/"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "&#58;", with: ":")
            .replacingOccurrences(of: "&#x3a;", with: ":", options: .caseInsensitive)
        var fgColor: String?
        var bgColor: String?
        var tinyFont: Bool?

        for decl in decoded.split(separator: ";") {
            guard let colon = decl.firstIndex(of: ":") else { continue }
            let prop = decl[..<colon].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            var val = decl[decl.index(after: colon)...].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if let imp = val.range(of: "!important") {
                val = val[..<imp.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
            }
            guard !val.isEmpty else { continue }

            switch prop {
            case "display":
                if val == "none" { return (true, tinyFont) }
            case "visibility":
                if val == "hidden" || val == "collapse" { return (true, tinyFont) }
            case "opacity":
                if let num = parseLeadingNumber(val), num <= 0.001 { return (true, tinyFont) }
            case "font-size":
                if parseLeadingNumber(val) != nil { tinyFont = isTinyFontSize(val) }     // "inherit" keeps the parent's
            case "max-height", "height", "width":
                if isZeroDimension(val) { return (true, tinyFont) }
            case "color":
                fgColor = normaliseColour(val)
            case "background-color", "background":
                if let bg = normaliseColour(val) { bgColor = bg }
            default:
                break
            }
        }
        if let fg = fgColor, let bg = bgColor, fg == bg { return (true, tinyFont) }
        return (false, tinyFont)
    }

    private static func parseLeadingNumber(_ s: String) -> Double? {
        var digits = ""
        for c in s {
            if c.isNumber || c == "." || (digits.isEmpty && (c == "+" || c == "-")) { digits.append(c) }
            else { break }
        }
        return Double(digits)
    }

    private static func isTinyFontSize(_ val: String) -> Bool {
        guard let n = parseLeadingNumber(val) else { return false }
        if n <= 0 { return true }
        let unit = val.drop(while: { $0.isNumber || $0 == "." || $0 == "+" || $0 == "-" || $0 == " " })
        switch unit {
        case "", "px", "pt": return n <= 1.0
        case "em", "rem": return n <= 0.08
        case "%": return n <= 5.0
        default: return false
        }
    }

    private static func isZeroDimension(_ val: String) -> Bool {
        guard let n = parseLeadingNumber(val) else { return false }
        return n == 0
    }

    private static let namedColours: [String: String] = [
        "white": "#ffffff", "black": "#000000", "transparent": "transparent",
        "red": "#ff0000", "blue": "#0000ff", "green": "#008000",
        "gray": "#808080", "grey": "#808080", "silver": "#c0c0c0",
    ]

    private static func normaliseColour(_ raw: String) -> String? {
        let token = raw.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? raw
        if let named = namedColours[token] { return named }
        if token.hasPrefix("#") {
            let hex = String(token.dropFirst())
            if hex.count == 3, hex.allSatisfy(\.isHexDigit) {
                return "#" + hex.map { "\($0)\($0)" }.joined()
            }
            if hex.count == 6, hex.allSatisfy(\.isHexDigit) {
                return "#" + hex
            }
            if hex.count == 8, hex.allSatisfy(\.isHexDigit) {
                // rgba hex with 00 alpha is transparent
                if hex.hasSuffix("00") { return "transparent" }
                return "#" + String(hex.prefix(6))
            }
        }
        if raw.hasPrefix("rgb(") || raw.hasPrefix("rgba("),
           let open = raw.firstIndex(of: "("), let close = raw.firstIndex(of: ")"), open < close {
            let nums = raw[raw.index(after: open)..<close].split(separator: ",").map {
                $0.trimmingCharacters(in: .whitespaces)
            }
            if nums.count >= 3, let r = Int(nums[0]), let g = Int(nums[1]), let b = Int(nums[2]) {
                if nums.count >= 4, let a = Double(nums[3]), a <= 0.01 { return "transparent" }
                return String(format: "#%02x%02x%02x", max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)))
            }
        }
        return nil
    }

    private static func visibleTextCount(_ text: String) -> Int {
        guard !text.isEmpty else { return 0 }
        let collapsed = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return collapsed.count
    }
}
