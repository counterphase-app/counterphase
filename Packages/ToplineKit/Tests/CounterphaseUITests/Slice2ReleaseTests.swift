// Tests for 0.1.1 Slice 2 additions: Buy-reminder retailer links, Signed-in sites store, and Mail multi-select.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseUI

@MainActor @Suite struct Slice2ReleaseTests {

    // MARK: 1. Buy-reminder retailer links (100% local-first)

    @Test func buyReminderExtractsProductQueriesAcrossLanguages() {
        #expect(BuyReminderMatcher.query(from: "Buy contact lenses") == "contact lenses")
        #expect(BuyReminderMatcher.query(from: "Reorder coffee beans today") == "coffee beans")
        #expect(BuyReminderMatcher.query(from: "Acheter du café") == "café")
        #expect(BuyReminderMatcher.query(from: "Kaffeebohnen bestellen") == "Kaffeebohnen")
        // Non-purchase or vague reminders return nil.
        #expect(BuyReminderMatcher.query(from: "Call mum on Friday") == nil)
        #expect(BuyReminderMatcher.query(from: "Pick up Alex from school") == nil)
        #expect(BuyReminderMatcher.query(from: "Buy it") == nil)
        #expect(BuyReminderMatcher.query(from: "Buy groceries") == nil)
    }

    @Test func buyReminderPrefersLocalOrderHistoryThenFallsBackToLocaleRetailer() {
        let history = [
            OrderHistoryHint(merchant: "Vision Direct", domain: "visiondirect.co.uk",
                             text: "Your order of Dailies Total 1 contact lenses has dispatched")
        ]
        let uk = Locale(identifier: "en_GB")
        let matched = BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: history, locale: uk)
        #expect(matched?.label == "Vision Direct")
        #expect(matched?.matchedHistory == true)
        #expect(matched?.url.absoluteString == "https://visiondirect.co.uk")

        let fallback = BuyReminderMatcher.resolve(title: "Order USB-C cable", orderHistory: history, locale: uk)
        #expect(fallback?.label == "Amazon UK")
        #expect(fallback?.matchedHistory == false)
        #expect(fallback?.url.host == "www.amazon.co.uk")

        let fr = Locale(identifier: "fr_FR")
        let frFallback = BuyReminderMatcher.resolve(title: "Acheter filtre à eau", orderHistory: [], locale: fr)
        #expect(frFallback?.label == "Amazon FR")
        #expect(frFallback?.url.host == "www.amazon.fr")

        // Singular/stem match against merchant domain ("lenses" -> "lens" in lenstore.co.uk)
        let stemHistory = [
            OrderHistoryHint(merchant: "Lenstore", domain: "lenstore.co.uk", text: "Your order #9910 has dispatched")
        ]
        let stemMatch = BuyReminderMatcher.resolve(title: "Buy contact lenses", orderHistory: stemHistory, locale: uk)
        #expect(stemMatch?.label == "Lenstore")
        #expect(stemMatch?.matchedHistory == true)
        #expect(stemMatch?.url.absoluteString == "https://lenstore.co.uk")
    }

    @Test func glanceChipsReorderByDragAndDropWithinSection() {
        let hk = BriefChipSpec(.worldClock, label: "HK", zone: "Asia/Hong_Kong")
        let syd = BriefChipSpec(.worldClock, label: "Sydney", zone: "Australia/Sydney")
        let nyc = BriefChipSpec(.worldClock, label: "NYC", zone: "America/New_York")
        var chips = [hk, syd, nyc]
        BriefChipPlacement.reorder(nyc.id, to: hk.id, in: &chips)
        #expect(chips.map(\.id) == [nyc.id, hk.id, syd.id])
        BriefChipPlacement.reorder(nyc.id, to: syd.id, in: &chips)
        #expect(chips.map(\.id) == [hk.id, syd.id, nyc.id])
    }

    // MARK: 2. Signed-in sites store

    @Test func signedInSitesStoreNormalisesHostsAndProducesStableIsolatedIDs() {
        let suite = "counterphase.test.signedInSites.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        let store = SignedInSitesStore(defaults: defaults)
        let url = URL(string: "https://www.economist.com/leaders/2026/12/08")!
        #expect(!store.isEnabled(for: url))

        store.enable(for: url)
        #expect(store.isEnabled(for: url))
        #expect(store.isEnabled(host: "economist.com"))
        #expect(SignedInSitesStore.storeIdentifier(for: "www.economist.com")
                == SignedInSitesStore.storeIdentifier(for: "economist.com"))
        #expect(SignedInSitesStore.storeIdentifier(for: "economist.com")
                != SignedInSitesStore.storeIdentifier(for: "ft.com"))

        // Persists across reload.
        let reloaded = SignedInSitesStore(defaults: defaults)
        #expect(reloaded.isEnabled(for: url))

        reloaded.disable(for: url)
        #expect(!reloaded.isEnabled(for: url))
    }

    // MARK: 3. Mail multi-select & bulk triage

    @Test func mailMultiSelectTogglesWithCommandAndClearsOnNormalClick() {
        let m = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        let mailRows = m.rows.filter { $0.item != nil }
        guard mailRows.count >= 2, let firstID = mailRows[0].item?.id, let secondID = mailRows[1].item?.id else {
            Issue.record("Expected at least two mail rows in fixtures")
            return
        }
        m.handleRowClick(mailRows[0], command: false, shift: false)
        #expect(m.multiSelectedIDs.isEmpty)

        m.handleRowClick(mailRows[1], command: true, shift: false)
        #expect(m.multiSelectedIDs == [firstID, secondID])

        // Toggling off removes it.
        m.handleRowClick(mailRows[1], command: true, shift: false)
        #expect(m.multiSelectedIDs == [firstID])

        // Normal click clears multi-selection.
        m.handleRowClick(mailRows[0], command: false, shift: false)
        #expect(m.multiSelectedIDs.isEmpty)
    }

    // MARK: 4. Auto-suggest Subject & Calmness caps

    @Test func subjectSuggesterDistillsCleanSubjectFromBody() {
        let body = """
        Hi Kyle,

        I just wanted to share my new Mac app and get your feedback on the design.

        Thanks,
        Marc
        """
        let s = SubjectSuggester.suggest(from: body)
        #expect(s == "Share my new Mac app and get")
        #expect(SubjectSuggester.suggest(from: "Too short") == nil)
    }

    @Test func feedCalmnessScalesMailAndFeedCapsMonotonically() {
        #expect(FeedCalmness.calm.mailCaps.newCards < FeedCalmness.balanced.mailCaps.newCards)
        #expect(FeedCalmness.balanced.mailCaps.newCards < FeedCalmness.showMore.mailCaps.newCards)
        #expect(FeedCalmness.calm.feedCaps.newCards < FeedCalmness.balanced.feedCaps.newCards)
        #expect(FeedCalmness.balanced.feedCaps.newCards < FeedCalmness.showMore.feedCaps.newCards)
    }
}
