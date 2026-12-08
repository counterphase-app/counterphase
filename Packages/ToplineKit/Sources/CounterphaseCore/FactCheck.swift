// Check the facts in a generated sentence against the message it describes. Port of tools/nc/nclib/facts.py.
//
// A summary may only carry a date, time, amount or name that the message itself contains. Numbers, times and
// months are checked strictly, in five languages; names on a best-effort basis (a capitalised word that is not
// an ordinary dictionary word must appear in the message or in the reader's own context). The dictionary is a
// parameter: the prototype reads /usr/share/dict/words, and without one the name check is skipped.

import Foundation

public enum FactCheck {
    static let monthNames: [(Int, [String])] = [
        (1, "january jan janvier janv enero ene januar gennaio gen"), (2, "february feb fevrier fev febrero februar febbraio"),
        (3, "march mar mars marzo marz maerz"), (4, "april apr avril avr abril abr aprile"), (5, "may mai mayo maggio mag"),
        (6, "june jun juin junio juni giugno giu"), (7, "july jul juillet juil julio juli luglio lug"),
        (8, "august aug aout agosto ago"), (9, "september sep sept septembre septiembre setiembre settembre"),
        (10, "october oct octobre octubre oktober okt ottobre ott"), (11, "november nov novembre noviembre"),
        (12, "december dec decembre diciembre dic dezember dez dicembre"),
    ].map { ($0.0, $0.1.pySplit) }
    static let weekdayNames: [(Int, [String])] = [
        (0, "monday mon lundi lun lunes montag lunedi"), (1, "tuesday tue tues mardi martes dienstag martedi"),
        (2, "wednesday wed mercredi mer miercoles mittwoch mercoledi"), (3, "thursday thu thur thurs jeudi jeu jueves donnerstag giovedi"),
        (4, "friday fri vendredi ven viernes vie freitag venerdi"), (5, "saturday sat samedi sam sabado samstag sabato"),
        (6, "sunday sun dimanche dim domingo dom sonntag domenica"),
    ].map { ($0.0, $0.1.pySplit) }

    /// English month names in the prototype's dict order (the order matters inside a regex alternation).
    static let enMonthOrder: [(String, Int)] = {
        var out = monthNames.map { ($0.1[0], $0.0) }
        out += monthNames.filter { $0.0 != 5 }.map { ($0.1[1], $0.0) }
        out.append(("sept", 9))
        return out
    }()
    static let enMonth = Dictionary(enMonthOrder, uniquingKeysWith: { a, _ in a })
    static let enDay = Dictionary(uniqueKeysWithValues: weekdayNames.map { ($0.1[0], $0.0) })
    static let ambiguous: Set<String> = ["may", "march", "mar", "jan", "jun", "dec", "sep", "oct", "aug", "apr", "feb", "nov", "jul"]

    /// Words routinely translated, or not facts about the message.
    static let alwaysOK: Set<String> = Set("""
        christmas easter halloween xmas european europe eu uk us usa britain british england english london
        swiss switzerland france french spain spanish germany german italy italian china chinese russia russian america american
        euro euros gbp chf eur usd fyi ai pdf id vat ceo faq app ios mac iphone ipad android google apple microsoft amazon
        mr mrs ms dr prof monday tuesday wednesday thursday friday saturday sunday am pm ok tv rsvp
        inbox email emails online wifi covid nhs hmrc
        """.pySplit).union(enMonth.keys)

    /// Accents off, lower case, curly apostrophe straight.
    public static func fold(_ s: String) -> String {
        let nfkd = (s as NSString).decomposedStringWithCompatibilityMapping
        let kept = nfkd.unicodeScalars.filter { $0.properties.canonicalCombiningClass.rawValue == 0 }
        return String(String.UnicodeScalarView(kept)).pyLower.pyReplace("\u{2019}", "'")
    }

    static let sep = #"[ ' .,]"#
    static let ampm = #"(am|pm|a\.m\.|p\.m\.)"#

    struct HM: Hashable { let h: Int, m: Int }

