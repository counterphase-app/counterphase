// 0.1.2 Feeds, Mail & Brief UX: organisation modes, the grouping helper, Trending's setting and calmness for the Brief.
// Synthetic values only; each test uses its own UserDefaults suite.

import Testing
import Foundation
import CounterphaseCore

@Suite struct ListOrganizationTests {
    struct Row { var id: Int; var who: String?; var at: Int }

    private func suite() throws -> UserDefaults {
        try #require(UserDefaults(suiteName: "list-organization-\(UUID().uuidString)"))
    }

    @Test func groupsAreNewestFirstWithOtherLast() {
        let rows = [Row(id: 1, who: "Ana", at: 10), Row(id: 2, who: nil, at: 50), Row(id: 3, who: "ana ", at: 30),
                    Row(id: 4, who: "Ben", at: 20), Row(id: 5, who: "  ", at: 5)]
        let groups = OrganizedGroups.group(rows, name: \.who, date: \.at, tie: \.id)
        #expect(groups.map(\.label) == ["ana", "Ben", "Other"])
        #expect(groups[0].items.map(\.id) == [3, 1])          // newest first inside, case-insensitive key
        #expect(groups[2].key == OrganizedGroups.otherKey)
        #expect(groups[2].items.map(\.id) == [2, 5])          // Other last even though it holds the newest item
    }

    @Test func accentsAndCaseShareAGroupAndTiesAreStable() {
        let rows = [Row(id: 1, who: "Café", at: 10), Row(id: 2, who: "cafe", at: 10)]
        let groups = OrganizedGroups.group(rows, name: \.who, date: \.at, tie: \.id)
        #expect(groups.count == 1)
        #expect(groups[0].items.map(\.id) == [2, 1])
        #expect(OrganizedGroups.group([Row](), name: \.who, date: \.at, tie: \.id).isEmpty)
    }

    @Test func organisationModeDefaultsAndIsRemembered() throws {
        let d = try suite()
        #expect(FeedOrganizationMode.load(forKey: FeedOrganizationMode.feedsKey, defaults: d) == .importantRecent)
        FeedOrganizationMode.save(.byTopic, forKey: FeedOrganizationMode.feedsKey, defaults: d)
        MailOrganizationMode.save(.byAuthor, forKey: MailOrganizationMode.mailKey, defaults: d)
        #expect(FeedOrganizationMode.load(forKey: FeedOrganizationMode.feedsKey, defaults: d) == .byTopic)
        #expect(MailOrganizationMode.load(forKey: MailOrganizationMode.mailKey, defaults: d) == .byAuthor)
        d.set("nonsense", forKey: FeedOrganizationMode.feedsKey)
        #expect(FeedOrganizationMode.load(forKey: FeedOrganizationMode.feedsKey, defaults: d) == .importantRecent)
        #expect(FeedOrganizationMode.byAuthor.mailLabel == "By sender")
        #expect(FeedOrganizationMode.byTopic.mailLabel == FeedOrganizationMode.byTopic.label)
        #expect(Set(FeedOrganizationMode.allCases.map(\.label)).count == 3)
    }

    @Test func trendingIsShownUntilHidden() throws {
        let d = try suite()
        #expect(FeedTrendingSettings.isShown(d))
        FeedTrendingSettings.set(false, d)
        #expect(!FeedTrendingSettings.isShown(d))
        FeedTrendingSettings.set(true, d)
        #expect(FeedTrendingSettings.isShown(d))
    }

    @Test func briefCapsFollowCalmness() {
        let base = BriefPicks.caps
        #expect(FeedCalmness.balanced.briefCaps(base) == base)
        let calm = FeedCalmness.calm.briefCaps(base), more = FeedCalmness.showMore.briefCaps(base)
        for name in ["mail", "feeds", "reminders"] {
            #expect(calm[name]! == max(1, base[name]! - 1))
            #expect(more[name]! == base[name]! * 2)
        }
        // Events and agents are never trimmed or padded.
        #expect(calm["events"] == base["events"] && more["agents"] == base["agents"])
        #expect(FeedCalmness.calm.briefCaps(["mail": 1])["mail"] == 1)
    }

    @Test func feedsTierCapKeepsBalancedAtFive() throws {
        #expect(FeedCalmness.balanced.feedTierCap == 5)
        #expect(FeedCalmness.calm.feedTierCap < 5 && FeedCalmness.showMore.feedTierCap > 5)
        #expect(FeedCalmness.calm.feedSourceCap == 1)
        #expect(FeedCalmness.balanced.feedSourceCap == 2)
        #expect(FeedCalmness.showMore.feedSourceCap > FeedCalmness.balanced.feedSourceCap)
        let d = try suite()
        FeedCalmness.save(.calm, forKey: FeedCalmness.briefKey, defaults: d)
        #expect(FeedCalmness.load(forKey: FeedCalmness.briefKey, defaults: d) == .calm)
        #expect(FeedCalmness.load(forKey: FeedCalmness.mailKey, defaults: d) == .balanced)
        #expect(FeedCalmness.calm.description(forKey: FeedCalmness.mailKey) == FeedCalmness.calm.mailDescription)
        #expect(FeedCalmness.calm.description(forKey: FeedCalmness.briefKey) == FeedCalmness.calm.briefDescription)
        #expect(FeedCalmness.calm.description(forKey: FeedCalmness.feedsKey) == FeedCalmness.calm.feedsDescription)
    }
}
