// MIME extraction for the reader: the first HTML part, the first plain part, images attached to the message (cid:)
// and attachment names. A port of tools/nc/nclib/render.py `extract`; pure, tolerant of truncated fetches (sync keeps
// the first 1.5 MB of a message) and bounded in depth and part count.

import Foundation
import CounterphaseCore

/// What a message holds, as the reader needs it.
public struct MailParts: Sendable, Equatable {
    public struct InlineImage: Sendable, Equatable {
        public var type: String
        public var data: Data
    }

    public var html: String?
    public var plain: String?
    /// Images attached to the message, by Content-ID without angle brackets.
    public var cids: [String: InlineImage] = [:]
    /// File names (or the content type, when a part has none), at most 120 characters each.
    public var attachments: [String] = []

    public init(html: String? = nil, plain: String? = nil, cids: [String: InlineImage] = [:], attachments: [String] = []) {
        self.html = html; self.plain = plain; self.cids = cids; self.attachments = attachments
    }
}

public enum MailMIME {
    /// The image types kept from the message itself; anything else (SVG above all) is never shown.
    static let safeImages: Set<String> = ["image/png", "image/jpeg", "image/gif", "image/webp"]
    static let maxInline = 1_500_000
    static let maxDepth = 12
    static let maxParts = 400

    /// The first HTML and plain part that are not attachments, the cid images and the attachment names.
    public static func extract(_ raw: Data) -> MailParts {
        var out = MailParts()
        var budget = maxParts
        walk(Entity(ArraySlice(raw)), depth: 0, budget: &budget, into: &out)
        return out
    }

    private static func walk(_ e: Entity, depth: Int, budget: inout Int, into out: inout MailParts) {
        guard budget > 0 else { return }
        budget -= 1
        let (ctype, params) = e.contentType
        let disposition = e.disposition
        if ctype.hasPrefix("multipart/") {
            guard let boundary = params["boundary"], !boundary.isEmpty, depth < maxDepth else { return }
            for child in split(e.body, boundary: boundary) { walk(Entity(child), depth: depth + 1, budget: &budget, into: &out) }
            return
        }
        if ctype == "message/rfc822" {
            if disposition == "attachment" || e.filename != nil {
                out.attachments.append(clip(e.filename ?? "Forwarded message"))
            } else if depth < maxDepth {
                walk(Entity(ArraySlice(e.decodedBytes)), depth: depth + 1, budget: &budget, into: &out)
            }
            return
        }
        let name = e.filename
        let cid = (e.header("content-id") ?? "").trimmingCharacters(in: .whitespaces)
            .trimmingCharacters(in: CharacterSet(charactersIn: "<>"))
        if ctype == "text/html", disposition != "attachment", out.html == nil {
            out.html = e.text(charset: params["charset"])
        } else if ctype == "text/plain", disposition != "attachment", out.plain == nil {
            out.plain = e.text(charset: params["charset"])
        } else if safeImages.contains(ctype), !cid.isEmpty {
            let data = e.decodedBytes
            if data.count <= maxInline { out.cids[cid] = MailParts.InlineImage(type: ctype, data: Data(data)) }
        } else if disposition == "attachment" || name != nil {
            out.attachments.append(clip(name ?? ctype))
        }
    }

    private static func clip(_ s: String) -> String { String(s.prefix(120)) }

    // MARK: Multipart

    /// The body parts between `--boundary` lines, up to the closing `--boundary--` or the end of a truncated fetch.
    static func split(_ body: ArraySlice<UInt8>, boundary: String) -> [ArraySlice<UInt8>] {
        let delimiter = Array(("--" + boundary).utf8)
        var parts: [ArraySlice<UInt8>] = []
        var partStart: Int?
        var lineStart = body.startIndex
        while lineStart < body.endIndex {
            let newline = body[lineStart...].firstIndex(of: 10) ?? body.endIndex
            let line = body[lineStart..<newline]
            if line.starts(with: delimiter) {
                if let start = partStart {
                    // The line break before the delimiter belongs to the delimiter.
                    var end = lineStart
                    if end > start, body[end - 1] == 10 { end -= 1 }
                    if end > start, body[end - 1] == 13 { end -= 1 }
                    parts.append(body[start..<max(start, end)])
                }
                let rest = line.dropFirst(delimiter.count)
                if rest.starts(with: [45, 45]) { return parts }
                partStart = min(newline + 1, body.endIndex)
            }
            lineStart = newline + 1
        }
        if let start = partStart, start < body.endIndex { parts.append(body[start...]) }
        return parts
    }

    // MARK: One entity: headers and body

    struct Entity {
        var headers: [(name: String, value: String)] = []
        var body: ArraySlice<UInt8>

        init(_ bytes: ArraySlice<UInt8>) {
            var i = bytes.startIndex
            var lines: [String] = []
            var bodyStart = bytes.endIndex
            while i < bytes.endIndex {
                let newline = bytes[i...].firstIndex(of: 10) ?? bytes.endIndex
                var end = newline
                if end > i, bytes[end - 1] == 13 { end -= 1 }
                if end == i { bodyStart = min(newline + 1, bytes.endIndex); break }
                lines.append(Self.string(bytes[i..<end]))
                i = newline + 1
                if i >= bytes.endIndex { bodyStart = bytes.endIndex }
            }
            body = bytes[bodyStart...]
            for line in lines {
                if let c = line.first, c == " " || c == "\t" {
                    if !headers.isEmpty { headers[headers.count - 1].value += " " + line.trimmingCharacters(in: .whitespaces) }
                    continue
                }
                guard let colon = line.firstIndex(of: ":") else { continue }
                headers.append((line[..<colon].trimmingCharacters(in: .whitespaces).lowercased(),
                                line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)))
            }
        }

