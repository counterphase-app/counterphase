// Grok costs (7 December 2026): the 6-hour default and the one-off 3 → 6 move, request bodies (each account from its
// last check, handle scoping, Ask's small caps, the cache key, a byte-identical stable part across runs), the
// per-account back-off, the wait while the reader is away, and the monthly estimate's words. Synthetic handles; no
// network.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct GrokCostTests {
    static let now = ISO8601DateFormatter().date(from: "2026-12-07T12:00:00Z")!
    static let h: TimeInterval = 3600

    static func json(_ data: Data) throws -> [String: Any] { try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any]) }
    static func decode(_ s: String) throws -> GrokResearchSettings { try JSONDecoder().decode(GrokResearchSettings.self, from: Data(s.utf8)) }

    // MARK: 6 hours by default

    @Test func threeHoursMovesToSixOnceAndOtherChoicesStay() throws {
        #expect(GrokFavouritesSettings().intervalHours == 6 && GrokResearchSettings().favourites.intervalHours == 6)
        // Written before version 3 at 3 hours (the owner's): moves to 6.
        #expect(try Self.decode(#"{"defaultsVersion":2,"favourites":{"intervalHours":3}}"#).favourites.intervalHours == 6)
        #expect(try Self.decode(#"{"favourites":{"intervalHours":3}}"#).favourites.intervalHours == 6)
        // Any other choice stays, cheaper or dearer.
        for hours in [6, 12, 24] {
            #expect(try Self.decode(#"{"defaultsVersion":2,"favourites":{"intervalHours":\#(hours)}}"#).favourites.intervalHours == hours)
        }
        // Chosen again after the move (written under version 3): theirs.
        var mine = try Self.decode(#"{"defaultsVersion":2,"favourites":{"intervalHours":3}}"#)
        #expect(mine.defaultsVersion == 3)
        mine.favourites.intervalHours = 3
        #expect(try JSONDecoder().decode(GrokResearchSettings.self, from: JSONEncoder().encode(mine)).favourites.intervalHours == 3)
        // Unset: the new default.
        #expect(try Self.decode(#"{"favourites":{"enabled":true}}"#).favourites.intervalHours == 6)
    }

    // MARK: Request bodies

    static func peopleBody(_ handles: [String], since: [String: Date], now: Date = now, leaveOutReplies: Bool = false) throws -> [String: Any] {
        try json(try GrokResearchAPI.body(GrokFavourites.spec(handles), model: "grok-4.3", maxOutputTokens: 2000, maxTurns: 4, now: now,
                                          lookbackHours: 24, purpose: .people, maxPosts: GrokFavourites.maxPosts(for: handles.count),
                                          leaveOutReplies: leaveOutReplies, personSince: since))
    }

    @Test func eachAccountIsAskedAboutSinceItsOwnStart() throws {
        let o = try Self.peopleBody(["ada_example", "bo_example"],
                                    since: ["ada_example": Self.now.addingTimeInterval(-5 * Self.h), "BO_EXAMPLE": Self.now.addingTimeInterval(-30 * Self.h)])
        let tool = try #require((o["tools"] as? [[String: Any]])?.first)
        #expect(tool["from_date"] as? String == "2026-12-06", "the earliest start's UTC day")
        #expect(tool["allowed_x_handles"] as? [String] == ["ada_example", "bo_example"], "searches stay on the named accounts")
        #expect(tool["excluded_x_handles"] == nil)
        let user = try #require((o["input"] as? [[String: Any]])?.first?["content"] as? String)
        #expect(user.contains("@ada_example since 2026-12-07 07:00\n@bo_example since 2026-12-06 06:00\n"))
        #expect(user.contains("posted since its start") && user.contains("at most 3 posts each"))
        // Both recent: today's UTC day, not a fixed 48 hours.
        let recent = try Self.peopleBody(["ada_example"], since: ["ada_example": Self.now.addingTimeInterval(-7 * Self.h)])
        #expect(((recent["tools"] as? [[String: Any]])?.first?["from_date"] as? String) == "2026-12-07")
    }

    @Test func peopleInstructionsAskForOneSearchNoProfilesAndShortContext() throws {
        let instructions = XPeopleAPI.instructions(leaveOutReplies: false)
        #expect(instructions.contains("start with one search that covers all of them"))
        #expect(instructions.contains("Do not look up account profiles"))
        #expect(instructions.contains("Fetch the thread only when the search did not already return the post it answers"))
        #expect(instructions.contains("at most 300 characters"))
        #expect(!XPeopleAPI.instructions(leaveOutReplies: true).contains(XPeopleAPI.replyRule))
    }

    /// The parts xAI can cache: everything but the user turn and the tool's dates and handles.
    static func stablePart(_ o: [String: Any]) throws -> Data {
        var copy = o
        copy["input"] = nil
        copy["tools"] = nil
        return try JSONSerialization.data(withJSONObject: copy, options: [.sortedKeys])
    }

    @Test func theStablePartIsByteIdenticalAcrossRuns() throws {
        let a = try Self.peopleBody(["ada_example", "bo_example"], since: ["ada_example": Self.now.addingTimeInterval(-6 * Self.h)])
        let later = Self.now.addingTimeInterval(30 * Self.h)
        let b = try Self.peopleBody(["cy_example"], since: ["cy_example": later.addingTimeInterval(-20 * Self.h)], now: later)
        #expect(try Self.stablePart(a) == Self.stablePart(b))
        #expect(a["prompt_cache_key"] as? String == "counterphase-grok-people-v1")
        // The raw body keeps the instructions the same bytes too (not just equal after re-encoding).
        let raw = try GrokResearchAPI.body(GrokFavourites.spec(["ada_example"]), model: "grok-4.3", maxOutputTokens: 2000, maxTurns: 4,
                                           now: Self.now, purpose: .people)
        let raw2 = try GrokResearchAPI.body(GrokFavourites.spec(["bo_example"]), model: "grok-4.3", maxOutputTokens: 2000, maxTurns: 4,
                                            now: later, purpose: .people)
        func instructionsBytes(_ d: Data) -> Substring? {
            let s = String(decoding: d, as: UTF8.self)
            guard let a = s.range(of: #""instructions":""#), let b = s.range(of: #"","max_output_tokens""#) else { return nil }
            return s[a.upperBound..<b.lowerBound]
        }
        #expect(instructionsBytes(raw) != nil && instructionsBytes(raw) == instructionsBytes(raw2))
        // No personal data in the key, one per kind of request.
        let keys = [GrokResearchAPI.Purpose.topic, .question, .people].map(GrokResearchAPI.cacheKey)
        #expect(Set(keys).count == 3 && keys.allSatisfy { $0.hasPrefix("counterphase-grok-") })
    }

    @Test func askQuestionsUseTwoTurnsAndASmallAnswerTopicsKeepTheirCaps() throws {
        let q = try Self.json(try GrokResearchAPI.body(GrokTopicSpec(query: "what is jo saying on x", cadence: .manual), model: "m",
                                                       maxOutputTokens: 2000, maxTurns: 4, now: Self.now, purpose: .question, maxPosts: 5))
        #expect(q["max_turns"] as? Int == 2 && q["max_output_tokens"] as? Int == 1500)
        #expect(q["prompt_cache_key"] as? String == "counterphase-grok-question-v1")
        let low = try Self.json(try GrokResearchAPI.body(GrokTopicSpec(query: "q", cadence: .manual), model: "m",
                                                         maxOutputTokens: 900, maxTurns: 1, now: Self.now, purpose: .question))
        #expect(low["max_turns"] as? Int == 1 && low["max_output_tokens"] as? Int == 900, "never above the reader's caps")
        let t = try Self.json(try GrokResearchAPI.body(GrokTopicSpec(query: "heat pumps"), model: "m", maxOutputTokens: 2000, maxTurns: 4, now: Self.now))
        #expect(t["max_turns"] as? Int == 4 && t["max_output_tokens"] as? Int == 2000)
    }

    // MARK: Who is asked about, and since when

    @Test func sinceIsTheLastCheckLessAnHourWithinTwoDays() {
        let checked = GrokPersonCheck(checkedAt: Self.now.addingTimeInterval(-6 * Self.h))
        #expect(GrokFavourites.since(checked, lastSuccess: nil, now: Self.now) == Self.now.addingTimeInterval(-7 * Self.h))
        let long = GrokPersonCheck(checkedAt: Self.now.addingTimeInterval(-100 * Self.h))
        #expect(GrokFavourites.since(long, lastSuccess: nil, now: Self.now) == Self.now.addingTimeInterval(-48 * Self.h))
        #expect(GrokFavourites.since(nil, lastSuccess: nil, now: Self.now) == Self.now.addingTimeInterval(-24 * Self.h), "a day the first time")
        #expect(GrokFavourites.since(nil, lastSuccess: Self.now.addingTimeInterval(-3 * Self.h), now: Self.now)
                == Self.now.addingTimeInterval(-4 * Self.h), "state from before per-account checks: the feed's last good refresh")
    }

    @Test func quietAccountsAreAskedAboutLessOftenButDaily() {
        func check(quiet: Int, hoursAgo: Double) -> GrokPersonCheck {
            GrokPersonCheck(checkedAt: Self.now.addingTimeInterval(-hoursAgo * Self.h), quietRuns: quiet)
        }
        #expect(GrokFavourites.personDue(nil, intervalHours: 6, now: Self.now))
        #expect(GrokFavourites.personDue(check(quiet: 1, hoursAgo: 6), intervalHours: 6, now: Self.now), "one quiet refresh changes nothing")
        #expect(!GrokFavourites.personDue(check(quiet: 2, hoursAgo: 6), intervalHours: 6, now: Self.now))
        #expect(GrokFavourites.personDue(check(quiet: 2, hoursAgo: 12), intervalHours: 6, now: Self.now), "twice the interval")
        #expect(!GrokFavourites.personDue(check(quiet: 3, hoursAgo: 23), intervalHours: 6, now: Self.now))
        #expect(GrokFavourites.personDue(check(quiet: 9, hoursAgo: 24), intervalHours: 6, now: Self.now), "never less than daily")
        #expect(GrokFavourites.personDue(check(quiet: 2, hoursAgo: 6), intervalHours: 3, now: Self.now), "3-hour interval: six hours")

        let checks = ["quiet_one": check(quiet: 4, hoursAgo: 6), "busy_one": check(quiet: 0, hoursAgo: 6)]
        let auto = GrokFavourites.plan(["busy_one", "Quiet_One", "new_one"], checks: checks, lastSuccess: nil, intervalHours: 6, manual: false, now: Self.now)
        #expect(auto.map(\.handle) == ["busy_one", "new_one"])
        let manual = GrokFavourites.plan(["busy_one", "Quiet_One"], checks: checks, lastSuccess: nil, intervalHours: 6, manual: true, now: Self.now)
        #expect(manual.map(\.handle) == ["busy_one", "Quiet_One"], "Refresh now asks about everyone")
    }

    @Test func checksCountQuietRefreshesAndResetOnAPost() {
        let start = ["ada_example": GrokPersonCheck(checkedAt: Self.now.addingTimeInterval(-6 * Self.h), quietRuns: 3)]
        let posted: [String: Date?] = ["ada_example": Self.now.addingTimeInterval(-Self.h)]
        let after = GrokFavourites.checked(start, asked: ["Ada_Example", "bo_example"], posted: posted, now: Self.now)
        #expect(after["ada_example"] == GrokPersonCheck(checkedAt: Self.now, lastPostAt: Self.now.addingTimeInterval(-Self.h), quietRuns: 0))
        #expect(after["bo_example"] == GrokPersonCheck(checkedAt: Self.now, quietRuns: 1))
        let notAsked = GrokFavourites.checked(start, asked: [], posted: [:], now: Self.now)
        #expect(notAsked == start, "accounts left out of a refresh keep their check")
    }

    @Test func automaticRefreshesWaitWhileTheReaderIsAwayForUpToADay() {
        let last = Self.now.addingTimeInterval(-6 * Self.h)
        #expect(GrokFavourites.waitsForReader(lastActive: last.addingTimeInterval(-60), lastSuccess: last, now: Self.now))
        #expect(!GrokFavourites.waitsForReader(lastActive: last.addingTimeInterval(60), lastSuccess: last, now: Self.now), "back since")
        #expect(!GrokFavourites.waitsForReader(lastActive: nil, lastSuccess: last, now: Self.now), "never recorded: no wait")
        #expect(!GrokFavourites.waitsForReader(lastActive: Self.now, lastSuccess: nil, now: Self.now), "the first refresh runs")
        let dayAgo = Self.now.addingTimeInterval(-24 * Self.h)
        #expect(!GrokFavourites.waitsForReader(lastActive: dayAgo.addingTimeInterval(-60), lastSuccess: dayAgo, now: Self.now), "daily anyway")
    }

    // MARK: The estimate

    @Test func scheduleLineEstimatesTheMonth() {
        // The owner's first week: $1.27 over 11 runs.
        #expect(GrokFavourites.scheduleLine(intervalHours: 6, costPerRun: 1.27 / 11) == "Every 6 hours · about $14 a month at your recent runs")
        #expect(GrokFavourites.scheduleLine(intervalHours: 3, costPerRun: 1.27 / 11) == "Every 3 hours · about $28 a month at your recent runs")
        #expect(GrokFavourites.scheduleLine(intervalHours: 24, costPerRun: 0.02) == "Daily · under $1 a month at your recent runs")
        #expect(GrokFavourites.scheduleLine(intervalHours: 6, costPerRun: nil) == "Every 6 hours")
        #expect(GrokFavourites.scheduleLine(intervalHours: 12, costPerRun: 0) == "Every 12 hours")
        #expect(abs(GrokFavourites.monthlyCost(costPerRun: 0.1, intervalHours: 6) - 12) < 0.0001)
    }
}
