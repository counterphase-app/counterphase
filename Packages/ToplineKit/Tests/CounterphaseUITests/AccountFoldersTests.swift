// Settings → Accounts without the views (2 December 2026): folder groups, friendly names, the summary line, the
// connection dot, and Sent read by default on every provider (Gmail's Sent Mail switched on once for older accounts).

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseMail
@testable import CounterphaseUI

@Suite struct AccountFoldersTests {
    private func names(_ rows: [AccountFolderRow], _ group: AccountFolders.Group) -> [String] {
        rows.filter { $0.group == group }.map(\.name)
    }

    @Test func iCloudFoldersFallIntoFourGroups() {
        let rows = AccountFolders.rows(.iCloud(username: "reader@example.test"))
        #expect(names(rows, .main) == ["INBOX", "Sent Messages", "Sent", "Archive"])
        #expect(names(rows, .filed) == ["Important", "Newsletters", "Starred", "Trash/To Read"])
        #expect(names(rows, .other) == ["Archive/2025", "Archive/2026"])
        #expect(names(rows, .notByDefault) == ["Junk", "Deleted Messages"])
        #expect(!rows.contains { $0.name == "Drafts" }, "Drafts only serve replies")
        #expect(rows.map(\.group) == rows.map(\.group).sorted(), "groups in order: Main, Other folders, Not read by default")
        #expect(rows.filter { $0.group == .notByDefault }.allSatisfy { !$0.sync }, "Junk and Trash are off")
    }

    @Test func friendlyNamesAndRoleWords() {
        let rows = AccountFolders.rows(.iCloud(username: "reader@example.test"))
        func row(_ n: String) -> AccountFolderRow? { rows.first { $0.name == n } }
        #expect(row("INBOX")?.title == "Inbox" && row("INBOX")?.role == nil)
        #expect(row("Sent Messages")?.role == "what you replied to")
        #expect(row("Archive")?.role == nil && row("Archive/2025")?.title == "Archive › 2025")
        #expect(row("Trash/To Read")?.title == "Trash › To Read" && row("Trash/To Read")?.role == "to read later")
        #expect(row("Important")?.role == nil && row("Junk")?.role == nil && row("Deleted Messages")?.role == nil)

        let gmail = AccountFolders.rows(.gmail(username: "family@example.test"))
        #expect(gmail.map(\.title) == ["Inbox", "All Mail", "Sent Mail", "Spam", "Trash"])
        #expect(gmail.first { $0.name == "[Gmail]/All Mail" }?.role == "every mail, with its labels")
        #expect(AccountFolders.friendlyName("[Google Mail]/Sent Mail") == "Sent Mail")
        #expect(AccountFolders.friendlyName("inbox/Receipts") == "Inbox › Receipts")
    }

    @Test func serverFoldersJoinTheirGroupOff() {
        let a = MailAccount.iCloud(username: "reader@example.test")
        let rows = AccountFolders.rows(a, serverFolders: ["inbox", "Projects", "Spam Box", "Old Drafts", "Archive"])
        #expect(rows.filter { $0.name == "inbox" || $0.name == "INBOX" }.count == 1, "INBOX is matched without case")
        // A new account shows All folders: a filed folder the server lists is on, and only Choose can switch it.
        let projects = try! #require(rows.first { $0.name == "Projects" })
        #expect(projects.group == .filed && projects.sync && !projects.editable)
        var chosen = a
        chosen.folderChoice = .choose
        let off = try! #require(AccountFolders.rows(chosen, serverFolders: ["Projects"]).first { $0.name == "Projects" })
        #expect(!off.sync && off.editable)
        #expect(rows.first { $0.name == "Spam Box" }?.group == .notByDefault)
        #expect(!rows.contains { $0.name == "Old Drafts" })
    }

