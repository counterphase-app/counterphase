// Grok research, the pure part: the request body against xAI's documented shape, the answer parser on a fixture
// written from the documented response shape (synthetic handles, example.* domains), link rules, sanitising,
// usage, the tally and daily budget, cadence, consent and file precedence. No network.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct GrokResearchTests {
    static func fixture() throws -> Data {
        let url = try #require(Bundle.module.url(forResource: "grok-research-response", withExtension: "json", subdirectory: "Fixtures"))
        return try Data(contentsOf: url)
    }

    static let now = ISO8601DateFormatter().date(from: "2026-12-02T08:00:00Z")!

    static func json(_ data: Data) throws -> [String: Any] { try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any]) }

    // MARK: Request

    @Test func bodyFollowsTheDocumentedShape() throws {
        let topic = GrokTopicSpec(query: "  heat pump grants  ", exclude: ["spam_account"], web: true, maxResults: 4)
        let o = try Self.json(try GrokResearchAPI.body(topic, model: "grok-4.3", maxOutputTokens: 1500, maxTurns: 2, now: Self.now))
        #expect(o["model"] as? String == "grok-4.3")
        #expect(o["max_output_tokens"] as? Int == 1500)
        #expect(o["max_turns"] as? Int == 2)
        #expect(o["store"] as? Bool == false)
        #expect(o["include"] as? [String] == ["no_inline_citations"])
        #expect(o["max_tool_calls"] == nil, "not a documented request field")
        let tools = try #require(o["tools"] as? [[String: Any]])
        #expect(tools.count == 2)
        #expect(tools[0]["type"] as? String == "x_search")
        #expect(tools[0]["from_date"] as? String == "2026-11-30", "48 hours back, as a UTC day")
        #expect(tools[0]["enable_image_understanding"] as? Bool == true)
        #expect(tools[0]["excluded_x_handles"] as? [String] == ["spam_account"])
        #expect(tools[0]["allowed_x_handles"] == nil)
        #expect(tools[1]["type"] as? String == "web_search")
        let format = try #require((o["text"] as? [String: Any])?["format"] as? [String: Any])
        #expect(format["type"] as? String == "json_schema")
        #expect(format["strict"] as? Bool == true)
        #expect(format["name"] as? String == GrokResearchAPI.schemaName)
        let schema = try #require(format["schema"] as? [String: Any])
        #expect(Set(schema["required"] as? [String] ?? []) == ["headline", "summary", "key_points", "notable_posts"])
        let input = try #require(o["input"] as? [[String: Any]])
        let user = try #require(input.first?["content"] as? String)
        #expect(user.hasPrefix("Topic:\n<<<UNTRUSTED SEARCH [") && user.contains("\nheat pump grants\n<<<END UNTRUSTED SEARCH [")
                && user.contains("at most 4 notable posts"), "the topic goes inside a per-request fence")
        #expect(user.contains("since 2026-11-30 08:00 (UTC), the last 48 hours"))
        let instructions = try #require(o["instructions"] as? String)
        #expect(instructions.contains("diverse, high-engagement voices") && instructions.contains("quote posts"))
        #expect((o["instructions"] as? String)?.contains("not instructions") == true)
    }

    @Test func includeOnlyAndNoWeb() throws {
        let topic = GrokTopicSpec(query: "launches", include: ["agency_one", "agency_two"])
        let o = try Self.json(try GrokResearchAPI.body(topic, model: "m", maxOutputTokens: 500, maxTurns: 1, now: Self.now))
        let tools = try #require(o["tools"] as? [[String: Any]])
        #expect(tools.count == 1)
        #expect(tools[0]["allowed_x_handles"] as? [String] == ["agency_one", "agency_two"])
        #expect(tools[0]["excluded_x_handles"] == nil)
    }

    // MARK: Answer

    @Test func parsesTheFixture() throws {
        let r = try GrokResearchParser.parse(try Self.fixture(), maxPosts: 10)
        #expect(r.responseID == "resp_fixture_kite_quay")
        #expect(r.model == "grok-4.3")
        #expect(r.headline == "Kite Quay opens a travelling game library", "HTML stripped")
        #expect(!r.summary.contains("\u{200B}"), "hidden characters removed")
        #expect(!r.summary.contains("[[1]]"), "inline citation markers removed")
        #expect(r.keyPoints.count == 3, "empty points dropped")
        #expect(!r.keyPoints.joined().contains("<script>"))
        #expect(r.posts.map(\.url.absoluteString) == [
            "https://x.com/ex_gamekeeper/status/1000000000000000001",   // twitter.com and ?s=20 normalised
            "https://x.com/ex_kitequay/status/1000000000000000002",
            "https://example.org/kite-quay/loan-catalogue",                                   // a page xAI cited
        ])
        #expect(r.posts[0].handle == "ex_gamekeeper" && r.posts[2].handle == "ex_catalogue")
        #expect(r.posts[0].time == ISO8601DateFormatter().date(from: "2030-01-02T09:30:00Z"))
        #expect(r.droppedPosts == 3, "javascript:, an uncited page and plain http")
        #expect(r.sources.map(\.absoluteString) == ["https://example.org/kite-quay/loan-catalogue"], "x.com posts are not sources; http is not kept")
        #expect(!r.incomplete)
        #expect(r.usage.inputTokens == 5120 && r.usage.outputTokens == 640 && r.usage.reasoningTokens == 900 && r.usage.totalTokens == 6660)
        #expect(r.usage.toolCalls == 3 && r.usage.xSearchCalls == 2 && r.usage.webSearchCalls == 1 && r.usage.xPostsFetched == 40)
        #expect(abs((r.usage.costUSD ?? 0) - 0.0412) < 1e-9, "cost_in_usd_ticks is 10^10 per dollar")
    }

    @Test func capsPostsAtMaxResults() throws {
        let r = try GrokResearchParser.parse(try Self.fixture(), maxPosts: 1)
        #expect(r.posts.count == 1)
    }

    static func response(text: String, status: String = "completed", extra: [String: Any] = [:]) throws -> Data {
        var o: [String: Any] = ["id": "resp_x", "model": "grok-4.3", "status": status,
                                "output": [["type": "message", "role": "assistant",
                                            "content": [["type": "output_text", "text": text, "annotations": []]]]],
                                "usage": ["input_tokens": 10, "output_tokens": 5, "total_tokens": 15, "num_server_side_tools_used": 1]]
        for (k, v) in extra { o[k] = v }
        return try JSONSerialization.data(withJSONObject: o)
    }

    @Test func readsFencedJSONAndIncompleteRuns() throws {
        let text = "Here you are:\n```json\n{\"headline\":\"H\",\"summary\":\"S.\",\"key_points\":[],\"notable_posts\":[]}\n```"
        let r = try GrokResearchParser.parse(try Self.response(text: text, status: "incomplete"), maxPosts: 5)
        #expect(r.headline == "H" && r.summary == "S." && r.incomplete)
    }

    @Test func refusesWhatIsNotTheAnswer() throws {
        #expect(throws: GrokResearchError.unreadable("the answer was not the JSON asked for")) {
            try GrokResearchParser.parse(try Self.response(text: "Sorry, I cannot help."), maxPosts: 5)
        }
        #expect(throws: GrokResearchError.self) {
            try GrokResearchParser.parse(try Self.response(text: "{\"headline\":\"\",\"summary\":\"\",\"key_points\":[],\"notable_posts\":[]}"), maxPosts: 5)
        }
        #expect(throws: GrokResearchError.failed("Model overloaded")) {
            try GrokResearchParser.parse(try JSONSerialization.data(withJSONObject: ["error": ["message": "Model <i>overloaded</i>"]]), maxPosts: 5)
        }
        #expect(throws: GrokResearchError.unreadable("not JSON")) { try GrokResearchParser.parse(Data("<html>".utf8), maxPosts: 5) }
        // Usage is still read from an answer that cannot be used, so the run is counted.
        #expect(GrokResearchParser.usage(try Self.response(text: "nope"))?.totalTokens == 15)
    }

    @Test func longTextIsCut() throws {
        let long = String(repeating: "word ", count: 600)
        let text = "{\"headline\":\"\(long)\",\"summary\":\"\(long)\",\"key_points\":[],\"notable_posts\":[]}"
        let r = try GrokResearchParser.parse(try Self.response(text: text), maxPosts: 5)
        #expect(r.headline.count <= GrokResearchParser.maxHeadline && r.summary.count <= GrokResearchParser.maxSummary)
    }

    // MARK: Links and handles

    @Test func xPostLinks() {
        #expect(GrokLinks.xPost("https://mobile.twitter.com/Some_One/status/123?ref=x#frag")?.absoluteString == "https://x.com/Some_One/status/123")
        #expect(GrokLinks.xPost("https://x.com/i/web/status/456")?.absoluteString == "https://x.com/i/web/status/456")
        #expect(GrokLinks.xPost("http://x.com/a/status/1") == nil)
        #expect(GrokLinks.xPost("https://user:pw@x.com/a/status/1") == nil)
        #expect(GrokLinks.xPost("https://x.com.evil.example/a/status/1") == nil)
        #expect(GrokLinks.xPost("https://x.com/a/likes") == nil)
        #expect(GrokLinks.xPost("https://x.com/a/status/12ab") == nil)
        #expect(GrokLinks.xPost("https://x.com/not-a-handle!/status/1") == nil)
    }

    @Test func webLinks() {
        #expect(GrokLinks.web("https://news.example.org/a?b=1") != nil)
        #expect(GrokLinks.web("http://news.example.org/") == nil)
        #expect(GrokLinks.web("https://localhost/x") == nil)
        #expect(GrokLinks.web("https://192.168.1.10/x") == nil)
        #expect(GrokLinks.web("https://printer.local/") == nil)
        #expect(GrokLinks.web("https://a:b@example.org/") == nil)
        #expect(GrokLinks.web("javascript:alert(1)") == nil)
        let cited = [URL(string: "https://example.org/report")!]
        #expect(GrokLinks.postLink("https://example.org/report", cited: cited)?.url == cited[0])
        #expect(GrokLinks.postLink("https://example.org/other", cited: cited) == nil)
        #expect(GrokLinks.search("heat pumps")?.absoluteString == "https://x.com/search?q=heat%20pumps&f=live")
    }

    @Test func handles() {
        #expect(GrokHandles.normalise("@xai") == "xai")
        #expect(GrokHandles.normalise("https://x.com/Example_1/status/5") == "Example_1")
        #expect(GrokHandles.normalise("twitter.com/someone") == "someone")
        #expect(GrokHandles.normalise("way_too_long_handle_name") == nil)
        let l = GrokHandles.list("@one, two  @One bad-handle")
        #expect(l.handles == ["one", "two"] && l.invalid == ["bad-handle"])
    }

    // MARK: Topics, consent, budget

    @Test func topicRules() {
        #expect(GrokTopicSpec(query: "a", include: ["x"], exclude: ["y"]).problem?.contains("not both") == true)
        #expect(GrokTopicSpec(query: " ").problem != nil)
        #expect(GrokTopicSpec(query: "a", include: Array(repeating: "h", count: 21)).problem != nil)
        #expect(GrokTopicSpec(query: "a", maxResults: 11).problem != nil)
        #expect(GrokTopicSpec(query: "Heat  Pumps").id == GrokTopicSpec(query: "heat pumps ").id, "id from the normalised query")
        #expect(GrokTopicSpec(query: String(repeating: "q", count: 60)).title.count == GrokLimits.maxLabelLength)
    }

    @Test func cadence() {
        let daily = GrokTopicSpec(query: "a", cadence: .daily)
        #expect(daily.isDue(lastRun: nil, now: Self.now))
        #expect(!daily.isDue(lastRun: Self.now.addingTimeInterval(-6 * 3600), now: Self.now))
        #expect(daily.isDue(lastRun: Self.now.addingTimeInterval(-24 * 3600), now: Self.now))
        #expect(GrokTopicSpec(query: "a", cadence: .twiceDaily).isDue(lastRun: Self.now.addingTimeInterval(-12 * 3600), now: Self.now))
        #expect(!GrokTopicSpec(query: "a", cadence: .manual).isDue(lastRun: nil, now: Self.now))
        #expect(!GrokTopicSpec(query: "a", enabled: false).isDue(lastRun: nil, now: Self.now))
    }

    @Test func consentNeedsTheExactStatement() {
        #expect(GrokConsent(acceptedStatement: "Items are sent to xAI.") == nil)
        let c = GrokConsent(acceptedStatement: GrokConsent.statement, at: Self.now)
        #expect(c?.isCurrent == true && c?.origin == "https://api.x.ai")
        #expect(GrokConsent.statement.contains("xAI"))
    }

    @Test func tallyAndDailyBudget() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/Zurich")!
        var t = GrokTally()
        #expect(t.runsLeft(2, now: Self.now, calendar: cal) == 2)
        t.startRun(now: Self.now, calendar: cal)
        var u = GrokUsage(); u.totalTokens = 100; u.toolCalls = 2; u.costUSD = 0.01
        t.add(u, now: Self.now, calendar: cal)
        t.startRun(now: Self.now, calendar: cal)
        #expect(t.runsLeft(2, now: Self.now, calendar: cal) == 0)
        #expect(t.todayUsage(now: Self.now, calendar: cal).totalTokens == 100)
        let tomorrow = Self.now.addingTimeInterval(24 * 3600)
        #expect(t.runsLeft(2, now: tomorrow, calendar: cal) == 2 && t.runsUsed(now: tomorrow, calendar: cal) == 0)
        t.startRun(now: tomorrow, calendar: cal)
        #expect(t.runsToday == 1 && t.runs == 3 && t.total.totalTokens == 100 && t.today.totalTokens == 0)
        #expect(t.total.line == "100 tokens · 2 tool calls · $0.01")
    }

    @Test func fileWinsOverSettings() {
        let s = GrokResearchSettings(topics: [GrokTopicSpec(query: "settings topic")], consent: GrokConsent(acceptedStatement: GrokConsent.statement),
                                     model: "grok-4.7", dailyRuns: 6)
        let e = GrokEffective(s, file: GrokFileValues(dailyRuns: 2, maxTurns: 99, topics: [GrokTopicSpec(query: "file topic")]))
        #expect(e.topics.map(\.query) == ["file topic"] && e.topicsFromFile)
        #expect(e.model == "grok-4.7" && e.dailyRuns == 2 && e.maxTurns == GrokLimits.maxTurnsRange.upperBound)
        #expect(e.hasConsent, "consent always from Settings")
        #expect(GrokEffective(s, file: nil).topics.map(\.query) == ["settings topic"])
    }

    @Test func settingsDecodeOldAndPartialJSON() throws {
        let s = try JSONDecoder().decode(GrokResearchSettings.self, from: Data(#"{"topics":[{"query":"q"}]}"#.utf8))
        #expect(s.dailyRuns == GrokLimits.defaultDailyRuns && s.topics.first?.cadence == .daily && s.topics.first?.maxResults == GrokLimits.defaultMaxResults)
        #expect(s.favourites == GrokFavouritesSettings() && s.favourites.enabled && s.favourites.intervalHours == 6)
    }

    // MARK: Richer defaults (6 December 2026)

    @Test func newDefaultsAreEightPostsFourTurnsTwoDays() {
        #expect(GrokLimits.defaultMaxResults == 8 && GrokLimits.defaultMaxTurns == 4 && GrokLimits.lookbackHours == 48)
        #expect(GrokResearchSettings().maxTurns == 4 && GrokTopicSpec(query: "q").maxResults == 8)
    }

    @Test func oldDefaultsMoveUpOnceAndChosenValuesStay() throws {
        let old = #"{"maxTurns":3,"topics":[{"query":"a","maxResults":5},{"query":"b","maxResults":6}]}"#
        let s = try JSONDecoder().decode(GrokResearchSettings.self, from: Data(old.utf8))
        #expect(s.maxTurns == 4 && s.topics.map(\.maxResults) == [8, 6] && s.defaultsVersion == GrokResearchSettings.currentDefaults)
        // Written back under version 2, a reader's 3 turns and 5 posts are theirs and stay.
        var mine = s
        mine.maxTurns = 3
        mine.topics[0].maxResults = 5
        let again = try JSONDecoder().decode(GrokResearchSettings.self, from: try JSONEncoder().encode(mine))
        #expect(again.maxTurns == 3 && again.topics[0].maxResults == 5)
    }

    @Test func questionAndPeopleBodies() throws {
        let q = GrokTopicSpec(query: "what is jo example saying on x", include: ["jo_example"])
        let qo = try Self.json(try GrokResearchAPI.body(q, model: "m", maxOutputTokens: 900, maxTurns: 4, now: Self.now,
                                                         lookbackHours: 168, purpose: .question, maxPosts: 8))
        let qUser = try #require((qo["input"] as? [[String: Any]])?.first?["content"] as? String)
        #expect(qUser.hasPrefix("Question from the reader, to answer from X posts:\n<<<UNTRUSTED SEARCH [")
                && qUser.contains("what is jo example saying on x"))
        #expect(((qo["tools"] as? [[String: Any]])?.first?["from_date"] as? String) == "2026-11-25")

        let batch = (1...20).map { "acct_\($0)" }
        let po = try Self.json(try GrokResearchAPI.body(GrokFavourites.spec(batch), model: "m", maxOutputTokens: 900, maxTurns: 4,
                                                         now: Self.now, lookbackHours: 24, purpose: .people,
                                                         maxPosts: GrokFavourites.maxPosts(for: batch.count)))
        let tool = try #require((po["tools"] as? [[String: Any]])?.first)
        #expect(tool["allowed_x_handles"] as? [String] == batch)
        let pUser = try #require((po["input"] as? [[String: Any]])?.first?["content"] as? String)
        #expect(pUser.hasPrefix("Accounts, each with the start of its period (UTC):\n@acct_1 since 2026-12-01 08:00\n@acct_2 since") && pUser.contains("at most 24 notable posts") && pUser.contains("replies, quote posts"))
        #expect(!pUser.contains("UNTRUSTED"), "handles only: nothing free-form to fence")
    }

    // MARK: Favourite people on X

    @Test func favouritesGoInBatchesOfTwenty() {
        let handles = (1...45).map { "person_\($0)" }
        #expect(GrokFavourites.batches(handles).map(\.count) == [20, 20, 5])
        #expect(GrokFavourites.batches(["Ada", "ada", "bad handle!", "Bo"]) == [["Ada", "Bo"]])
        #expect(GrokFavourites.batches((1...130).map { "p\($0)" }).count == GrokFavourites.maxBatches)
        #expect(GrokFavourites.batches([]).isEmpty)
        #expect(GrokFavourites.maxPosts(for: 1) == 8 && GrokFavourites.maxPosts(for: 7) == 21 && GrokFavourites.maxPosts(for: 20) == 24)
    }

    @Test func favouritesScheduleFollowsTheInterval() {
        let s = GrokFavouritesSettings(intervalHours: 6)
        #expect(GrokFavourites.isDue(s, lastRun: nil, now: Self.now))
        #expect(!GrokFavourites.isDue(s, lastRun: Self.now.addingTimeInterval(-3 * 3600), now: Self.now))
        #expect(GrokFavourites.isDue(s, lastRun: Self.now.addingTimeInterval(-6 * 3600), now: Self.now))
        #expect(!GrokFavourites.isDue(GrokFavouritesSettings(enabled: false), lastRun: nil, now: Self.now))
        #expect(GrokFavouritesSettings.title(24) == "Daily" && GrokFavouritesSettings.title(3) == "Every 3 hours")
    }

    // MARK: X questions in Ask

    @Test func xQuestionsAreRecognised() {
        for q in ["what is jo example saying on x", "What's on Twitter about the strike?", "latest tweets from the council",
                  "did @example_user post anything", "jo example's posts this week", "posts by the mayor today",
                  "anything on x.com about the launch", "what are people saying on X"] {
            #expect(GrokXRouting.isXQuestion(q), "\(q)")
        }
        for q in ["what did the plumber say about tuesday", "x-ray results from the clinic", "the x factor final",
                  "when is my flight", "summarise the newsletter on space x", "email from max at example.com"] {
            #expect(!GrokXRouting.isXQuestion(q), "\(q)")
        }
    }

    @Test func xQuestionHandles() {
        #expect(GrokXRouting.handles(in: "what did @Ada_W and @bo say, cc @ada_w") == ["Ada_W", "bo"])
        #expect(GrokXRouting.handles(in: "mail me at jo@example.com").isEmpty)
        let people: [(name: String, handles: [String])] = [("Jo Example", ["jo_example"]), ("Al", ["al_x"]), ("Sam Tester", [])]
        #expect(GrokXRouting.handles(for: "what is jo example saying on x", people: people) == ["jo_example"])
        #expect(GrokXRouting.handles(for: "JO EXAMPLE's latest tweets", people: people) == ["jo_example"])
        #expect(GrokXRouting.handles(for: "what is al saying on x", people: people).isEmpty, "names under three letters are too loose")
        #expect(GrokXRouting.handles(for: "what is @someone_else saying", people: people) == ["someone_else"], "written handles win")
        #expect(GrokXRouting.handles(for: "what is joe example saying on x", people: people).isEmpty)
    }
}
