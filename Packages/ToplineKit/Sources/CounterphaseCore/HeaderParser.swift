// Header and snippet parsing. Port of tools/nc/nclib/parse.py, including the parts of Python's email
// package it relies on (RFC 2047 words, address lists, RFC 2822 dates, Content-Type parameters).
// Pure functions, no I/O.

import CryptoKit
import Foundation

/// The header fields the pipeline stores, as `parse.parse_headers` returns them.
public struct ParsedHeaders: Codable, Sendable, Hashable {
    public var mid: String
    public var hdrTs: Int?
    public var fromName = "", fromAddr = "", toAddrs = "", ccAddrs = "", replyTo = ""
    public var subject = "", inReplyTo = "", refs = ""
    public var listUnsub = 0
    public var listId = "", precedence = "", autoSubmitted = ""
    public var esp = 0
    public var returnPath = ""
    public var contentType = "", boundary = "", charset = "utf-8", transferEncoding = ""

    enum CodingKeys: String, CodingKey {
        case mid, refs, esp, precedence, subject
        case hdrTs = "hdr_ts", fromName = "from_name", fromAddr = "from_addr", toAddrs = "to_addrs", ccAddrs = "cc_addrs"
        case replyTo = "reply_to", inReplyTo = "in_reply_to", listUnsub = "list_unsub", listId = "list_id"
        case autoSubmitted = "auto_submitted", returnPath = "return_path"
        case contentType = "_ctype", boundary = "_boundary", charset = "_charset", transferEncoding = "_cte"
    }
}

public enum HeaderParser {
    public static let snippetLength = 300
    static let espHeaders = ["feedback-id", "x-ses-outgoing", "x-mailgun-sid", "x-sg-eid", "x-mc-user", "x-campaign", "x-campaignid"]

    // MARK: parse_headers

