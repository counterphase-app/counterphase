// Multi-account mail indicators, reader receiving address, and Mail tab account filter.
// Synthetic fixtures with example.com / example.org / example.net addresses only.

import Testing
import SwiftUI
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

private struct AccountBadgeNoopSync: MailSyncing {
    func syncAll() async -> [AccountSyncReport] { [] }
}

@MainActor @Suite struct MailAccountBadgeTests {
    static let icloudAccount = MailAccount.iCloud(username: "alex@example.com", id: "icloud")
    static let gmailAccount = MailAccount.gmail(username: "alex.work@example.org", id: "gmail")
    static let outlookAccount = MailAccount.outlook(username: "alex.team@example.net", clientID: "11111111-2222-3333-4444-555555555555", id: "outlook")
    static let otherAccount = MailAccount(id: "fastmail", provider: .other, host: "imap.example.net", username: "alex@mail.example.net",
                                          folders: MailAccount.defaultFolders(.other))

    // MARK: - Badge visibility and provider mapping

    @Test func badgeIsHiddenWithZeroOrOneAccount() {
        let empty = MailAccountDirectory()
        #expect(!empty.showsBadges)
        #expect(empty.badge(for: "icloud") == nil)

        let single = MailAccountDirectory(mailAccounts: [Self.icloudAccount])
        #expect(!single.showsBadges)
        #expect(single.badge(for: "icloud") == nil, "single account must not show row badges")
        #expect(single.info(for: "icloud")?.address == "alex@example.com", "reader can still resolve the account address")
    }

    @Test func badgeResolvesConfiguredProviderAndAddressWithoutGuessingFromDomains() {
        // Custom/mismatched domains prove the provider comes strictly from MailAccount.provider, never the domain.
        let customICloud = MailAccount.iCloud(username: "alex@studio.example.com", id: "personal")
        let customGmail = MailAccount.gmail(username: "alex@company.example.org", id: "work")
        let customOther = MailAccount(id: "imap1", provider: .other, host: "imap.example.com",
                                      username: "alex@gmail.example.com", folders: MailAccount.defaultFolders(.other))
        let directory = MailAccountDirectory(mailAccounts: [customICloud, customGmail, Self.outlookAccount, customOther])

        #expect(directory.showsBadges)

        let pBadge = directory.badge(for: "personal")
        #expect(pBadge?.provider == .icloud)
        #expect(pBadge?.address == "alex@studio.example.com")

        let wBadge = directory.badge(for: "work")
        #expect(wBadge?.provider == .gmail)
        #expect(wBadge?.address == "alex@company.example.org")

        let oBadge = directory.badge(for: "outlook")
        #expect(oBadge?.provider == .outlook)
        #expect(oBadge?.address == "alex.team@example.net")

        let otherBadge = directory.badge(for: "imap1")
        #expect(otherBadge?.provider == .other, "must not guess Gmail from domain when configured as .other")
        #expect(otherBadge?.address == "alex@gmail.example.com")

        #expect(directory.badge(for: "unknown") == nil)
        #expect(directory.badge(for: "") == nil)
    }

    @Test func providerGlyphMappingCoversAllProviders() {
        #expect(MailAccountGlyph.forProvider(.icloud) == .symbol("icloud"))
        #expect(MailAccountGlyph.forProvider(.gmail) == .monogram("G"))
        #expect(MailAccountGlyph.forProvider(.outlook) == .monogram("O"))
        #expect(MailAccountGlyph.forProvider(.other) == .symbol("envelope"))

        #expect(MailAccountGlyph.providerName(.icloud) == "iCloud")
        #expect(MailAccountGlyph.providerName(.gmail) == "Gmail")
        #expect(MailAccountGlyph.providerName(.outlook) == "Outlook")
        #expect(MailAccountGlyph.providerName(.other) == "IMAP")
    }

    // MARK: - Mail reader header receiving address

    @Test func readerRecipientsIncludeReceivingAccountAddress() {
        let direct = MailRecipients.from(to: "alex@example.com", cc: nil, own: ["alex@example.com"], accountAddress: "alex@example.com")
        #expect(direct.line == "To me at alex@example.com")
        #expect(direct.full.contains("me (alex@example.com)"))

        let group = MailRecipients.from(to: "sam@example.com alex@example.com", cc: "pat@example.org",
                                        own: ["alex@example.com"], accountAddress: "alex@example.com")
        #expect(group.line == "To me at alex@example.com, sam@example.com · Cc pat@example.org")

        let ccMe = MailRecipients.from(to: "team@example.org", cc: "alex@example.com",
                                       own: ["alex@example.com"], accountAddress: "alex@example.com")
        #expect(ccMe.line == "To team@example.org · Cc me at alex@example.com")

        let mailingList = MailRecipients.from(to: "announce@example.org", cc: nil,
                                              own: ["alex@example.com"], accountAddress: "alex@example.com")
        #expect(mailingList.line == "To announce@example.org · Received at alex@example.com")
        #expect(mailingList.full.contains("Account:\nalex@example.com"))

        // If the address is already shown verbatim in To, do not repeat it.
        let literal = MailRecipients.from(to: "alex@example.com", cc: nil, own: [], accountAddress: "alex@example.com")
        #expect(literal.line == "To alex@example.com")

        // When header recipients are absent, fall back to the receiving account address.
        let fallback = MailRecipients.display(nil, accountAddress: "alex@example.com")
        #expect(fallback?.line == "Received at alex@example.com")
        #expect(MailRecipients.display(nil, accountAddress: nil) == nil)
    }

