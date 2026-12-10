// The X field's reading of what was typed or pasted, X's own pages refused, and how a favourite handle is doing
// (9 December 2026, docs/proposals/2026-12-09-favourites-and-settings-ux-fable.md §1.3–1.4).

import Testing
import Foundation
@testable import CounterphaseCore

struct XHandleTests {
    static let now = ISO8601DateFormatter().date(from: "2026-12-09T12:00:00Z")!

    @Test func readsHandlesLinksAndBareNames() {
        #expect(GrokHandles.parse("@BetterCallMedhi") == .handle("BetterCallMedhi"))
        #expect(GrokHandles.parse("BetterCallMedhi") == .handle("BetterCallMedhi"))
        #expect(GrokHandles.parse("https://x.com/BetterCallMedhi") == .handle("BetterCallMedhi"))
        #expect(GrokHandles.parse("https://twitter.com/BetterCallMedhi/status/1800000000000000001?s=20") == .handle("BetterCallMedhi"))
        #expect(GrokHandles.parse("x.com/BetterCallMedhi/") == .handle("BetterCallMedhi"))
        #expect(GrokHandles.parse("mobile.twitter.com/someone") == .handle("someone"))
        #expect(GrokHandles.parse("https://www.x.com/someone?ref=share") == .handle("someone"))
        #expect(GrokHandles.parse("  ") == .empty)
    }

    @Test func marcsTypoIsReadAsWrittenSoTheEchoShowsIt() {
        // The typo and the real handle are both valid handles: the echo and Check on X ↗ are what catch it.
        #expect(GrokHandles.normalise("@BetterCallMehdi") == "BetterCallMehdi")
        #expect(GrokHandles.normalise("https://x.com/BetterCallMedhi") == "BetterCallMedhi")
        #expect(GrokHandles.profileURL("BetterCallMedhi")?.absoluteString == "https://x.com/BetterCallMedhi")
        #expect(GrokHandles.profileURL("not a handle") == nil)
    }

    @Test func refusesXsOwnPagesAndSaysWhy() {
        for path in ["home", "explore", "i/bookmarks", "search?q=trains", "settings/account", "intent/tweet", "Home"] {
            let parsed = GrokHandles.parse("https://x.com/\(path)")
            guard case .invalid(let why) = parsed else { Issue.record("x.com/\(path) read as \(parsed)"); continue }
            #expect(why.contains("page on X"))
            #expect(GrokHandles.normalise("x.com/\(path)") == nil)
        }
        if case .invalid(let why) = GrokHandles.parse("https://x.com/") { #expect(why.contains("profile")) } else { Issue.record("bare x.com") }
    }

    @Test func refusesOtherSitesAndBadCharacters() {
        if case .invalid(let why) = GrokHandles.parse("https://mastodon.social/@someone") { #expect(why.contains("not an X link")) }
        else { Issue.record("a Mastodon link was read as an X handle") }
        #expect(GrokHandles.parse("bad-handle") == .invalid(GrokHandles.invalidCharacters))
        #expect(GrokHandles.parse("@way_too_long_handle_name") == .invalid(GrokHandles.invalidCharacters))
        #expect(GrokHandles.isXLink("https://x.com/a") && GrokHandles.isXLink("twitter.com/a") && !GrokHandles.isXLink("Sammy"))
    }

    @Test func healthFromWhatIsStored() {
        let n = Self.now
        #expect(XHandleHealth.of(nil, now: n) == .new)
        #expect(XHandleHealth.of(GrokPersonCheck(), now: n) == .new)
        let recent = n.addingTimeInterval(-2 * 86_400)
        #expect(XHandleHealth.of(GrokPersonCheck(checkedAt: n, lastPostAt: recent), now: n) == .active(lastPost: recent))
        #expect(XHandleHealth.of(GrokPersonCheck(checkedAt: n, lastPostAt: recent), now: n).title(now: n) == "Last post 2 days ago")
        #expect(XHandleHealth.of(GrokPersonCheck(checkedAt: n, quietRuns: 2), now: n) == .nothingYet(checks: 2))
        #expect(XHandleHealth.of(GrokPersonCheck(checkedAt: n, quietRuns: 3), now: n) == .neverSeen(checks: 3))
        let old = n.addingTimeInterval(-40 * 86_400)
        let quiet = XHandleHealth.of(GrokPersonCheck(checkedAt: n, lastPostAt: old, quietRuns: 9), now: n)
        #expect(quiet == .quiet(since: old) && !quiet.needsAttention)
        #expect(quiet.title(now: n) == "Quiet since 30 October")
    }

    @Test func onlyNeverSeenAndUnacknowledgedHandlesAreHinted() {
        let n = Self.now
        let checks: [String: GrokPersonCheck] = [
            "bettercallmehdi": GrokPersonCheck(checkedAt: n, quietRuns: 3),
            "quiet_one": GrokPersonCheck(checkedAt: n, quietRuns: 5, acknowledgedQuiet: true),
            "busy": GrokPersonCheck(checkedAt: n, lastPostAt: n, quietRuns: 0),
            "young": GrokPersonCheck(checkedAt: n, quietRuns: 2),
        ]
        #expect(XHandleHealth.hinted(["BetterCallMehdi", "quiet_one", "busy", "young", "unknown"], checks: checks, now: n) == ["BetterCallMehdi"])
    }

    @Test func checksWrittenBeforeTheNewFieldStillRead() throws {
        let old = #"{"checkedAt":786000000,"quietRuns":4}"#
        let c = try JSONDecoder().decode(GrokPersonCheck.self, from: Data(old.utf8))
        #expect(c.quietRuns == 4 && c.acknowledgedQuiet == nil)
    }
}