    /// Raw header bytes to the fields the pipeline stores. `timeZone` interprets a date that disclaims its
    /// zone ("-0000"), as Python's naive `datetime.timestamp()` does with the local zone.
    public static func parse(_ raw: Data, timeZone: TimeZone = .current) -> ParsedHeaders {
        let msg = RawMessage(raw)
        let frm = addrs(msg, "From")
        let subject = clean(decodeWords(msg.get("Subject")))
        let mid = mids(msg.get("Message-ID"))
        let dateTs = parseDate(msg.get("Date") ?? "None", timeZone: timeZone)
        let rp = addrs(msg, "Return-Path")
        var h = ParsedHeaders(mid: mid.first ?? "")
        h.hdrTs = dateTs
        h.fromName = frm.first?.0 ?? ""
        h.fromAddr = frm.first?.1 ?? ""
        h.toAddrs = addrs(msg, "To").map(\.1).joined(separator: " ")
        h.ccAddrs = addrs(msg, "Cc").map(\.1).joined(separator: " ")
        h.replyTo = addrs(msg, "Reply-To").map(\.1).joined(separator: " ")
        h.subject = subject.pyPrefix(300)
        h.inReplyTo = mids(msg.get("In-Reply-To")).prefix(1).joined(separator: " ")
        h.refs = mids(msg.getAll("References").joined(separator: " ")).suffix(20).joined(separator: " ")
        h.listUnsub = (msg.get("List-Unsubscribe") ?? "").isEmpty ? 0 : 1
        h.listId = clean(decodeWords(msg.get("List-Id"))).pyPrefix(200)
        h.precedence = clean(msg.get("Precedence") ?? "").pyLower.pyPrefix(40)
        h.autoSubmitted = clean(msg.get("Auto-Submitted") ?? "").pyLower.pyPrefix(40)
        h.esp = espHeaders.contains { !(msg.get($0) ?? "").isEmpty } ? 1 : 0
        h.returnPath = rp.first?.1 ?? ""
        h.contentType = msg.contentType
        h.boundary = msg.param("boundary") ?? ""
        h.charset = msg.contentCharset ?? "utf-8"
        h.transferEncoding = clean(msg.get("Content-Transfer-Encoding") ?? "").pyLower
        if h.mid.isEmpty {
            let key = [dateTs.map(String.init) ?? "None", h.fromAddr, subject].joined(separator: "|")
            h.mid = "nomid:" + Insecure.SHA1.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        return h
    }

    static let whitespace = PyRegex(#"\s+"#)
    static func clean(_ s: String) -> String { whitespace.sub(s, " ").pyStrip }

    static let midRe = PyRegex(#"<([^<>\s]+)>"#)
    static func mids(_ v: String?) -> [String] { midRe.findall(v ?? "").map(\.pyLower) }

    static func addrs(_ msg: RawMessage, _ name: String) -> [(String, String)] {
        AddressParser.getaddresses(msg.getAll(name)).compactMap { n, a in
            let a = a.pyStrip.pyLower
            return a.pyContains("@") ? (clean(decodeWords(n)), a) : nil
        }
    }

    // MARK: snippet

    /// Short plain-text snippet from the first bytes of a body, given parsed headers.
    public static func snippet(_ body: Data, _ h: ParsedHeaders) -> String {
        guard !body.isEmpty else { return "" }
        let ctype = h.contentType.isEmpty ? "text/plain" : h.contentType
        return findText([UInt8](body), ctype, h.boundary, h.charset, h.transferEncoding)?.1 ?? ""
    }

    static func findText(_ data: [UInt8], _ ctype: String, _ boundary: String, _ charset: String, _ cte: String,
                         _ depth: Int = 0) -> (String, String)? {
        if ctype.pyStartsWith("multipart/") && !boundary.isEmpty && depth < 4 {
            var htmlHit: (String, String)?
            let sep = Array("--".utf8) + boundary.unicodeScalars.map { $0.isASCII ? UInt8($0.value) : UInt8(ascii: "?") }
            for var part in Bytes.split(data, sep).dropFirst() {
                part = Array(part.drop { $0 == 13 || $0 == 10 })
                if part.starts(with: [45, 45]) { break }
                guard let (s, e) = Bytes.blankLine(part) else { continue }
                let ph = RawMessage(Data(part[..<s] + [13, 10, 13, 10]))
                let hit = findText(Array(part[e...]), ph.contentType, ph.param("boundary") ?? "", ph.contentCharset ?? "utf-8",
                                   ph.get("Content-Transfer-Encoding") ?? "", depth + 1)
                if let hit, hit.0 == "plain", !hit.1.isEmpty { return hit }
                if let hit, !hit.1.isEmpty, htmlHit == nil { htmlHit = hit }
            }
            return htmlHit
        }
        if ctype == "text/plain" || (ctype.isEmpty && depth == 0) {
            return ("plain", tidy(decodeBody(data, cte, charset)))
        }
        if ctype == "text/html" {
            return ("html", tidy(htmlToText(decodeBody(data, cte, charset))))
        }
        return nil
    }

    static let b64Strip = PyRegex(#"[^A-Za-z0-9+/]"#)

    /// `_decode_body`: transfer decoding, then the charset with replacement characters.
    public static func decodeBody(_ data: [UInt8], _ cte: String, _ charset: String) -> String {
        var data = data
        switch cte.pyLower {
        case "base64":
            var kept = data.filter { ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || ($0 >= 48 && $0 <= 57) || $0 == 43 || $0 == 47 }
            kept = Array(kept.prefix(kept.count / 4 * 4))
            if let d = Data(base64Encoded: Data(kept)) { data = [UInt8](d) }
        case "quoted-printable":
            data = Bytes.quotedPrintable(data)
        default: break
        }
        return (try? Charsets.decode(data, charset.isEmpty ? "utf-8" : charset, strict: false))
            ?? (try! Charsets.decode(data, "utf-8", strict: false))
    }

    static let comments = PyRegex(#"(?is)<!--.*?(-->|$)"#)
    static let blocks = PyRegex(#"(?is)<(style|script|head|title)\b.*?(</\1>|$)"#)
    static let tags = PyRegex(#"(?is)<[^>]*(>|$)"#)

    public static func htmlToText(_ s: String) -> String {
        let noComments = comments.sub(s, " ")
        let noHidden = HiddenHTMLStripper.strip(noComments).html
        return HTMLEntities.unescape(tags.sub(blocks.sub(noHidden, " "), " "))
    }

    static let invisible = PyRegex("[\u{200B}-\u{200F}\u{034F}\u{00AD}\u{FEFF}\u{2060}\u{180E}\u{2007}\u{00A0}]")
    static let urls = PyRegex(#"https?://\S+"#)
    static let quoted = PyRegex(#"(?m)^\s*>.*$"#)
    static let rules = PyRegex(#"[-=_*]{4,}"#)

    public static func tidy(_ text: String) -> String {
        var t = invisible.sub(text, " ")
        t = urls.sub(t, " ")
        t = quoted.sub(t, " ")
        t = rules.sub(t, " ")
        return clean(t).pyPrefix(snippetLength)
    }

    // MARK: RFC 2047 encoded words (email.header.decode_header + make_header + str)

    static let encodedWord = PyRegex(#"=\?([^?]*?)\?([qQbB])\?(.*?)\?="#, multiline: true)

    /// `_dec`: decode encoded words; on any decoding error keep the raw value, as the prototype does.
    public static func decodeWords(_ v: String?) -> String {
        guard let v else { return "" }
        return (try? decodeHeader(v)) ?? v
    }

    struct DecodeError: Error {}

    static func decodeHeader(_ header: String) throws -> String {
        guard encodedWord.search(header) != nil else { return header }
        // (text, encoding, charset); encoding nil for plain text
        var words: [(String, String?, String?)] = []
        for line in pySplitLines(header) {
            var first = true, last = 0
            let ms = encodedWord.finditer(line)
            var pieces: [(String, (String, String, String)?)] = []
            for m in ms {
                pieces.append((line.pySlice(last, m.start), (m.group(1)!, m.group(2)!, m.group(3)!)))
                last = m.end
            }
            pieces.append((line.pySlice(last), nil))
            for (unenc0, enc) in pieces {
                var unenc = unenc0
                if first { unenc = unenc.pyLStrip; first = false }
                if !unenc.isEmpty { words.append((unenc, nil, nil)) }
                if let (cs, e, text) = enc { words.append((text, e.pyLower, cs.pyLower)) }
            }
        }
        var drop: [Int] = []
        for n in words.indices where n > 1 && words[n].1 != nil && words[n - 2].1 != nil && words[n - 1].0.pyIsSpace {
            drop.append(n - 1)
        }
        for d in drop.reversed() { words.remove(at: d) }
        var decoded: [([UInt8], String?)] = []
        for (text, enc, cs) in words {
            switch enc {
            case nil: decoded.append((latin1Bytes(text), cs))
            case "q": decoded.append((qDecode(text), cs))
            default: decoded.append((try b64Decode(text), cs))
            }
        }
        var collapsed: [([UInt8], String?)] = []
        for (w, cs) in decoded {
            if let last = collapsed.last, last.1 == cs {
                collapsed[collapsed.count - 1].0 = last.0 + (cs == nil ? [32] : []) + w
            } else { collapsed.append((w, cs)) }
        }
        // make_header: decode each chunk; None means us-ascii.
        var chunks: [(String, String)] = []
        for (bytes, cs) in collapsed {
            let name = Charsets.charsetName(cs ?? "us-ascii")
            var s = try Charsets.decode(bytes, name == "us-ascii" ? "us-ascii" : name, strict: true)
            var outName = name
            if name == "us-ascii" && !s.unicodeScalars.allSatisfy(\.isASCII) { outName = "utf-8" }
            if let last = chunks.last, last.1 == outName { s = last.0 + " " + s; chunks.removeLast() }
            chunks.append((s, outName))
        }
        func nonctext(_ c: Unicode.Scalar) -> Bool { PyChar.isSpace(c) || c == "(" || c == ")" || c == "\\" }
        var out = "", lastcs: String?, lastspace = false, started = false
        for (string, cs) in chunks {
            var nextcs: String? = cs
            if started {
                let hasspace = string.unicodeScalars.first.map(nonctext) ?? false
                if lastcs != nil && lastcs != "us-ascii" {
                    if (nextcs == nil || nextcs == "us-ascii") && !hasspace { out += " "; nextcs = nil }
                } else if nextcs != nil && nextcs != "us-ascii" && !lastspace { out += " " }
            }
            lastspace = string.unicodeScalars.last.map(nonctext) ?? false
            lastcs = nextcs
            out += string
            started = true
        }
        return out
    }

    static func latin1Bytes(_ s: String) -> [UInt8] { s.unicodeScalars.map { UInt8(truncatingIfNeeded: $0.value) } }

    static func qDecode(_ s: String) -> [UInt8] {
        let u = Array(s.pyReplace("_", " ").unicodeScalars)
        var out: [UInt8] = [], i = 0
        while i < u.count {
            if u[i] == "=", i + 2 < u.count, let a = hexValue(u[i + 1]), let b = hexValue(u[i + 2]) {
                out.append(UInt8(a * 16 + b)); i += 3; continue
            }
            out.append(UInt8(truncatingIfNeeded: u[i].value)); i += 1
        }
        return out
    }

    static func hexValue(_ c: Unicode.Scalar) -> Int? {
        switch c.value {
        case 48...57: return Int(c.value) - 48
        case 65...70: return Int(c.value) - 55
        case 97...102: return Int(c.value) - 87
        default: return nil
        }
    }

    static func b64Decode(_ s0: String) throws -> [UInt8] {
        var s = s0
        let pad = s.pyLen % 4
        if pad != 0 { s += String("===".prefix(4 - pad)) }
        let alphabet = s.unicodeScalars.filter { $0.isASCII && ($0.properties.isAlphabetic || ("0"..."9").contains($0) || $0 == "+" || $0 == "/") }
        let n = alphabet.count
        if n % 4 == 1 { throw DecodeError() }
        var str = String(String.UnicodeScalarView(alphabet))
        if n % 4 != 0 { str += String(repeating: "=", count: 4 - n % 4) }
        guard let d = Data(base64Encoded: str) else { throw DecodeError() }
        return [UInt8](d)
    }

    // MARK: RFC 2822 dates (email.utils.parsedate_to_datetime)

    static let monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
                             "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
                             "november", "december"]
    static let dayNames = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
    static let zones = ["UT": 0, "UTC": 0, "GMT": 0, "Z": 0, "AST": -400, "ADT": -300, "EST": -500, "EDT": -400,
                        "CST": -600, "CDT": -500, "MST": -700, "MDT": -600, "PST": -800, "PDT": -700]

    static func looseInt(_ s: String) -> Int? {
        var t = s.pyStrip, sign = 1
        if t.pyStartsWith("-") { sign = -1; t = t.pySlice(1) } else if t.pyStartsWith("+") { t = t.pySlice(1) }
        return pyInt(t).map { $0 * sign }
    }

    /// Seconds since 1970, or nil when Python would raise.
    public static func parseDate(_ value: String, timeZone: TimeZone) -> Int? {
        var data = value.pySplit
        guard !data.isEmpty else { return nil }
        if data[0].pyEndsWith(",") || dayNames.contains(data[0].pyLower) {
            data.removeFirst()
        } else {
            let i = data[0].pyRFind(",")
            if i >= 0 { data[0] = data[0].pySlice(i + 1) }
        }
        if data.count == 3 {
            let stuff = data[0].pySplit("-")
            if stuff.count == 3 { data = stuff + data[1...] }
        }
        if data.count == 4 {
            let s = data[3]
            var i = s.pyFind("+")
            if i == -1 { i = s.pyFind("-") }
            if i > 0 { data = Array(data[..<3]) + [s.pySlice(nil, i), s.pySlice(i)] } else { data.append("") }
        }
        guard data.count >= 5 else { return nil }
        var dd = data[0], mm = data[1].pyLower, yy = data[2], tm = data[3], tz = data[4]
        guard !dd.isEmpty, !mm.isEmpty, !yy.isEmpty else { return nil }
        if !monthNames.contains(mm) {
            (dd, mm) = (mm, dd.pyLower)
            guard monthNames.contains(mm) else { return nil }
        }
        var month = monthNames.firstIndex(of: mm)! + 1
        if month > 12 { month -= 12 }
        if dd.pyEndsWith(",") { dd = dd.pySlice(nil, -1) }
        if yy.pyFind(":") > 0 { (yy, tm) = (tm, yy) }
        guard !yy.isEmpty else { return nil }
        if yy.pyEndsWith(",") {
            yy = yy.pySlice(nil, -1)
            guard !yy.isEmpty else { return nil }
        }
        if !PyChar.isDigit(yy.unicodeScalars.first!) { (yy, tz) = (tz, yy) }
        guard !tm.isEmpty else { return nil }
        if tm.pyEndsWith(",") { tm = tm.pySlice(nil, -1) }
        var parts = tm.pySplit(":")
        let thh: String, tmm: String, tss: String
        if parts.count == 2 { (thh, tmm, tss) = (parts[0], parts[1], "0") }
        else if parts.count == 3 { (thh, tmm, tss) = (parts[0], parts[1], parts[2]) }
        else if parts.count == 1 && parts[0].pyContains(".") {
            parts = parts[0].pySplit(".")
            if parts.count == 2 { (thh, tmm, tss) = (parts[0], parts[1], "0") }
            else if parts.count == 3 { (thh, tmm, tss) = (parts[0], parts[1], parts[2]) }
            else { return nil }
        } else { return nil }
        guard var year = looseInt(yy), let day = looseInt(dd), let hour = looseInt(thh), let minute = looseInt(tmm),
              let second = looseInt(tss) else { return nil }
        if year < 100 { year += year > 68 ? 1900 : 2000 }
        var offset: Int? = nil
        let tzu = tz.uppercased()
        if let z = zones[tzu] { offset = z } else {
            offset = looseInt(tz)
            if offset == 0 && tz.pyStartsWith("-") { offset = nil }
        }
        if let o = offset, o != 0 {
            let sign = o < 0 ? -1 : 1, a = abs(o)
            offset = sign * ((a / 100) * 3600 + (a % 100) * 60)
        }
        guard PyDate(year, month, day) != nil, (0...23).contains(hour), (0...59).contains(minute), (0...59).contains(second) else { return nil }
        if let o = offset {
            guard abs(o) < 86400 else { return nil }
            return daysFromCivil(year, month, day) * 86400 + hour * 3600 + minute * 60 + second - o
        }
        return Int(localTimestamp(year, month, day, hour, minute, Double(second), in: timeZone))
    }
}

/// Python `str.splitlines()` without line ends.
func pySplitLines(_ s: String) -> [String] {
    var out: [String] = [], cur = String.UnicodeScalarView()
    let u = Array(s.unicodeScalars)
    var i = 0
    while i < u.count {
        let c = u[i]
        switch c.value {
        case 0x0A, 0x0B, 0x0C, 0x1C, 0x1D, 0x1E, 0x85, 0x2028, 0x2029:
            out.append(String(cur)); cur = String.UnicodeScalarView()
        case 0x0D:
            out.append(String(cur)); cur = String.UnicodeScalarView()
            if i + 1 < u.count && u[i + 1] == "\n" { i += 1 }
        default: cur.append(c)
        }
        i += 1
    }
    if !cur.isEmpty { out.append(String(cur)) }
    return out
}

// MARK: - A message's header block (email.feedparser with the compat32 policy)

struct RawMessage {
    var headers: [(name: String, value: String)] = []

    static let headerLine = PyRegex(#"^(From |[\x{21}-\x{39}\x{3b}-\x{7e}]*:|[\t ])"#)

    init(_ raw: Data) {
        // Bytes become one code point each, as Python's ASCII-with-surrogateescape decoding does for ASCII.
        let text = String(String.UnicodeScalarView(raw.map { Unicode.Scalar($0) }))
        var lines: [String] = []
        let u = Array(text.unicodeScalars)
        var i = 0, start = 0
        while i < u.count {
            if u[i] == "\r" || u[i] == "\n" {
                var e = i + 1
                if u[i] == "\r" && e < u.count && u[e] == "\n" { e += 1 }
                lines.append(String(String.UnicodeScalarView(u[start..<e]))); start = e; i = e
            } else { i += 1 }
        }
        if start < u.count { lines.append(String(String.UnicodeScalarView(u[start...]))) }
        var block: [String] = []
        for line in lines {
            if Self.headerLine.match(line) == nil { break }
            block.append(line)
        }
        var last: [String] = []
        func flush() {
            guard let first = last.first else { return }
            let i = first.pyFind(":")
            let name = first.pySlice(nil, i)
            let value = (first.pySlice(i + 1).pyLStrip(" \t") + last.dropFirst().joined()).pyRStrip("\r\n")
            headers.append((name, value))
            last = []
        }
        for (n, line) in block.enumerated() {
            if let c = line.unicodeScalars.first, c == " " || c == "\t" {
                if !last.isEmpty { last.append(line) }
                continue
            }
            flush()
            if line.pyStartsWith("From ") {
                if n == block.count - 1 { break }
                continue
            }
            if line.pyFind(":") <= 0 { continue }
            last = [line]
        }
        flush()
    }

    func get(_ name: String) -> String? {
        let n = name.pyLower
        return headers.first { $0.name.pyLower == n }?.value
    }

    func getAll(_ name: String) -> [String] {
        let n = name.pyLower
        return headers.filter { $0.name.pyLower == n }.map(\.value)
    }

    /// `get_content_type()`.
    var contentType: String {
        guard let v = get("content-type") else { return "text/plain" }
        let i = v.pyFind(";")
        let c = (i >= 0 ? v.pySlice(nil, i) : v).pyStrip.pyLower
        return c.pySplit("/").count == 2 ? c : "text/plain"
    }

    /// `get_param(name)`, unquoted.
    func param(_ name: String) -> String? {
        guard let v = get("content-type") else { return nil }
        for p in Self.parseParams(v).dropFirst() {
            let i = p.pyFind("=")
            let (k, val) = i >= 0 ? (p.pySlice(nil, i).pyStrip, p.pySlice(i + 1).pyStrip) : (p.pyStrip, "")
            if k.pyLower == name.pyLower { return Self.unquote(val) }
        }
        return nil
    }

    var contentCharset: String? {
        guard let c = param("charset"), c.unicodeScalars.allSatisfy(\.isASCII) else { return nil }
        return c.pyLower
    }

    static func parseParams(_ s0: String) -> [String] {
        var s = ";" + s0
        var out: [String] = []
        while s.pyStartsWith(";") {
            s = s.pySlice(1)
            var end = s.pyFind(";")
            func quotes(_ e: Int) -> Int {
                let pre = s.pySlice(nil, e)
                return pre.pySplit("\"").count - 1 - (pre.pySplit("\\\"").count - 1)
            }
            while end > 0 && quotes(end) % 2 != 0 { end = s.pyFind(";", from: end + 1) }
            if end < 0 { end = s.pyLen }
            var f = s.pySlice(nil, end)
            let i = f.pyFind("=")
            if i >= 0 { f = f.pySlice(nil, i).pyStrip.pyLower + "=" + f.pySlice(i + 1).pyStrip }
            out.append(f.pyStrip)
            s = s.pySlice(end)
        }
        return out
    }

    static func unquote(_ s: String) -> String {
        if s.pyLen > 1 {
            if s.pyStartsWith("\"") && s.pyEndsWith("\"") { return s.pySlice(1, -1).pyReplace("\\\\", "\\").pyReplace("\\\"", "\"") }
            if s.pyStartsWith("<") && s.pyEndsWith(">") { return s.pySlice(1, -1) }
        }
        return s
    }
}

// MARK: - Address lists (email.utils.getaddresses with strict parsing)

enum AddressParser {
    static func getaddresses(_ values: [String]) -> [(String, String)] {
        let vals = values.map { checkParens($0) ? $0 : "('', '')" }
        let all = vals.joined(separator: ", ")
        var p = AddrlistParser(all)
        let result = (all.isEmpty ? [] : p.getaddrlist()).map { $0.1.pyContains("[") ? ("", "") : $0 }
        let n = vals.reduce(0) { $0 + 1 + stripQuotedNames($1).pySplit(",").count - 1 }
        return result.count == n ? result : [("", "")]
    }

    static func escapedChars(_ s: String) -> [(Int, String)] {
        var out: [(Int, String)] = [], escape = false, pos = 0
        for (i, c) in s.unicodeScalars.enumerated() {
            pos = i
            if escape { out.append((i, "\\" + String(c))); escape = false }
            else if c == "\\" { escape = true }
            else { out.append((i, String(c))) }
        }
        if escape { out.append((pos, "\\")) }
        return out
    }

    static func stripQuotedNames(_ s: String) -> String {
        guard s.pyContains("\"") else { return s }
        var start = 0, open: Int?, result = ""
        for (pos, ch) in escapedChars(s) where ch == "\"" {
            if open == nil { open = pos } else {
                if start != open! { result += s.pySlice(start, open!) }
                start = pos + 1
                open = nil
            }
        }
        if start < s.pyLen { result += s.pySlice(start) }
        return result
    }

    static func checkParens(_ s: String) -> Bool {
        var opens = 0
        for (_, ch) in escapedChars(stripQuotedNames(s)) {
            if ch == "(" { opens += 1 } else if ch == ")" { opens -= 1; if opens < 0 { return false } }
        }
        return opens == 0
    }
}

/// email._parseaddr.AddrlistClass, line for line.
struct AddrlistParser {
    let f: [Unicode.Scalar]
    var pos = 0
    var comments: [String] = []
    static let specials = Set("()<>@,:;.\"[]".unicodeScalars)
    static let lws = Set(" \t".unicodeScalars)
    static let fws = Set(" \t\r\n".unicodeScalars)
    static let atomends = specials.union(" \t\r\n".unicodeScalars)
    static let phraseends = atomends.subtracting(["."])

    init(_ s: String) { f = Array(s.unicodeScalars) }

    var more: Bool { pos < f.count }
    var c: Unicode.Scalar { f[pos] }

    @discardableResult mutating func gotonext() -> String {
        var ws = ""
        while more {
            if Self.lws.contains(c) || c == "\n" || c == "\r" {
                if c != "\n" && c != "\r" { ws.unicodeScalars.append(c) }
                pos += 1
            } else if c == "(" { comments.append(getdelimited("(", ")\r", true)) } else { break }
        }
        return ws
    }

    mutating func getaddrlist() -> [(String, String)] {
        var out: [(String, String)] = []
        while more {
            let ad = getaddress()
            if ad.isEmpty { out.append(("", "")) } else { out += ad }
        }
        return out
    }

    mutating func getaddress() -> [(String, String)] {
        comments = []
        gotonext()
        let oldpos = pos, oldcl = comments
        let plist = getphraselist()
        gotonext()
        var ret: [(String, String)] = []
        if !more {
            if let p = plist.first { ret = [(comments.joined(separator: " "), p)] }
        } else if c == "." || c == "@" {
            pos = oldpos; comments = oldcl
            let spec = getaddrspec()
            ret = [(comments.joined(separator: " "), spec)]
        } else if c == ":" {
            pos += 1
            while more {
                gotonext()
                if more && c == ";" { pos += 1; break }
                ret += getaddress()
            }
        } else if c == "<" {
            let route = getrouteaddr()
            if !comments.isEmpty {
                ret = [(plist.joined(separator: " ") + " (" + comments.joined(separator: " ") + ")", route)]
            } else { ret = [(plist.joined(separator: " "), route)] }
        } else {
            if let p = plist.first { ret = [(comments.joined(separator: " "), p)] }
            else if Self.specials.contains(c) { pos += 1 }
        }
        gotonext()
        if more && c == "," { pos += 1 }
        return ret
    }

    mutating func getrouteaddr() -> String {
        guard c == "<" else { return "" }
        var expectRoute = false
        pos += 1
        gotonext()
        var ad = ""
        while more {
            if expectRoute { _ = getdomain(); expectRoute = false }
            else if c == ">" { pos += 1; break }
            else if c == "@" { pos += 1; expectRoute = true }
            else if c == ":" { pos += 1 }
            else { ad = getaddrspec(); pos += 1; break }
            gotonext()
        }
        return ad
    }

    mutating func getaddrspec() -> String {
        var list: [String] = []
        gotonext()
        while more {
            var preserve = true
            if c == "." {
                if let l = list.last, l.pyStrip.isEmpty { list.removeLast() }
                list.append("."); pos += 1; preserve = false
            } else if c == "\"" {
                let q = getdelimited("\"", "\"\r", false)
                list.append("\"" + q.pyReplace("\\", "\\\\").pyReplace("\"", "\\\"") + "\"")
            } else if Self.atomends.contains(c) {
                if let l = list.last, l.pyStrip.isEmpty { list.removeLast() }
                break
            } else { list.append(getatom(Self.atomends)) }
            let ws = gotonext()
            if preserve && !ws.isEmpty { list.append(ws) }
        }
        if !more || c != "@" { return list.joined() }
        list.append("@"); pos += 1
        gotonext()
        let domain = getdomain()
        return domain.isEmpty ? "" : list.joined() + domain
    }

    mutating func getdomain() -> String {
        var sd: [String] = []
        while more {
            if Self.lws.contains(c) { pos += 1 }
            else if c == "(" { comments.append(getdelimited("(", ")\r", true)) }
            else if c == "[" { sd.append("[" + getdelimited("[", "]\r", false) + "]") }
            else if c == "." { pos += 1; sd.append(".") }
            else if c == "@" { return "" }
            else if Self.atomends.contains(c) { break }
            else { sd.append(getatom(Self.atomends)) }
        }
        return sd.joined()
    }

    mutating func getdelimited(_ begin: Unicode.Scalar, _ ends: String, _ allowComments: Bool) -> String {
        guard c == begin else { return "" }
        let endSet = Set(ends.unicodeScalars)
        var out = "", quote = false
        pos += 1
        while more {
            if quote { out.unicodeScalars.append(c); quote = false }
            else if endSet.contains(c) { pos += 1; break }
            else if allowComments && c == "(" { out += getdelimited("(", ")\r", true); continue }
            else if c == "\\" { quote = true }
            else { out.unicodeScalars.append(c) }
            pos += 1
        }
        return out
    }

    mutating func getatom(_ ends: Set<Unicode.Scalar>) -> String {
        var out = ""
        while more && !ends.contains(c) { out.unicodeScalars.append(c); pos += 1 }
        return out
    }

    mutating func getphraselist() -> [String] {
        var out: [String] = []
        while more {
            if Self.fws.contains(c) { pos += 1 }
            else if c == "\"" { out.append(getdelimited("\"", "\"\r", false)) }
            else if c == "(" { comments.append(getdelimited("(", ")\r", true)) }
            else if Self.phraseends.contains(c) { break }
            else { out.append(getatom(Self.phraseends)) }
        }
        return out
    }
}

// MARK: - Bytes and charsets

enum Bytes {
    /// Python `bytes.split(sep)`.
    static func split(_ data: [UInt8], _ sep: [UInt8]) -> [[UInt8]] {
        var out: [[UInt8]] = [], start = 0, i = 0
        while i + sep.count <= data.count {
            if data[i] == sep[0] && Array(data[i..<(i + sep.count)]) == sep {
                out.append(Array(data[start..<i])); i += sep.count; start = i
            } else { i += 1 }
        }
        out.append(Array(data[start...]))
        return out
    }

    /// The first match of `\r?\n\r?\n`: (start, end).
    static func blankLine(_ d: [UInt8]) -> (Int, Int)? {
        func nl(_ i: Int) -> Int? {
            if i < d.count && d[i] == 10 { return i + 1 }
            if i + 1 < d.count && d[i] == 13 && d[i + 1] == 10 { return i + 2 }
            return nil
        }
        for s in d.indices {
            if let a = nl(s), let b = nl(a) { return (s, b) }
        }
        return nil
    }

    /// binascii.a2b_qp, as quopri.decodestring uses it.
    static func quotedPrintable(_ d: [UInt8]) -> [UInt8] {
        var out: [UInt8] = [], i = 0
        while i < d.count {
            if d[i] == 61 {
                if i + 1 < d.count && d[i + 1] == 10 { i += 2; continue }
                if i + 2 < d.count && d[i + 1] == 13 && d[i + 2] == 10 { i += 3; continue }
                if i + 1 >= d.count { i += 1; continue }
                if i + 2 < d.count, let a = HeaderParser.hexValue(Unicode.Scalar(d[i + 1])), let b = HeaderParser.hexValue(Unicode.Scalar(d[i + 2])) {
                    out.append(UInt8(a * 16 + b)); i += 3; continue
                }
            }
            out.append(d[i]); i += 1
        }
        return out
    }
}

enum Charsets {
    struct LookupError: Error {}
    struct DecodeError: Error {}

    static let cp1252: [UInt32] = [0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0,
                                   0x017D, 0, 0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A,
                                   0x0153, 0, 0x017E, 0x0178]
    static let latin9: [UInt8: UInt32] = [0xA4: 0x20AC, 0xA6: 0x160, 0xA8: 0x161, 0xB4: 0x17D, 0xB8: 0x17E, 0xBC: 0x152, 0xBD: 0x153, 0xBE: 0x178]

    /// Python codec-name normalisation for the names mail uses.
    static func charsetName(_ s: String) -> String {
        let n = s.pyLower.pyReplace("_", "-")
        switch n {
        case "utf8", "utf-8", "u8", "utf": return "utf-8"
        case "ascii", "us-ascii", "us", "646": return "us-ascii"
        case "latin1", "latin-1", "iso-8859-1", "iso8859-1", "l1", "8859", "cp819", "iso-ir-100": return "iso-8859-1"
        case "cp1252", "windows-1252": return "windows-1252"
        case "iso-8859-15", "iso8859-15", "latin9", "latin-9", "l9": return "iso-8859-15"
        default: return n
        }
    }

    static func decode(_ b: [UInt8], _ charset: String, strict: Bool) throws -> String {
        var u = String.UnicodeScalarView()
        let bad = Unicode.Scalar(0xFFFD)!
        switch charsetName(charset) {
        case "utf-8":
            if strict { guard let s = String(bytes: b, encoding: .utf8) else { throw DecodeError() }; return s }
            return String(decoding: b, as: UTF8.self)
        case "us-ascii":
            for x in b {
                if x < 0x80 { u.append(Unicode.Scalar(x)) } else if strict { throw DecodeError() } else { u.append(bad) }
            }
        case "iso-8859-1":
            for x in b { u.append(Unicode.Scalar(x)) }
        case "iso-8859-15":
            for x in b { u.append(Unicode.Scalar(latin9[x] ?? UInt32(x))!) }
        case "windows-1252":
            for x in b {
                if x >= 0x80 && x < 0xA0 {
                    let v = cp1252[Int(x) - 0x80]
                    if v == 0 { if strict { throw DecodeError() }; u.append(bad) } else { u.append(Unicode.Scalar(v)!) }
                } else { u.append(Unicode.Scalar(x)) }
            }
        default:
            let cf = CFStringConvertIANACharSetNameToEncoding(charset as CFString)
            guard cf != kCFStringEncodingInvalidId else { throw LookupError() }
            let enc = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(cf))
            if let s = String(bytes: b, encoding: enc) { return s }
            if strict { throw DecodeError() }
            return String(decoding: b, as: UTF8.self)
        }
        return String(u)
    }
}

// MARK: - HTML character references (html.unescape)

enum HTMLEntities {
    static let table: [String: String] = {
        var t: [String: String] = [:]
        for line in html5EntityTable.split(separator: "\n") {
            let p = line.split(separator: " ")
            guard p.count == 2 else { continue }
            t[String(p[0])] = String(String.UnicodeScalarView(p[1].split(separator: ".").compactMap { UInt32($0, radix: 16).flatMap(Unicode.Scalar.init) }))
        }
        return t
    }()

    static let invalidCharrefs: [Int: String] = [
        0x00: "\u{FFFD}", 0x0d: "\r", 0x80: "\u{20AC}", 0x81: "\u{81}", 0x82: "\u{201A}", 0x83: "\u{0192}", 0x84: "\u{201E}",
        0x85: "\u{2026}", 0x86: "\u{2020}", 0x87: "\u{2021}", 0x88: "\u{02C6}", 0x89: "\u{2030}", 0x8a: "\u{0160}", 0x8b: "\u{2039}",
        0x8c: "\u{0152}", 0x8d: "\u{8D}", 0x8e: "\u{017D}", 0x8f: "\u{8F}", 0x90: "\u{90}", 0x91: "\u{2018}", 0x92: "\u{2019}",
        0x93: "\u{201C}", 0x94: "\u{201D}", 0x95: "\u{2022}", 0x96: "\u{2013}", 0x97: "\u{2014}", 0x98: "\u{02DC}", 0x99: "\u{2122}",
        0x9a: "\u{0161}", 0x9b: "\u{203A}", 0x9c: "\u{0153}", 0x9d: "\u{9D}", 0x9e: "\u{017E}", 0x9f: "\u{0178}",
    ]

    static func invalidCodepoint(_ n: Int) -> Bool {
        switch n {
        case 0x1...0x8, 0xe...0x1f, 0x7f...0x9f, 0xfdd0...0xfdef, 0xb: return true
        default: return n & 0xFFFE == 0xFFFE && n <= 0x10FFFF
        }
    }

    static let charref = PyRegex(#"&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[^\t\n\f <&#;]{1,32};?)"#)

    static func unescape(_ s: String) -> String {
        guard s.pyContains("&") else { return s }
        return charref.sub(s) { m in
            let g = m.group(1)!
            if g.pyStartsWith("#") {
                let hex = g.pySlice(1, 2) == "x" || g.pySlice(1, 2) == "X"
                let digits = (hex ? g.pySlice(2) : g.pySlice(1)).pyRStrip(";")
                // Python ints do not overflow; anything this long is far beyond U+10FFFF.
                let num = digits.count > 12 ? Int.max : Int(digits, radix: hex ? 16 : 10) ?? Int.max
                if let r = invalidCharrefs[num] { return r }
                if (0xD800...0xDFFF).contains(num) || num > 0x10FFFF { return "\u{FFFD}" }
                if invalidCodepoint(num) { return "" }
                return String(Unicode.Scalar(UInt32(num))!)
            }
            if let v = table[g] { return v }
            var x = g.pyLen - 1
            while x > 1 {
                if let v = table[g.pySlice(nil, x)] { return v + g.pySlice(x) }
                x -= 1
            }
            return "&" + g
        }
    }
}
