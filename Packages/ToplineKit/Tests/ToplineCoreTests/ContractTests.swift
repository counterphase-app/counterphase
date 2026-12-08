import Foundation
import Testing
@testable import ToplineCore

@Suite struct ContractTests {
    @Test func itemIDIsDeterministic() {
        let a = ItemID(source: "mail.icloud", externalID: "<abc@example.com>")
        let b = ItemID(source: "mail.icloud", externalID: "<abc@example.com>")
        #expect(a == b)
        #expect(a.rawValue == "mail.icloud|<abc@example.com>")
    }

    @Test func itemRoundTripsThroughJSON() throws {
        let item = Item(source: "rss.default", sourceKind: .rss, kind: .article, externalID: "g1",
                        title: "Title", timestamp: Date(timeIntervalSince1970: 1_000),
                        insight: ItemInsight(gist: "A **key** fact", priority: .high,
                                             chips: [ContextChip(kind: .readTime, label: "4 min", producedBy: "enricher.readTime")]))
        let decoded = try JSONDecoder().decode(Item.self, from: JSONEncoder().encode(item))
        #expect(decoded == item)
    }

    @Test func priorityOrdering() {
        #expect(Priority.unscored < .low)
        #expect(Priority.high < .urgent)
    }

    @Test func everyVerbHasARouteAndKeysAreUnique() {
        let keys = Verb.allCases.compactMap(\.defaultKey)
        #expect(Set(keys).count == keys.count)
        #expect(Verb.done.route == .upstreamFirst)
        #expect(Verb.pin.route == .upstreamFirst)
        #expect(Verb.later.route == .upstreamFirst)
        #expect(Verb.remind.route == .destination)
    }
}
