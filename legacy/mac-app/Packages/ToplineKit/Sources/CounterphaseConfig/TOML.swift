// A compact TOML 1.0 reader for counterphase.toml: tables, arrays of tables, inline tables, dotted and quoted keys,
// basic and literal strings (single and multi-line), integers (decimal, hex, octal, binary), floats, booleans and
// arrays. Dates and times are rejected with a clear message (no setting uses them). Every value keeps its line and
// column so a mistake can be pointed at. No third-party dependency.

import Foundation

public struct TOMLPosition: Sendable, Hashable, Codable, CustomStringConvertible {
    public var line: Int
    public var column: Int
    public init(line: Int, column: Int) { self.line = line; self.column = column }
    public var description: String { "line \(line), column \(column)" }
}

public struct TOMLError: Error, Sendable, Equatable, CustomStringConvertible {
    public var message: String
    public var position: TOMLPosition
    public init(_ message: String, at position: TOMLPosition) { self.message = message; self.position = position }
    public var description: String { "\(position): \(message)" }
}

public indirect enum TOMLValue: Sendable, Equatable {
    case string(String)
    case integer(Int64)
    case float(Double)
    case bool(Bool)
    case array([TOMLNode])
    case table(TOMLTable)

    /// The TOML type name, for messages.
    public var typeName: String {
        switch self {
        case .string: "string"
        case .integer: "integer"
        case .float: "float"
        case .bool: "boolean"
        case .array: "array"
        case .table: "table"
        }
    }
}

public struct TOMLNode: Sendable, Equatable {
    public var value: TOMLValue
    public var position: TOMLPosition
    public init(_ value: TOMLValue, at position: TOMLPosition) { self.value = value; self.position = position }
}

/// A table with its keys in file order.
public struct TOMLTable: Sendable, Equatable {
    public private(set) var keys: [String] = []
    public private(set) var entries: [String: TOMLNode] = [:]
    /// Where each key was written (a value's own position is in its node).
    public private(set) var keyPositions: [String: TOMLPosition] = [:]
    // How the table came to be, for TOML's redefinition rules.
    var headerDefined = false
    var dottedDefined = false
    var inline = false
    /// Keys whose arrays were made by `[[header]]` (only those can take more tables).
    var aotKeys: Set<String> = []

    public init() {}

    public subscript(key: String) -> TOMLNode? { entries[key] }

    mutating func set(_ key: String, _ node: TOMLNode, keyAt: TOMLPosition? = nil) {
        if entries[key] == nil { keys.append(key); keyPositions[key] = keyAt ?? node.position }
        entries[key] = node
    }
}

public enum TOML {
    /// Parses a whole document. Throws the first error with its position.
    public static func parse(_ text: String) throws -> TOMLTable {
        var p = TOMLParser(text)
        return try p.document()
    }
}

struct TOMLParser {
    let s: [Unicode.Scalar]
    var i = 0
    var line = 1
    var col = 1
    var root = TOMLTable()
    var current: [PathStep] = []

    /// A step into the tree: a key, and for arrays of tables, the last element.
    struct PathStep { var key: String; var intoLast: Bool }

    init(_ text: String) { s = Array(text.unicodeScalars) }

    var pos: TOMLPosition { TOMLPosition(line: line, column: col) }
    var atEnd: Bool { i >= s.count }
    var peek: Unicode.Scalar? { i < s.count ? s[i] : nil }
    func peek(_ n: Int) -> Unicode.Scalar? { i + n < s.count ? s[i + n] : nil }

    mutating func advance() {
        guard i < s.count else { return }
        if s[i] == "\n" { line += 1; col = 1 } else { col += 1 }
        i += 1
    }

    func fail(_ m: String, _ at: TOMLPosition? = nil) -> TOMLError { TOMLError(m, at: at ?? pos) }

    func looking(at str: String) -> Bool {
        var k = i
        for c in str.unicodeScalars {
            guard k < s.count, s[k] == c else { return false }
            k += 1
        }
        return true
    }

    mutating func skipSpaces() { while let c = peek, c == " " || c == "\t" { advance() } }

    mutating func skipComment() throws {
        guard peek == "#" else { return }
        while let c = peek, c != "\n" {
            if c == "\r" && peek(1) == "\n" { break }
            if isControl(c) && c != "\t" { throw fail("control characters are not allowed in comments") }
            advance()
        }
    }

