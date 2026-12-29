// Feed articles as typeset blocks (3 December 2026), from an invented blog post: paragraphs, headings, nested lists,
// quotes, code, images, footnotes; scripts, frames, hidden text and page furniture left out; links kept safe.

import Testing
import Foundation
@testable import CounterphaseMail

@Suite struct ArticleExtractTests {
    static let base = URL(string: "https://notes.example.org/2026/12/hands-on/")!

    static let article = """
    <p>I spent a week with the new tablet before the <a href="https://notes.example.org/briefing">briefing session</a>.<sup id="fnref:1"><a href="#fn:1" class="footnote-ref" role="doc-noteref">1</a></sup> It is <em>lighter</em> than last year's and <strong>much</strong> quieter.</p>
    <p>The second paragraph is separate.</p>
    <script>document.write('<p>never</p>')</script>
    <h2>What changed</h2>
    <ul>
      <li>The keyboard<ul><li>now folds flat</li><li>has a <code>fn</code> row</li></ul></li>
      <li>The <a href="/2026/11/case/">case</a> is new</li>
    </ul>
    <ol start="3"><li>Third</li><li>Fourth<p>with a second paragraph</p></li></ol>
    <blockquote><p>We wanted it to disappear.</p><p>And mostly it does.</p></blockquote>
    <pre><code>let x = 1
    print(x)
    </code></pre>
    <figure><img src="/images/tablet.jpg" width="1200" height="800" alt="The tablet on a desk"><figcaption>On my desk.</figcaption></figure>
    <iframe src="https://video.example.com/embed/1"></iframe>
    <span style="display:none">hidden preheader</span>
    <div class="sharedaddy"><a href="https://share.example.com">Share this</a></div>
    <p>Try <a href="javascript:alert(1)">this</a> or <a href="mailto:editor@notes.example.org">write in</a>.</p>
    <p>&copy; 2026 Notes. Privacy matters here.</p>
    <div class="footnotes" role="doc-endnotes"><hr><ol>
      <li id="fn:1"><p>The session was on Tuesday.&#160;<a href="#fnref:1" class="footnote-backref" role="doc-backlink">&#8617;&#xfe0e;</a></p></li>
    </ol></div>
    """

    static var doc: ArticleDocument { ArticleExtract.extract(html: article, base: base) }

    @Test func paragraphsStaySeparateWithInlineMarks() throws {
        let blocks = Self.doc.blocks
        let first = try #require(blocks.first)
        #expect(first.kind == .paragraph)
        #expect(first.plain == "I spent a week with the new tablet before the briefing session.1 It is lighter than last year's and much quieter.")
        #expect(first.runs.contains { $0.text == "briefing session" && $0.link?.absoluteString == "https://notes.example.org/briefing" })
        #expect(first.runs.contains { $0.text == "lighter" && $0.italic } && first.runs.contains { $0.text == "much" && $0.bold })
        let marker = try #require(first.runs.first { $0.text == "1" })
        #expect(marker.superscript && marker.link == nil, "a footnote marker is raised, not a link")
        #expect(blocks[1] == ArticleBlock(.paragraph, runs: [ArticleRun("The second paragraph is separate.")]))
    }

    @Test func headingsListsAndQuotes() throws {
        let blocks = Self.doc.blocks
        #expect(blocks.contains { $0.kind == .heading(level: 2) && $0.plain == "What changed" && $0.runs.allSatisfy(\.bold) })
        let items = blocks.filter { if case .listItem = $0.kind { true } else { false } }.map { ($0.plain, $0.depth, $0.kind) }
        #expect(items.map(\.0) == ["The keyboard", "now folds flat", "has a fn row", "The case is new", "Third", "Fourth"])
        #expect(items.map(\.1) == [1, 2, 2, 1, 1, 1], "nested items are one level deeper")
        #expect(items[4].2 == .listItem(ordered: true, index: 3) && items[5].2 == .listItem(ordered: true, index: 4), "ol start is kept")
        let more = try #require(blocks.first { $0.plain == "with a second paragraph" })
        #expect(more.kind == .paragraph && more.depth == 1, "a second paragraph in an item is indented without a marker")
        let fnRow = try #require(blocks.first { $0.plain == "has a fn row" })
        #expect(fnRow.runs.contains { $0.text == "fn" && $0.code })
        let caseItem = try #require(blocks.first { $0.plain == "The case is new" })
        #expect(caseItem.runs.first { $0.text == "case" }?.link?.absoluteString == "https://notes.example.org/2026/11/case/", "relative links resolve")
        let quotes = blocks.filter { $0.quote > 0 }.map(\.plain)
        #expect(quotes == ["We wanted it to disappear.", "And mostly it does."])
    }

