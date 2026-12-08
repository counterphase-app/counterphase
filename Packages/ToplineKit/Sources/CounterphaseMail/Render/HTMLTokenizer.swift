// A small, forgiving HTML tokenizer for the sanitiser, close to Python's html.parser as render.py uses it: start and
// end tags with attributes, text, and the raw text of script-like elements. It never fails; malformed markup
// becomes text or is dropped. Its accuracy only shapes what is kept: the sanitiser rebuilds every tag and escapes
// every text run, so the browser re-reads exactly what the sanitiser chose, whatever the input looked like.

enum HTMLToken: Equatable {
    case start(String, [(String, String)], selfClosing: Bool)
    case end(String)
    /// Ordinary text, character references not yet decoded.
    case text(String)
    /// The content of a raw-text element (style, script, title, …), up to its end tag.
    case raw(String)

    static func == (a: HTMLToken, b: HTMLToken) -> Bool {
        switch (a, b) {
        case let (.start(n1, a1, s1), .start(n2, a2, s2)):
            n1 == n2 && s1 == s2 && a1.count == a2.count && zip(a1, a2).allSatisfy { $0.0 == $1.0 && $0.1 == $1.1 }
        case let (.end(x), .end(y)), let (.text(x), .text(y)), let (.raw(x), .raw(y)): x == y
        default: false
        }
    }
}

enum HTMLTokenizer {
    /// Elements whose content is not markup.
    static let rawText: Set<String> = ["script", "style", "xmp", "iframe", "noembed", "noframes", "textarea", "title", "plaintext"]

    static func run(_ b: [UInt8], _ emit: (HTMLToken) -> Void) {
        var i = 0
        var textStart = 0
        func flushText(_ end: Int) {
            if end > textStart { emit(.text(String(decoding: b[textStart..<end], as: UTF8.self))) }
        }
        while i < b.count {
            guard b[i] == 60 /* < */, i + 1 < b.count else { i += 1; continue }
            let next = b[i + 1]
            if isAlpha(next) {
                // A tag still open at the end of the input: the rest is text (and scanning stays linear).
                guard let (tag, end) = startTag(b, i + 1) else { break }
                flushText(i)
                emit(tag)
                i = end
                if case .start(let name, _, let selfClosing) = tag, rawText.contains(name), !selfClosing {
                    let close = name == "plaintext" ? b.count : findClose(b, from: i, name: name)
                    if close > i { emit(.raw(String(decoding: b[i..<close], as: UTF8.self))) }
                    i = close
                }
                textStart = i
            } else if next == 47 /* / */ {
                flushText(i)
                if i + 2 < b.count, isAlpha(b[i + 2]) {
                    var j = i + 2
                    while j < b.count, !isSpace(b[j]), b[j] != 47, b[j] != 62 { j += 1 }
                    let name = String(decoding: b[(i + 2)..<j], as: UTF8.self).lowercased()
                    let close = skipTo(b, j, 62)
                    emit(.end(name))
                    i = close
                } else {
                    i = skipTo(b, i + 2, 62)   // `</>` or a bogus comment
                }
                textStart = i
            } else if next == 33 /* ! */ {
                flushText(i)
                i = startsWith(b, i, "<!--") ? comment(b, i + 4) : skipTo(b, i + 2, 62)
                textStart = i
            } else if next == 63 /* ? */ {
                flushText(i)
                i = skipTo(b, i + 2, 62)
                textStart = i
            } else {
                i += 1
            }
        }
        flushText(b.count)
    }

    /// A start tag beginning at `i` (just after `<`), or nil when the input ends inside it.
    private static func startTag(_ b: [UInt8], _ start: Int) -> (HTMLToken, Int)? {
        var j = start
        while j < b.count, !isSpace(b[j]), b[j] != 47, b[j] != 62 { j += 1 }
        let name = String(decoding: b[start..<j], as: UTF8.self).lowercased()
        var attrs: [(String, String)] = []
        var slash = false
        while j < b.count {
            let c = b[j]
            if c == 62 { return (.start(name, attrs, selfClosing: slash), j + 1) }
            if isSpace(c) { j += 1; continue }
            if c == 47 { slash = true; j += 1; continue }
            slash = false
            let nameStart = j
            j += 1
            while j < b.count, !isSpace(b[j]), b[j] != 47, b[j] != 62, b[j] != 61 { j += 1 }
            let key = String(decoding: b[nameStart..<j], as: UTF8.self).lowercased()
            var k = j
            while k < b.count, isSpace(b[k]) { k += 1 }
            var value = ""
            if k < b.count, b[k] == 61 /* = */ {
                k += 1
                while k < b.count, isSpace(b[k]) { k += 1 }
                if k < b.count, b[k] == 34 || b[k] == 39 {
                    let quote = b[k]
                    guard let close = b[(k + 1)...].firstIndex(of: quote) else { return nil }
                    value = String(decoding: b[(k + 1)..<close], as: UTF8.self)
                    j = close + 1
                } else {
                    var e = k
                    while e < b.count, !isSpace(b[e]), b[e] != 62 { e += 1 }
                    value = String(decoding: b[k..<e], as: UTF8.self)
                    j = e
                }
            }
            attrs.append((key, value))
        }
        return nil
    }

    /// The index of `</name` (any case) followed by a space, `/` or `>`, or the end of the input.
    private static func findClose(_ b: [UInt8], from: Int, name: String) -> Int {
        let n = Array(name.utf8)
        var i = from
        while i + 1 < b.count {
            if b[i] == 60, b[i + 1] == 47, i + 2 + n.count <= b.count {
                var match = true
                for (k, c) in n.enumerated() where b[i + 2 + k] | 0x20 != c { match = false; break }
                if match {
                    let after = i + 2 + n.count
                    if after == b.count || isSpace(b[after]) || b[after] == 47 || b[after] == 62 { return i }
                }
            }
            i += 1
        }
        return b.count
    }

    private static func comment(_ b: [UInt8], _ start: Int) -> Int {
        if startsWith(b, start, ">") { return start + 1 }
        if startsWith(b, start, "->") { return start + 2 }
        var i = start
        while i < b.count {
            if startsWith(b, i, "-->") { return i + 3 }
            if startsWith(b, i, "--!>") { return i + 4 }
            i += 1
        }
        return b.count
    }

    private static func skipTo(_ b: [UInt8], _ from: Int, _ c: UInt8) -> Int {
        guard from < b.count else { return b.count }
        return (b[from...].firstIndex(of: c).map { $0 + 1 }) ?? b.count
    }

    private static func startsWith(_ b: [UInt8], _ i: Int, _ s: String) -> Bool {
        let u = Array(s.utf8)
        return i + u.count <= b.count && b[i..<(i + u.count)].elementsEqual(u)
    }

    static func isAlpha(_ c: UInt8) -> Bool { (c | 0x20) >= 97 && (c | 0x20) <= 122 }
    static func isSpace(_ c: UInt8) -> Bool { c == 32 || c == 9 || c == 10 || c == 12 || c == 13 }
}
