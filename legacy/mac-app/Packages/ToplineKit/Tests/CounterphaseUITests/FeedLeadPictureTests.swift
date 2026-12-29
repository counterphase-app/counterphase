// The reader shows the feed's picture above the article; the article's own copy is left out even when it is the same
// picture at another size (owner, 4 December 2026: "feed items show pictures twice"). Invented addresses only.

import Testing
import Foundation
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct FeedLeadPictureTests {
    static let base = URL(string: "https://news.example.org/2026/12/story/")!

    func images(_ blocks: [ArticleBlock]) -> Int { blocks.filter { if case .image = $0.kind { true } else { false } }.count }

    @Test func theSamePictureAtAnotherSizeIsLeftOut() {
        let html = """
            <p>Opening line of the story.</p>
            <figure><img src="https://news.example.org/wp-content/uploads/2026/12/jet-scaled-e1796390504871-864x530.jpg"
              srcset="https://news.example.org/wp-content/uploads/2026/12/jet-scaled-e1796390504871-864x530.jpg 864w,
                      https://news.example.org/wp-content/uploads/2026/12/jet-scaled-e1796390504871-1600x981.jpg 1600w,
                      https://news.example.org/wp-content/uploads/2026/12/jet-scaled-e1796390504871-768x471.jpg 768w">
            <figcaption>A jet on the tarmac.</figcaption></figure>
            <p>More of the story.</p>
            """
        let doc = ArticleExtract.extract(html: html, base: Self.base)
        #expect(images(doc.blocks) == 1)
        let lead = URL(string: "https://news.example.org/wp-content/uploads/2026/12/jet-scaled-e1796390504871-864x530.jpg")!
        let shown = ArticleBodyView.withoutLead(doc.blocks, lead: lead)
        #expect(images(shown) == 0, "the article's copy goes, whichever size srcset chose")
        #expect(!shown.contains { $0.kind == .caption }, "and its caption with it")
    }

    @Test func pictureKeysIgnoreSizesNotPictures() {
        let k = PictureKey.of
        #expect(k("https://www.example.org/a/photo-864x530.jpg") == k("https://example.org/a/photo-1600x981.jpeg?w=1200"))
        #expect(k("https://img.example.org/w_800/photo@2x.png") == k("https://img.example.org/w_1600/photo.png"))
        #expect(k("https://example.org/a/photo.jpg") != k("https://example.org/a/other.jpg"))
        #expect(k("https://example.org/a/photo.jpg") != k("https://example.net/a/photo.jpg"))
    }

    @Test func aDifferentPictureStays() {
        let html = #"<p>Text.</p><img src="https://news.example.org/uploads/chart.png"><p>More.</p>"#
        let doc = ArticleExtract.extract(html: html, base: Self.base)
        let shown = ArticleBodyView.withoutLead(doc.blocks, lead: URL(string: "https://news.example.org/uploads/jet.jpg")!)
        #expect(images(shown) == 1)
    }
}
