// Inline clickable dates (8 December 2026, for 0.1.1): a date ahead mentioned in a mail or a feed article
// ("Jeudi, 18.02.2027", "Mardi, 23.02.2027 à 14:00", "Tuesday 23 Feb at 2pm") becomes a quiet link in the reader; a
// click offers Add to Calendar and Add to Reminders through Agenda's quick-add card, which adds nothing until its Add.
//
// Local and cheap: NSDataDetector plus a small pattern for European dotted dates, which the detector misses or splits
// from their weekday depending on the Mac's locale. No model. Pure, so it is tested:
//   - dates more than a day in the past, pure times ("14:00"), dates inside addresses and header lines ("Sent: …",
//     "On …, Sam wrote:") are left alone;
//   - a weekday or "tomorrow" alone is resolved from today, so it counts only in something written in the last day and a
//     half (`sent`); a dated phrase ("23 Feb", "18.02.2027") always counts;
//   - at most `limit` dates per text.
// The link carries the date itself (`InlineDateLink`), so a rendered document needs no table beside it.

import Foundation

/// One date found in a text.
public struct InlineDate: Sendable, Hashable {
    /// UTF-16 range in the text it was found in.
    public var range: NSRange
    /// The words as written ("Mardi, 23.02.2027 à 14:00").
    public var text: String
    /// The moment; the start of the day when `allDay`.
    public var start: Date
    /// The end of a range ("2pm-4pm", "du 18 au 20 février"), else nil.
    public var end: Date?
    /// No time was written.
    public var allDay: Bool

    public init(range: NSRange, text: String, start: Date, end: Date? = nil, allDay: Bool) {
        self.range = range; self.text = text; self.start = start; self.end = end; self.allDay = allDay
    }

    public var link: InlineDateLink { InlineDateLink(start: start, end: end, allDay: allDay, text: text) }
}

// MARK: - The link

/// What a date link carries: `counterphase-date://date?start=…&end=…&all=1&text=…` (seconds since 1970).
public struct InlineDateLink: Sendable, Hashable {
    public static let scheme = "counterphase-date"
    public var start: Date
    public var end: Date?
    public var allDay: Bool
    public var text: String

    public init(start: Date, end: Date? = nil, allDay: Bool, text: String) {
        self.start = start; self.end = end; self.allDay = allDay; self.text = String(text.prefix(160))
    }

    public var url: URL {
        var c = URLComponents()
        c.scheme = Self.scheme
        c.host = "date"
        var items = [URLQueryItem(name: "start", value: String(Int(start.timeIntervalSince1970)))]
        if let end { items.append(URLQueryItem(name: "end", value: String(Int(end.timeIntervalSince1970)))) }
        items.append(URLQueryItem(name: "all", value: allDay ? "1" : "0"))
        items.append(URLQueryItem(name: "text", value: text))
        c.queryItems = items
        return c.url ?? URL(string: "\(Self.scheme)://date")!
    }

    public static func isDateLink(_ url: URL) -> Bool { url.scheme?.lowercased() == scheme }

    /// The link back, or nil for anything else (another scheme, a missing or absurd start).
    public init?(url: URL) {
        guard Self.isDateLink(url), let c = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        func value(_ name: String) -> String? { c.queryItems?.first { $0.name == name }?.value }
        guard let s = value("start").flatMap(Int.init), s > 0, s < 32_503_680_000 else { return nil }   // before year 3000
        let start = Date(timeIntervalSince1970: TimeInterval(s))
        let end = value("end").flatMap(Int.init).map { Date(timeIntervalSince1970: TimeInterval($0)) }.flatMap { $0 > start ? $0 : nil }
        self.init(start: start, end: end, allDay: value("all") == "1", text: value("text") ?? "")
    }

