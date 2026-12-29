import Foundation
import Testing
@testable import CounterphaseUI

@Suite struct GrokSummaryDocumentTests {
    @Test func parsesLegacyGrokTextAndDeduplicatesGist() {
        let gist = "Posts note AI driving big staff cuts in the tech sector. Others link tech to business enablement."
        let text = """
        Posts note AI driving big staff cuts in the tech sector. Others link tech to business enablement.

        Key points
        • AI linked to job cuts in tech sector
        • Web apps turning tasks digital

        Notable posts
        • @iminnhantai, 5 Dec 01:19: Tech sector cutting staff due to AI https://x.com/iminnhantai/status/2129022697887965328
        • @tech_versions, 6 Dec 03:57: Web apps making everyday tasks smarter https://x.com/tech_versions/status/2129424933482877392

        Sources
        • https://www.reuters.com/technology/example

        Summary written by Grok (xAI) from public X posts and web pages. It can be wrong: open the posts to check.
        """

        let doc = GrokSummaryDocument.parse(text, gist: gist)
        #expect(doc != nil)
        #expect(doc?.leadSummary == nil, "duplicate lead summary should be suppressed when already shown in the callout")
        #expect(doc?.keyPoints == ["AI linked to job cuts in tech sector", "Web apps turning tasks digital"])
        #expect(doc?.posts.count == 2)
        #expect(doc?.posts[0].handle == "@iminnhantai")
        #expect(doc?.posts[0].timestamp == "5 Dec 01:19")
        #expect(doc?.posts[0].gist == "Tech sector cutting staff due to AI")
        #expect(doc?.posts[0].url?.absoluteString == "https://x.com/iminnhantai/status/2129022697887965328")
        #expect(doc?.sources.map(\.absoluteString) == ["https://www.reuters.com/technology/example"])
        #expect(doc?.footer?.hasPrefix("Summary written by Grok") == true)
    }

    @Test func keepsLeadSummaryWhenDifferentFromGist() {
        let text = """
        Full synthesis paragraph with extra context.

        Key points
        • One takeaway
        """
        let doc = GrokSummaryDocument.parse(text, gist: "")
        #expect(doc?.leadSummary == "Full synthesis paragraph with extra context.")
        #expect(doc?.keyPoints == ["One takeaway"])
    }
}
