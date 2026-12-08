import Foundation
import Testing
@testable import CounterphaseConfig

@Suite struct TOMLTests {
    func str(_ t: TOMLTable, _ path: String...) -> String? {
        var cur = t
        for k in path.dropLast() { guard case .table(let n)? = cur[k]?.value else { return nil }; cur = n }
        if case .string(let s)? = cur[path.last!]?.value { return s }
        return nil
    }

    func error(_ text: String) -> TOMLError? {
        do { _ = try TOML.parse(text); return nil } catch let e as TOMLError { return e } catch { return nil }
    }

    @Test func tablesKeysAndScalars() throws {
        let t = try TOML.parse("""
            # comment
            title = "A \\"quoted\\" \\u00e9 value" # trailing
            'literal key' = 'C:\\path'
            [a.b]
            n = 1_000
            hex = 0xff
            neg = -12
            f = 1.5e2
            yes = true
            no = false
            dotted.inner = "x"
            "quoted.key" = 2
            """)
        #expect(str(t, "title") == "A \"quoted\" é value")
        #expect(str(t, "literal key") == "C:\\path")
        guard case .table(let a)? = t["a"]?.value, case .table(let b)? = a["b"]?.value else { Issue.record("no [a.b]"); return }
        #expect(b["n"]?.value == .integer(1000))
        #expect(b["hex"]?.value == .integer(255))
        #expect(b["neg"]?.value == .integer(-12))
        #expect(b["f"]?.value == .float(150))
        #expect(b["yes"]?.value == .bool(true))
        #expect(b["no"]?.value == .bool(false))
        #expect(str(t, "a", "b", "dotted", "inner") == "x")
        #expect(b["quoted.key"]?.value == .integer(2))
        #expect(b.keys == ["n", "hex", "neg", "f", "yes", "no", "dotted", "quoted.key"])
    }

    @Test func multilineStringsArraysAndInlineTables() throws {
        let t = try TOML.parse("""
            lit = '''
            Write to "you".
              Keep \\n as is.'''
            basic = \"\"\"
            one \\
                two\"\"\"
            list = [
              "a", # first
              "b",
            ]
            nested = [[1, 2], ["x"]]
            point = { x = 1, y = { z = "deep" } }
            [[rules]]
            name = "one"
            [[rules]]
            name = "two"
            [rules.when]
            k = 1
            """)
        #expect(str(t, "lit") == "Write to \"you\".\n  Keep \\n as is.")
        #expect(str(t, "basic") == "one two")
        guard case .array(let list)? = t["list"]?.value else { Issue.record("no list"); return }
        #expect(list.map(\.value) == [.string("a"), .string("b")])
        #expect(list[1].position == TOMLPosition(line: 9, column: 3))
        #expect(str(t, "point", "y", "z") == "deep")
        guard case .array(let rules)? = t["rules"]?.value, rules.count == 2, case .table(let second) = rules[1].value else {
            Issue.record("no rules"); return
        }
        #expect(second["name"]?.value == .string("two"))
        #expect(second["when"] != nil)
    }

    @Test func errorsCarryLineAndColumn() {
        let e1 = error("a = 1\nb = \"open\n")
        #expect(e1?.position == TOMLPosition(line: 2, column: 5))
        #expect(e1?.message.contains("not closed") == true)

        let e2 = error("a = 1\na = 2")
        #expect(e2?.position.line == 2)
        #expect(e2?.message.contains("defined twice") == true)

        let e3 = error("[t]\nx = 1\n[t]\n")
        #expect(e3?.position == TOMLPosition(line: 3, column: 1))

        let e4 = error("when = 2026-12-01")
        #expect(e4?.message.contains("dates") == true)

        let e5 = error("x = bare")
        #expect(e5?.position == TOMLPosition(line: 1, column: 5))
        #expect(e5?.message.contains("quotes") == true)

        let e6 = error("x = 1 y = 2")
        #expect(e6?.position == TOMLPosition(line: 1, column: 7))

        let e7 = error("t = { a = 1 }\n[t]\n")
        #expect(e7 != nil)

        #expect(error("x = [1, 2") != nil)
        #expect(error("x = 012") != nil)
        #expect(error("x = 1__0") != nil)
        #expect(error("x = \"bad \\q\"") != nil)
        #expect(error("x = { a = 1,\n b = 2 }") != nil)
    }

    @Test func emptyAndCommentOnlyDocumentsAreEmpty() throws {
        #expect(try TOML.parse("").keys.isEmpty)
        #expect(try TOML.parse("# only\n\n   # a comment\n").keys.isEmpty)
        #expect(try TOML.parse("a = 1\r\nb = 2\r\n").keys == ["a", "b"])
    }
}
