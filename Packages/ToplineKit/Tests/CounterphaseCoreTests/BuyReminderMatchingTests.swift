// Buy-reminder retailer matching (0.1.2): a shop qualifies only on the product itself, never on email boilerplate.
// Regression: "Buy contact lenses" once matched a nursery app's "Contact us" footer. Synthetic senders only.

import Foundation
import Testing
import CounterphaseCore

@Suite struct BuyReminderMatchingTests {
    let uk = Locale(identifier: "en_GB")

    let nursery = OrderHistoryHint(merchant: "Famly", domain: "famly.co",
                                   text: "New photos from today. Contact us any time. Emergency contact details updated.",
                                   subject: "Your account update from the nursery")
    let lensShop = OrderHistoryHint(merchant: "Vision Direct", domain: "visiondirect.co.uk",
                                    text: "Thanks for shopping with us.", subject: "Your order has shipped")
    let lenstore = OrderHistoryHint(merchant: "Lenstore", domain: "lenstore.co.uk",
                                    text: "Contact us if anything is wrong.", subject: "Order 9910 dispatched")

    @Test func contactLensesPickTheLensShopOverAContactUsFooter() throws {
        for history in [[nursery, lensShop], [lensShop, nursery], [nursery, lenstore], [lenstore, nursery]] {
            let link = try #require(BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: history, locale: uk))
            #expect(link.matchedHistory)
            #expect(link.label != "Famly")
            #expect(link.url.host != "famly.co")
        }
    }

    @Test func onlyTheNurseryFallsBackToTheDefaultRetailer() throws {
        let link = try #require(BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: [nursery], locale: uk))
        #expect(!link.matchedHistory)
        #expect(link.label == "Amazon UK")
        #expect(link.url.host == "www.amazon.co.uk")
    }

    @Test func genericWordsNeverQualifyAlone() {
        let hint = OrderHistoryHint(merchant: "Acme Utilities", domain: "acme.example",
                                    text: "Order confirmation number 42. Contact support. Delivery date and time.",
                                    subject: "Your account receipt")
        #expect(BuyReminderMatcher.historyScore(tokens: ["contact", "lenses"], hint: hint) == nil)
        #expect(BuyReminderMatcher.historyScore(tokens: ["coffee", "beans"], hint: hint) == nil)
        // A body-only mention of one of two product words is not enough.
        let half = OrderHistoryHint(merchant: "Bakery", domain: "bakery.example", text: "Fresh coffee cake today", subject: "")
        #expect(BuyReminderMatcher.historyScore(tokens: ["coffee", "beans"], hint: half) == nil)
    }

    @Test func merchantAndSubjectOutweighBodyText() throws {
        let bodyOnly = OrderHistoryHint(merchant: "Big Market", domain: "bigmarket.example",
                                        text: "Your basket: contact lenses, bread, milk", subject: "Receipt")
        let named = OrderHistoryHint(merchant: "Lens Hub", domain: "lenshub.example",
                                     text: "", subject: "Your contact lenses are on the way")
        let link = try #require(BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: [bodyOnly, named], locale: uk))
        #expect(link.label == "Lens Hub")
        let a = try #require(BuyReminderMatcher.historyScore(tokens: ["contact", "lenses"], hint: bodyOnly))
        let b = try #require(BuyReminderMatcher.historyScore(tokens: ["contact", "lenses"], hint: named))
        #expect(b > a)
    }

    @Test func lensesStemToAnOpticianName() throws {
        let optician = OrderHistoryHint(merchant: "High Street Opticians", domain: "opticians.example", text: "", subject: "Collection ready")
        let link = try #require(BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: [nursery, optician], locale: uk))
        #expect(link.label == "High Street Opticians")
        #expect(BuyReminderMatcher.stems("lenses").contains("lens"))
        #expect(BuyReminderMatcher.stems("batteries").contains("battery"))
        #expect(BuyReminderMatcher.stems("beans").contains("bean"))
    }

    @Test func bodyWordsMatchOnlyAtTheStartOfAWord() {
        let hint = OrderHistoryHint(merchant: "Hat Shop", domain: "hats.example", text: "Your new beanie", subject: "")
        #expect(BuyReminderMatcher.historyScore(tokens: ["bean"], hint: hint) != nil, "prefix match is allowed")
        let mid = OrderHistoryHint(merchant: "Hat Shop", domain: "hats.example", text: "Caribbean cruise deals", subject: "")
        #expect(BuyReminderMatcher.historyScore(tokens: ["bean"], hint: mid) == nil, "never in the middle of a word")
    }

    @Test func longerQueriesNeedAStrongMajority() {
        let hint = OrderHistoryHint(merchant: "Roastery", domain: "roastery.example",
                                    text: "", subject: "Your Ethiopian coffee beans have shipped")
        #expect(BuyReminderMatcher.historyScore(tokens: ["ethiopian", "coffee", "beans"], hint: hint) != nil)
        #expect(BuyReminderMatcher.historyScore(tokens: ["ethiopian", "decaf", "filter"], hint: hint) == nil, "1 of 3 is not enough")
    }
}
