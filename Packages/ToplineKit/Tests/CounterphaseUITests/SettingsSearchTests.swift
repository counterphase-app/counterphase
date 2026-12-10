// Settings search (SettingsIndex.swift): matching, speed, the jump, and that every indexed setting is drawn by a
// Settings view with `.settingAnchor(id)`, so the index cannot drift from the rows.

import Testing
import Foundation
@testable import CounterphaseUI

@Suite struct SettingsSearchTests {
    private func top(_ query: String) -> String? { SettingsIndex.search(query).first?.entry.id }
    private func ids(_ query: String) -> [String] { SettingsIndex.search(query).map(\.entry.id) }

    // MARK: The index

    @Test func theIndexIsBigEnoughAndItsIdsAreUnique() {
        let all = SettingsIndex.entries.map(\.id)
        #expect(all.count >= 60)
        #expect(Set(all).count == all.count, "duplicate ids: \(Dictionary(grouping: all, by: { $0 }).filter { $1.count > 1 }.keys.sorted())")
        // Every sidebar pane has its own entry and at least one setting.
        for pane in SettingsPane.sidebarPanes {
            #expect(SettingsIndex.entry("pane.\(pane.rawValue)")?.pane == pane)
            #expect(SettingsIndex.entries.filter { $0.pane == pane }.count >= 3, "\(pane)")
        }
        // Entries live in sidebar panes, and Feeds & Podcasts sections only in Feeds & Podcasts.
        for e in SettingsIndex.entries {
            #expect(SettingsPane.sidebarPanes.contains(e.pane), "\(e.id)")
            #expect(e.section == nil || e.pane == .social, "\(e.id)")
            #expect(e.section.map { OutThereSection.visible.contains($0) } ?? true, "\(e.id) is in a hidden section")
        }
    }

    // MARK: Matching

    @Test func anExactTitleFindsItsSetting() {
        #expect(top("Mark read when I open a mail") == "mail.markReadOnOpen")
        #expect(top("undo send") == "mail.undoSend")
        #expect(top("Dark style") == "appearance.darkStyle")
        #expect(top("TRAVEL TIMES") == "brief.travel", "case does not matter")
        #expect(top("Default alert for new events") == "brief.defaultEventAlert")
        #expect(top("event alert") == "brief.defaultEventAlert")
    }

    @Test func synonymsFindTheSetting() {
        #expect(top("unread") == "mail.markReadOnOpen")
        #expect(top("pomodoro") == "appearance.focusTimer")
        #expect(top("todoist") == "section.tasks")
        #expect(top("wipe") == "privacy.deleteAll")
        #expect(top("toml") == "privacy.config")
    }

    @Test func podcastSearchesOpenThePodcastsSection() {
        for q in ["podcasts", "import podcasts", "apple podcasts", "overcast", "spotify", "pocket casts"] {
            let hit = SettingsIndex.search(q).first?.entry
            #expect(hit?.section == .podcasts, "\(q) → \(hit?.id ?? "nothing")")
        }
        #expect(top("import podcasts") == "social.importPodcasts")
        #expect(top("spotify") == "social.importPodcasts")
        #expect(top("find a podcast") == "social.findPodcast")
    }

