// Slice F: model-derived rules preview interpreted effect, target and scope before saving;
// newly inferred targets (`new_targets`) require explicit user selection.

import Foundation
import Testing
@testable import CounterphaseCore
@testable import CounterphaseStore
@testable import CounterphaseUI

@MainActor
@Suite struct RulePreviewTests {
    private static let now = Date(timeIntervalSince1970: 1_796_120_000)

    private struct FixedParser: RuleParsing {
        var result: RuleParseResult
        func available() async -> Bool { true }
        func parse(sentence: String, effect: RuleEffect, destination: RuleDestination, targets: [RuleTarget], lists: [String]) async -> RuleParseResult {
            result
        }
    }

    private func makeCenter(_ result: RuleParseResult) async throws -> FeedbackCenter {
        let db = try CounterphaseStore.inMemory()
        let center = FeedbackCenter(store: KnowledgeStore(db.db))
        center.now = { Self.now }
        center.parser = FixedParser(result: result)
        try await Task.sleep(for: .milliseconds(20))
        return center
    }

    private func subject() -> RuleSubject {
        let item = SocialItem(
            id: 1, feedID: 1, creator: "Ada", title: "Solar microgrids",
            link: URL(string: "https://example.org/solar"),
            published: Self.now, text: "", kind: .blog, seen: false, gist: ""
        )
        var copy = item
        copy.sourceTitle = "Grid Journal"
        copy.label = "Energy"
        return copy.ruleSubject()
    }

    @Test func ruleParseKeepsNewTargetsSeparateFromKnownChips() throws {
        let known = [RuleTarget(.source, key: "grid", label: "Grid Journal")]
        let json = """
        {"effect":"never","targets":["t1"],"new_targets":[{"kind":"topic","label":"banking"}],"condition":"always","list":"","fallback":"usual","sure":true,"alternatives":[]}
        """
        let parsed = try #require(RuleParsePrompt.parse(json, targets: known, destination: .feeds))
        #expect(parsed.targets == known)
        #expect(parsed.inferredTargets == [RuleTarget(.topic, key: "banking", label: "banking")])
    }

    /// Marc, 7 December 2026: a clear reading on the item's own chips applies at once with Undo (no preview step);
    /// the sentence is written by code from the saved rule, and Undo leaves the store clean.
    @Test func aClearReadingAppliesAtOnceAndUndoLeavesStoreClean() async throws {
        let s = subject()
        let source = try #require(s.chips.first { $0.kind == .source })
        let center = try await makeCenter(.rule(RuleParse(effect: .never, targets: [source])))

        center.compose(on: s, anchor: "feed:1")
        center.setText("never show Grid Journal")
        await center.submitText()

        #expect(center.bar?.ask == nil)
        #expect(center.rules.count == 1 && center.rules[0].effect == .never && center.rules[0].targets == [source])
        #expect(center.bar?.heard == .understood("Grid Journal is hidden in Feeds and on the Brief."))

        center.undo()
        #expect(center.rules.isEmpty, "Undo writes nothing back")
    }

    @Test func newlyInferredTargetsAreNotSavedWithoutExplicitSelection() async throws {
        let s = subject()
        let poisoned = RuleTarget(.source, key: "bank", label: "My Bank")
        let center = try await makeCenter(.rule(RuleParse(effect: .never, targets: [], inferredTargets: [poisoned])))

        center.compose(on: s, anchor: "feed:1")
        center.setText("hide spam")
        await center.submitText()

        // 7 December 2026: no preview with a disabled Save. A source named only in words is a one-click chip, never
        // saved unasked; the bar says how to apply it.
        #expect(center.bar?.ask == nil)
        #expect(center.rules.isEmpty, "a source named only in words is not saved unasked")
        #expect(center.bar?.suggested == [poisoned])
        #expect(center.bar?.heard == .unsure)
        #expect(center.bar?.note.contains("My Bank") == true)

        // One click on the suggestion saves it, with the sentence.
        center.applySuggested(poisoned)
        #expect(center.rules.count == 1 && center.rules[0].targets == [poisoned])
        if case .understood = center.bar?.heard {} else { Issue.record("expected an understood sentence") }
    }
}