    /// Spaces, comments and newlines, as between array elements.
    mutating func skipBlank() throws {
        while true {
            skipSpaces()
            try skipComment()
            if peek == "\n" { advance() } else if peek == "\r" && peek(1) == "\n" { advance(); advance() } else { return }
        }
    }

    mutating func endOfLine() throws {
        skipSpaces()
        try skipComment()
        if atEnd { return }
        if peek == "\n" { advance(); return }
        if peek == "\r" && peek(1) == "\n" { advance(); advance(); return }
        throw fail("expected the end of the line, found '\(String(peek!))'")
    }

    func isControl(_ c: Unicode.Scalar) -> Bool { c.value < 0x20 || c.value == 0x7F }

    // MARK: Document

    mutating func document() throws -> TOMLTable {
        while true {
            try skipBlank()
            if atEnd { break }
            if peek == "[" {
                let at = pos
                advance()
                if peek == "[" {
                    advance()
                    skipSpaces()
                    let key = try dottedKey()
                    skipSpaces()
                    guard looking(at: "]]") else { throw fail("expected ']]' to close the array-of-tables header") }
                    advance(); advance()
                    try openArrayTable(key, at: at)
                } else {
                    skipSpaces()
                    let key = try dottedKey()
                    skipSpaces()
                    guard peek == "]" else { throw fail("expected ']' to close the table header") }
                    advance()
                    try openTable(key, at: at)
                }
                try endOfLine()
            } else {
                let at = pos
                let key = try dottedKey()
                skipSpaces()
                guard peek == "=" else { throw fail("expected '=' after the key '\(key.joined(separator: "."))'") }
                advance()
                skipSpaces()
                let value = try self.value()
                try insert(key, value, at: at, into: current)
                try endOfLine()
            }
        }
        return root
    }

    // MARK: Keys

    mutating func dottedKey() throws -> [String] {
        var parts = [try simpleKey()]
        while true {
            skipSpaces()
            guard peek == "." else { return parts }
            advance()
            skipSpaces()
            parts.append(try simpleKey())
        }
    }

    mutating func simpleKey() throws -> String {
        guard let c = peek else { throw fail("expected a key") }
        if c == "\"" { return try basicString() }
        if c == "'" { return try literalString() }
        var out = ""
        while let c = peek, isBare(c) { out.unicodeScalars.append(c); advance() }
        if out.isEmpty { throw fail("expected a key, found '\(String(c))'") }
        return out
    }

    func isBare(_ c: Unicode.Scalar) -> Bool {
        ("a"..."z").contains(c) || ("A"..."Z").contains(c) || ("0"..."9").contains(c) || c == "_" || c == "-"
    }

    // MARK: Tree building

    /// Walks `path` from the root, creating implicit tables; `body` gets the table at the end.
    mutating func walk(_ path: [PathStep], at: TOMLPosition, creating: Bool, _ body: (inout TOMLTable) throws -> Void) throws {
        try Self.walk(&root, path[...], at: at, creating: creating, body)
    }

    static func walk(_ t: inout TOMLTable, _ path: ArraySlice<PathStep>, at: TOMLPosition, creating: Bool,
                     _ body: (inout TOMLTable) throws -> Void) throws {
        guard let step = path.first else { try body(&t); return }
        var node = t[step.key] ?? TOMLNode(.table(TOMLTable()), at: at)
        switch node.value {
        case .table(var child):
            if child.inline { throw TOMLError("'\(step.key)' is an inline table and cannot be extended", at: at) }
            try walk(&child, path.dropFirst(), at: at, creating: creating, body)
            node.value = .table(child)
        case .array(var list):
            guard t.aotKeys.contains(step.key), case .table(var last)? = list.last?.value else {
                throw TOMLError("'\(step.key)' is already a value, not a table", at: at)
            }
            try walk(&last, path.dropFirst(), at: at, creating: creating, body)
            list[list.count - 1].value = .table(last)
            node.value = .array(list)
        default:
            throw TOMLError("'\(step.key)' is already a value, not a table", at: at)
        }
        t.set(step.key, node)
    }

