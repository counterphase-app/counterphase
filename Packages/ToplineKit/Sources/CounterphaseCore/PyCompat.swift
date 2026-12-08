// Small helpers that make Swift behave like the Python prototype where the two differ.
//
// Python indexes strings by code point; Swift by grapheme cluster ("\r\n" and "e\u{301}" are one Character).
// Every slice and length here is by Unicode scalar, as in Python. Regular expressions use ICU
// (NSRegularExpression) because Swift `Regex` has no lookbehind; patterns are rewritten so that `\s`, `\w`,
// `\W` and `\b` mean what they mean in Python's `re`, and `.`/`^`/`$` only know `\n` as a line end.
// One known gap: under case-insensitive matching ICU folds "ß" in the *text* to "ss", so a pattern "strasse"
// finds "Straße" where Python would not. No prototype pattern spells a word that is written with "ß" in
// practice ("passwort" is the closest); the test suite records it as a known issue.

import Foundation

// MARK: - Strings by code point

extension String {
    /// Python `len()`.
    var pyLen: Int { unicodeScalars.count }

    /// Python `s[from:to]` with negative and out-of-range indices clamped as Python does.
    func pySlice(_ from: Int? = nil, _ to: Int? = nil) -> String {
        let n = pyLen
        func clamp(_ i: Int?, _ dflt: Int) -> Int {
            guard var i else { return dflt }
            if i < 0 { i += n }
            return Swift.min(Swift.max(i, 0), n)
        }
        let a = clamp(from, 0), b = clamp(to, n)
        guard a < b else { return "" }
        let u = unicodeScalars
        let s = u.index(u.startIndex, offsetBy: a), e = u.index(s, offsetBy: b - a)
        return String(u[s..<e])
    }

    func pyPrefix(_ n: Int) -> String { pySlice(nil, n) }

    var pyScalars: [Unicode.Scalar] { Array(unicodeScalars) }

    /// Python `str.strip()` with no argument (Python's own whitespace set).
    var pyStrip: String { pyStrip(where: PyChar.isSpace) }
    var pyLStrip: String { pyLStrip(where: PyChar.isSpace) }
    var pyRStrip: String { pyRStrip(where: PyChar.isSpace) }

    func pyStrip(_ chars: String) -> String { let c = Set(chars.unicodeScalars); return pyStrip(where: { c.contains($0) }) }
    func pyLStrip(_ chars: String) -> String { let c = Set(chars.unicodeScalars); return pyLStrip(where: { c.contains($0) }) }
    func pyRStrip(_ chars: String) -> String { let c = Set(chars.unicodeScalars); return pyRStrip(where: { c.contains($0) }) }

    func pyStrip(where f: (Unicode.Scalar) -> Bool) -> String { pyLStrip(where: f).pyRStrip(where: f) }
    func pyLStrip(where f: (Unicode.Scalar) -> Bool) -> String {
        String(String.UnicodeScalarView(unicodeScalars.drop(while: f)))
    }
    func pyRStrip(where f: (Unicode.Scalar) -> Bool) -> String {
        var u = Array(unicodeScalars)
        while let l = u.last, f(l) { u.removeLast() }
        return String(String.UnicodeScalarView(u))
    }

    /// Python `str.split()` with no argument.
    var pySplit: [String] {
        var out: [String] = [], cur = String.UnicodeScalarView()
        for c in unicodeScalars {
            if PyChar.isSpace(c) {
                if !cur.isEmpty { out.append(String(cur)); cur = String.UnicodeScalarView() }
            } else { cur.append(c) }
        }
        if !cur.isEmpty { out.append(String(cur)) }
        return out
    }

    /// Python `str.split(sep)` with a literal, non-empty separator.
    func pySplit(_ sep: String) -> [String] {
        let s = Array(unicodeScalars), p = Array(sep.unicodeScalars)
        var out: [String] = [], start = 0, i = 0
        while i + p.count <= s.count {
            if Array(s[i..<(i + p.count)]) == p {
                out.append(String(String.UnicodeScalarView(s[start..<i]))); i += p.count; start = i
            } else { i += 1 }
        }
        out.append(String(String.UnicodeScalarView(s[start...])))
        return out
    }

    /// Python `str.lower()`.
    var pyLower: String { lowercased() }

    /// Python `in` for substrings: code-point containment, not canonical equivalence.
    func pyContains(_ sub: String) -> Bool { pyFind(sub) >= 0 }

