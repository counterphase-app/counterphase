import CoreFoundation

import Foundation

package enum MailText {
    static let bodyLimit = 64 * 1024

    package static func messageIDs(in header: String) -> [String] {
        let matches = header.ranges(of: /<[^<>\s\p{Cc}]+@[^<>\s\p{Cc}]+>/)
        return matches.map { String(header[$0]) }
    }

    package static func plainBody(_ body: String, isHTML: Bool) -> String {
        let text = if isHTML {
            htmlToText(prefix(body, bytes: 4 * bodyLimit))
        } else {
            body
        }
        return prefix(text.trimmingCharacters(in: .whitespacesAndNewlines), bytes: bodyLimit)
    }

    private static func prefix(_ value: String, bytes: Int) -> String {
        guard value.utf8.count > bytes else { return value }
        let prefix = value.utf8.prefix(bytes)
        // Decode at a scalar boundary, so a replacement character cannot exceed the cap.
        for dropped in 0...3 {
            if let decoded = String(bytes: prefix.dropLast(dropped), encoding: .utf8) { return decoded }
        }
        return ""
    }

    private static func htmlToText(_ html: String) -> String {
        let stripped = stripHiddenHTML(
            html.replacing(/(?is)<!--.*?(?:-->|$)|<(script|style|head)\b[^>]*>.*?(?:<\/\1\s*>|$)/, with: "")
        )
        let visible = stripped
            .replacing(/(?i)<\/?(?:br|p|div|li|tr|h[1-6]|blockquote)\b[^>]*>/, with: "\n")
            .replacing(/<(?:[^<>"']|"[^"]*"|'[^']*')*(?:>|$)/, with: "")
        let entities = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ",
                        "ndash": "–", "mdash": "—", "hellip": "…", "copy": "©",
                        "lsquo": "‘", "rsquo": "’", "ldquo": "“", "rdquo": "”"]
        return replacing(visible, /&(#(?:[xX][0-9a-fA-F]+|[0-9]+)|[a-zA-Z]+);/) { match in
            let key = match.1.lowercased()
            if let value = entities[key] { return value }
            guard key.hasPrefix("#") else { return String(match.0) }
            let hex = key.hasPrefix("#x")
            guard let number = UInt32(key.dropFirst(hex ? 2 : 1), radix: hex ? 16 : 10),
                  let scalar = Unicode.Scalar(number) else { return String(match.0) }
            return String(scalar)
        }
        .replacing(/[ \t]+/, with: " ")
        .replacing(/\n(?:[ \t]*\n){2,}/, with: "\n\n")
    }

    private static let voidHTMLTags: Set<String> = [
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
    ]

    /// Drops elements hidden by `display:none`, `visibility:hidden`, `opacity:0`, tiny font-size (<=1px),
    /// matching fg/bg colour, `hidden` or `aria-hidden="true"` before general tag stripping.
    private static func stripHiddenHTML(_ html: String) -> String {
        guard html.contains("<") else { return html }
        var out = String()
        out.reserveCapacity(html.count)
        var idx = html.startIndex
        let end = html.endIndex
        var skipStack: [String] = []
        // Open elements outside hidden blocks, each with whether its text is at a tiny inherited font size.
        var fonts: [(name: String, tiny: Bool)] = []
        func emit(_ text: Substring) {
            if fonts.last?.tiny == true { out.append(" ") } else { out.append(contentsOf: text) }
        }

        while idx < end {
            guard let lt = html[idx...].firstIndex(of: "<") else {
                if skipStack.isEmpty { emit(html[idx...]) }
                break
            }
            if lt > idx, skipStack.isEmpty { emit(html[idx..<lt]) }
            // Find closing '>' outside quotes
            var i = html.index(after: lt)
            var quote: Character? = nil
            var gt: String.Index? = nil
            while i < end {
                let c = html[i]
                if let q = quote { if c == q { quote = nil } }
                else if c == "\"" || c == "'" { quote = c }
                else if c == ">" { gt = i; break }
                i = html.index(after: i)
            }
            guard let closeGT = gt else {
                if skipStack.isEmpty { out.append(contentsOf: html[lt..<end]) }
                break
            }
            let afterGT = html.index(after: closeGT)
            let tag = html[lt..<afterGT]
            var inner = tag.dropFirst().dropLast()
            while inner.first?.isWhitespace == true { inner = inner.dropFirst() }
            if let first = inner.first, first != "!" && first != "?" {
                let isClosing = first == "/"
                if isClosing { inner = inner.dropFirst(); while inner.first?.isWhitespace == true { inner = inner.dropFirst() } }
                let nameEnd = inner.firstIndex(where: { $0.isWhitespace || $0 == "/" }) ?? inner.endIndex
                let name = inner[..<nameEnd].lowercased()
                let rest = inner[nameEnd...]
                let selfClosing = !isClosing && rest.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix("/")
                if !name.isEmpty, name.first?.isLetter == true {
                    if !skipStack.isEmpty {
                        if isClosing, let matchIdx = skipStack.lastIndex(of: name) {
                            skipStack.removeSubrange(matchIdx..<skipStack.count)
                            if skipStack.isEmpty { out.append(" ") }
                        } else if !isClosing, !selfClosing, !voidHTMLTags.contains(name), name == skipStack.last {
                            skipStack.append(name)
                        }
                    } else if isClosing {
                        if let open = fonts.lastIndex(where: { $0.name == name }) { fonts.removeSubrange(open..<fonts.count) }
                        out.append(contentsOf: tag)
                    } else {
                        let verdict = hiddenVerdict(rest)
                        if verdict.hidden || (verdict.tinyFont == true && !layoutContainers.contains(name)) {
                            if selfClosing || voidHTMLTags.contains(name) { out.append(" ") }
                            else { skipStack.append(name) }
                        } else {
                            out.append(contentsOf: tag)
                            if !selfClosing, !voidHTMLTags.contains(name) {
                                fonts.append((name, verdict.tinyFont ?? (fonts.last?.tiny ?? false)))
                            }
                        }
                    }
                    idx = afterGT
                    continue
                }
            }
            if skipStack.isEmpty { out.append(contentsOf: tag) }
            idx = afterGT
        }
        return out
    }

    /// Elements where a tiny font size is a layout trick, not hiding: email builders such as MJML set `font-size:0px` on
    /// table cells and column wrappers to close the gaps between columns, and every child sets its own size. There the
    /// size is inherited (only text still at that size is dropped) rather than the whole subtree (8 December 2026: a
    /// newsletter's whole text was lost, and its summary said the email had no text).
    static let layoutContainers: Set<String> = [
        "html", "body", "div", "table", "tbody", "thead", "tfoot", "tr", "td", "th", "center", "section", "article", "main",
        "header", "footer", "ul", "ol", "li", "blockquote",
    ]

    static let tinyFontPattern = #"font-size\s*:\s*(?:0(?:\.\d+)?|1(?:\.0+)?)\s*(?:px|pt|em|rem|%)?\s*(?:!important)?(?=[;"'\s]|$)"#
    static let fontSizePattern = #"font-size\s*:\s*[0-9.]"#

    /// Hidden by anything but the font size, and the font size's own verdict (nil: no numeric font size set).
    static func hiddenVerdict(_ raw: Substring) -> (hidden: Bool, tinyFont: Bool?) {
        let hidden = isHiddenTagAttributes(raw)
        guard let styleRange = raw.lowercased().range(of: #"style\s*=\s*(?:"([^"]*)"|'([^']*)')"#, options: .regularExpression) else {
            return (hidden, nil)
        }
        let style = String(raw.lowercased()[styleRange])
        guard style.range(of: fontSizePattern, options: .regularExpression) != nil else { return (hidden, nil) }
        return (hidden, style.range(of: tinyFontPattern, options: .regularExpression) != nil)
    }

    /// Hidden by attributes or style, leaving out the font size (`hiddenVerdict` reads that).
    private static func isHiddenTagAttributes(_ raw: Substring) -> Bool {
        let lower = raw.lowercased()
        if lower.range(of: #"(?:^|\s)hidden(?:\s*=\s*(?:"(?!(?:false)")[^"]*"|'(?!(?:false)')[^']*'|(?!(?:false)\b)[^\s/>]+))?(?=\s|/|$)"#,
                       options: .regularExpression) != nil {
            return true
        }
        if lower.range(of: #"aria-hidden\s*=\s*(?:"true"|'true'|true)\b"#, options: .regularExpression) != nil {
            return true
        }
        guard let styleRange = lower.range(of: #"style\s*=\s*(?:"([^"]*)"|'([^']*)')"#, options: .regularExpression) else {
            return false
        }
        let style = String(lower[styleRange])
        // `line-height:0` or `min-width:0` is layout, not hiding: the dimension must be the whole property name.
        if style.range(of: #"display\s*:\s*none\b|visibility\s*:\s*(?:hidden|collapse)\b|opacity\s*:\s*0(?:\.0+)?\s*(?:%|!important)?(?=[;"'\s]|$)|(?<![a-z-])(?:max-)?(?:height|width)\s*:\s*0(?:\.0+)?\s*(?:px|pt|em|rem|%)?\s*(?:!important)?(?=[;"'\s]|$)"#,
                       options: .regularExpression) != nil {
            return true
        }
        if let fgM = style.range(of: #"(?:^|[;"'\s])color\s*:\s*([#a-z0-9(),.\s]+?)(?=[;"']|$)"#, options: .regularExpression),
           let bgM = style.range(of: #"background(?:-color)?\s*:\s*([#a-z0-9(),.\s]+?)(?=[;"']|$)"#, options: .regularExpression) {
            let fg = style[fgM].split(separator: ":").last?.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ").first
            let bg = style[bgM].split(separator: ":").last?.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: " ").first
            if let fg, let bg, !fg.isEmpty, fg == bg { return true }
        }
        return false
    }

    package static func headers(_ text: String) -> [String: String] {
        let unfolded = text.replacing(/\r?\n[ \t]+/, with: " ")
        var headers: [String: String] = [:]
        for line in unfolded.split(whereSeparator: \.isNewline) {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if headers[key] == nil { headers[key] = value }
        }
        return headers
    }

    package static func decodeBody(_ bytes: Data, charset: String?, transferEncoding: String?) -> String {
        let decoded: Data
        switch transferEncoding?.lowercased() {
        case "base64":
            let alphabet = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=".utf8)
            let clean = bytes.filter { alphabet.contains($0) }
            // A partial IMAP fetch can end mid-quad.
            decoded = Data(base64Encoded: clean.prefix(clean.count - clean.count % 4)) ?? Data()
        case "quoted-printable":
            decoded = quotedPrintable(bytes)
        default:
            decoded = bytes
        }
        let charset = charset ?? "utf-8"
        let cf = CFStringConvertIANACharSetNameToEncoding(charset as CFString)
        let encoding = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(cf))
        return String(data: decoded, encoding: encoding) ?? String(decoding: decoded, as: UTF8.self)
    }

    package static func decodeHeader(_ header: String) -> String {
        // Adjacent encoded words ignore the whitespace separating them (RFC 2047).
        let joined = header.replacing(/\?=[ \t]+(?==\?)/, with: "?=")
        return replacing(joined, /=\?([^? \t]+)\?([bBqQ])\?([^?]*)\?=/) { match in
            let isBase64 = match.2.lowercased() == "b"
            let text = isBase64 ? String(match.3) : String(match.3.replacing("_", with: " "))
            return decodeBody(Data(text.utf8), charset: String(match.1),
                              transferEncoding: isBase64 ? "base64" : "quoted-printable")
        }
    }

    static func replacing<Output>(_ text: String, _ regex: Regex<Output>,
                                  transform: (Output) -> String) -> String {
        var result = ""
        var start = text.startIndex
        for match in text.matches(of: regex) {
            result += text[start..<match.range.lowerBound]
            result += transform(match.output)
            start = match.range.upperBound
        }
        result += text[start...]
        return result
    }

    private static func quotedPrintable(_ data: Data) -> Data {
        let bytes = Array(data)
        var result = Data()
        var index = 0
        while index < bytes.count {
            if bytes[index] == 61 {
                if index + 2 < bytes.count {
                    if bytes[index + 1] == 13, bytes[index + 2] == 10 {
                        index += 3
                        continue
                    }
                    let pair = String(decoding: bytes[(index + 1)...(index + 2)], as: UTF8.self)
                    if let byte = UInt8(pair, radix: 16) {
                        result.append(byte)
                        index += 3
                        continue
                    }
                }
                if index + 1 < bytes.count, bytes[index + 1] == 10 {
                    index += 2
                    continue
                }
            }
            result.append(bytes[index])
            index += 1
        }
        return result
    }
}
