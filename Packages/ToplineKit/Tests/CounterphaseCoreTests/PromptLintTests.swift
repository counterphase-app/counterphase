import Foundation
import Testing
@testable import CounterphaseCore

/// Prompt lint (9 December 2026, Fable's 0.1.2 guardrails): a small model treats an example as a template, so no prompt
/// may teach a stand-in for a person ("a writer you follow"). Relationships are code's to state, with real names.
@Suite struct PromptLintTests {
    /// Every Swift source that holds a prompt: a file named for one, or one that defines a `system` prompt.
    static func promptSources() throws -> [(path: String, text: String)] {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Sources")
        let e = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var out: [(String, String)] = []
        for case let url as URL in e where url.pathExtension == "swift" && url.lastPathComponent != "OutputChecks.swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            let isPrompt = url.lastPathComponent.contains("Prompt")
                || text.contains("static func system(") || text.contains("static var system:") || text.contains("static let system")
            if isPrompt { out.append((url.path, text)) }
        }
        return out
    }

    @Test func noPromptTemplateTeachesAStandInForAPerson() throws {
        let files = try Self.promptSources()
        #expect(files.count >= 10, "the scan finds the prompt sources")
        var hits: [String] = []
        for (path, text) in files {
            for (n, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
                let code = line.trimmingCharacters(in: .whitespaces)
                guard !code.hasPrefix("//") else { continue }   // comments describe; prompts are what the model reads
                if OutputChecks.hasStandIn(String(line)) { hits.append("\(URL(fileURLWithPath: path).lastPathComponent):\(n + 1): \(code)") }
            }
        }
        #expect(hits.isEmpty, "stand-in phrasing in a prompt: \(hits.joined(separator: "\n"))")
    }

    @Test func theFeedPromptsHaveTwoConcreteExamplesAndNoStandIns() {
        for system in [FeedRelevancePrompt.system, ReadingTidyPrompt.system] {
            #expect(!OutputChecks.hasStandIn(system))
            for phrase in OutputChecks.standInPhrases { #expect(!system.lowercased().contains(phrase), "\(phrase)") }
            #expect(system.contains("The examples show form only"), "examples are marked as form, not content")
            #expect(system.contains("Jason Snell") && system.contains("Lisbon"), "two examples that differ in shape")
            #expect(system.contains("never describe a person only by how the reader relates to them"))
        }
        #expect(FeedRelevancePrompt.version == "feed-relevance-v2" && ReadingTidyPrompt.version == "reading-tidy-v2",
                "new versions, so cached reasons are made again")
    }

    /// The lint itself would have caught build 1267's examples.
    @Test func theLintCatchesTheShapesThatLeaked() {
        #expect(OutputChecks.hasStandIn("such as \"Short, and from a writer you follow\""))
        #expect(OutputChecks.hasStandIn("New Apple security research, which you follow closely"))
        #expect(OutputChecks.hasStandIn("Jason Snell on the new iPad, a writer you read"))
    }
}

@Suite struct OutputChecksTests {
    @Test func aStandInForAPersonIsCaughtInItsShapes() {
        for bad in ["From a writer you follow closely", "A new essay from an author you like", "the account that you follow posted again",
                    "Short, and from a writer whom you read", "Something someone you follow shared", "Apple research, which you follow closely",
                    "A WRITER YOU FOLLOW on tariffs"] {
            #expect(OutputChecks.failure(bad) == .standIn, "\(bad)")
            #expect(OutputChecks.accepted(bad) == "")
        }
        for good in ["Jason Snell on the new iPad", "Short, and from Six Colors", "You follow this closely: Apple security",
                     "A writer's guide to Lisbon", "Rowan Vale on why you read slowly"] {
            #expect(OutputChecks.failure(good) == nil, "\(good)")
            #expect(OutputChecks.accepted(good) == good)
        }
    }

    @Test func theOwnerInTheThirdPersonIsCaughtOnlyOnTheirOwnItems() {
        let line = "Rowan Vale built a calm reader for the Mac."
        #expect(OutputChecks.failure(line, owner: "Rowan Vale", isOwner: true) == .ownerInThirdPerson)
        #expect(OutputChecks.failure("rówan vale's notes on tea", owner: "Rowan Vale", isOwner: true) == .ownerInThirdPerson, "folded")
        #expect(OutputChecks.failure(line, owner: "Rowan Vale", isOwner: false) == nil, "someone else's post may name them")
        #expect(OutputChecks.failure("You built a calm reader for the Mac.", owner: "Rowan Vale", isOwner: true) == nil)
        #expect(OutputChecks.failure("Rowan Smith on tea", owner: "Rowan Vale", isOwner: true) == nil, "the full name, not a first name")
        #expect(OutputChecks.failure(line, owner: nil, isOwner: true) == nil && OutputChecks.failure(line, owner: " ", isOwner: true) == nil)
    }
}

@Suite struct OwnSitesTests {
    @Test func yourSitesAreParsedToBareHosts() {
        #expect(OwnContent.sites(from: "rowanvale.example, https://www.Blog.Example.org/feed.xml,  notes.example.net/") ==
                ["rowanvale.example", "blog.example.org", "notes.example.net"])
        #expect(OwnContent.sites(from: "rowanvale.example\nrowanvale.example; not a site, http://localhost") == ["rowanvale.example"])
        #expect(OwnContent.sites(from: "") == [])
    }

    @Test func anItemOnYourSiteOrASubdomainIsYours() {
        let sites = ["rowanvale.example"]
        #expect(OwnContent.isOwnSite(["https://rowanvale.example/2026/calm"], sites: sites))
        #expect(OwnContent.isOwnSite(["https://www.rowanvale.example/feed"], sites: sites))
        #expect(OwnContent.isOwnSite(["", "https://blog.rowanvale.example/rss"], sites: sites), "the feed's address counts too")
        #expect(!OwnContent.isOwnSite(["https://notrowanvale.example/x"], sites: sites), "a look-alike host is not yours")
        #expect(!OwnContent.isOwnSite(["https://rowanvale.example/x"], sites: []))
        #expect(OwnContent.isOwnSite(["https://rowanvale.example/x"], sites: ["https://www.rowanvale.example/"]), "raw entries are cleaned")
    }
}

@Suite struct BuyReminderPillHelpTests {
    @Test func theHoverSaysWhatTheLinkDoes() throws {
        let history = [OrderHistoryHint(merchant: "Vision Direct", domain: "visiondirect.co.uk", text: "",
                                        subject: "Your contact lenses have shipped")]
        let shop = try #require(BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: history,
                                                           locale: Locale(identifier: "en_GB")))
        #expect(shop.matchedHistory && shop.url.absoluteString == "https://visiondirect.co.uk")
        #expect(!shop.opensSearch)
        #expect(shop.help == "Open Vision Direct")

        let amazon = try #require(BuyReminderMatcher.resolve(title: "Buy contact lenses", locale: Locale(identifier: "en_GB")))
        #expect(amazon.opensSearch && amazon.help == "Search \"contact lenses\" on Amazon UK")

        // A past shop known only by name opens a web search: the hover still says search.
        let named = BuyReminderLink(label: "Corner Optician", url: URL(string: "https://www.google.com/search?q=Corner%20Optician%20lenses")!,
                                    query: "lenses", matchedHistory: true)
        #expect(named.opensSearch && named.help == "Search \"lenses\" on Corner Optician")
    }
}