    /// Python `str.find`, by code point.
    func pyFind(_ sub: String, from: Int = 0) -> Int {
        let s = Array(unicodeScalars), p = Array(sub.unicodeScalars)
        if p.isEmpty { return Swift.min(from, s.count) }
        var i = Swift.max(from, 0)
        while i + p.count <= s.count {
            if s[i] == p[0] && Array(s[i..<(i + p.count)]) == p { return i }
            i += 1
        }
        return -1
    }

    func pyRFind(_ sub: String) -> Int {
        let s = Array(unicodeScalars), p = Array(sub.unicodeScalars)
        var i = s.count - p.count
        while i >= 0 {
            if Array(s[i..<(i + p.count)]) == p { return i }
            i -= 1
        }
        return -1
    }

    func pyStartsWith(_ p: String) -> Bool { unicodeScalars.starts(with: p.unicodeScalars) }
    func pyEndsWith(_ p: String) -> Bool { Array(unicodeScalars).reversed().starts(with: Array(p.unicodeScalars).reversed()) }

    /// Python `==` (scalar equality; Swift `==` treats canonically equivalent strings as equal).
    func pyEquals(_ o: String) -> Bool { unicodeScalars.elementsEqual(o.unicodeScalars) }

    /// Python `str.isdigit()`.
    var pyIsDigit: Bool { !isEmpty && unicodeScalars.allSatisfy(PyChar.isDigit) }
    /// Python `str.isspace()`.
    var pyIsSpace: Bool { !isEmpty && unicodeScalars.allSatisfy(PyChar.isSpace) }
    /// Python `str.isupper()` for one character or more.
    var pyIsUpper: Bool {
        var cased = false
        for c in unicodeScalars {
            if c.properties.isLowercase || c.properties.generalCategory == .titlecaseLetter { return false }
            if c.properties.isUppercase { cased = true }
        }
        return cased
    }

    /// Python `str.replace(old, new)`, by code point.
    func pyReplace(_ old: String, _ new: String) -> String { pySplit(old).joined(separator: new) }
}

/// Python string order: by code point.
func pyLess(_ a: String, _ b: String) -> Bool {
    a.unicodeScalars.lexicographicallyPrecedes(b.unicodeScalars)
}

enum PyChar {
    /// Python `str.isspace()` for one character.
    static func isSpace(_ c: Unicode.Scalar) -> Bool {
        switch c.value {
        case 0x09...0x0D, 0x1C...0x20, 0x85, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000: return true
        default: return false
        }
    }

    static func isDigit(_ c: Unicode.Scalar) -> Bool {
        c.properties.numericType == .decimal || c.properties.numericType == .digit
    }

    static func isDecimal(_ c: Unicode.Scalar) -> Bool { c.properties.numericType == .decimal }

    /// Python `str.isalnum()` for one character.
    static func isAlnum(_ c: Unicode.Scalar) -> Bool {
        switch c.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter: return true
        default: return c.properties.numericType != nil
        }
    }
}

/// Python `int()` of a run of decimal digits (any script), as a canonical decimal string so that very long
/// numbers cannot overflow. Leading zeros are dropped; zero is "0".
func pyIntString(_ s: String) -> String? {
    var out = ""
    for c in s.unicodeScalars {
        guard PyChar.isDecimal(c), let v = c.properties.numericValue else { return nil }
        out.append(String(Int(v)))
    }
    guard !out.isEmpty else { return nil }
    let t = out.drop(while: { $0 == "0" })
    return t.isEmpty ? "0" : String(t)
}

/// Python `int()` of a short run of decimal digits.
func pyInt(_ s: String) -> Int? {
    guard let d = pyIntString(s), d.count <= 18 else { return nil }
    return Int(d)
}

/// Python `round(x, n)` for floats: correctly rounded on the exact binary value, as Python does.
func pyRound(_ x: Double, _ n: Int) -> Double {
    Double(String(format: "%.\(n)f", x)) ?? x
}

/// Python `sum()` over floats: Neumaier-compensated since Python 3.12 (CPython's builtin_sum).
func pySum<S: Sequence>(_ xs: S) -> Double where S.Element == Double {
    var f = 0.0, c = 0.0
    for x in xs {
        let t = f + x
        if abs(f) >= abs(x) { c += (f - t) + x } else { c += (x - t) + f }
        f = t
    }
    if c != 0 && c.isFinite { f += c }
    return f
}

/// Python `a % b` for integers (the result takes the sign of the divisor).
func pyMod(_ a: Int, _ b: Int) -> Int { let r = a % b; return r != 0 && ((r < 0) != (b < 0)) ? r + b : r }