    // MARK: - Mail tab account filter

    @Test func accountFilterLimitsItemsKeepsSectionsAndResetsOnRemoval() {
        let now = Timestamp(MailFixtures.now.timeIntervalSince1970)
        let items: [MailItem] = [
            MailItem(id: 1, account: "icloud", from: "Grace Okafor", addr: "grace@example.org",
                     subject: "Class trip", ts: now - 1_200, matters: true, tier: .new),
            MailItem(id: 2, account: "gmail", from: "Maya Chen", addr: "maya@example.net",
                     subject: "Design notes", ts: now - 1_800, matters: true, tier: .new),
            MailItem(id: 3, account: "icloud", from: "Harbour Dental", addr: "clinic@example.com",
                     subject: "Appointment reminder", ts: now - 90_000, unread: false, matters: true, tier: .recent),
            MailItem(id: 4, account: "gmail", from: "Daniel Novak", addr: "daniel@example.net",
                     subject: "Re: Saturday dinner", ts: now - 95_000, unread: false, matters: true, tier: .recent),
            MailItem(id: 5, account: "icloud", from: "Weekly Ledger", addr: "news@example.com",
                     subject: "Markets wrap", ts: now - 10_000, category: .newsletter, kind: .content,
                     matters: false, tier: .held, lane: .held),
            MailItem(id: 6, account: "gmail", from: "Field Notes", addr: "notes@example.org",
                     subject: "Winter birds", ts: now - 12_000, category: .newsletter, kind: .content,
                     matters: false, tier: .held, lane: .held),
        ]

        let model = MailViewModel(items: items, actions: PreviewMailActions(), clock: MailFixtures.clock)

        // Single account: filter cannot be engaged.
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount]))
        model.setAccountFilter("icloud")
        #expect(model.accountFilter == nil)
        #expect(model.rows.compactMap(\.item).count == 4, "all visible non-group items remain shown")

        // Two accounts: filtering restricts items to Gmail while preserving section structure.
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.gmailAccount]))
        model.setAccountFilter("gmail")
        #expect(model.accountFilter == "gmail")

        let gmailSectionHeads = model.rows.compactMap { row -> MailSection? in
            if case .head(let section, _) = row.kind { return section }
            return nil
        }
        #expect(gmailSectionHeads == [.new, .recent, .held], "section structure is preserved under account filter")

        let visibleItems = model.rows.compactMap(\.item)
        #expect(!visibleItems.isEmpty)
        #expect(visibleItems.allSatisfy { $0.account == "gmail" })

        let heldItems = model.rows.compactMap(\.group).flatMap(\.items)
        #expect(heldItems.map(\.id) == [6])

        // Switching back to All accounts restores every item.
        model.setAccountFilter(nil)
        #expect(model.accountFilter == nil)
        #expect(Set(model.rows.compactMap(\.item).map(\.id)) == Set([1, 2, 3, 4]))

        // Removing the filtered account resets the filter to All accounts.
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.gmailAccount, Self.outlookAccount]))
        model.setAccountFilter("gmail")
        #expect(model.accountFilter == "gmail")
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.outlookAccount]))
        #expect(model.accountFilter == nil, "removing the filtered account resets to All")

        // Removing another account also resets the filter to All accounts.
        model.setAccountFilter("icloud")
        #expect(model.accountFilter == "icloud")
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount]))
        #expect(model.accountFilter == nil, "dropping to one account resets filter to All")
        #expect(!model.accounts.showsBadges)
    }

    @Test func restoreAccountFilterAppliesOncePerWindowAndNeverOverridesRemoval() {
        let model = MailViewModel(items: [], actions: PreviewMailActions(), clock: MailFixtures.clock)
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.gmailAccount, Self.outlookAccount]))
        model.restoreAccountFilter("gmail")
        #expect(model.accountFilter == "gmail")

        // Removing another account resets to All; a subsequent tab reappear must not resurrect the stale stored id.
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.gmailAccount]))
        #expect(model.accountFilter == nil)
        model.restoreAccountFilter("gmail")
        #expect(model.accountFilter == nil)
    }

    @Test func searchRespectsActiveAccountFilter() async {
        let now = Timestamp(MailFixtures.now.timeIntervalSince1970)
        let items: [MailItem] = [
            MailItem(id: 1, account: "icloud", from: "Grace Okafor", addr: "grace@example.org",
                     subject: "Museum plan", ts: now - 1_200, matters: true, tier: .new),
            MailItem(id: 2, account: "gmail", from: "Maya Chen", addr: "maya@example.net",
                     subject: "Museum notes", ts: now - 1_800, matters: true, tier: .new),
        ]
        let model = MailViewModel(items: items, actions: PreviewMailActions(), clock: MailFixtures.clock)
        model.searchDebounce = .zero
        model.setAccounts(MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.gmailAccount]))
        model.setAccountFilter("gmail")
        model.setSearch("museum")
        await model.pending?.value
        #expect(model.searchResults.map(\.id) == [2])

        model.setAccountFilter(nil)
        await model.pending?.value
        #expect(model.searchResults.map(\.id) == [1, 2])
    }

    // MARK: - Runtime integration

    @Test func runtimeSyncsAccountsToMailAndBriefAndResetsFilterOnRemoval() throws {
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([Self.icloudAccount, Self.gmailAccount], to: store)
        let fetched = FetchedMessage(
            header: MessageHeader(mid: "<badge-test@example.org>", account: "gmail", ts: 1_780_000_000,
                                  fromName: "Maya Chen", fromAddr: "maya@example.net",
                                  toAddrs: "alex.work@example.org sam@example.com", ccAddrs: "",
                                  subject: "Status update", snippet: "Quick check-in"),
            location: LocationKey(account: "gmail", folder: "INBOX", uidvalidity: 1, uid: 1),
            role: .inbox, flags: []
        )
        try store.record([fetched], now: 1_780_000_001)
        let msgID = try #require(try store.message(mid: "<badge-test@example.org>", account: "gmail")).id

        let recipients = try #require(try RuntimeStore(store).recipients(msgID))
        #expect(recipients.accountAddress == "alex.work@example.org")
        #expect(recipients.line == "To me at alex.work@example.org, sam@example.com")

        let cal = Calendar(identifier: .gregorian)
        let now = Date(timeIntervalSince1970: 1_780_000_000)
        let deps = RuntimeDependencies(
            store: store,
            sync: AccountBadgeNoopSync(),
            mailActions: PreviewMailActions(canSend: true),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes(), timeZone: cal.timeZone, clock: { now }),
            events: EventsSource(store: InMemoryEventStore([], permission: .notDetermined), timeZone: cal.timeZone, clock: { now }),
            classifiers: { _ in ClassifierSet(primary: RulesClassifier(), shadow: nil, name: "rules") },
            summaries: { _ in nil }
        )
        let runtime = CounterphaseRuntime(deps)
        #expect(runtime.shell.mail.accounts.showsBadges)
        #expect(runtime.shell.brief.mailAccounts.showsBadges)
        let gmailBadge = try #require(runtime.shell.mail.accounts.badge(for: "gmail"))
        #expect(gmailBadge.provider == .gmail)
        #expect(runtime.shell.brief.mailAccounts.badge(for: "icloud")?.address == "alex@example.com")

        runtime.shell.mail.setAccountFilter("gmail")
        #expect(runtime.shell.mail.accountFilter == "gmail")

        try runtime.removeAccount("gmail", credentials: nil, deleter: nil)
        #expect(runtime.shell.mail.accountFilter == nil)
        #expect(!runtime.shell.mail.accounts.showsBadges)
        #expect(!runtime.shell.brief.mailAccounts.showsBadges)
    }

    // MARK: - Offscreen render verification

    @Test(arguments: [ColorScheme.light, .dark])
    func mailAndBriefRenderWithSingleAndMultipleAccounts(_ scheme: ColorScheme) throws {
        let mail = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock,
                                 body: { MailFixtures.body($0) })
        let brief = BriefFixtures.model()
        let single = MailAccountDirectory(mailAccounts: [Self.icloudAccount])
        let multi = MailAccountDirectory(mailAccounts: [Self.icloudAccount, Self.gmailAccount, Self.outlookAccount, Self.otherAccount])

        for directory in [single, multi] {
            mail.setAccounts(directory)
            brief.mailAccounts = directory
            mail.activate("i:1")

            let mailView = MailTab(model: mail)
                .counterphaseTheme()
                .environment(\.colorScheme, scheme)
                .environment(\.apStaticRendering, true)
                .frame(width: 1120, height: 820)
            #expect(ImageRenderer(content: mailView).cgImage != nil)

            let briefView = BriefView(model: brief)
                .counterphaseTheme()
                .environment(\.colorScheme, scheme)
                .environment(\.apStaticRendering, true)
                .frame(width: 820, height: 1000)
            #expect(ImageRenderer(content: briefView).cgImage != nil)
        }
    }
}
