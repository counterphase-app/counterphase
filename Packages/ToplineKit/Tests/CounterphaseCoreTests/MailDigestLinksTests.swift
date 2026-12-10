import Foundation
import Testing
import CounterphaseCore

@Suite struct MailDigestLinksTests {
    @Test func picksLeadArticleMatchingSubjectPlusNextTwoAndSkipsBoilerplate() {
        let html = """
        <html><body>
          <a href="https://unherd.com/view-online">View in browser</a>
          <a href="https://unherd.com/2026/12/chip-war-backfire/">America's chip war will backfire on the West</a>
          <a href="https://unherd.com/2026/12/why-trump-cant-quit-iran/">Why Trump can't quit Iran: escalation seems inevitable</a>
          <a href="https://unherd.com/2026/12/britains-energy-grid/">Britain's energy grid is running out of margin</a>
          <a href="https://unherd.com/2026/12/fourth-story-here/">The fourth story in the daily roundup</a>
          <a href="https://twitter.com/unherd">Follow UnHerd on Twitter for daily updates</a>
          <a href="https://unherd.com/unsubscribe?id=123">Unsubscribe from UnHerd Daily emails</a>
        </body></html>
        """
        let links = MailDigestLinks.topArticles(
            html: html,
            plainText: "UnHerd Daily. Why Trump can't quit Iran. Escalation seems inevitable. Sohrab Ahmari, 4 mins.",
            subject: "Sohrab Ahmari: Why Trump can't quit Iran"
        )
        #expect(links.count == 3)
        #expect(links[0].isLead)
        #expect(links[0].url.absoluteString.contains("why-trump-cant-quit-iran"))
        #expect(links[1].url.absoluteString.contains("chip-war-backfire"))
        #expect(links[2].url.absoluteString.contains("britains-energy-grid"))
    }

    @Test func skipsLongFormFullEssaysAlreadyInEmail() {
        let html = """
        <html><body>
          <a href="https://example.com/some-reference-article/">A short reference link inside a long essay</a>
        </body></html>
        """
        let longEssay = String(repeating: "This is a full-length essay already included in the email body. ", count: 120)
        let links = MailDigestLinks.topArticles(html: html, plainText: longEssay, subject: "Weekly essay")
        #expect(links.isEmpty)
    }
}

@Suite struct MailDigestLinksSafetyTests {
    private let teaser = "Today's picks. Three stories worth your time."

    @Test func aSingleEditorialLinkIsNotADigest() {
        let html = #"<a href="https://example.com/2026/12/one-long-read/">The one long read you need this week</a>"#
        #expect(MailDigestLinks.topArticles(html: html, plainText: teaser, subject: "Weekly").isEmpty)
    }

    @Test func oneClickActionLinksAndPlainHTTPAreNeverPicked() {
        let html = """
        <a href="https://example.com/confirm-subscription/abc">Please confirm your subscription to the list</a>
        <a href="https://example.com/account/verify?t=1">Verify your email address to continue reading</a>
        <a href="https://example.com/events/42/rsvp">RSVP for the Thursday evening meetup</a>
        <a href="https://example.com/p/abc">Reset your password using this secure link</a>
        <a href="http://example.com/2026/12/plain-http-story/">A plain http story about the coming winter</a>
        <a href="https://example.com/2026/12/first-real-story/">The first real story about the coming winter</a>
        <a href="https://example.com/2026/12/second-real-story/">The second real story about distant harbours</a>
        """
        let links = MailDigestLinks.topArticles(html: html, plainText: teaser, subject: "Weekly")
        #expect(links.map(\.url.absoluteString) == [
            "https://example.com/2026/12/first-real-story/",
            "https://example.com/2026/12/second-real-story/",
        ])
    }

    @Test func blockedWordsMatchWholePathSegmentsOnly() {
        let html = """
        <a href="https://example.com/about/">About this newsletter and the people who write it</a>
        <a href="https://example.com/2026/12/the-truth-about-brexit/">The truth about Brexit, ten years on</a>
        <a href="https://example.com/2026/12/helpful-support-groups/">Inside the helpful support groups of the north</a>
        """
        let links = MailDigestLinks.topArticles(html: html, plainText: teaser, subject: "Weekly")
        #expect(links.map(\.url.absoluteString) == [
            "https://example.com/2026/12/the-truth-about-brexit/",
            "https://example.com/2026/12/helpful-support-groups/",
        ])
    }

    @Test func unclosedAnchorsFinishQuicklyAndFindNothing() {
        let tag = #"<a href="https://example.com/2026/12/story-without-end/">A story that never closes its anchor "#
        let html = String(repeating: tag, count: 200_000 / tag.utf8.count + 1)
        #expect(html.utf8.count >= 200_000)
        let clock = ContinuousClock()
        var links: [DigestArticleLink] = [DigestArticleLink(url: URL(string: "https://example.com")!, title: "")]
        let elapsed = clock.measure {
            links = MailDigestLinks.topArticles(html: html, plainText: teaser, subject: "Weekly")
        }
        #expect(links.isEmpty)
        #expect(elapsed < .milliseconds(250))
    }

    @Test func openingTagsThatNeverEndFinishQuickly() {
        let tag = #"<a class="x" href="https://example.com/2026/12/no-end/ title="never closed "#
        let html = String(repeating: tag, count: 400_000 / tag.utf8.count + 1)
        let elapsed = ContinuousClock().measure {
            #expect(MailDigestLinks.topArticles(html: html, plainText: teaser, subject: "Weekly").isEmpty)
        }
        #expect(elapsed < .milliseconds(250))
    }
}