    /// "Tue 23 Feb 2027 · 14:00", "Thu 18 Feb 2027 · all day", "Tue 23 Feb 2027 · 14:00–16:00".
    public func line(calendar: Calendar = .current) -> String {
        func format(_ pattern: String, _ d: Date) -> String {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_GB")
            f.calendar = calendar
            f.timeZone = calendar.timeZone
            f.dateFormat = pattern
            return f.string(from: d)
        }
        let day = format("EEE d MMM yyyy", start)
        if allDay {
            if let end, !calendar.isDate(end, inSameDayAs: start), end.timeIntervalSince(start) > 86_400 {
                // An all-day range ends at the start of the day after its last day.
                return day + " – " + format("EEE d MMM yyyy", end.addingTimeInterval(-1))
            }
            return day + " · all day"
        }
        var time = format("HH:mm", start)
        if let end {
            time += calendar.isDate(end, inSameDayAs: start) ? "–" + format("HH:mm", end) : " – " + format("EEE d MMM HH:mm", end)
        }
        return day + " · " + time
    }

    /// Minutes for a timed event: the written range, else an hour.
    public var minutes: Int {
        guard !allDay, let end else { return 60 }
        return max(5, min(24 * 60, Int(end.timeIntervalSince(start) / 60)))
    }
}

// MARK: - Titles

public enum InlineDateTitle {
    /// A subject or headline as an event title: reply, forward and "external" tags stripped ("Re: Fwd: [EXTERNAL]
    /// Dinner" → "Dinner"), one line, at most 120 characters. `fallback` when nothing is left.
    public static func clean(_ subject: String, fallback: String = "Event") -> String {
        var s = subject.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let tag = #"^(?:(?:re|fwd?|fw|tr|aw|wg|sv|vs|rif|r|antw|réf|ref)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]|\[(?:external|ext|extern|externe|caution)\]|\((?:external|ext)\)|external\s*:|\*\*\s*external\s*\*\*)\s*"#
        while let r = s.range(of: tag, options: [.regularExpression, .caseInsensitive]) {
            s.removeSubrange(r)
            s = s.trimmingCharacters(in: .whitespaces)
        }
        s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.count > 120 { s = String(s.prefix(119)).trimmingCharacters(in: .whitespaces) + "…" }
        return s.isEmpty ? fallback : s
    }
}

// MARK: - Detection

public enum InlineDateDetector {
    public static let limit = 40
    /// A weekday or "tomorrow" alone counts only in text written this recently.
    public static let relativeWindow: TimeInterval = 36 * 3600
    /// Dates further ahead than this are taken for something else (a reference number, a copyright line).
    public static let horizon: TimeInterval = 5 * 366 * 86_400

    nonisolated(unsafe) private static let detector = try? NSDataDetector(
        types: NSTextCheckingResult.CheckingType.date.rawValue | NSTextCheckingResult.CheckingType.link.rawValue)

