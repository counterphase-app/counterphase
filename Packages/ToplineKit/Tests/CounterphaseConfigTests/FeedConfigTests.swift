// R3-B: `[[feeds]]` in counterphase.toml, address identity and the generated reference files. Invented addresses only.

import Testing
import Foundation
@testable import CounterphaseConfig

@Suite struct FeedConfigTests {
    @Test func readsFeedsWithEveryKey() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [[feeds]]
            url = "https://writer.example.org/feed"
            title = "Example Writer"
            kind = "blog"
            mode = "live"
            budget_per_week = 5
            mute = ["giveaway", "Giveaway", "sponsored"]
            enabled = true
            label = "Gardening"

            [[feeds]]
            url = "news.ycombinator.com"
            min_points = 300
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        #expect(snap.isSet("feeds") && snap.isCustom)
        let f = snap.values.feeds
        #expect(f.count == 2)
        #expect(f[0] == FeedSpec(url: "https://writer.example.org/feed", title: "Example Writer", kind: "blog", mode: .live, budgetPerWeek: 5,
                                 mute: ["giveaway", "sponsored"], enabled: true, label: "Gardening", line: 3))
        #expect(f[0].setFields == ["url", "title", "kind", "mode", "budget_per_week", "mute", "enabled", "label"])
        #expect(f[1].url == "https://news.ycombinator.com" && f[1].minPoints == 300 && f[1].mode == nil)
        #expect(ev.warnings.isEmpty)
    }

    @Test func noFeedsByDefault() throws {
        #expect(try #require(ConfigValidator.evaluate("schema = 1\n").snapshot).values.feeds.isEmpty)
    }

    @Test func feedErrorsCarryPositionsAndSuggestions() {
        func errors(_ text: String) -> [String] { ConfigValidator.evaluate(text).errors.map(\.description) }
        let missing = errors("[[feeds]]\ntitle = \"No address\"\n")
        #expect(missing.count == 1 && missing[0].contains("every feed needs a url") && missing[0].contains(":1:"))
        #expect(errors("[[feeds]]\nurl = \"ftp://files.example.org/feed\"\n").first?.contains("not an http or https address") == true)
        #expect(errors("[[feeds]]\nurl = \"https://reader:secret@private.example.org/feed\"\n").first?.contains("Credentials never go in this file") == true)
        #expect(errors("[[feeds]]\nurl = \"https://private.example.org/feed?token=abc\"\n").first?.contains("password or key") == true)
        #expect(errors("[[feeds]]\nurl = \"https://a.example.org/feed\"\nkind = \"vidoe\"\n").first?.contains("Did you mean \"video\"?") == true)
        #expect(errors("[[feeds]]\nurl = \"https://a.example.org/feed\"\nmode = \"weekly\"\n").first?.contains("digest, live") == true)
        #expect(errors("[[feeds]]\nurl = \"https://a.example.org/feed\"\nbudget_per_week = 0\n").first?.contains("outside 1–200") == true)
        #expect(errors("[[feeds]]\nurl = \"https://a.example.org/feed\"\nenabled = \"no\"\n").first?.contains("true or false") == true)
        #expect(errors("[[feeds]]\nurl = \"https://a.example.org/feed\"\nmuted = [\"x\"]\n").first?.contains("Did you mean 'mute'?") == true)
        #expect(errors("feeds = \"https://a.example.org/feed\"\n").first?.contains("[[feeds]]") == true)
        // The same feed twice, by normalised address: http/https, www., case, trailing slash and tracking parameters.
        let dup = errors("""
            [[feeds]]
            url = "https://Writer.example.org/feed/"

            [[feeds]]
            url = "http://www.writer.example.org/feed?utm_source=x"
            """)
        #expect(dup.count == 1 && dup[0].contains("the same feed as line 1") && dup[0].contains(":5:"))
        // One bad entry fails the whole file; the last good snapshot stays in use.
        #expect(ConfigValidator.evaluate("[[feeds]]\nurl = \"https://a.example.org/feed\"\n[[feeds]]\nurl = 3\n").snapshot == nil)
    }

    @Test func minPointsOutsideHackerNewsWarns() throws {
        let ev = ConfigValidator.evaluate("[[feeds]]\nurl = \"https://a.example.org/feed\"\nmin_points = 50\n")
        #expect(ev.ok && ev.warnings.count == 1 && ev.warnings[0].message.contains("Hacker News only"))
    }

    @Test func identityKeepsMeaningfulQueryAndDropsTracking() {
        let id = FeedAddress.identity
        #expect(id("https://www.Example.org/feed/") == id("http://example.org/feed"))
        #expect(id("https://example.org/a?utm_source=rss&utm_medium=x&fbclid=1#top") == "https://example.org/a")
        #expect(id("https://www.youtube.com/feeds/videos.xml?channel_id=UCa") != id("https://www.youtube.com/feeds/videos.xml?channel_id=UCb"))
        #expect(id("https://example.org/p?b=2&a=1&ref=feed") == "https://example.org/p?a=1&b=2")
        #expect(id("https://example.org:443/story/amp") == "https://example.org/story")
        #expect(FeedAddress.hasCredentials("https://u:p@example.org/feed") && FeedAddress.hasCredentials("https://example.org/f?api_key=1"))
        #expect(!FeedAddress.hasCredentials("https://example.org/feed?channel_id=1"))
    }

    @Test func generatedFilesDescribeFeeds() throws {
        let defaults = ConfigGenerator.defaultsTOML(palettes: samplePalettes)
        #expect(defaults.contains("# [[feeds]]") && defaults.contains("# budget_per_week = 12"))
        #expect(ConfigValidator.evaluate(defaults).snapshot?.values.feeds.isEmpty == true, "the example stays commented")
        let agents = ConfigGenerator.agentsMarkdown()
        #expect(agents.contains("## Feeds (`[[feeds]]`)") && agents.contains("| `budget_per_week` |") && agents.contains("enabled = false"))
        let schema = try #require(JSONSerialization.jsonObject(with: Data(ConfigGenerator.schemaJSON().utf8)) as? [String: Any])
        let feeds = try #require((schema["properties"] as? [String: Any])?["feeds"] as? [String: Any])
        let items = try #require(feeds["items"] as? [String: Any])
        #expect(feeds["type"] as? String == "array" && items["required"] as? [String] == ["url"])
        let props = try #require(items["properties"] as? [String: Any])
        #expect(Set(props.keys) == Set(ConfigCatalogue.feedFields.map { $0.path[1] }))
        #expect((props["enabled"] as? [String: Any])?["type"] as? String == "boolean")
    }
}