    @Test func codeImagesAndCaptions() throws {
        let blocks = Self.doc.blocks
        let code = try #require(blocks.first { $0.kind == .code })
        #expect(code.plain.hasPrefix("let x = 1\n") && code.plain.hasSuffix("print(x)"), "line breaks kept, ends trimmed")
        let image = try #require(blocks.compactMap { if case .image(let i) = $0.kind { i } else { nil } }.first)
        #expect(image.src == "https://notes.example.org/images/tablet.jpg" && image.width == 1200 && image.alt == "The tablet on a desk")
        #expect(blocks.contains { $0.kind == .caption && $0.plain == "On my desk." })
    }

    @Test func footnotesAreNotesWithoutTheirBackLinks() throws {
        let notes = Self.doc.blocks.filter { if case .footnote = $0.kind { true } else { false } }
        #expect(notes.count == 1)
        #expect(notes[0].kind == .footnote(1) && notes[0].plain == "The session was on Tuesday.", "the ↩ back link is gone")
        let rule = try #require(Self.doc.blocks.lastIndex { $0.kind == .rule })
        #expect(rule == Self.doc.blocks.count - 2, "the footnotes' rule sits just before them")
    }

    @Test func scriptsFramesHiddenTextAndFurnitureAreDropped() {
        let all = Self.doc.blocks.map(\.plain).joined(separator: "\n")
        for gone in ["never", "document.write", "hidden preheader", "Share this", "video.example.com"] {
            #expect(!all.contains(gone), "\(gone) is left out")
        }
        #expect(all.contains("© 2026 Notes. Privacy matters here."), "an article's own small print is not mail boilerplate")
        let links = Self.doc.blocks.flatMap(\.runs).compactMap(\.link).map(\.absoluteString)
        #expect(!links.contains { $0.hasPrefix("javascript") })
        #expect(links.contains("mailto:editor@notes.example.org"))
        let tryIt = Self.doc.blocks.first { $0.plain.hasPrefix("Try this") }
        #expect(tryIt?.runs.first { $0.text == "this" }?.link == nil, "a javascript: link is text")
    }

    @Test func plainTextAndDetection() {
        #expect(ArticleExtract.extract(plain: "One.\n\nTwo  words.").blocks.map(\.plain) == ["One.", "Two words."])
        #expect(ArticleExtract.extract(html: "<p>It&rsquo;s here &mdash; &ldquo;caf&eacute;&rdquo;&hellip; &amp; &#8364;5 &bogus;</p>").blocks.first?.plain
                == "It\u{2019}s here \u{2014} \u{201C}café\u{201D}\u{2026} & €5 &bogus;")
        #expect(ArticleExtract.looksLikeHTML("<p>Hi</p>") && !ArticleExtract.looksLikeHTML("Plain 3 < 4 text"))
        #expect(ArticleExtract.extract(html: "<p>a</p><hr><hr><p>b</p><hr>").blocks.map(\.kind) == [.paragraph, .rule, .paragraph])
        let tracking = ArticleExtract.extract(html: #"<p>x</p><img src="https://pixel.example.net/o.gif" width="1" height="1">"#)
        #expect(tracking.blocks.count == 1, "tracking pixels are not pictures")
    }
}
