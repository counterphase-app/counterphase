// The reading inset's decision (3 December 2026: full articles ran edge to edge in the in-app web view). Pure: measured
// margins in, CSS out. No web view is made.

import Testing
import Foundation
@testable import CounterphaseUI

struct ReaderInsetTests {
    @Test func edgeToEdgeTextGetsTheInset() throws {
        // Bare HTML: the browser's 8 px body margin each side.
        let css = try #require(ReaderInset.css(for: .init(lefts: [8, 8, 8], rights: [8, 8, 8], viewport: 900)))
        #expect(css.contains("max(20px, 4vw)"))
        #expect(css.contains("72ch"))
        #expect(css.contains("margin-left: auto"))
        // Text flush against one side only still counts.
        #expect(ReaderInset.css(for: .init(lefts: [0, 0], rights: [40, 40], viewport: 900)) != nil)
        #expect(ReaderInset.css(for: .init(lefts: [30], rights: [11.5], viewport: 900)) != nil)
    }

    @Test func pagesWithTheirOwnMarginsAreLeftAlone() {
        #expect(ReaderInset.css(for: .init(lefts: [12, 12], rights: [12, 12], viewport: 900)) == nil)
        #expect(ReaderInset.css(for: .init(lefts: [180, 180, 180], rights: [180, 180, 180], viewport: 1200)) == nil)
        // A narrow pane with a responsive site's 16 px gutter.
        #expect(ReaderInset.css(for: .init(lefts: [16], rights: [16], viewport: 420)) == nil)
    }

    @Test func oneFullWidthBlockDoesNotDecide() {
        // A banner or caption at the edge among paragraphs set in a centred column: the median decides.
        #expect(ReaderInset.css(for: .init(lefts: [0, 200, 200, 200], rights: [0, 200, 200, 200], viewport: 1000)) == nil)
        #expect(ReaderInset.css(for: .init(lefts: [4, 4, 4, 200], rights: [4, 4, 4, 200], viewport: 1000)) != nil)
    }

    @Test func withNoTextBlocksTheBodyDecides() {
        #expect(ReaderInset.css(for: .init(lefts: [], rights: [], viewport: 800, bodyLeft: 0, bodyRight: 0)) != nil)
        #expect(ReaderInset.css(for: .init(lefts: [], rights: [], viewport: 800, bodyLeft: 24, bodyRight: 24)) == nil)
        // Nothing measured: leave it.
        #expect(ReaderInset.css(for: .init(lefts: [], rights: [], viewport: 800)) == nil)
        #expect(ReaderInset.css(for: .init(lefts: [0], rights: [0], viewport: 0)) == nil)
    }

    @Test func theInsetLeavesMediaAndWideLayoutsAlone() {
        let css = ReaderInset.css
        // Only text blocks are capped; images, video, tables and figures keep the page's own sizing.
        for tag in ["img", "video", "iframe", "picture", "canvas"] { #expect(!css.contains(tag)) }
        #expect(css.contains(":not(:is(p, ul, ol, dl, blockquote, pre, table, figure) *)"))
    }

    @Test func theMessageDecodesAndTheStyleGoesInOnce() throws {
        let json = #"{"lefts":[8,8],"rights":[8,8],"viewport":640,"bodyLeft":8,"bodyRight":8}"#
        let m = try JSONDecoder().decode(ReaderInset.Measure.self, from: Data(json.utf8))
        #expect(m == .init(lefts: [8, 8], rights: [8, 8], viewport: 640, bodyLeft: 8, bodyRight: 8))
        let script = ReaderInset.applyScript(ReaderInset.css)
        #expect(script.contains("getElementById('\(ReaderInset.styleID)')"))
        #expect(script.contains("s.textContent = \"html body"), "the CSS goes in as a quoted string")
        #expect(ReaderInset.measureScript.contains("messageHandlers.\(ReaderInset.handlerName)"))
    }
}