/// Python `a // b` for integers.
func pyFloorDiv(_ a: Int, _ b: Int) -> Int { (a - pyMod(a, b)) / b }

extension Sequence {
    /// Python `sorted(key=...)`: a stable sort. Swift's `sorted(by:)` is not guaranteed stable.
    func stableSorted(by less: (Element, Element) -> Bool) -> [Element] {
        enumerated().sorted { a, b in
            if less(a.element, b.element) { return true }
            if less(b.element, a.element) { return false }
            return a.offset < b.offset
        }.map(\.element)
    }
}

// MARK: - Regular expressions with Python semantics

/// A compiled pattern that matches the way Python's `re` does for the constructs the prototype uses.
public struct PyRegex: @unchecked Sendable {
    let ns: NSRegularExpression

    static let space = #"\t-\r\x{1c}-\x{20}\x{85}\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}"#
    static let word = #"\p{L}\p{N}_"#

    /// Rewrites Python escapes into ICU syntax with the same meaning.
    static func translate(_ p: String, ignoreCase: Bool = false) -> String {
        var out = "", inClass = false, classStart = false
        var it = Array(p.unicodeScalars)[...]
        while let c = it.popFirst() {
            if c == "\\", let n = it.popFirst() {
                switch n {
                case "s": out += inClass ? space : "[\(space)]"
                case "S": out += "[^\(space)]"
                case "w": out += inClass ? "[\(word)]" : "[\(word)]"
                case "W": out += "[^\(word)]"
                case "b" where !inClass: out += "(?:(?<=[\(word)])(?![\(word)])|(?<![\(word)])(?=[\(word)]))"
                case "B" where !inClass: out += "(?:(?<=[\(word)])(?=[\(word)])|(?<![\(word)])(?![\(word)]))"
                default: out.unicodeScalars.append(c); out.unicodeScalars.append(n)
                }
                classStart = false
                continue
            }
            if inClass {
                if c == "]" && !classStart { inClass = false; out += "]"; continue }
                if c == "[" || c == "]" { out += "\\"; out.unicodeScalars.append(c); classStart = false; continue }
                classStart = classStart && c == "^"
                out.unicodeScalars.append(c)
                continue
            }
            if c == "[" { inClass = true; classStart = true; out.unicodeScalars.append(c); continue }
            // ICU folds ß to "ss" under case-insensitive matching; Python's simple folding only pairs ß with ẞ.
            if ignoreCase && (c == "\u{DF}" || c == "\u{1E9E}") { out += "(?-i:[\u{DF}\u{1E9E}])"; continue }
            out.unicodeScalars.append(c)
        }
        return out
    }

    public init(_ pattern: String, ignoreCase: Bool = false, dotAll: Bool = false, multiline: Bool = false) {
        var o: NSRegularExpression.Options = [.useUnixLineSeparators]
        if ignoreCase { o.insert(.caseInsensitive) }
        if dotAll { o.insert(.dotMatchesLineSeparators) }
        if multiline { o.insert(.anchorsMatchLines) }
        do { ns = try NSRegularExpression(pattern: Self.translate(pattern, ignoreCase: ignoreCase), options: o) } catch {
            fatalError("bad pattern \(pattern): \(error)")
        }
    }

    public func search(_ s: String) -> PyMatch? {
        let n = s as NSString
        return ns.firstMatch(in: s, range: NSRange(location: 0, length: n.length)).map { PyMatch(s, n, $0) }
    }

    public func matches(_ s: String) -> Bool { search(s) != nil }

    /// Python `re.match`: anchored at the start.
    public func match(_ s: String) -> PyMatch? {
        let n = s as NSString
        return ns.firstMatch(in: s, options: [.anchored], range: NSRange(location: 0, length: n.length)).map { PyMatch(s, n, $0) }
    }

    /// Python `re.fullmatch`.
    public func fullMatch(_ s: String) -> PyMatch? {
        let n = s as NSString
        guard let m = ns.firstMatch(in: s, options: [.anchored], range: NSRange(location: 0, length: n.length)) else { return nil }
        // ICU stops at the first alternative that matches; retry with an end anchor for a true full match.
        if m.range.length == n.length { return PyMatch(s, n, m) }
        let full = try? NSRegularExpression(pattern: "(?:\(ns.pattern))\\z", options: ns.options)
        return full?.firstMatch(in: s, options: [.anchored], range: NSRange(location: 0, length: n.length)).map { PyMatch(s, n, $0) }
    }

