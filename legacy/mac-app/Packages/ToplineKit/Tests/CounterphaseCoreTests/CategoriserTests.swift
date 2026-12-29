import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct CategoriserGoldenTests {
    struct File: Decodable {
        struct Case: Decodable {
            let m: CategoriserInput
            let newsletter_sender: Bool
            let bulk_reasons: [String]
            let is_bulk: Bool
            let looks_personal: Bool
            let category: MailCategory
            let security: Bool
            let is_noreply: Bool
            let org_domain: String
            let domain: String
            let urgent: Bool
            let subject_key: String
        }
        let cases: [Case]
    }

    @Test func everyCaseMatchesPython() throws {
        let f = try Golden.load("categorise", as: File.self)
        #expect(f.cases.count > 400)
        for c in f.cases {
            let ev = Categoriser.bulkReasons(c.m)
            let label = "\(c.m.fromAddr ?? "") · \(c.m.subject ?? "")"
            #expect(ev == c.bulk_reasons, "\(label)")
            #expect(Categoriser.isBulk(ev) == c.is_bulk, "\(label)")
            #expect(Categoriser.looksPersonal(c.m, ev) == c.looks_personal, "\(label)")
            let (cat, sec) = Categoriser.categorise(c.m, ev, newsletterSender: c.newsletter_sender)
            #expect(cat == c.category, "\(label)")
            #expect(sec == c.security, "\(label)")
            #expect(Categoriser.isNoreply(c.m.fromAddr) == c.is_noreply, "\(label)")
            #expect(Categoriser.orgDomain(c.m.fromAddr) == c.org_domain, "\(label)")
            #expect(Categoriser.domain(c.m.fromAddr) == c.domain, "\(label)")
            #expect(Categoriser.urgent.matches(c.m.subject ?? "") == c.urgent, "\(label)")
            #expect(Pipeline.subjectKey(c.m.subject).pyEquals(c.subject_key), "\(label)")
        }
    }
}

/// Order confirmations are receipts, not notifications (owner, 4 December 2026). Invented senders.
@Suite struct CategoriserReceiptTests {
    func input(_ from: String, _ subject: String) throws -> CategoriserInput {
        var m = CategoriserInput(listId: "shop.example.co.uk")
        m.fromAddr = from; m.fromName = "Shop"; m.subject = subject
        return m
    }

    @Test func orderedAndThanksForYourOrderAreReceipts() throws {
        for (from, subject) in [("auto-confirm@shop.example.org", "Ordered: 'Large photo frame'"),
                                ("updates@shop.example.org", "Ordered: 2 items"),
                                ("hello@shop.example.org", "Thanks for your order"),
                                ("orders@shop.example.org", "Order received: 1 item")] {
            let m = try input(from, subject)
            #expect(Categoriser.categorise(m, Categoriser.bulkReasons(m)).0 == .receipt, "\(from) · \(subject)")
        }
    }

    @Test func aSaleFromTheOrdersAddressIsNotAReceipt() throws {
        let m = try input("orders@shop.example.org", "Black Friday: 30% off everything")
        #expect(Categoriser.categorise(m, Categoriser.bulkReasons(m)).0 != .receipt)
    }
}