    /// Beta test, 5 December 2026: a new account listed the developer's own default folders (Archive/2025, Important…).
    @Test func aNewAccountShowsOnlyFoldersItsServerHas() {
        let server = ["INBOX", "Archive", "Sent Messages", "Drafts", "Deleted Messages", "Junk", "Receipts"]
        let a = MailAccount.iCloud(username: "reader@example.test").keepingFolders(onServer: server)
        #expect(a.folders.map(\.name) == ["INBOX", "Archive", "Junk", "Sent Messages", "Drafts", "Deleted Messages"])
        let names = AccountFolders.rows(a, serverFolders: server).map(\.name)
        #expect(!names.contains("Archive/2025") && !names.contains("Important") && !names.contains("Trash/To Read"))
        #expect(names.contains("Receipts"), "a folder the server has still shows")
        #expect(MailAccount.iCloud(username: "r@example.test").keepingFolders(onServer: []).folders.count
                == MailAccount.iCloud(username: "r@example.test").folders.count, "no listing changes nothing")
        // An account saved earlier: with this session's listing, folders the server lacks are not shown.
        let shown = AccountFolders.rows(.iCloud(username: "reader@example.test"), serverFolders: server).map(\.name)
        #expect(!shown.contains("Archive/2026") && shown.contains("INBOX"))
    }

    @Test func theSummarySaysWhatTheFeedShows() {
        // New accounts show All folders; before the first listing the count is not known yet.
        #expect(AccountFolders.summary(.iCloud(username: "reader@example.test")) == "Shows Inbox and all your folders")
        // After a listing: the filed folders the server really has (configured ones it lacks are not counted).
        #expect(AccountFolders.summary(.iCloud(username: "reader@example.test"),
                                       discovered: ["Newsletters", "Receipts", "Family", "Important", "Clubs", "Travel"])
                == "Shows Inbox and 6 folders")
        #expect(AccountFolders.summary(.gmail(username: "family@example.test"), discovered: ["Receipts"]) == "Shows Inbox and 1 folder")

        var a = MailAccount.iCloud(username: "reader@example.test")
        a.folderChoice = .inboxOnly
        #expect(AccountFolders.summary(a, discovered: ["Receipts"]) == "Shows Inbox")
        a.folderChoice = .choose
        func only(_ on: Set<String>) -> String {
            for i in a.folders.indices { a.folders[i].sync = on.contains(a.folders[i].name) }
            return AccountFolders.summary(a)
        }
        #expect(only([]) == "Shows nothing yet")
        #expect(only(["INBOX"]) == "Shows Inbox")
        #expect(only(["INBOX", "Archive"]) == "Shows Inbox", "the archive is context, never shown")
        #expect(only(["INBOX", "Newsletters"]) == "Shows Inbox and 1 folder")
        #expect(only(["INBOX", "Newsletters", "Important", "Starred"]) == "Shows Inbox and 3 folders")
        #expect(AccountFolders.summaryHelp(a) == "Shows the inbox, Important, Newsletters, Starred")
        #expect(only(["INBOX", "Sent Messages", "Newsletters"]) == "Shows Inbox and 1 folder")
        #expect(AccountFolders.summaryHelp(a) == "Shows the inbox, Newsletters. Reads Sent Messages as context")
    }

    @MainActor @Test func theChoiceShowsInTheFeedAtOnce() throws {
        let h = try SettingsHarness()
        var a = MailAccount.iCloud(username: "reader@example.test")
        a.folderChoice = .all
        try MailAccounts.save([a], to: h.store)
        try h.store.setSetting("mail.filedFolders.icloud", json: ["Newsletters", "Receipts"])
        h.model.reload()

        h.model.setFolderChoice(.inboxOnly, account: "icloud")
        #expect(try h.store.feedFolders()["icloud"] == nil)
        h.model.setFolderChoice(.all, account: "icloud")
        #expect(try h.store.feedFolders()["icloud"]?.contains("Receipts") == true)
        // Choose starts from what All folders showed; a switch then hides one folder.
        h.model.setFolderChoice(.choose, account: "icloud")
        #expect(try h.store.feedFolders()["icloud"]?.isSuperset(of: ["Newsletters", "Receipts"]) == true)
        h.model.setSync(false, folder: "Receipts", account: "icloud")
        #expect(try h.store.feedFolders()["icloud"]?.contains("Receipts") == false)
        #expect(h.model.accounts.first?.folderChoice == .choose)
    }

    @Test func filedMailWearsAFaintFolderChip() {
        var item = MailItem(id: 1, from: "Synthetic Shop", subject: "Your receipt", ts: 0)
        #expect(MailPresentation.folderChip(item) == nil, "inbox mail has no chip")
        item.folder = "Receipts/2026"
        #expect(MailPresentation.folderChip(item) == "in Receipts › 2026")
        #expect(MailPresentation.archiveRefusal(item) == nil)
        item.filedByLabel = true
        #expect(MailPresentation.archiveRefusal(item)?.contains("Gmail") == true)
    }

    // MARK: Defaults

    @Test func sentIsReadByDefaultOnEveryProviderAndJunkIsNot() {
        for a in [MailAccount.iCloud(username: "a@example.test"), .gmail(username: "b@example.test"),
                  .outlook(username: "c@example.test", clientID: "x")] {
            #expect(a.folders.filter { $0.role == .sent }.allSatisfy { $0.sync }, "\(a.provider): Sent is read")
            #expect(a.folders.filter { $0.role == .junk }.allSatisfy { !$0.sync }, "\(a.provider): Junk and Spam are not")
        }
        #expect(MailAccount.gmail(username: "b@example.test").folder(.sent)?.name == "[Gmail]/Sent Mail")
    }

    @Test func olderGmailAccountsReadSentMailOnceThenKeepTheChoice() throws {
        let store = try CounterphaseStore.inMemory()
        // As saved before 2 December 2026 (version 2): Gmail's Sent Mail off, an iCloud account with Junk on.
        let v2 = """
            [{"id":"gmail","provider":"gmail","host":"imap.gmail.com","port":993,"username":"b@example.test","foldersVersion":2,"folders":[
              {"name":"INBOX","role":"inbox","sync":true},{"name":"[Gmail]/All Mail","role":"all","sync":true},
              {"name":"[Gmail]/Drafts","role":"drafts","sync":false},{"name":"[Gmail]/Sent Mail","role":"sent","sync":false},
              {"name":"[Gmail]/Spam","role":"junk","sync":false},{"name":"[Gmail]/Trash","role":"trash","sync":false}]},
             {"id":"icloud","provider":"icloud","host":"imap.mail.me.com","port":993,"username":"a@example.test","foldersVersion":2,"folders":[
              {"name":"INBOX","role":"inbox","sync":true},{"name":"Junk","role":"junk","sync":true},{"name":"Sent Messages","role":"sent","sync":false}]}]
            """
        try store.setSetting(MailAccounts.settingKey, v2)
        var accounts = try MailAccounts.load(from: store)
        #expect(accounts[0].folder(.sent)?.sync == true, "Gmail's Sent Mail is switched on")
        #expect(accounts[0].folder(.junk)?.sync == false, "Spam stays off")
        #expect(accounts[1].folders.first { $0.name == "Junk" }?.sync == true, "an iCloud choice is not overridden")
        #expect(accounts[1].folder(.sent)?.sync == false, "only Gmail changes")

        // Switched off again and saved (version 3), it stays off.
        accounts[0].folders[accounts[0].folders.firstIndex { $0.role == .sent }!].sync = false
        try MailAccounts.save(accounts, to: store)
        #expect(try MailAccounts.load(from: store)[0].folder(.sent)?.sync == false)
    }

    // MARK: Connection

    @Test func theConnectionDotReadsTheNewestSync() {
        let a = MailAccount.iCloud(username: "a@example.test")
        func run(_ ts: Int, _ folder: String = "INBOX", error: String? = nil, skipped: Bool = false, account: String = "icloud") -> SyncRun {
            SyncRun(ts: ts, account: account, folder: folder, error: error, skipped: skipped)
        }
        #expect(AccountConnection.of(a, runs: [run(100)], hasLogin: false) == .noPassword)
        #expect(AccountConnection.of(.outlook(username: "c@example.test", clientID: "x"), runs: [], hasLogin: false) == .notSyncedYet,
                "Outlook signs in with OAuth, no password")
        #expect(AccountConnection.of(a, runs: [run(100, account: "gmail")], hasLogin: true) == .notSyncedYet)
        #expect(AccountConnection.of(a, runs: [run(1_000), run(1_030, "Archive/2026", skipped: true)], hasLogin: true)
                == .connected(lastSync: 1_030), "a missing folder is not a failure")
        #expect(AccountConnection.of(a, runs: [run(1_000), run(1_060, "Archive", error: "timeout")], hasLogin: true)
                == .failed(lastSync: 1_060))
        #expect(AccountConnection.of(a, runs: [run(1_000, "Archive", error: "timeout"), run(5_000)], hasLogin: true)
                == .connected(lastSync: 5_000), "an older failure is history")
        #expect(AccountConnection.connected(lastSync: 0).label == "Connected" && AccountConnection.failed(lastSync: 0).label == "Sync failed")
    }

    /// 6 December 2026: every account read "Not synced yet" while mail synced every few minutes. The dots were computed
    /// when the accounts loaded, before the sync history, and never again; the test above only passed because it
    /// reloaded twice.
    @MainActor @Test func theDotsFollowTheSyncHistoryAsItArrives() async throws {
        let h = try SettingsHarness(secrets: MemorySecrets(["imap:reader@example.test": "good-app-password"]))
        try MailAccounts.save([.iCloud(username: "reader@example.test"),
                               .outlook(username: "work@example.test", clientID: "x")], to: h.store)
        try h.store.recordSyncRun(SyncRun(ts: 1_780_000_000, account: "icloud", folder: "INBOX"))
        try h.store.recordSyncRun(SyncRun(ts: 1_780_000_010, account: "outlook", folder: "INBOX"))

        // Opened once, as Settings is.
        let once = h.model
        #expect(once.connections["icloud"] == .connected(lastSync: 1_780_000_000))
        #expect(once.connections["outlook"] == .connected(lastSync: 1_780_000_010))

        // The window's staged open reads the history off the main actor; the dots follow when it lands.
        let staged = SettingsModel(services: h.services, staged: true)
        for _ in 0..<400 where staged.connections["icloud"] != .connected(lastSync: 1_780_000_000) {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(staged.connections["icloud"] == .connected(lastSync: 1_780_000_000))
        #expect(staged.connections["outlook"] == .connected(lastSync: 1_780_000_010))

        // A newer sync shows after one reload, not two.
        try h.store.recordSyncRun(SyncRun(ts: 1_780_000_900, account: "outlook", folder: "*", error: "unauthorised(\"x\")"))
        once.reload()
        #expect(once.connections["outlook"] == .failed(lastSync: 1_780_000_900))
    }

    @MainActor @Test func settingsShowsEachAccountsConnection() throws {
        let h = try SettingsHarness(secrets: MemorySecrets(["imap:reader@example.test": "good-app-password"]))
        try MailAccounts.save([.iCloud(username: "reader@example.test"), .gmail(username: "family@example.test")], to: h.store)
        try h.store.recordSyncRun(SyncRun(ts: 1_780_000_000, account: "icloud", folder: "INBOX"))
        h.model.reload()
        #expect(h.model.connections["icloud"] == .connected(lastSync: 1_780_000_000))
        #expect(h.model.connections["gmail"] == .noPassword)
    }
}