    public func finditer(_ s: String) -> [PyMatch] {
        let n = s as NSString
        return ns.matches(in: s, range: NSRange(location: 0, length: n.length)).map { PyMatch(s, n, $0) }
    }

    /// Python `re.findall` for a pattern with at most one group.
    public func findall(_ s: String) -> [String] {
        finditer(s).map { ns.numberOfCaptureGroups >= 1 ? ($0.group(1) ?? "") : $0.group(0)! }
    }

    /// Python `re.sub` with a literal replacement.
    public func sub(_ s: String, _ repl: String) -> String { sub(s) { _ in repl } }

    public func sub(_ s: String, _ f: (PyMatch) -> String) -> String {
        let n = s as NSString
        var out = "", last = 0
        for m in ns.matches(in: s, range: NSRange(location: 0, length: n.length)) {
            out += n.substring(with: NSRange(location: last, length: m.range.location - last))
            out += f(PyMatch(s, n, m))
            last = m.range.location + m.range.length
        }
        out += n.substring(from: last)
        return out
    }

    /// Python `re.split` for a pattern without groups.
    public func split(_ s: String) -> [String] {
        let n = s as NSString
        var out: [String] = [], last = 0
        for m in ns.matches(in: s, range: NSRange(location: 0, length: n.length)) {
            out.append(n.substring(with: NSRange(location: last, length: m.range.location - last)))
            last = m.range.location + m.range.length
        }
        out.append(n.substring(from: last))
        return out
    }

    public static func escape(_ s: String) -> String { NSRegularExpression.escapedPattern(for: s) }
}

public struct PyMatch {
    let string: String
    let ns: NSString
    let result: NSTextCheckingResult

    init(_ s: String, _ n: NSString, _ r: NSTextCheckingResult) { string = s; ns = n; result = r }

    public func group(_ i: Int = 0) -> String? {
        let r = result.range(at: i)
        return r.location == NSNotFound ? nil : ns.substring(with: r)
    }

    /// Start and end in code points, as Python reports them.
    public var start: Int { scalarOffset(result.range.location) }
    public var end: Int { scalarOffset(result.range.location + result.range.length) }
    public func start(_ g: Int) -> Int { scalarOffset(result.range(at: g).location) }

    private func scalarOffset(_ utf16: Int) -> Int {
        let i = String.Index(utf16Offset: utf16, in: string)
        return string.unicodeScalars.distance(from: string.unicodeScalars.startIndex, to: i)
    }
}

// MARK: - Loose JSON values

/// A JSON value with Python truthiness, for inputs whose shape varies (calendar events, reminder rules).
public enum JSONValue: Codable, Sendable, Hashable {
    case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    /// Python truthiness.
    public var truthy: Bool {
        switch self {
        case .null: return false
        case .bool(let b): return b
        case .number(let n): return n != 0
        case .string(let s): return !s.isEmpty
        case .array(let a): return !a.isEmpty
        case .object(let o): return !o.isEmpty
        }
    }

    public subscript(_ k: String) -> JSONValue? {
        if case .object(let o) = self { return o[k] }
        return nil
    }

    public var string: String? { if case .string(let s) = self { return s }; return nil }

    /// Python `str(v)` for scalars.
    public var pyStr: String {
        switch self {
        case .null: return "None"
        case .bool(let b): return b ? "True" : "False"
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        case .string(let s): return s
        default: return ""
        }
    }
}

/// `a or b` over optional JSON values.
func firstTruthy(_ vs: JSONValue?...) -> JSONValue? {
    for v in vs where v?.truthy == true { return v }
    return vs.last ?? nil
}

// MARK: - Calendar arithmetic without Foundation's calendar

/// Proleptic Gregorian days since 1970-01-01, like Python's date ordinal minus 719163.
func daysFromCivil(_ y: Int, _ m: Int, _ d: Int) -> Int {
    let y2 = m <= 2 ? y - 1 : y
    let era = (y2 >= 0 ? y2 : y2 - 399) / 400
    let yoe = y2 - era * 400
    let mp = (m + 9) % 12
    let doy = (153 * mp + 2) / 5 + d - 1
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146097 + doe - 719468
}

func civilFromDays(_ z0: Int) -> (y: Int, m: Int, d: Int) {
    let z = z0 + 719468
    let era = (z >= 0 ? z : z - 146096) / 146097
    let doe = z - era * 146097
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    let mp = (5 * doy + 2) / 153
    let d = doy - (153 * mp + 2) / 5 + 1
    let m = mp < 10 ? mp + 3 : mp - 9
    return (m <= 2 ? yoe + era * 400 + 1 : yoe + era * 400, m, d)
}

