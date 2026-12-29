// `[travel]` in counterphase.toml: parsing, errors and the generated reference files. Invented addresses only.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseConfig

@Suite struct TravelConfigTests {
    @Test func readsTravel() throws {
        let ev = ConfigValidator.evaluate("""
            schema = 1
            [travel]
            enabled = true
            modes = ["walking", "transit", "walking"]
            from = "1 Cloudmoth Road, Testville"
            """)
        let snap = try #require(ev.snapshot, "\(ev.issues)")
        #expect(snap.values.travelEnabled == true)
        #expect(snap.values.travelModes == [.walking, .transit])
        #expect(snap.values.travelFrom == "1 Cloudmoth Road, Testville")
        #expect(snap.isSet("travel.enabled") && snap.isSet("travel.modes") && snap.isSet("travel.from"))
    }

    @Test func unsetLeavesSettingsInCharge() throws {
        let snap = try #require(ConfigValidator.evaluate("schema = 1\n").snapshot)
        #expect(snap.values.travelEnabled == nil && snap.values.travelModes == nil && snap.values.travelFrom == nil)
        let off = try #require(ConfigValidator.evaluate("[travel]\nenabled = false\nfrom = \"current\"\n").snapshot)
        #expect(off.values.travelEnabled == false && off.values.travelFrom == "current")
    }

    @Test func rejectsMoreThanTwoModesUnknownModesAndWrongTypes() {
        let three = ConfigValidator.evaluate("[travel]\nmodes = [\"driving\", \"transit\", \"walking\"]\n")
        #expect(three.snapshot == nil)
        #expect(three.errors.first?.message.contains("at most 2") == true)

        let typo = ConfigValidator.evaluate("[travel]\nmodes = [\"drivng\"]\n")
        #expect(typo.errors.first?.message.contains("Did you mean \"driving\"?") == true)

        let empty = ConfigValidator.evaluate("[travel]\nmodes = []\n")
        #expect(empty.errors.first?.message == "choose at least one")

        let bool = ConfigValidator.evaluate("[travel]\nenabled = \"yes\"\n")
        #expect(bool.errors.first?.key == "travel.enabled")

        let unknown = ConfigValidator.evaluate("[travel]\nmode = [\"driving\"]\n")
        #expect(unknown.errors.first?.message.contains("Did you mean 'modes'?") == true)
    }

    @Test func generatedFilesDescribeTravel() throws {
        let defaults = ConfigGenerator.defaultsTOML(palettes: [:], commented: false)
        #expect(defaults.contains("[travel]"))
        #expect(defaults.contains("# enabled = false"))       // follows Settings: written commented out
        #expect(defaults.contains("# modes = [\"driving\", \"transit\"]"))
        #expect(defaults.contains("# from = \"current\""))
        // The generated defaults still validate.
        #expect(ConfigValidator.evaluate(defaults).ok)

        let schema = try #require(try JSONSerialization.jsonObject(with: Data(ConfigGenerator.schemaJSON().utf8)) as? [String: Any])
        let travel = try #require((schema["properties"] as? [String: Any])?["travel"] as? [String: Any])
        let modes = try #require((travel["properties"] as? [String: Any])?["modes"] as? [String: Any])
        #expect(modes["maxItems"] as? Int == 2)
        #expect((modes["items"] as? [String: Any])?["enum"] as? [String] == ["driving", "transit", "walking", "cycling"])

        #expect(ConfigGenerator.agentsMarkdown().contains("`travel.modes`"))
    }
}