    static let weekdays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
                           "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun",
                           "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche",
                           "lun", "mar", "mer", "jeu", "ven", "sam", "dim",
                           "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag", "sonntag",
                           "mo", "di", "mi", "do", "fr", "sa", "so",
                           "lunes", "martes", "miércoles", "miercoles", "jueves", "viernes", "sábado", "sabado", "domingo",
                           "lunedì", "lunedi", "martedì", "martedi", "mercoledì", "mercoledi", "giovedì", "giovedi",
                           "venerdì", "venerdi", "sabato", "domenica"]

    static let months: Set<String> = ["january", "february", "march", "april", "may", "june", "july", "august", "september",
                                      "october", "november", "december", "jan", "feb", "mar", "apr", "jun", "jul", "aug",
                                      "sep", "sept", "oct", "nov", "dec",
                                      "janvier", "février", "fevrier", "mars", "avril", "mai", "juin", "juillet", "août", "aout",
                                      "septembre", "octobre", "novembre", "décembre", "janv", "févr", "fevr", "avr", "juil", "déc",
                                      "januar", "februar", "märz", "maerz", "juni", "juli", "oktober", "dezember", "okt", "dez", "mär",
                                      "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre",
                                      "octubre", "noviembre", "diciembre", "ene", "abr", "ago", "dic",
                                      "gennaio", "febbraio", "aprile", "maggio", "giugno", "luglio", "settembre", "ottobre", "dicembre",
                                      "gen", "mag", "giu", "lug", "set", "ott"]

    /// Words that do not make a time into a date.
    static let timeWords: Set<String> = ["at", "from", "to", "until", "till", "and", "the", "am", "pm", "noon", "midnight", "midi",
                                         "minuit", "uhr", "um", "à", "de", "des", "du", "au", "et", "h", "hrs", "o'clock", "oclock",
                                         "between", "by", "a", "y", "e", "alle", "ore", "las", "a.m", "p.m", "about", "around", "vers"]

    /// Header lines a mail quotes: "Date: …", "Sent: …", "Envoyé : …", "On …, Sam wrote:", "Le … a écrit :".
    static let headerLine = try! NSRegularExpression(
        pattern: #"^\s*(?:>\s*)*(?:\*\s*)?(?:date|sent|envoyé|envoye|gesendet|datum|enviado|fecha|inviato|data|received|reçu)\s*\*?\s*:|(?:wrote|a écrit|schrieb|escribió|ha scritto)\s*:?\s*$"#,
        options: [.caseInsensitive])

    /// Day.month.year (European), with its weekday and time when written: "Jeudi, 18.02.2027", "23.02.2027 à 14:00",
    /// "Di, 18.02.27 um 9h30".
    static let dotted = try! NSRegularExpression(
        pattern: #"(?<![\p{L}\d.])(?:(\p{L}{2,10})\.?,?\s+)?(?:le\s+|am\s+|el\s+|il\s+)?(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![\d.]\d|-\d)(?:,?\s*(?:à|a|at|um|alle|ore|@|-|–|,)?\s*(\d{1,2})(?::(\d{2})|\s?[hH](\d{2})?)(?:\s*uhr)?(?!\d))?"#,
        options: [.caseInsensitive])

    static let timeToken = try! NSRegularExpression(
        pattern: #"\d{1,2}\s*[:hH]\s*\d{2}|\d{1,2}\s*(?:am|pm|a\.m\.|p\.m\.|h\b|uhr)|\b(?:noon|midday|midi)\b"#, options: [.caseInsensitive])

    /// Dates ahead in `text`, in order, at most `limit`. `sent`: when the text was written (relative words need it).
    public static func detect(in text: String, now: Date, sent: Date? = nil, calendar: Calendar = .current, limit: Int = limit) -> [InlineDate] {
        let ns = text as NSString
        guard ns.length > 0, text.contains(where: { $0.isNumber || $0.isLetter }) else { return [] }
        let whole = NSRange(location: 0, length: ns.length)
        var found: [InlineDate] = []
        var taken: [NSRange] = []

        var links: [NSRange] = []
        var detected: [(range: NSRange, date: Date, duration: TimeInterval)] = []
        for m in detector?.matches(in: text, range: whole) ?? [] {
            if m.resultType == .link { links.append(m.range); continue }
            guard m.resultType == .date, let date = m.date else { continue }
            detected.append((m.range, date, m.duration))
        }
        func inLink(_ r: NSRange) -> Bool { links.contains { NSIntersectionRange($0, r).length > 0 } }

        // 1. European dotted dates, which the detector reads inconsistently across locales (and as month.day in a US
        //    one). Every dotted shape is ours, even one that is no date ("31.02.2027", "12.13.2027"), so the detector
        //    never reads it another way.
        for m in dotted.matches(in: text, range: whole) {
            taken.append(m.range)
            guard !inLink(m.range), let d = dottedDate(m, in: ns, calendar: calendar) else { continue }
            found.append(d)
        }

        // 2. Everything else NSDataDetector finds; addresses are kept out.
        var i = 0
        while i < detected.count {
            var (range, date, duration) = detected[i]
            // "Jeudi, 18.02.2027": the detector reads the weekday alone, then the date. The weekday joins the date.
            if i + 1 < detected.count, isWeekdayOnly(ns.substring(with: range)) {
                let next = detected[i + 1]
                let gap = NSRange(location: NSMaxRange(range), length: max(0, next.range.location - NSMaxRange(range)))
                if gap.length <= 3, ns.substring(with: gap).allSatisfy({ $0 == "," || $0 == " " || $0 == "\u{00A0}" }) {
                    range = NSRange(location: range.location, length: NSMaxRange(next.range) - range.location)
                    date = next.date; duration = next.duration
                    i += 1
                }
            }
            i += 1
            if taken.contains(where: { NSIntersectionRange($0, range).length > 0 }) { continue }
            if inLink(range) { continue }
            let phrase = ns.substring(with: range)
            guard !phrase.contains("\n"), hasDay(phrase) else { continue }
            if !isDated(phrase) {
                // A weekday or "tomorrow" is read from today: right only in something written very lately.
                guard let sent, now.timeIntervalSince(sent) < relativeWindow, sent.timeIntervalSince(now) < relativeWindow else { continue }
            }
            let timed = hasTime(phrase)
            let start = timed ? date : calendar.startOfDay(for: date)
            var end: Date? = nil
            if duration > 0 {
                end = timed ? date.addingTimeInterval(duration)
                    : calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: date.addingTimeInterval(duration)))
            }
            found.append(InlineDate(range: range, text: phrase, start: start, end: end, allDay: !timed))
            taken.append(range)
        }

        let lines = headerRanges(ns)
        return found
            .filter { d in
                let reference = d.end ?? (d.allDay ? (calendar.date(byAdding: .day, value: 1, to: d.start) ?? d.start) : d.start)
                return reference >= now.addingTimeInterval(-86_400) && d.start.timeIntervalSince(now) < horizon
            }
            .filter { d in !lines.contains { NSIntersectionRange($0, d.range).length > 0 || NSLocationInRange(d.range.location, $0) } }
            .sorted { $0.range.location < $1.range.location }
            .prefix(limit)
            .map { $0 }
    }

    // MARK: Pieces

    private static func dottedDate(_ m: NSTextCheckingResult, in ns: NSString, calendar: Calendar) -> InlineDate? {
        func group(_ i: Int) -> String? {
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
        guard let day = group(2).flatMap(Int.init), let month = group(3).flatMap(Int.init), var year = group(4).flatMap(Int.init),
              (1...12).contains(month), (1...31).contains(day) else { return nil }
        if year < 100 { year += 2000 }
        var range = m.range
        // A leading word that is not a weekday is not part of the date ("Order 18.02.2027" keeps "Order" out).
        if let word = group(1), !weekdays.contains(word.lowercased()) {
            let wordStart = m.range(at: 2).location
            let prefix = ns.substring(with: NSRange(location: m.range.location, length: wordStart - m.range.location))
            let dropped = prefix.range(of: #"^\p{L}+\.?,?\s+"#, options: .regularExpression).map { prefix[$0].utf16.count } ?? 0
            range = NSRange(location: m.range.location + dropped, length: m.range.length - dropped)
        }
        var parts = DateComponents()
        parts.year = year; parts.month = month; parts.day = day
        var timed = false
        if let hour = group(5).flatMap(Int.init) {
            let minute = (group(6) ?? group(7)).flatMap(Int.init) ?? 0
            guard (0...23).contains(hour), (0...59).contains(minute) else { return nil }
            parts.hour = hour; parts.minute = minute
            timed = true
        }
        guard let date = calendar.date(from: parts), calendar.component(.day, from: date) == day else { return nil }   // 31.02 is not a date
        return InlineDate(range: range, text: ns.substring(with: range), start: date, allDay: !timed)
    }

    static func words(_ phrase: String) -> [String] {
        phrase.lowercased().components(separatedBy: CharacterSet.letters.inverted.subtracting(CharacterSet(charactersIn: "'")))
            .filter { !$0.isEmpty }
    }

    static func isWeekdayOnly(_ phrase: String) -> Bool {
        let w = words(phrase)
        return w.count == 1 && weekdays.contains(w[0])
    }

    /// Names a day, not just a time: a word other than "at" or "pm", or a numeric date.
    static func hasDay(_ phrase: String) -> Bool {
        if phrase.range(of: #"\d{1,2}[./-]\d{1,2}"#, options: .regularExpression) != nil { return true }
        return words(phrase).contains { $0.count >= 2 && !timeWords.contains($0) }
    }

    /// Written with a month or as a numeric date, so it does not depend on the day it is read.
    static func isDated(_ phrase: String) -> Bool {
        if phrase.range(of: #"\d{1,2}[./-]\d{1,2}"#, options: .regularExpression) != nil { return true }
        return words(phrase).contains { months.contains($0) }
    }

    static func hasTime(_ phrase: String) -> Bool {
        timeToken.firstMatch(in: phrase, range: NSRange(location: 0, length: (phrase as NSString).length)) != nil
    }

    /// The ranges of the text's header lines.
    static func headerRanges(_ ns: NSString) -> [NSRange] {
        var out: [NSRange] = []
        var start = 0
        while start < ns.length {
            let lineRange = ns.lineRange(for: NSRange(location: start, length: 0))
            let line = ns.substring(with: lineRange).trimmingCharacters(in: .newlines)
            if headerLine.firstMatch(in: line, range: NSRange(location: 0, length: (line as NSString).length)) != nil {
                out.append(lineRange)
            }
            start = NSMaxRange(lineRange)
            if lineRange.length == 0 { break }
        }
        return out
    }
}

// MARK: - HTML

/// Wraps the dates in a rendered document's text in `<a class="cp-date" href="counterphase-date://…">`. Only text
/// between tags is touched: never inside a link, a code block (`<pre>` too unless `linkPre`, for plain mail set in one),
/// a style, a script or the quote fold's "•••". The words are the document's own, decoded and escaped again, so nothing
/// a sender wrote can become markup.
public enum InlineDateHTML {
    public static let linkClass = "cp-date"

    static let skipped: Set<String> = ["a", "code", "style", "script", "summary", "title", "textarea", "button", "select", "kbd",
                                       "samp", "head", "svg", "math", "noscript", "template", "option"]

    /// The document with its dates linked, and how many. Text nodes are read together (one line each) so one detector
    /// pass covers the whole body.
    public static func link(_ html: String, now: Date, sent: Date? = nil, linkPre: Bool = false, calendar: Calendar = .current,
                            limit: Int = InlineDateDetector.limit) -> (html: String, count: Int) {
        let nodes = textNodes(html, linkPre: linkPre)
        guard !nodes.isEmpty else { return (html, 0) }
        // Each node's decoded text, one per line; a date never spans two nodes.
        var joined = ""
        var starts: [Int] = []
        var decoded: [String] = []
        for n in nodes {
            // HTML's own line breaks are only spaces; plain mail's <pre> keeps them, so its header lines stay lines.
            let raw = ReadableText.decodeEntities(String(html[n]))
            let text = linkPre ? raw : raw.replacingOccurrences(of: "\n", with: " ")
            starts.append(joined.utf16.count)
            decoded.append(text)
            joined += text + "\n"
        }
        let dates = InlineDateDetector.detect(in: joined, now: now, sent: sent, calendar: calendar, limit: limit)
        guard !dates.isEmpty else { return (html, 0) }

        // Dates per node, in node-local UTF-16 offsets.
        var perNode: [Int: [InlineDate]] = [:]
        var n = 0
        for d in dates {
            while n + 1 < starts.count, starts[n + 1] <= d.range.location { n += 1 }
            let local = d.range.location - starts[n]
            guard local >= 0, local + d.range.length <= decoded[n].utf16.count else { continue }
            var copy = d
            copy.range = NSRange(location: local, length: d.range.length)
            perNode[n, default: []].append(copy)
        }
        guard !perNode.isEmpty else { return (html, 0) }

        var out = ""
        out.reserveCapacity(html.utf8.count + perNode.count * 160)
        var cursor = html.startIndex
        var count = 0
        for (i, range) in nodes.enumerated() {
            guard let found = perNode[i] else { continue }
            out += html[cursor..<range.lowerBound]
            let text = decoded[i] as NSString
            var at = 0
            for d in found {
                out += escape(text.substring(with: NSRange(location: at, length: d.range.location - at)))
                out += "<a class=\"\(linkClass)\" href=\"\(escape(d.link.url.absoluteString))\" title=\"\(escape(titleText(d)))\">"
                out += escape(text.substring(with: d.range)) + "</a>"
                at = NSMaxRange(d.range)
                count += 1
            }
            out += escape(text.substring(from: at))
            cursor = range.upperBound
        }
        out += html[cursor...]
        return (out, count)
    }

    static func titleText(_ d: InlineDate) -> String { "Add " + d.link.line() + " to Calendar or Reminders" }

    /// The quiet look: a dotted underline in the text's own colour, a tint on hover. Layout is untouched.
    public static let css = "a.cp-date{color:inherit;text-decoration:underline dotted;text-decoration-thickness:1px;"
        + "text-underline-offset:2px;text-decoration-color:rgba(92,96,214,.75);cursor:pointer;border-radius:3px}"
        + "a.cp-date:hover{background:rgba(92,96,214,.12);text-decoration-style:solid}"

    static func escape(_ s: String) -> String {
        var out = ""
        out.reserveCapacity(s.utf8.count)
        for c in s.unicodeScalars {
            switch c {
            case "&": out += "&amp;"
            case "<": out += "&lt;"
            case ">": out += "&gt;"
            case "\"": out += "&quot;"
            case "'": out += "&#39;"
            case "\0": out += "\u{FFFD}"
            default: out.unicodeScalars.append(c)
            }
        }
        return out
    }

    /// The text between tags in the body that may hold a link: not empty, not inside a skipped element.
    static func textNodes(_ html: String, linkPre: Bool) -> [Range<String.Index>] {
        var out: [Range<String.Index>] = []
        var i = html.startIndex
        if let body = html.range(of: "<body", options: .caseInsensitive), let close = html[body.upperBound...].firstIndex(of: ">") {
            i = html.index(after: close)
        }
        var depth: [String: Int] = [:]
        var skipping: Int { depth.values.reduce(0, +) }
        var textStart = i
        func flush(_ end: String.Index) {
            guard textStart < end, skipping == 0 else { return }
            let s = html[textStart..<end]
            if s.contains(where: { $0.isNumber || $0.isLetter }) { out.append(textStart..<end) }
        }
        while i < html.endIndex {
            guard html[i] == "<" else { i = html.index(after: i); continue }
            flush(i)
            if html[i...].hasPrefix("<!--") {
                i = html[i...].range(of: "-->")?.upperBound ?? html.endIndex
                textStart = i
                continue
            }
            // The tag, quotes respected.
            var j = html.index(after: i)
            var quote: Character?
            while j < html.endIndex {
                let c = html[j]
                if let q = quote { if c == q { quote = nil } }
                else if c == "\"" || c == "'" { quote = c }
                else if c == ">" { break }
                j = html.index(after: j)
            }
            let tag = html[html.index(after: i)..<j]
            let closing = tag.hasPrefix("/")
            let name = tag.drop(while: { $0 == "/" }).prefix(while: { $0.isLetter || $0.isNumber }).lowercased()
            let selfClosing = tag.hasSuffix("/")
            if !name.isEmpty, skipped.contains(name) || (name == "pre" && !linkPre), !selfClosing {
                if closing { depth[name] = max(0, (depth[name] ?? 0) - 1) } else { depth[name, default: 0] += 1 }
            }
            i = j < html.endIndex ? html.index(after: j) : html.endIndex
            textStart = i
            if name == "body" && closing { return out }
        }
        flush(html.endIndex)
        return out
    }
}