    @Test func britishAndAmericanSpellingsBothWork() {
        for q in ["favourite", "favorite", "Favourite", "FAVORITE"] { #expect(top(q) == "pane.favourites", "\(q)") }
        #expect(ids("colour") == ids("color"))
        #expect(ids("colour").contains("appearance.darkStyle"))
        #expect(top("summarize") == "social.summaries")
        #expect(top("summarise") == "social.summaries")
        #expect(ids("organize") == ids("organise"))
        #expect(SettingsSearchFold.words("Favourite colour, organised & summarized") == ["favorite", "color", "organised", "summarised"])
    }

    @Test func oneLetterOutStillFinds() {
        #expect(top("favroite") == "pane.favourites", "two letters swapped")
        #expect(top("dication") == "section.dictation", "a letter missing")
        #expect(top("signiture") == "mail.signature", "a letter changed")
        #expect(top("weatherr") == "brief.weather", "a letter extra")
        // Short words are not stretched: "zzz" finds nothing, nor does a word two letters out.
        #expect(ids("zzz").isEmpty)
        #expect(ids("fvaroite").isEmpty)
    }

    @Test func everyWordMustMatch() {
        #expect(top("archive reply") == "mail.archiveAfterReply")
        #expect(top("weather day") == "brief.agendaWeather")
        #expect(top("grok replies") == "social.grokReplies")
        #expect(ids("archive podcast").isEmpty)
    }

    @Test func anEmptyQueryFindsNothingAndEveryPaneMatches() {
        #expect(ids("").isEmpty)
        #expect(ids("   ").isEmpty)
        #expect(SettingsPane.sidebarPanes.allSatisfy { $0.matches("") })
    }

    @Test func resultsAreCappedAndGroupedByPane() {
        let hits = SettingsIndex.search("mail")
        #expect(hits.count == 12)
        let drawn = SettingsIndex.drawnOrder(hits)
        #expect(Set(drawn) == Set(hits))
        #expect(drawn.first == hits.first, "the best hit is drawn first, so it is selected as you type")
        // Each pane appears as one run.
        let panes = drawn.map(\.entry.pane)
        let runs = zip(panes, panes.dropFirst()).filter { $0 != $1 }.count + 1
        #expect(runs == Set(panes).count)
    }

    @Test func aPaneMatchesItsTitleOrTheSettingsItHosts() {
        #expect(SettingsPane.mail.matches("mail"))
        #expect(SettingsPane.mail.matches("undo"))
        #expect(SettingsPane.taught.matches("favorite"))
        #expect(SettingsPane.models.matches("parakeet"))
        #expect(!SettingsPane.privacy.matches("parakeet"))
        #expect(SettingsPane.usage.matches("tokens"), "a deep-link pane matches through the pane that hosts it")
    }

    // MARK: Speed

    /// Under 5 ms a search across the whole index, even in a debug build, including the slowest kind: words that
    /// match nothing, so every entry is retried one letter out. The median of each query is checked (a single sample
    /// can be held up by the scheduler), and so is the average of all of them.
    @Test func searchIsInstant() {
        _ = SettingsIndex.search("warm up")
        let queries = ["f", "fa", "fav", "favo", "favou", "favourite", "favroite people", "mark read", "dication", "zzzz qqqq",
                       "colour", "archive after reply", "x", "summarize", "the", "a"]
        let clock = ContinuousClock()
        var total = Duration.zero
        for q in queries {
            var runs: [Duration] = []
            for _ in 0..<21 { runs.append(clock.measure { _ = SettingsIndex.search(q) }) }
            total += runs.reduce(.zero, +)
            let median = runs.sorted()[runs.count / 2]
            #expect(median < .milliseconds(5), "\(q): \(median)")
        }
        let average = total / (21 * queries.count)
        #expect(average < .milliseconds(5), "average \(average)")
    }

    // MARK: The jump

    @MainActor @Test func aJumpOpensThePaneSectionAndGroupAndFocusesTheRow() async throws {
        let h = try await OnboardingSnapshotTests.populatedSettings()
        let m = h.model
        m.pane = .mail

        #expect(m.jump(to: "social.grokReplies"))
        #expect(m.pane == .social)
        #expect(m.outThere.section == .grok)
        #expect(m.focus?.id == "social.grokReplies")
        let first = try #require(m.focus?.token)

        #expect(m.jump(to: "social.importPodcasts"))
        #expect(m.outThere.section == .podcasts)

        #expect(m.jump(to: "social.mutes"))
        #expect(m.outThere.section == nil, "a top-level Feeds & Podcasts row closes the open section")
        #expect(m.focus?.token != first, "each jump has a fresh token, so the same row can tint again")

        #expect(m.jump(to: "privacy.config"))
        #expect(m.pane == .privacy)
        #expect(m.revealed.contains("privacy.config"))
        #expect(m.focus?.id == "privacy.config")

        #expect(!m.jump(to: "no.such.setting"))
        #expect(m.focus?.id == "privacy.config")
    }

    // MARK: Drift

    /// Every indexed id is drawn by a view with `.settingAnchor("<id>")`, and every literal anchor is in the index.
    @Test func everyIndexedSettingIsAnchoredInTheViews() throws {
        let sources = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/CounterphaseUI")
        let files = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var anchored: Set<String> = []
        let pattern = /\.settingAnchor\("([^"]+)"\)/
        for case let url as URL in files where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for m in text.matches(of: pattern) { anchored.insert(String(m.1)) }
        }
        let indexed = Set(SettingsIndex.entries.map(\.id))
        #expect(indexed.subtracting(anchored).isEmpty, "indexed but not drawn: \(indexed.subtracting(anchored).sorted())")
        #expect(anchored.subtracting(indexed).isEmpty, "drawn but not indexed: \(anchored.subtracting(indexed).sorted())")
        // The ids deep links scroll to ("section.<pane>") are anchors too.
        for pane in SettingsPane.allCases where pane != pane.sidebarPane && pane != .reading {
            #expect(anchored.contains("section.\(pane.rawValue)"), "\(pane)")
        }
    }
}