func daysInMonth(_ y: Int, _ m: Int) -> Int {
    switch m {
    case 2: return (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 ? 29 : 28
    case 4, 6, 9, 11: return 30
    default: return 31
    }
}

/// A calendar date as Python's `datetime.date`: valid only for years 1...9999.
public struct PyDate: Hashable, Comparable, Sendable {
    public let year: Int, month: Int, day: Int

    public init?(_ y: Int, _ m: Int, _ d: Int) {
        guard (1...9999).contains(y), (1...12).contains(m), d >= 1, d <= daysInMonth(y, m) else { return nil }
        year = y; month = m; day = d
    }

    init(days: Int) { let c = civilFromDays(days); year = c.y; month = c.m; day = c.d }

    public var days: Int { daysFromCivil(year, month, day) }
    /// Monday is 0, as Python's `date.weekday()`.
    public var weekday: Int { pyMod(days + 3, 7) }
    public var iso: String { String(format: "%04d-%02d-%02d", year, month, day) }
    public func adding(days n: Int) -> PyDate { PyDate(days: days + n) }

    /// Python `date.fromtimestamp(ts)` in the given zone.
    public static func from(timestamp ts: Int, in tz: TimeZone) -> PyDate {
        PyDate(days: pyFloorDiv(ts + tz.secondsFromGMT(for: Date(timeIntervalSince1970: TimeInterval(ts))), 86400))
    }

    public static func < (a: PyDate, b: PyDate) -> Bool { a.days < b.days }
}

/// Seconds since 1970 for a wall-clock time in a zone, as Python's naive `datetime.timestamp()`.
func localTimestamp(_ y: Int, _ mo: Int, _ d: Int, _ h: Int, _ mi: Int, _ s: Double, in tz: TimeZone) -> Double {
    let wall = Double(daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60) + s
    var guess = wall - Double(tz.secondsFromGMT(for: Date(timeIntervalSince1970: wall)))
    guess = wall - Double(tz.secondsFromGMT(for: Date(timeIntervalSince1970: guess)))
    return guess
}

/// Local calendar fields for a timestamp, as `time.localtime`.
struct LocalTime {
    let date: PyDate
    let hour: Int, minute: Int, second: Int

    init(_ ts: Int, _ tz: TimeZone) {
        let local = ts + tz.secondsFromGMT(for: Date(timeIntervalSince1970: TimeInterval(ts)))
        date = PyDate(days: pyFloorDiv(local, 86400))
        let r = pyMod(local, 86400)
        hour = r / 3600; minute = r % 3600 / 60; second = r % 60
    }

    /// Day of the year, 1-based (`tm_yday`).
    var yday: Int { date.days - daysFromCivil(date.year, 1, 1) + 1 }
}

let englishWeekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
let englishMonthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
let englishMonths = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

/// Python `datetime.fromisoformat(str(v).replace('Z', '+00:00')).timestamp()`, for the shapes calendar
/// tools print: a date, or a date and time with optional fraction and offset. A time without an offset
/// is local time.
func pyISOTimestamp(_ v: String, in tz: TimeZone) -> Double? {
    let s = v.pyReplace("Z", "+00:00")
    let re = PyRegex(#"^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2})(?::?(\d{2})(?::?(\d{2})(?:[.,](\d{1,6}))?)?)?(?:([+-])(\d{2}):?(\d{2})(?::?(\d{2}))?)?)?$"#)
    guard let m = re.fullMatch(s) else { return nil }
    let g = { (i: Int) -> Int? in m.group(i).flatMap { Int($0) } }
    guard let y = g(1), let mo = g(2), let d = g(3), PyDate(y, mo, d) != nil else { return nil }
    let h = g(4) ?? 0, mi = g(5) ?? 0, sec = g(6) ?? 0
    guard h < 24, mi < 60, sec < 60 else { return nil }
    var frac = 0.0
    if let f = m.group(7) { frac = Double("0." + f) ?? 0 }
    if let sign = m.group(8), let oh = g(9), let om = g(10) {
        guard m.group(4) != nil else { return nil }
        let off = (oh * 3600 + om * 60 + (g(11) ?? 0)) * (sign == "-" ? -1 : 1)
        return Double(daysFromCivil(y, mo, d) * 86400 + h * 3600 + mi * 60 + sec - off) + frac
    }
    return localTimestamp(y, mo, d, h, mi, Double(sec) + frac, in: tz)
}