    mutating func openTable(_ key: [String], at: TOMLPosition) throws {
        let parent = key.dropLast().map { PathStep(key: $0, intoLast: true) }
        let last = key.last!
        let name = key.joined(separator: ".")
        try walk(Array(parent), at: at, creating: true) { t in
            if let existing = t[last] {
                guard case .table(var child) = existing.value else {
                    throw TOMLError("[\(name)] is already defined as a value or array", at: at)
                }
                if child.headerDefined || child.dottedDefined || child.inline {
                    throw TOMLError("table [\(name)] is defined twice", at: at)
                }
                child.headerDefined = true
                t.set(last, TOMLNode(.table(child), at: existing.position))
            } else {
                var child = TOMLTable()
                child.headerDefined = true
                t.set(last, TOMLNode(.table(child), at: at))
            }
        }
        current = key.map { PathStep(key: $0, intoLast: true) }
    }

    mutating func openArrayTable(_ key: [String], at: TOMLPosition) throws {
        let parent = key.dropLast().map { PathStep(key: $0, intoLast: true) }
        let last = key.last!
        let name = key.joined(separator: ".")
        try walk(Array(parent), at: at, creating: true) { t in
            var fresh = TOMLTable()
            fresh.headerDefined = true
            if let existing = t[last] {
                guard case .array(var list) = existing.value, t.aotKeys.contains(last) else {
                    throw TOMLError("[[\(name)]] conflicts with an earlier definition of '\(name)'", at: at)
                }
                list.append(TOMLNode(.table(fresh), at: at))
                t.set(last, TOMLNode(.array(list), at: existing.position))
            } else {
                t.aotKeys.insert(last)
                t.set(last, TOMLNode(.array([TOMLNode(.table(fresh), at: at)]), at: at))
            }
        }
        current = key.map { PathStep(key: $0, intoLast: true) }
    }

    mutating func insert(_ key: [String], _ value: TOMLNode, at: TOMLPosition, into base: [PathStep]) throws {
        let name = key.joined(separator: ".")
        // Dotted keys create (or extend) tables marked as dotted-defined.
        var path = base
        for k in key.dropLast() {
            try walk(path, at: at, creating: true) { t in
                if let existing = t[k] {
                    guard case .table(let child) = existing.value, !child.inline else {
                        throw TOMLError("'\(name)': '\(k)' is already a value, not a table", at: at)
                    }
                } else {
                    var child = TOMLTable()
                    child.dottedDefined = true
                    t.set(k, TOMLNode(.table(child), at: at))
                }
            }
            path.append(PathStep(key: k, intoLast: true))
        }
        let last = key.last!
        try walk(path, at: at, creating: true) { t in
            if t[last] != nil { throw TOMLError("the key '\(name)' is defined twice", at: at) }
            t.set(last, value, keyAt: at)
        }
    }

    // MARK: Values

    mutating func value() throws -> TOMLNode {
        let at = pos
        guard let c = peek else { throw fail("expected a value") }
        switch c {
        case "\"":
            if looking(at: "\"\"\"") { return TOMLNode(.string(try multilineBasic()), at: at) }
            return TOMLNode(.string(try basicString()), at: at)
        case "'":
            if looking(at: "'''") { return TOMLNode(.string(try multilineLiteral()), at: at) }
            return TOMLNode(.string(try literalString()), at: at)
        case "[": return TOMLNode(.array(try array()), at: at)
        case "{": return TOMLNode(.table(try inlineTable()), at: at)
        case "t":
            if looking(at: "true") { for _ in 0..<4 { advance() }; return TOMLNode(.bool(true), at: at) }
        case "f":
            if looking(at: "false") { for _ in 0..<5 { advance() }; return TOMLNode(.bool(false), at: at) }
        default: break
        }
        return try number(at: at)
    }

    mutating func array() throws -> [TOMLNode] {
        advance()   // [
        var out: [TOMLNode] = []
        while true {
            try skipBlank()
            if peek == "]" { advance(); return out }
            if atEnd { throw fail("the array is not closed with ']'") }
            out.append(try value())
            try skipBlank()
            if peek == "," { advance(); continue }
            if peek == "]" { advance(); return out }
            throw fail(atEnd ? "the array is not closed with ']'" : "expected ',' or ']' in the array")
        }
    }