        /// Header bytes as UTF-8 when they are valid, otherwise one character per byte.
        static func string(_ b: ArraySlice<UInt8>) -> String {
            if let s = String(validating: b, as: UTF8.self) { return s }
            return String(String.UnicodeScalarView(b.map { Unicode.Scalar($0) }))
        }

        func header(_ name: String) -> String? { headers.first { $0.name == name }?.value }

        /// The lowercased type, `text/plain` when missing or malformed, and its parameters.
        var contentType: (String, [String: String]) {
            guard let v = header("content-type") else { return ("text/plain", [:]) }
            let (value, params) = HeaderValue.parse(v)
            let type = value.lowercased()
            return (type.split(separator: "/").count == 2 ? type : "text/plain", params)
        }

        var disposition: String? {
            header("content-disposition").map { HeaderValue.parse($0).value.lowercased() }
        }

        var filename: String? {
            let fromDisposition = header("content-disposition").flatMap { HeaderValue.parse($0).params["filename"] }
            guard let name = fromDisposition ?? contentType.1["name"] else { return nil }
            let decoded = HeaderParser.decodeWords(name).trimmingCharacters(in: .whitespacesAndNewlines)
            return decoded.isEmpty ? nil : decoded
        }

        var transferEncoding: String {
            (header("content-transfer-encoding") ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        }

        /// The body with its transfer encoding undone.
        var decodedBytes: [UInt8] {
            switch transferEncoding {
            case "base64":
                var kept = body.filter { ($0 >= 65 && $0 <= 90) || ($0 >= 97 && $0 <= 122) || ($0 >= 48 && $0 <= 57) || $0 == 43 || $0 == 47 }
                // Padding is rebuilt; a truncated fetch can end mid-quad.
                switch kept.count % 4 {
                case 1: kept.removeLast()
                case 2: kept += [61, 61]
                case 3: kept.append(61)
                default: break
                }
                return Data(base64Encoded: Data(kept)).map { [UInt8]($0) } ?? []
            default:
                return Array(body)
            }
        }

        func text(charset: String?) -> String {
            HeaderParser.decodeBody(Array(body), transferEncoding, (charset ?? "").lowercased())
        }
    }
}

/// `value; key=value; key="quoted"` with RFC 2231 continuations and charset'language'percent-encoded values.
enum HeaderValue {
    static func parse(_ header: String) -> (value: String, params: [String: String]) {
        var segments: [String] = []
        var current = ""
        var quoted = false
        var escaped = false
        for c in header {
            if escaped { current.append(c); escaped = false; continue }
            if quoted, c == "\\" { current.append(c); escaped = true; continue }
            if c == "\"" { quoted.toggle() }
            if c == ";", !quoted { segments.append(current); current = ""; continue }
            current.append(c)
        }
        segments.append(current)
        let value = segments.first?.trimmingCharacters(in: .whitespaces) ?? ""
        var plain: [String: String] = [:]
        var pieces: [String: [(index: Int, encoded: Bool, text: String)]] = [:]
        for segment in segments.dropFirst() {
            guard let eq = segment.firstIndex(of: "=") else { continue }
            var key = segment[..<eq].trimmingCharacters(in: .whitespaces).lowercased()
            let text = unquote(segment[segment.index(after: eq)...].trimmingCharacters(in: .whitespaces))
            guard !key.isEmpty else { continue }
            var encoded = false
            if key.hasSuffix("*") { encoded = true; key.removeLast() }
            if let star = key.firstIndex(of: "*"), let n = Int(key[key.index(after: star)...]) {
                pieces[String(key[..<star]), default: []].append((n, encoded, text))
            } else if encoded {
                pieces[key, default: []].append((0, true, text))
            } else if plain[key] == nil {
                plain[key] = text
            }
        }
        for (key, list) in pieces {
            let sorted = list.sorted { $0.index < $1.index }
            var charset = "utf-8"
            var bytes: [UInt8] = []
            for (n, piece) in sorted.enumerated() {
                var text = piece.text
                if piece.encoded, n == 0 {
                    let fields = text.split(separator: "'", maxSplits: 2, omittingEmptySubsequences: false)
                    if fields.count == 3 { charset = fields[0].isEmpty ? "utf-8" : String(fields[0]); text = String(fields[2]) }
                }
                bytes += piece.encoded ? percentDecoded(text) : Array(text.utf8)
            }
            plain[key] = HeaderParser.decodeBody(bytes, "", charset.lowercased())
        }
        return (value, plain)
    }

    static func unquote(_ s: String) -> String {
        guard s.count >= 2, s.hasPrefix("\""), s.hasSuffix("\"") else { return s }
        return String(s.dropFirst().dropLast()).replacingOccurrences(of: "\\\"", with: "\"").replacingOccurrences(of: "\\\\", with: "\\")
    }

    static func percentDecoded(_ s: String) -> [UInt8] {
        let b = Array(s.utf8)
        var out: [UInt8] = []
        var i = 0
        while i < b.count {
            if b[i] == 37, i + 2 < b.count, let v = UInt8(String(decoding: b[(i + 1)...(i + 2)], as: UTF8.self), radix: 16) {
                out.append(v); i += 3
            } else {
                out.append(b[i]); i += 1
            }
        }
        return out
    }
}