    static let digits = PyRegex(#"\d+"#)
    static let grouped = PyRegex(#"(?<!\d)\d{1,3}(?:"# + sep + #"\d{3})+(?!\d)"#)
    static let decimal = PyRegex(#"(?<!\d)(\d+(?:"# + sep + #"\d{3})*)[.,](\d{1,2})(?!\d)"#)
    static let nonDigit = PyRegex(#"\D"#)
    static let clock = PyRegex(#"(?<!\d)(\d{1,2})\s?[:h.]\s?(\d{2})(?!\d)(?:\s?"# + ampm + ")?")
    static let hourWord = PyRegex(#"(?<!\d)(\d{1,2})\s?(?:h|uhr|heures?|horas?|o'clock)\b"#)
    static let hourAmPm = PyRegex(#"(?<!\d)(\d{1,2})\s?"# + ampm)
    static let wordRe = PyRegex(#"[a-z0-9]+"#)
    static let numericDate = PyRegex(#"(?<!\d)(\d{1,4})[./-](\d{1,2})(?:[./-](\d{1,4}))?(?!\d)"#)

    static func number(_ s: String) -> String { pyIntString(nonDigit.sub(s, "")) ?? "" }
    static func decKey(_ i: String, _ f: Int) -> String { i + "." + String(f) }

    /// Everything the message says, indexed for look-ups.
    public struct Hay: Sendable {
        public let t: String
        public let words: Set<String>
        /// Integers as canonical decimal strings (Python ints never overflow).
        public let ints: Set<String>
        /// Decimal amounts as "whole.cents" with cents 0...99.
        public let decs: Set<String>
        let times: Set<HM>
        public let year: Int
        public let months: Set<Int>
        public let days: Set<Int>

        public init(_ texts: [String], year: Int) {
            t = fold(texts.filter { !$0.isEmpty }.joined(separator: " \n "))
            let words = Set(wordRe.findall(t))
            self.words = words
            var ints = Set<String>(), decs = Set<String>()
            for m in digits.finditer(t) { if let v = pyIntString(m.group()!) { ints.insert(v) } }
            for m in grouped.finditer(t) { ints.insert(number(m.group()!)) }
            for m in decimal.finditer(t) {
                let g2 = m.group(2)!
                decs.insert(decKey(number(m.group(1)!), pyInt(g2.pyLen == 1 ? g2 + "0" : g2)!))
            }
            self.ints = ints; self.decs = decs
            times = FactCheck.times(t)
            self.year = year
            var months = Set(FactCheck.monthNames.filter { !words.isDisjoint(with: $0.1) }.map { $0.0 })
            for m in numericDate.finditer(t) {
                for g in 1...3 {
                    if let s = m.group(g), let v = pyInt(s), (1...12).contains(v) { months.insert(v) }
                }
            }
            self.months = months
            days = Set(FactCheck.weekdayNames.filter { !words.isDisjoint(with: $0.1) }.map { $0.0 })
        }

        public func hasTime(_ h: Int, _ m: Int) -> Bool { times.contains(HM(h: h, m: m)) }

        public func hasWord(_ w0: String) -> Bool {
            let w = fold(w0)
            if words.contains(w) { return true }
            return w.pyLen >= 5 && words.contains { $0.pyStartsWith(w.pyPrefix(5)) }
        }
    }

    static func times(_ t: String) -> Set<HM> {
        var out = Set<HM>()
        for m in clock.finditer(t) {
            let h = pyInt(m.group(1)!)!, mi = pyInt(m.group(2)!)!, ap = (m.group(3) ?? "").pyPrefix(1)
            out.insert(HM(h: h, m: mi))
            if !ap.isEmpty { out.insert(HM(h: h % 12 + (ap == "p" ? 12 : 0), m: mi)) }
        }
        for m in hourWord.finditer(t) { out.insert(HM(h: pyInt(m.group(1)!)!, m: 0)) }
        for m in hourAmPm.finditer(t) {
            let h = pyInt(m.group(1)!)!, ap = m.group(2)!.pyPrefix(1)
            out.insert(HM(h: h, m: 0))
            out.insert(HM(h: h % 12 + (ap == "p" ? 12 : 0), m: 0))
        }
        return out
    }

    static func blank(_ s: String, _ m: PyMatch) -> String {
        s.pySlice(nil, m.start) + String(repeating: " ", count: m.end - m.start) + s.pySlice(m.end)
    }

    static let timeAmPm = PyRegex(#"(?<!\d)(\d{1,2})(?:[:.h](\d{2}))?\s?"# + ampm)
    static let time24 = PyRegex(#"(?<!\d)(\d{1,2})[:h](\d{2})(?!\d)|(?<!\d)(\d{1,2})h\b"#)
    static let token = PyRegex(#"\d[\d.,']*\d|\d"#)
    static let decToken = PyRegex(#"^(\d+(?:[',]\d{3})*)[.,](\d{1,2})$"#)
    static let letters = PyRegex(#"[a-z]+"#)
    static let nearDigit = PyRegex(#"\d\D{0,4}\||\|\D{0,2}\d"#)
    static let capitalised = PyRegex(#"[A-ZÀ-Þ][\w]*(?:['’-][\w]+)*"#)
    static let apostrophes = PyRegex(#"['’-]"#)

    /// The details in `text` that the message does not contain.
    public static func unverified(_ text0: String, _ hay: Hay, allowed: [String] = [], commonWords: Set<String> = []) -> [String] {
        var bad: [String] = []
        let allowed = Set(allowed.map(fold))
        let low = fold(text0)
        let text = low.pyLen != text0.pyLen ? low : text0   // keep offsets aligned
        var work = low
        // Times first, so "17:30" is not read as two loose numbers.
        for m in timeAmPm.finditer(low) {
            let h = pyInt(m.group(1)!)!, mi = m.group(2).flatMap(pyInt) ?? 0, ap = m.group(3)!.pyPrefix(1)
            if !hay.hasTime(h % 12 + (ap == "p" ? 12 : 0), mi) && !hay.hasTime(h, mi) { bad.append(text.pySlice(m.start, m.end)) }
            work = blank(work, m)
        }
        for m in time24.finditer(work) {
            let h = pyInt(m.group(1) ?? m.group(3)!)!, mi = m.group(2).flatMap(pyInt) ?? 0
            if !hay.hasTime(h, mi) { bad.append(text.pySlice(m.start, m.end)) }
            work = blank(work, m)
        }
        for m in token.finditer(work) {
            let tok = m.group()!
            let whole = number(tok)
            var ok = hay.ints.contains(whole)
            if let dec = decToken.match(tok) {
                let i = number(dec.group(1)!), g2 = dec.group(2)!
                let f = pyInt(g2.pyLen == 1 ? g2 + "0" : g2)!
                ok = hay.decs.contains(decKey(i, f)) || (f == 0 && hay.ints.contains(i)) || ok
            }
            if !ok { bad.append(tok) }
        }
        // Months and weekdays, by name.
        for m in letters.finditer(low) {
            let w = m.group()!
            let orig = text.pySlice(m.start, m.end)
            let near = low.pySlice(Swift.max(0, m.start - 6), m.start) + "|" + low.pySlice(m.end, m.end + 6)
            if let month = enMonth[w] {
                if ambiguous.contains(w) && !(orig.pyPrefix(1).pyIsUpper && nearDigit.matches(near)) { continue }
                if !hay.months.contains(month) { bad.append(orig) }
            } else if let day = enDay[w], !hay.days.contains(day), !calendarOK(low, weekday: day, year: hay.year) {
                bad.append(orig)
            }
        }
        // Names: capitalised words that are neither ordinary words nor in the message.
        if !commonWords.isEmpty {
            for m in capitalised.finditer(text) {
                for part in apostrophes.split(m.group()!) {
                    let f = fold(part)
                    if f.pyLen < 3 || f.pyIsDigit || alwaysOK.contains(f) || allowed.contains(f) || commonWords.contains(f)
                        || commonWords.contains(f.pyRStrip("s")) { continue }
                    if !hay.hasWord(f) { bad.append(part) }
                }
            }
        }
        var seen = Set<String>(), out: [String] = []
        for b in bad where seen.insert(b.pyLower).inserted { out.append(b) }
        return out
    }

    static let calendarDate: PyRegex = {
        let months = enMonthOrder.map(\.0).joined(separator: "|")
        return PyRegex(#"(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?("# + months + #")\b|\b("# + months + #")\s+(\d{1,2})"#)
    }()

    /// A weekday the message did not name is fine when it is the right day for a date it did name.
    public static func calendarOK(_ low: String, weekday: Int, year: Int) -> Bool {
        for m in calendarDate.finditer(low) {
            let d = pyInt(m.group(1) ?? m.group(4)!)!
            let mo = enMonth[m.group(2) ?? m.group(3)!]!
            for y in [year, year + 1] {
                if let date = PyDate(y, mo, d), date.weekday == weekday { return true }
            }
        }
        return false
    }

    static let sentenceBreak = PyRegex(#"(?<=[.!?])\s+(?=[A-ZÀ-Þ0-9"“(])"#)

    public static func sentences(_ text: String) -> [String] {
        sentenceBreak.split(text).map(\.pyStrip).filter { !$0.isEmpty }
    }

    /// Drop every sentence that carries a detail the message does not contain. Returns (text, dropped details).
    public static func keepVerified(_ text: String, _ hay: Hay, allowed: [String] = [], commonWords: Set<String> = []) -> (String, [String]) {
        var kept: [String] = [], dropped: [String] = []
        for s in sentences(text) {
            let bad = unverified(s, hay, allowed: allowed, commonWords: commonWords)
            if bad.isEmpty { kept.append(s) } else { dropped += bad }
        }
        return (kept.joined(separator: " "), dropped)
    }
}