    mutating func inlineTable() throws -> TOMLTable {
        let start = pos
        advance()   // {
        var sub = TOMLParser(String())
        sub.root = TOMLTable()
        var t = TOMLTable()
        skipSpaces()
        if peek == "}" { advance(); t.inline = true; return t }
        while true {
            skipSpaces()
            let at = pos
            let key = try dottedKey()
            skipSpaces()
            guard peek == "=" else { throw fail("expected '=' in the inline table") }
            advance()
            skipSpaces()
            let v = try value()
            sub.root = t
            try sub.insert(key, v, at: at, into: [])
            t = sub.root
            skipSpaces()
            if peek == "," { advance(); continue }
            if peek == "}" { advance(); break }
            if peek == "\n" || peek == "\r" { throw fail("an inline table must stay on one line") }
            throw fail(atEnd ? "the inline table opened at \(start) is not closed with '}'" : "expected ',' or '}' in the inline table")
        }
        t.inline = true
        return t
    }

    // MARK: Strings

    mutating func escape() throws -> Unicode.Scalar {
        let at = pos
        advance()   // backslash
        guard let c = peek else { throw fail("unfinished escape") }
        advance()
        switch c {
        case "b": return "\u{08}"
        case "t": return "\t"
        case "n": return "\n"
        case "f": return "\u{0C}"
        case "r": return "\r"
        case "\"": return "\""
        case "\\": return "\\"
        case "u", "U":
            let n = c == "u" ? 4 : 8
            var hex = ""
            for _ in 0..<n {
                guard let h = peek, h.properties.isASCIIHexDigit else { throw fail("\\\(c) needs \(n) hex digits", at) }
                hex.unicodeScalars.append(h)
                advance()
            }
            guard let v = UInt32(hex, radix: 16), let u = Unicode.Scalar(v) else { throw fail("\\\(c)\(hex) is not a valid character", at) }
            return u
        default:
            throw fail("unknown escape '\\\(String(c))'", at)
        }
    }

    mutating func basicString() throws -> String {
        let start = pos
        advance()   // "
        var out = ""
        while true {
            guard let c = peek, c != "\n" else { throw fail("the string opened at \(start) is not closed on its line", start) }
            if c == "\"" { advance(); return out }
            if c == "\\" { out.unicodeScalars.append(try escape()); continue }
            if isControl(c) && c != "\t" { throw fail("control characters must be escaped in strings") }
            out.unicodeScalars.append(c)
            advance()
        }
    }

    mutating func literalString() throws -> String {
        let start = pos
        advance()   // '
        var out = ""
        while true {
            guard let c = peek, c != "\n" else { throw fail("the string opened at \(start) is not closed on its line", start) }
            if c == "'" { advance(); return out }
            if isControl(c) && c != "\t" { throw fail("control characters are not allowed in literal strings") }
            out.unicodeScalars.append(c)
            advance()
        }
    }

    /// After the opening delimiter a newline is trimmed.
    mutating func trimFirstNewline() {
        if peek == "\n" { advance() } else if peek == "\r" && peek(1) == "\n" { advance(); advance() }
    }

    /// Counts a run of `q`; returns true (and consumes) when it closes a multi-line string, appending extra quotes.
    mutating func closes(_ q: Unicode.Scalar, into out: inout String) throws -> Bool {
        var n = 0
        while peek(n) == q { n += 1 }
        guard n >= 3 else { return false }
        if n > 5 { throw fail("too many quotes in a row") }
        for _ in 0..<(n - 3) { out.unicodeScalars.append(q) }
        for _ in 0..<n { advance() }
        return true
    }

    mutating func multilineBasic() throws -> String {
        let start = pos
        for _ in 0..<3 { advance() }
        trimFirstNewline()
        var out = ""
        while true {
            guard let c = peek else { throw fail("the string opened at \(start) is not closed with \"\"\"", start) }
            if c == "\"", try closes("\"", into: &out) { return out }
            if c == "\\" {
                // A line-ending backslash trims the newline and the whitespace that follows.
                var k = 1
                while let w = peek(k), w == " " || w == "\t" { k += 1 }
                if peek(k) == "\n" || (peek(k) == "\r" && peek(k + 1) == "\n") {
                    for _ in 0..<k { advance() }
                    while let w = peek, w == " " || w == "\t" || w == "\n" || w == "\r" { advance() }
                    continue
                }
                out.unicodeScalars.append(try escape())
                continue
            }
            if isControl(c) && c != "\t" && c != "\n" && !(c == "\r" && peek(1) == "\n") {
                throw fail("control characters must be escaped in strings")
            }
            out.unicodeScalars.append(c)
            advance()
        }
    }

