// `[[brief.chips]]` in counterphase.toml: parsing, order, errors with positions, never keys, and the generated files.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseConfig

@Suite struct BriefChipConfigTests {
    @Test func readsChipsInOrder() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [brief.caps]
            mail = 3

            [[brief.chips]]
            kind = "countdown"
            label = "Holiday"
            date = "2026-12-24"
            order = 5

            [[brief.chips]]
            kind = "clock"
            order = 1

            [[brief.chips]]
            kind = "world_clock"
            zone = "America/New_York"

            [[brief.chips]]
            kind = "currency"
            from = "gbp"
            to = "eur"

            [[brief.chips]]
            kind = "flight"
            flight = "ba 117"
            date = "2026-12-20"
            time = "08:25"
            provider = "adsb"
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        #expect(snap.isSet("brief.chips") && snap.values.cap("mail") == 3)
        let chips = try #require(snap.values.briefChips)
        #expect(chips.map(\.kind) == [.clock, .countdown, .worldClock, .currency, .flight], "order first, then file order")
        #expect(chips[1] == BriefChipSpec(.countdown, label: "Holiday", date: "2026-12-24"))
        #expect(chips[3].from == "GBP" && chips[3].to == "EUR")
        #expect(chips[4].flight == "BA117" && chips[4].flightProvider == .adsb && chips[4].time == "08:25")
    }

    @Test func noFileLeavesSettingsInCharge() throws {
        #expect(try #require(ConfigValidator.evaluate("schema = 1\n").snapshot).values.briefChips == nil)
    }

    @Test func errorsCarryPositionsAndRefuseKeys() {
        let ev = ConfigValidator.evaluate("""
            [[brief.chips]]
            kind = "flight"
            flight = "BA117"
            provider = "aerodatabox"
            api_key = "abc"

            [[brief.chips]]
            kind = "weathr"

            [[brief.chips]]
            kind = "world_clock"
            zone = "Mars/Olympus"

            [[brief.chips]]
            kind = "flight"
            flight = "BA117"
            provider = "opensky"

            [[brief.chips]]
            kind = "stock"
            symbl = "AAPL"
            """)
        #expect(!ev.ok)
        let messages = ev.errors.map(\.description)
        #expect(messages.contains { $0.contains(":5:") && $0.contains("keys never go in this file") })
        #expect(messages.contains { $0.contains("kind is one of") })
        #expect(messages.contains { $0.contains("Pick a city") })
        #expect(messages.contains { $0.contains("provider is one of none, adsb, aerodatabox") }, "OpenSky cannot be chosen")
        #expect(messages.contains { $0.contains("Did you mean 'symbol'?") })
    }

    @Test func fieldsOfAnotherKindWarn() throws {
        let ev = ConfigValidator.evaluate("""
            [[brief.chips]]
            kind = "currency"
            from = "GBP"
            to = "USD"
            zone = "Europe/Paris"
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        #expect(ev.warnings.contains { $0.message.contains("ignore 'zone'") })
        #expect(snap.values.briefChips?.first?.zone == nil)
    }

    @Test func duplicatesAndTooManyAreErrors() {
        let one = "[[brief.chips]]\nkind = \"clock\"\n"
        #expect(!ConfigValidator.evaluate(one + one).ok)
        let many = (0..<13).map { "[[brief.chips]]\nkind = \"countdown\"\ndate = \"2026-12-\(String(format: "%02d", $0 + 1))\"\n" }.joined()
        #expect(ConfigValidator.evaluate(many).errors.contains { $0.message.contains("at most 12 chips") })
    }

    @Test func generatedFilesDescribeChips() throws {
        let defaults = ConfigGenerator.defaultsTOML(palettes: [:])
        #expect(defaults.contains("# [[brief.chips]]"))
        #expect(ConfigValidator.evaluate(defaults).snapshot?.values.briefChips == nil, "the commented example changes nothing")
        #expect(ConfigValidator.evaluate(ConfigGenerator.defaultsTOML(palettes: [:], commented: false)).snapshot?.values.briefChips == nil)
        let schema = try #require(try JSONSerialization.jsonObject(with: Data(ConfigGenerator.schemaJSON().utf8)) as? [String: Any])
        let brief = try #require((schema["properties"] as? [String: Any])?["brief"] as? [String: Any])
        let chips = try #require((brief["properties"] as? [String: Any])?["chips"] as? [String: Any])
        #expect(chips["type"] as? String == "array")
        let agents = ConfigGenerator.agentsMarkdown()
        #expect(agents.contains("## Side panel items (`[[side.items]]`, or `[[brief.chips]]`)") && agents.contains("never go in this file"))
    }
}

/// `[[side.items]]` (4 December 2026): the preferred spelling; `[[brief.chips]]` keeps working and both are read.
@Suite struct SideItemsConfigTests {
    @Test func sideItemsReadLikeBriefChips() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [[side.items]]
            kind = "world_clock"
            zone = "Asia/Tokyo"

            [[side.items]]
            kind = "countdown"
            label = "Holiday"
            date = "2026-12-24"
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        #expect(snap.values.briefChips?.map(\.kind) == [.worldClock, .countdown])
        #expect(ev.issues.isEmpty)
    }

    @Test func bothSpellingsAreMergedOnce() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [[brief.chips]]
            kind = "weather"
            place = "Testville"

            [[brief.chips]]
            kind = "world_clock"
            zone = "Asia/Tokyo"

            [[side.items]]
            kind = "world_clock"
            zone = "Asia/Tokyo"

            [[side.items]]
            kind = "currency"
            from = "GBP"
            to = "EUR"
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        #expect(snap.values.briefChips?.map(\.kind) == [.weather, .worldClock, .currency], "brief.chips first, each item once")
        #expect(BriefChipPlacement.placements(snap.values.briefChips ?? []).values.contains(.briefWeather))
    }

    @Test func sideTableTakesOnlyItems() {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [side]
            show = "brief"
            """)
        #expect(ev.snapshot == nil)
        #expect(ev.issues.contains { $0.key == "side.show" && $0.message.contains("unknown key in [side]") })
    }

    @Test func errorsNameSideItems() {
        let ev = ConfigValidator.evaluate("""
            schema = 1

            [[side.items]]
            kind = "sundial"
            """)
        #expect(ev.issues.contains { $0.key == "side.items[1].kind" })
    }
}
