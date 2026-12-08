import Foundation
import Testing
@testable import CounterphaseModels

/// A newsletter cut short (3 December 2026): the "Read more" / "Continue reading" / "View online" heuristic over link
/// words and position. Synthetic newsletters only.
@Suite struct FullArticleTests {
    static let intro = "<p>Morning. This week the harbour trust published its long-promised plan for the old ferry sheds, "
        + "and the first reactions from boat clubs and residents are in.</p>"
    static let footer = "<p>You are receiving this because you subscribed. <a href=\"https://letters.example.org/unsubscribe\">Unsubscribe</a> "
        + "· <a href=\"https://letters.example.org/preferences\">Preferences</a> · © 2026 Harbour Letters</p>"

    static func long(_ n: Int) -> String { (0..<n).map { "<p>Paragraph \($0) of the piece, with enough words to read like real text.</p>" }.joined() }

    @Test func aTeaserWithReadMoreIsTruncated() throws {
        let html = Self.intro + "<p>The plan keeps two of the five sheds and…</p>"
            + "<p><a href=\"https://letters.example.org/p/ferry-sheds\">Read more →</a></p>" + Self.footer
        let hit = try #require(FullArticle.detect(html: html))
        #expect(hit.url.absoluteString == "https://letters.example.org/p/ferry-sheds")
        #expect(hit.host == "letters.example.org" && hit.reason == .continuation && !hit.tracked)
        #expect(hit.anchor == "Read more →")
    }

    @Test func theWordsAloneCountNotARelatedLink() {
        for yes in ["Read more", "READ MORE »", "Continue reading…", "Keep reading", "Read the full story", "Read more on Harbour Letters",
                    "Continue reading on the web", "Read the rest", "Full article", "Read more here"] {
            #expect(FullArticle.isContinuation(yes), "\(yes)")
        }
        for no in ["Read more about our pricing plans", "Read our privacy policy", "More", "Read", "Learn more", "Shop the sale",
                   "Continue to checkout", "View in browser", ""] {
            #expect(!FullArticle.isContinuation(no), "\(no)")
        }
        #expect(FullArticle.isWebVersion("Having trouble? View this email in your browser"))
        #expect(FullArticle.isWebVersion("Read online") && !FullArticle.isWebVersion("Read more"))
    }

    @Test func aReadableRedirectIsUnwrappedAndAnUnreadableOneIsMarked() throws {
        let wrapped = "https://click.mailer.example.net/ls/click?url=https%3A%2F%2Fletters.example.org%2Fp%2Fsheds"
        let a = try #require(FullArticle.detect(html: Self.intro + "<p><a href=\"\(wrapped)\">Continue reading</a></p>"))
        #expect(a.url.absoluteString == "https://letters.example.org/p/sheds" && !a.tracked)
        let opaque = "https://click.mailer.example.net/ls/click?upn=" + String(repeating: "x7Yq", count: 30)
        let b = try #require(FullArticle.detect(html: Self.intro + "<p><a href=\"\(opaque)\">Continue reading</a></p>"))
        #expect(b.url.host == "click.mailer.example.net" && b.tracked)
    }

    @Test func aDigestWithOneReadMorePerStoryIsNotTruncated() {
        let html = Self.intro + (1...3).map { "<h2>Story \($0)</h2><p>A short line about story \($0).</p>"
            + "<a href=\"https://news.example.org/story-\($0)\">Read more</a>" }.joined() + Self.footer
        #expect(FullArticle.detect(html: html) == nil)
    }

    @Test func theSamePageLinkedTwiceIsStillOnePage() throws {
        let html = Self.intro + "<p><a href=\"https://letters.example.org/p/sheds\">Keep reading</a></p>"
            + "<table><tr><td><a href=\"https://letters.example.org/p/sheds\">Read the full story</a></td></tr></table>"
        #expect(try #require(FullArticle.detect(html: html)).url.path == "/p/sheds")
    }

    @Test func aLongWholeArticleWithAnEarlyReadMoreIsNotTruncated() {
        let html = Self.intro + "<p><a href=\"https://letters.example.org/p/background\">Read more</a></p>" + Self.long(60)
        #expect(FullArticle.detect(html: html) == nil, "the link sits near the top of a long body")
        let ellipsis = Self.intro + "<p>The plan keeps two sheds and …</p><p><a href=\"https://letters.example.org/p/x\">Read more</a></p>"
            + Self.long(60)
        #expect(FullArticle.detect(html: ellipsis) != nil, "an ellipsis just before the link says the text stops there")
    }

    @Test func footerAndNoiseLinksNeverCount() {
        let html = Self.intro + Self.long(4) + "<p>You are receiving this because you subscribed. "
            + "<a href=\"https://letters.example.org/about\">Read more</a> about us. © 2026</p>"
        #expect(FullArticle.detect(html: html) == nil, "a Read more in the footer")
        let script = Self.intro + "<p><a href=\"javascript:alert(1)\">Read more</a></p>"
        #expect(FullArticle.detect(html: script) == nil, "not a web address")
        let mail = Self.intro + "<p><a href=\"mailto:editor@letters.example.org\">Read more</a></p>"
        #expect(FullArticle.detect(html: mail) == nil)
    }

    @Test func aWebVersionCountsOnlyWhenTheMailSaysItWasCut() throws {
        let top = "<p><a href=\"https://letters.example.org/web/issue-12\">View this email in your browser</a></p>"
        #expect(FullArticle.detect(html: top + Self.intro + Self.long(3) + Self.footer) == nil, "every newsletter has one")
        let cut = top + Self.intro + "<p>This post is too long for email.</p>" + Self.footer
        let hit = try #require(FullArticle.detect(html: cut))
        #expect(hit.reason == .webVersion && hit.url.path == "/web/issue-12")
    }

    @Test func plainTextTeasersWork() throws {
        let text = "<pre>Morning. The harbour trust published its plan for the ferry sheds and the boat clubs are not pleased…\n\n"
            + "Read more: https://letters.example.org/p/sheds\n</pre>"
        let hit = try #require(FullArticle.detect(html: text))
        #expect(hit.url.absoluteString == "https://letters.example.org/p/sheds")
    }

    @Test func offsetsCountVisibleText() {
        let s = FullArticle.scan(html: "<html><head><style>p{color:red}</style></head><body><p>Hello <b>there</b></p>"
                                    + "<a href=\"https://x.example.org/\">Read more</a></body></html>")
        #expect(s.links.count == 1 && s.links[0].anchor == "Read more")
        #expect(s.text.hasPrefix("Hello there") && !s.text.contains("color"))
        #expect(s.links[0].offset == ("Hello there " as NSString).length || s.links[0].offset == ("Hello there" as NSString).length)
    }
}
