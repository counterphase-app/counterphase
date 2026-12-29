// Focus reading extraction (R2-C) on invented newsletters: boilerplate out, structure kept, nothing fetched.

import Testing
import Foundation
@testable import CounterphaseMail

@Suite struct ReaderExtractTests {
    static let newsletter = """
    <html><head><title>Field Notes</title><style>.x{color:red}</style></head><body>
    <div class="preheader" style="display:none;max-height:0;overflow:hidden">This week: winter birds and a quiet walk</div>
    <table><tr><td class="header-nav"><a href="https://fieldnotes.example.org">View in browser</a></td></tr></table>
    <nav><a href="#">Home</a> | <a href="#">Archive</a> | <a href="#">Shop</a></nav>
    <table role="presentation"><tr><td>
      <h1>Issue 214: winter birds</h1>
      <p>Hello readers,</p>
      <p>The first frost brought the redwings back to the hedges. Here is where to look this week, and what to listen for at dusk.</p>
      <h2>Where to look</h2>
      <ul><li>Hawthorn hedges along the <b>canal path</b></li><li>The old orchard behind the library</li></ul>
      <ol><li>Arrive early</li><li>Stand still for ten minutes</li></ol>
      <blockquote><p>Patience is most of birdwatching.</p></blockquote>
      <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" alt="A redwing">
      <img src="https://tracker.example.org/open.gif" width="1" height="1">
      <p>See you next week &amp; happy walking,<br>Robin</p>
    </td></tr></table>
    <hr>
    <div class="social"><a href="#">Twitter</a> <a href="#">Instagram</a></div>
    <footer><p>Field Notes, 1 Cloudmoth Road, Exampletown</p></footer>
    <p style="font-size:12px">You are receiving this because you subscribed at fieldnotes.example.org.</p>
    <p><a href="#">Unsubscribe</a> · <a href="#">Manage preferences</a></p>
    </body></html>
    """

    @Test func keepsStructureAndDropsBoilerplate() {
        let doc = ReaderExtract.extract(html: Self.newsletter)
        #expect(doc.blocks.first == .heading(level: 1, text: "Issue 214: winter birds"))
        #expect(doc.blocks.contains(.paragraph("Hello readers,")))
        #expect(doc.blocks.contains(.heading(level: 2, text: "Where to look")))
        #expect(doc.blocks.contains(.listItem(ordered: false, index: 0, text: "Hawthorn hedges along the canal path")))
        #expect(doc.blocks.contains(.listItem(ordered: true, index: 1, text: "Arrive early")))
        #expect(doc.blocks.contains(.listItem(ordered: true, index: 2, text: "Stand still for ten minutes")))
        #expect(doc.blocks.contains(.quote("Patience is most of birdwatching.")))
        #expect(doc.blocks.contains(.paragraph("See you next week & happy walking, Robin")))
        #expect(doc.blocks.contains { if case .image(let i) = $0 { i.alt == "A redwing" } else { false } })

        let text = doc.text.lowercased()
        for gone in ["view in browser", "this week: winter birds and", "archive", "twitter", "unsubscribe", "manage preferences",
                     "you are receiving", "example street", ".x{"] {
            #expect(!text.contains(gone), "\(gone) should be gone")
        }
        // Only the inline image survives; the remote tracker never becomes a block.
        #expect(doc.blocks.filter { if case .image = $0 { true } else { false } }.count == 1)
        #expect(doc.blocks.last == .paragraph("See you next week & happy walking, Robin"))
    }

    @Test func worksOnTheSanitisedDocument() {
        let rendered = MessageRender.document(MailParts(html: Self.newsletter, plain: nil))
        let direct = ReaderExtract.extract(html: Self.newsletter)
        let viaReader = ReaderExtract.extract(html: rendered.html)
        #expect(viaReader.blocks.filter { if case .image = $0 { false } else { true } }
                == direct.blocks.filter { if case .image = $0 { false } else { true } })
    }

    @Test func plainMailBecomesParagraphsAndQuotes() {
        let plain = "Hi Sam,\n\nThe minutes are below.\nThey are short.\n\n> Can we move the meeting?\n> Thursday suits me.\n\nThanks"
        let doc = ReaderExtract.extract(plain: plain)
        #expect(doc.blocks == [.paragraph("Hi Sam,"), .paragraph("The minutes are below. They are short."),
                               .quote("Can we move the meeting? Thursday suits me."), .paragraph("Thanks")])
        // The plain document the reader renders (<pre> with quote spans) gives the same blocks.
        #expect(ReaderExtract.extract(html: MessageRender.plainDocument(plain)).blocks == doc.blocks)
    }

    @Test func layoutTablesAndHiddenTextAreFlattened() {
        let html = """
        <table><tr><td><span style="font-size:0px">hidden preview</span><p>First column text.</p></td>
        <td><div>Second column text.</div></td></tr></table><p></p><p>\u{200B}&nbsp;</p><hr><hr>
        """
        let doc = ReaderExtract.extract(html: html)
        #expect(doc.blocks == [.paragraph("First column text."), .paragraph("Second column text.")])
    }

    @Test func offsetsMatchTheJoinedText() {
        let doc = ReaderExtract.extract(html: Self.newsletter)
        let text = doc.text as NSString
        for (i, b) in doc.blocks.enumerated() {
            #expect(text.substring(with: NSRange(location: doc.offsets[i], length: (b.displayText as NSString).length)) == b.displayText)
        }
    }

    @Test func readingTime() {
        #expect(ReadingTime.words(in: "One two, three — four.  5") == 5)
        #expect(ReadingTime.minutes(words: 0) == 0)
        #expect(ReadingTime.minutes(words: 1) == 1)
        #expect(ReadingTime.minutes(words: 230) == 1)
        #expect(ReadingTime.minutes(words: 231) == 2)
        #expect(ReadingTime.minutes(words: 1150) == 5)
        #expect(ReadingTime.minutes(words: 600, wordsPerMinute: 200) == 3)
        #expect(ReadingTime.minutesLeft(words: 1150, fraction: 0.5) == 3)
        #expect(ReadingTime.minutesLeft(words: 1150, fraction: 1) == 0)
        #expect(ReadingTime.label(words: 100) == "1 min read")
        #expect(ReadingTime.label(words: 1000) == "5 min read")
        let doc = ReaderExtract.extract(html: "<p>one two three</p><ul><li>four five</li></ul>")
        #expect(doc.wordCount == 5)   // the bullet is not a word
    }
}