    mutating func multilineLiteral() throws -> String {
        let start = pos
        for _ in 0..<3 { advance() }
        trimFirstNewline()
        var out = ""
        while true {
            guard let c = peek else { throw fail("the string opened at \(start) is not closed with '''", start) }
            if c == "'", try closes("'", into: &out) { return out }
            if isControl(c) && c != "\t" && c != "\n" && !(c == "\r" && peek(1) == "\n") {
                throw fail("control characters are not allowed in literal strings")
            }
            out.unicodeScalars.append(c)
            advance()
        }
    }

    // MARK: Numbers

    mutating func number(at: TOMLPosition) throws -> TOMLNode {
        var tok = ""
        while let c = peek, isBare(c) || c == "+" || c == "." || c == ":" { tok.unicodeScalars.append(c); advance() }
        if tok.isEmpty { throw fail("expected a value, found '\(String(peek!))'", at) }
        if tok.contains(":") || (tok.count >= 10 && tok.dropFirst(4).first == "-" && tok.prefix(4).allSatisfy(\.isNumber)) {
            throw fail("dates and times are not supported in counterphase.toml", at)
        }
        switch tok {
        case "inf", "+inf": return TOMLNode(.float(.infinity), at: at)
        case "-inf": return TOMLNode(.float(-.infinity), at: at)
        case "nan", "+nan", "-nan": return TOMLNode(.float(.nan), at: at)
        default: break
        }
        if tok.hasPrefix("0x") || tok.hasPrefix("0o") || tok.hasPrefix("0b") {
            let radix = tok.hasPrefix("0x") ? 16 : tok.hasPrefix("0o") ? 8 : 2
            let digits = String(tok.dropFirst(2))
            guard underscoresOK(digits), let v = Int64(digits.replacingOccurrences(of: "_", with: ""), radix: radix) else {
                throw fail("'\(tok)' is not a valid number", at)
            }
            return TOMLNode(.integer(v), at: at)
        }
        let numeric = tok.first.map { $0.isNumber || (("+-".contains($0)) && tok.dropFirst().first?.isNumber == true) } ?? false
        guard numeric else { throw fail("'\(tok)' is not a valid value (strings need quotes)", at) }
        let isFloat = tok.contains(".") || tok.lowercased().contains("e")
        guard underscoresOK(tok) else { throw fail("'\(tok)' is not a valid number", at) }
        let clean = tok.replacingOccurrences(of: "_", with: "")
        let unsigned = clean.hasPrefix("+") || clean.hasPrefix("-") ? String(clean.dropFirst()) : clean
        let intPart = unsigned.prefix { $0 != "." && $0 != "e" && $0 != "E" }
        if intPart.count > 1 && intPart.hasPrefix("0") { throw fail("leading zeros are not allowed in '\(tok)'", at) }
        if isFloat {
            // Digits must sit on both sides of the point.
            if let dot = unsigned.firstIndex(of: ".") {
                let before = unsigned[..<dot], after = unsigned[unsigned.index(after: dot)...]
                guard !before.isEmpty, after.first?.isNumber == true else { throw fail("'\(tok)' is not a valid number", at) }
            }
            guard let v = Double(clean), unsigned.allSatisfy({ $0.isNumber || ".eE+-".contains($0) }) else {
                throw fail("'\(tok)' is not a valid number", at)
            }
            return TOMLNode(.float(v), at: at)
        }
        guard unsigned.allSatisfy(\.isNumber), let v = Int64(clean) else {
            throw fail(unsigned.allSatisfy(\.isNumber) ? "'\(tok)' is too large" : "'\(tok)' is not a valid value (strings need quotes)", at)
        }
        return TOMLNode(.integer(v), at: at)
    }

    /// Underscores only between two digits.
    func underscoresOK(_ t: String) -> Bool {
        let a = Array(t)
        for (k, c) in a.enumerated() where c == "_" {
            guard k > 0, k < a.count - 1, a[k - 1].isHexDigit, a[k + 1].isHexDigit else { return false }
        }
        return true
    }
}
