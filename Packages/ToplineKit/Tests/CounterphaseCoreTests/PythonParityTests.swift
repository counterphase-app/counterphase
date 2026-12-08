import Foundation
import Testing
@testable import CounterphaseCore

/// Where Python and Swift disagree by default, and proof that the port follows Python.
@Suite struct PythonParityTests {
    struct RegexFile: Decodable {
        struct Case: Decodable {
            let pattern: String
            let flags: String
            let text: String
            let spans: [[JSONValue]]
        }
        let cases: [Case]
    }

    /// Python `re` spans and groups for accented word boundaries, case folding, `\s`, `\w`, `.` and `$`.
    @Test func regexMatchesPythonRe() throws {
        let f = try Golden.load("regex", as: RegexFile.self)
        for c in f.cases {
            let re = PyRegex(c.pattern, ignoreCase: c.flags.contains("i"))
            let got: [[JSONValue]] = re.finditer(c.text).map { m in
                var row: [JSONValue] = [.number(Double(m.start)), .number(Double(m.end))]
                for g in 0..<m.result.numberOfRanges - 1 { row.append(m.group(g + 1).map { .string($0) } ?? .null) }
                return row
            }
            let label = "\(c.pattern) on \(c.text.unicodeScalars.map { String(format: "%04X", $0.value) })"
            #expect(got == c.spans, "\(label)")
        }
    }

    /// ICU's full case folding turns "ß" in the text into "ss"; Python's `re` does not. See PyCompat.swift.
    @Test func sharpSFoldingInTheTextIsAKnownGap() {
        #expect(PyRegex("straße", ignoreCase: true).search("STRASSE") == nil)   // pattern side: fixed by translation
        #expect(PyRegex("straße", ignoreCase: true).search("STRAẞE") != nil)
        withKnownIssue("ICU folds ß in the text to ss") {
            #expect(PyRegex("strasse", ignoreCase: true).search("Straße") == nil)
        }
    }

    @Test func swiftRegexHasNoLookbehindSoTheEngineIsICU() {
        #expect(throws: (any Error).self) { _ = try Regex(#"(?<!\d)\d"#) }
        #expect(PyRegex(#"(?<!\d)\d{2}h"#).finditer("117h 17h").map(\.start) == [5])
    }

    /// Python slices by code point; Swift's Character merges "\r\n" and "e" + combining accent.
    @Test func lengthsAndSlicesAreByCodePoint() {
        #expect("\r\n".count == 1 && "\r\n".pyLen == 2)
        #expect("e\u{301}".count == 1 && "e\u{301}".pyLen == 2)
        #expect("ae\u{301}b".pySlice(1, 2) == "e")
        #expect("abcdef".pySlice(-2) == "ef" && "abc".pySlice(5) == "")
        #expect(HeaderParser.tidy(String(repeating: "e\u{301} ", count: 400)).pyLen == 300)
    }

    /// Swift `==` treats canonically equivalent strings as equal; Python does not.
    @Test func equalityIsByCodePoint() {
        #expect("\u{e9}" == "e\u{301}")
        #expect(!"\u{e9}".pyEquals("e\u{301}"))
        #expect(FactCheck.fold("\u{e9}").pyEquals(FactCheck.fold("e\u{301}")))
    }

    @Test func pythonWhitespaceAndCase() {
        #expect("a\u{1c}b\u{a0}c".pySplit == ["a", "b", "c"])
        #expect(" \u{2003}x\u{85}".pyStrip == "x")
        #expect("É".pyIsUpper && !"é".pyIsUpper && !"1".pyIsUpper)
        #expect("٣٤".pyIsDigit && pyIntString("٣٤") == "34" && pyIntString("00012345678901234567890") == "12345678901234567890")
        #expect(pyRound(0.0005, 3) == 0.001 && pyRound(2.675, 2) == 2.67)   // 2.675 is 2.67499... in binary, as in Python
        #expect([3, 1, 2, 1].enumerated().map { ($0.offset, $0.element) }.stableSorted { $0.1 < $1.1 }.map(\.0) == [1, 3, 2, 0])
    }

    /// Dates in five languages: the regex alternations keep Python's order, so "mar" never shadows "march".
    @Test func datesInFiveLanguages() throws {
        struct File: Decodable {
            struct D: Decodable {
                let text: String; let sent: Int; let dates: [[JSONValue]]; let expected: String
            }
            let tz: String
            let dates: [D]
        }
        let f = try Golden.load("trackers", as: File.self)
        let tz = TimeZone(identifier: f.tz)!
        #expect(f.dates.count == 20)
        for d in f.dates {
            let got = Trackers.dates(d.text, sent: d.sent, timeZone: tz).map { [JSONValue.number(Double($0.0)), .string($0.1.iso)] }
            #expect(got == d.dates, "\(d.text)")
            #expect((Trackers.expected(d.text, sent: d.sent, timeZone: tz)?.iso ?? "") == d.expected, "\(d.text)")
        }
        let fr = FactCheck.Hay(["le vendredi 4 décembre à 17h"], year: 2026)
        let es = FactCheck.Hay(["el lunes 30 de noviembre a las 10:00"], year: 2026)
        let de = FactCheck.Hay(["am Mittwoch, 2. Dezember um 9 Uhr"], year: 2026)
        let it = FactCheck.Hay(["giovedì 3 dicembre alle 15:30"], year: 2026)
        #expect(fr.months == [12] && fr.days == [4] && fr.hasTime(17, 0))
        #expect(es.months == [11] && es.days == [0] && es.hasTime(10, 0))
        #expect(de.months == [12] && de.days == [2] && de.hasTime(9, 0))
        #expect(it.months == [12] && it.days == [3] && it.hasTime(15, 30))
    }

    /// Accented keywords match in either case and only on whole words, in all five languages.
    @Test func accentedKeywordsInCategories() {
        func category(_ subject: String) -> MailCategory {
            let m = CategoriserInput(fromName: "Shop", fromAddr: "news@shop.example.com", subject: subject)
            return Categoriser.categorise(m, Categoriser.bulkReasons(m)).0
        }
        #expect(category("VOTRE COMMANDE A ÉTÉ EXPÉDIÉE") == .delivery)
        #expect(category("Ihre Bestellbestätigung") == .receipt)
        #expect(category("Confirmación de pedido") == .receipt)
        #expect(category("Il tuo pacco è in consegna") == .delivery)
        #expect(category("Dernière chance") == .other)   // not automated: promotions need bulk evidence
        #expect(!Categoriser.urgent.matches("Délais"))      // "délai" needs a word boundary after it
        #expect(Categoriser.urgent.matches("DÉLAI de paiement"))
    }
}
