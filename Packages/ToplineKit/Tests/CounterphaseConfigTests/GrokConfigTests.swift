// `[grok]` and `[[grok.topics]]` in counterphase.toml: parsing, errors with positions, never keys or consent, and the
// generated files.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseConfig

@Suite struct GrokConfigTests {
    @Test func readsCapsAndTopics() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [grok]
            model = "grok-4.7"
            daily_runs = 4
            max_output_tokens = 1500
            max_turns = 2

            [[grok.topics]]
            query = "heat pump grants"
            label = "Heat pumps"
            exclude = ["@spam_account", "other"]
            web = true
            cadence = "twice_daily"
            max_results = 3

            [[grok.topics]]
            query = "rocket launches"
            include = ["agency_one"]
            enabled = false
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        let g = try #require(snap.values.grok)
        #expect(g.model == "grok-4.7" && g.dailyRuns == 4 && g.maxOutputTokens == 1500 && g.maxTurns == 2)
        let topics = try #require(g.topics)
        #expect(topics.count == 2)
        #expect(topics[0] == GrokTopicSpec(query: "heat pump grants", label: "Heat pumps", exclude: ["spam_account", "other"], web: true,
                                           cadence: .twiceDaily, maxResults: 3))
        #expect(topics[1].include == ["agency_one"] && !topics[1].enabled && topics[1].cadence == .daily)
        #expect(snap.isSet("grok") && snap.isSet("grok.topics") && snap.isSet("grok.daily_runs"))
    }

    @Test func noTableLeavesSettingsInCharge() throws {
        #expect(try #require(ConfigValidator.evaluate("schema = 1\n").snapshot).values.grok == nil)
        let caps = try #require(ConfigValidator.evaluate("[grok]\ndaily_runs = 2\n").snapshot).values.grok
        #expect(caps?.topics == nil, "caps alone keep Settings' topics")
    }

    @Test func refusesKeysConsentAndBadValues() {
        let ev = ConfigValidator.evaluate("""
            [grok]
            api_key = "xai-123"
            consent = true
            daily_runs = 500
            modle = "grok-4.3"

            [[grok.topics]]
            query = "a"
            include = ["one"]
            exclude = ["two"]

            [[grok.topics]]
            query = "b"
            cadence = "hourly"
            token = "x"

            [[grok.topics]]
            label = "no query"

            [[grok.topics]]
            query = "c"

            [[grok.topics]]
            query = "C"
            """)
        #expect(ev.snapshot == nil)
        let messages = ev.errors.map { "\($0.key ?? ""): \($0.message)" }
        #expect(messages.contains { $0.hasPrefix("grok.api_key: keys and consent never go in this file") })
        #expect(messages.contains { $0.hasPrefix("grok.consent: keys and consent never go") })
        #expect(messages.contains { $0.hasPrefix("grok.daily_runs: 500 is outside 1–48") })
        #expect(messages.contains { $0.contains("grok.modle") && $0.contains("Did you mean 'model'?") })
        #expect(messages.contains { $0.hasPrefix("grok.topics[1]") && $0.contains("not both") })
        #expect(messages.contains { $0.hasPrefix("grok.topics[2].cadence") })
        #expect(messages.contains { $0.hasPrefix("grok.topics[2].token: keys never go in this file") })
        #expect(messages.contains { $0.hasPrefix("grok.topics[3]: every topic needs a query") })
        #expect(messages.contains { $0.hasPrefix("grok.topics[5].query") && $0.contains("same topic") }, "\"c\" and \"C\" are one topic")
        #expect(ev.errors.allSatisfy { $0.line > 0 })
    }

    @Test func badHandles() {
        let ev = ConfigValidator.evaluate("""
            [[grok.topics]]
            query = "q"
            include = ["not a handle"]
            """)
        #expect(ev.errors.contains { $0.key == "grok.topics[1].include" })
    }

    @Test func generatedFilesDescribeGrok() throws {
        let schema = ConfigGenerator.schemaJSON()
        let root = try #require(try JSONSerialization.jsonObject(with: Data(schema.utf8)) as? [String: Any])
        let grok = try #require((root["properties"] as? [String: Any])?["grok"] as? [String: Any])
        let props = try #require(grok["properties"] as? [String: Any])
        #expect(Set(props.keys) == ["model", "daily_runs", "max_output_tokens", "max_turns", "topics"])
        #expect(props["api_key"] == nil)
        let md = ConfigGenerator.agentsMarkdown()
        #expect(md.contains("## Grok research (`[grok]`, `[[grok.topics]]`)") && md.contains("`topics.cadence`"))
        let defaults = ConfigGenerator.defaultsTOML(palettes: [:])
        #expect(defaults.contains("# [[grok.topics]]") && defaults.contains("# daily_runs = 6"))
    }
}
