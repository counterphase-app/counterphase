// archivedOrderHints keeps subjects apart from bodies, so the buy-reminder matcher can trust a subject over a footer.
// Synthetic senders only.

import CounterphaseCore
import Foundation
import GRDB
import Testing
@testable import CounterphaseStore

@Suite struct ArchivedOrderHintsTests {
    @Test func subjectsAndSnippetsStaySeparateAndGroupByDomain() throws {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { db in
            func add(_ id: Int64, _ name: String, _ addr: String, _ subject: String, _ snippet: String, ts: Int64) throws {
                try db.execute(sql: """
                    INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, snippet)
                    VALUES (?, ?, 'icloud', ?, ?, ?, ?, ?)
                    """, arguments: [id, "m\(id)@example.org", ts, name, addr, subject, snippet])
            }
            try add(1, "Lens Shop", "orders@lenshop.example.co.uk", "Your order of contact lenses", "Contact us any time", ts: 200)
            try add(2, "Lens Shop", "orders@lenshop.example.co.uk", "Order dispatched", "Tracking inside", ts: 100)
            try add(3, "Friend", "friend@gmail.com", "Your order of pizza", "lol", ts: 300)
        }
        let hints = try store.archivedOrderHints()
        #expect(hints.count == 1, "webmail senders are never retailers")
        let h = try #require(hints.first)
        #expect(h.domain == "example.co.uk")
        #expect(h.subject.contains("contact lenses") && h.subject.contains("Order dispatched"))
        #expect(!h.text.contains("contact lenses") && h.text.contains("Contact us") && h.text.contains("Tracking"))
    }

    @Test func decodesAppleHideMyEmailRelayAddressesForRetailers() throws {
        let store = try CounterphaseStore.inMemory()
        try store.db.write { db in
            func add(_ id: Int64, _ name: String, _ addr: String, _ subject: String, ts: Int64) throws {
                try db.execute(sql: """
                    INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, snippet)
                    VALUES (?, ?, 'icloud', ?, ?, ?, ?, '')
                    """, arguments: [id, "m\(id)@example.org", ts, name, addr, subject])
            }
            try add(10, "Lens Store", "news_at_e_lensstore_com_abc12345_def67890@icloud.com", "Reorder your contact lenses today", ts: 300)
            try add(11, "Optician UK", "orders_at_optician_co_uk_xyz98765_11223344@icloud.com", "Your order of daily lenses", ts: 200)
            try add(12, "Friend", "alice@icloud.com", "Order pizza tonight?", ts: 400)
        }
        let hints = try store.archivedOrderHints()
        #expect(hints.count == 2, "plain icloud.com is ignored; Hide My Email shop relays are decoded")
        #expect(hints.map(\.domain) == ["lensstore.com", "optician.co.uk"])
        let link = BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: hints, locale: Locale(identifier: "en_GB"))
        #expect(link?.matchedHistory == true)
        #expect(link?.label == "Lens Store")
        #expect(link?.url.host(percentEncoded: false) == "lensstore.com")
    }

    @Test func ordinaryICloudAddressesHoldingAtAreNotRelays() {
        #expect(CounterphaseStore.retailerDomain(from: "meet_me_at_the_shop@icloud.com") == nil)
        #expect(CounterphaseStore.retailerDomain(from: "lunch_at_cafe_com@icloud.com") == nil)
        #expect(CounterphaseStore.retailerDomain(from: "news_at_e_lensstore_com_abc12345_def67890@icloud.com") == "lensstore.com")
        #expect(CounterphaseStore.retailerDomain(from: "orders_at_optician_co_uk_xyz98765_11223344@icloud.com") == "optician.co.uk")
        #expect(CounterphaseStore.retailerDomain(from: "abc123@privaterelay.appleid.com") == nil)
    }
}
