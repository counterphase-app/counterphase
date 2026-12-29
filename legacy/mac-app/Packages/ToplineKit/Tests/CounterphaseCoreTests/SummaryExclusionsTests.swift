// Summaries switched off per kind, source or account, and the reader's own content (9 December 2026). Invented names.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct SummaryExclusionsTests {
    @Test func setMatchAndRoundTrip() throws {
        var e = SummaryExclusions()
        #expect(e.isEmpty)
        e.set(type: .xPosts, off: true)
        e.set(source: "https://Feed.Example.org/rss ", name: "Feed Example", off: true)
        e.set(author: "@Pieter_Example", name: "@pieter_example", off: true)
        e.set(author: "@pieter_example", name: "@pieter_example", off: true)
        #expect(e.authors.count == 1, "no duplicates")
        #expect(e.excludes(type: .xPosts) && !e.excludes(type: .videos))
        #expect(e.excludes(source: "https://feed.example.org/rss") && !e.excludes(source: ""))
        #expect(e.excludes(type: .articles, source: "https://other.example.org", authors: ["Someone", "@PIETER_example"]))
        #expect(!e.excludes(type: .articles, source: "https://other.example.org", authors: ["pieter_example"]), "a handle is not a name")
        let data = try JSONEncoder().encode(e)
        #expect(try JSONDecoder().decode(SummaryExclusions.self, from: data) == e)
        // Unknown kinds from a newer build and missing keys read safely.
        let newer = #"{"types":["xPosts","holograms"]}"#
        #expect(try JSONDecoder().decode(SummaryExclusions.self, from: Data(newer.utf8)) == SummaryExclusions(types: [.xPosts]))
        e.set(type: .xPosts, off: false)
        e.set(source: "https://feed.example.org/rss", name: "", off: false)
        e.set(author: "@pieter_example", name: "", off: false)
        #expect(e.isEmpty)
        #expect(SummaryExclusions.menuTitle(off: false, "X posts") == "Turn off summaries for X posts")
        #expect(SummaryExclusions.menuTitle(off: true, "@pieter_example") == "Turn on summaries for @pieter_example")
    }

    @Test func ownContentNeedsTheFullName() {
        #expect(OwnContent.isOwner(["Rowan Vale"], owner: "Rowan Vale"))
        #expect(OwnContent.isOwner(["rowan vale's notes"], owner: "Rowan Vale"))
        #expect(OwnContent.isOwner(["Blog — Rówan Vale"], owner: "Rowan Vale"), "accents folded")
        #expect(!OwnContent.isOwner(["Rowan Smith", "Vale Daily"], owner: "Rowan Vale"))
        #expect(!OwnContent.isOwner(["Rowan's links"], owner: "Rowan Vale"), "a first name alone is not enough")
        #expect(OwnContent.isOwner(["Rowan"], owner: "Rowan") && !OwnContent.isOwner(["Rowan Smith"], owner: "Rowan"))
        #expect(!OwnContent.isOwner(["Rowan Vale"], owner: nil) && !OwnContent.isOwner(["Rowan Vale"], owner: "  "))
    }
}
