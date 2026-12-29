import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct HeaderParserGoldenTests {
    struct File: Decodable {
        struct Case: Decodable { let raw: String; let body: String; let headers: ParsedHeaders; let snippet: String }
        struct InOut: Decodable { let `in`: String; let out: String }
        struct Body: Decodable { let `in`: String; let cte: String; let charset: String; let out: String }
        let cases: [Case]
        let html_to_text: [InOut]
        let tidy: [InOut]
        let decode_body: [Body]
    }

    @Test func headersAndSnippetsMatchPython() throws {
        let f = try Golden.load("parse", as: File.self)
        #expect(f.cases.count > 20)
        for c in f.cases {
            let h = HeaderParser.parse(Golden.bytes(c.raw), timeZone: Golden.zurich)
            #expect(h == c.headers, "\(String(decoding: Golden.bytes(c.raw), as: UTF8.self))")
            #expect(HeaderParser.snippet(Golden.bytes(c.body), h).pyEquals(c.snippet), "\(c.snippet)")
        }
    }

    @Test func htmlTidyAndBodyDecoding() throws {
        let f = try Golden.load("parse", as: File.self)
        for c in f.html_to_text { #expect(HeaderParser.htmlToText(c.in).pyEquals(c.out), "\(c.in)") }
        for c in f.tidy { #expect(HeaderParser.tidy(c.in).pyEquals(c.out), "\(c.in)") }
        for c in f.decode_body {
            #expect(HeaderParser.decodeBody([UInt8](Golden.bytes(c.in)), c.cte, c.charset).pyEquals(c.out), "\(c.out)")
        }
    }
}
