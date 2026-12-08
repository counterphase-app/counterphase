import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Filed folders (3 December 2026): mail that rules file into the owner's own folders shows in the feed, done folders
/// never do, the account's choice decides which, and Archive moves filed mail from its own folder to the archive.
/// Against the scripted fake server; synthetic data only.
@Suite struct FiledFolderTests {
    static let now = MailSyncTests.now
    static let day = MailSyncTests.day
    static let me = "reader@example.test"

    struct Fixture {
        let server = FakeIMAPServer()
        let store: CounterphaseStore
        let sync: MailSync

        init() throws {
            store = try CounterphaseStore.inMemory()
            let server = server
            sync = MailSync(store: store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password",
                                                                                   "gmail": "synthetic-app-password"]),
                            clock: { FiledFolderTests.now }) { _ in await server.connection() }
        }

        func id(_ mid: String) throws -> Int64 { try #require(try store.message(mid: mid)).id }
        /// Message-ID → the folder it shows from ("" for the inbox).
        func feed() throws -> [String: String] {
            let ids = Dictionary(try store.inboxRows().map { ($0.id, $0.mid) }, uniquingKeysWith: { a, _ in a })
            return Dictionary(uniqueKeysWithValues: try store.inboxLocations().compactMap { id, loc in
                ids[id].map { ($0, loc.filedIn ?? "") }
            })
        }
    }

    static func mail(_ name: String, daysAgo: Double = 1, from: String = "person@example.test") -> FakeMail {
        FakeMail(messageID: "\(name)@example.test", fromName: "Synthetic Person", from: from, to: me, subject: "Subject \(name)",
                 date: now.addingTimeInterval(-daysAgo * day), plain: "Body of \(name). Thanks.")
    }

    /// An iCloud mailbox with the inbox, a rule's Newsletters and Receipts folders, and every done folder.
    static func seed(_ s: FakeIMAPServer) async {
        await s.add(mail("inbox"))
        await s.add(mail("newsletter", daysAgo: 2), to: "Newsletters")
        await s.add(mail("receipt", daysAgo: 2), to: "Receipts", flags: ["\\Seen"])
        await s.add(mail("archived", daysAgo: 3), to: "Archive")
        await s.add(mail("sent", daysAgo: 3, from: me), to: "Sent Messages", flags: ["\\Seen"])
        await s.add(mail("junk", daysAgo: 3), to: "Junk")
        await s.add(mail("deleted", daysAgo: 3), to: "Deleted Messages")
        await s.addFolder("Drafts")
    }

    // MARK: Roles

    @Test func unknownFoldersAreFiledNotArchive() {
        #expect(MailFolder.guessRole("Receipts") == .filed)
        #expect(MailFolder.guessRole("Family/School") == .filed)
        #expect(MailFolder.guessRole("Presentations") == .filed, "a word, not a substring: not Sent")
        #expect(MailFolder.guessRole("Robin") == .filed, "not Bin")
        #expect(MailFolder.guessRole("Newsletters") == .newsletters)
        #expect(MailFolder.guessRole("INBOX/Receipts") == .filed)
        #expect(MailFolder.guessRole("inbox") == .inbox)
        #expect(MailFolder.guessRole("Archive") == .archive && MailFolder.guessRole("Archive/2027") == .archive)
        #expect(MailFolder.guessRole("Old Mail/2019", archive: "Old Mail") == .archive, "under the account's archive")
        #expect(MailFolder.guessRole("Old Mail/2019") == .filed)
        #expect(MailFolder.guessRole("Sent Items") == .sent && MailFolder.guessRole("Deleted Messages") == .trash)
        #expect(MailFolder.guessRole("Junk E-mail") == .junk && MailFolder.guessRole("Spam Box") == .junk)
        #expect(MailFolder.guessRole("Old Drafts") == .drafts)
        #expect(FolderRole.allCases.filter(\.isDone) == [.archive, .drafts, .sent, .junk, .trash])
        #expect(FolderRole.allCases.filter(\.isFiled) == [.important, .newsletters, .starred, .later, .filed])
    }

    @Test func savedAccountsKeepTheirSwitchesAndArchives() throws {
        let store = try CounterphaseStore.inMemory()
        // As saved before 3 December 2026: no folder choice; "Receipts" switched on was guessed as archive then.
        try store.setSetting(MailAccounts.settingKey, """
            [{"id":"icloud","provider":"icloud","host":"imap.mail.me.com","port":993,"username":"a@example.test","foldersVersion":3,"folders":[
              {"name":"INBOX","role":"inbox","sync":true},{"name":"Archive","role":"archive","sync":true},
              {"name":"Receipts","role":"archive","sync":true},{"name":"Newsletters","role":"newsletters","sync":true},
              {"name":"Important","role":"important","sync":false}]}]
            """)
        var a = try #require(try MailAccounts.load(from: store).first)
        #expect(a.folderChoice == .choose, "the switches keep their meaning")
        #expect(a.folders.first { $0.name == "Receipts" }?.role == .archive, "an archive stays an archive")
        #expect(FeedFolders.shown(a, discovered: ["Newsletters", "Important", "Projects"]).map(\.name) == ["Newsletters"])
        // Saved again, the choice is kept; a new account shows every folder.
        a.folderChoice = .inboxOnly
        try MailAccounts.save([a], to: store)
        #expect(try MailAccounts.load(from: store).first?.folderChoice == .inboxOnly)
        #expect(MailAccount.iCloud(username: "b@example.test").folderChoice == .all)
    }

    // MARK: Feed

    @Test func allFoldersShowsFiledMailAndNeverDoneMail() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        await f.server.configure { $0.specialUse = ["Archive": "\\Archive", "Sent Messages": "\\Sent"] }
        let flagsBefore = await FolderSyncTests.allFlags(f.server)
        var account = MailAccount.iCloud(username: Self.me)
        account.folderChoice = .all

        let report = await f.sync.sync(account)
        #expect(report.succeeded && report.faults.isEmpty)
        #expect(report.folders.contains { $0.folder == "Receipts" && !$0.skipped }, "a folder the server lists is read")
        #expect(try f.feed() == ["inbox@example.test": "", "newsletter@example.test": "Newsletters", "receipt@example.test": "Receipts"])
        #expect(try f.store.feedFolders()["icloud"]?.isSuperset(of: ["Newsletters", "Receipts"]) == true)
        #expect(FeedFolders.discovered(account: "icloud", in: f.store) == ["Newsletters", "Receipts"])
        // Full bodies and the unread proof, as for the inbox; nothing changed on the server.
        #expect(try f.store.bodyIDs() == Set(try ["inbox", "newsletter", "receipt"].map { try f.id("\($0)@example.test") }))
        let receipts = try #require(report.folders.first { $0.folder == "Receipts" })
        #expect(receipts.unreadBefore == 0 && receipts.unreadLost == 0 && receipts.fault == nil)
        #expect(await FolderSyncTests.allFlags(f.server) == flagsBefore)
        FolderSyncTests.expectReadOnly(await f.server.commands)

        // A folder made later is picked up on the next listing.
        await f.server.add(Self.mail("family", daysAgo: 0.5), to: "Family")
        _ = await f.sync.sync(account)
        #expect(try f.feed()["family@example.test"] == "Family")
        #expect(FeedFolders.discovered(account: "icloud", in: f.store) == ["Family", "Newsletters", "Receipts"])

        // Done folders never show, even if a row for one slipped into feed_folder.
        try f.store.setFeedFolders(account: "icloud", ["Archive", "Sent Messages", "Junk", "Deleted Messages", "Receipts"])
        #expect(try Set(f.feed().keys) == ["inbox@example.test", "receipt@example.test"])
    }

    @Test func inboxOnlyAndChooseDecideWhatShows() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        var account = MailAccount.iCloud(username: Self.me)
        account.folderChoice = .inboxOnly
        _ = await f.sync.sync(account)
        #expect(try f.feed() == ["inbox@example.test": ""], "Newsletters is read as context only")
        #expect(try f.store.bodyIDs() == [try f.id("inbox@example.test")])

        account.folderChoice = .choose
        account.folders.append(MailFolder("Receipts", .filed, sync: true))
        try FeedFolders.apply(account, in: f.store)
        // Newsletters is switched on by default and was read already: it shows at once; Receipts after the next sync.
        #expect(try f.feed() == ["inbox@example.test": "", "newsletter@example.test": "Newsletters"])
        _ = await f.sync.sync(account)
        #expect(try f.feed()["receipt@example.test"] == "Receipts")
    }

    @Test func aMessageInTheInboxAndAFolderShowsOnceFromTheInbox() async throws {
        let f = try Fixture()
        await f.server.add(Self.mail("both"))
        await f.server.add(Self.mail("both"), to: "Newsletters")
        var account = MailAccount.iCloud(username: Self.me)
        account.folderChoice = .all
        _ = await f.sync.sync(account)
        #expect(try f.store.inboxRows().map(\.mid) == ["both@example.test"])
        #expect(try f.feed() == ["both@example.test": ""])
        #expect(try f.store.inboxRows().first?.folder == "INBOX")
    }

    @Test func gmailLabelsStandForTheirFoldersWithoutDoublingAllMail() async throws {
        let f = try Fixture()
        await f.server.configure { $0.gmail = true }
        await f.server.addGmail(Self.mail("g-inbox"))
        // In the inbox and labelled: shows once, from the inbox.
        let both = await f.server.addGmail(Self.mail("g-both"))
        await f.server.setLabels(["\\Inbox", "Receipts"], uid: both.all, in: FakeIMAPServer.allMail)
        await f.server.addAllMail(Self.mail("g-receipt", daysAgo: 2), labels: ["Receipts"])
        await f.server.addAllMail(Self.mail("g-sent", daysAgo: 2, from: Self.me), labels: ["Receipts", "\\Sent"], flags: ["\\Seen"])
        await f.server.addAllMail(Self.mail("g-archived", daysAgo: 3), labels: [])
        await f.server.addFolder("Receipts")
        await f.server.addFolder("[Gmail]/Sent Mail")
        await f.server.addFolder("[Gmail]/Drafts")

        let report = await f.sync.sync(MailAccount.gmail(username: Self.me))
        #expect(report.succeeded)
        #expect(report.folders.map(\.folder) == ["[Gmail]/All Mail", "[Gmail]/Sent Mail"], "the label folder is not read again")
        #expect(!(await f.server.commands).contains("EXAMINE \"Receipts\""))
        #expect(try f.feed() == ["g-inbox@example.test": "", "g-both@example.test": "", "g-receipt@example.test": "Receipts"])
        #expect(try f.store.inboxRows().count == 3, "one row per message")
        #expect(try f.store.bodyIDs().contains(try f.id("g-receipt@example.test")))
        let loc = try #require(try f.store.inboxLocations()[try f.id("g-receipt@example.test")])
        #expect(loc.filedByLabel && loc.role == .all)
    }

    // MARK: Archive

    @Test func theArchiveTakesOnlyInboxOrShownFiledMail() {
        let key = LocationKey(account: "icloud", folder: "Receipts", uidvalidity: 7, uid: 1)
        func loc(_ folder: String, _ role: FolderRole, filedIn: String? = nil) -> StoreInboxLocation {
            var k = key
            k.folder = folder
            return StoreInboxLocation(msgID: 1, location: k, role: role, flags: [], filedIn: filedIn)
        }
        #expect(MailboxWriter.mayArchive(from: loc("INBOX", .inbox), shown: []))
        #expect(MailboxWriter.mayArchive(from: loc("Receipts", .filed, filedIn: "Receipts"), shown: ["Receipts"]))
        #expect(MailboxWriter.mayArchive(from: loc("Newsletters", .newsletters, filedIn: "Newsletters"), shown: ["Newsletters"]))
        #expect(!MailboxWriter.mayArchive(from: loc("Receipts", .filed, filedIn: "Receipts"), shown: []), "a folder no longer shown")
        #expect(!MailboxWriter.mayArchive(from: loc("Archive", .archive, filedIn: "Archive"), shown: ["Archive"]), "never a done folder")
        #expect(!MailboxWriter.mayArchive(from: loc("Sent", .sent, filedIn: "Sent"), shown: ["Sent"]))
        #expect(!MailboxWriter.mayArchive(from: loc("Receipts", .filed), shown: ["Receipts"]), "a filed folder is not the inbox")
    }

    @Test func archiveMovesFiledMailFromItsFolderAndUndoPutsItBack() async throws {
        let f = try await MailboxWriterTests.Fixture { s in
            await MailboxWriterTests.seedICloud(s)
            await s.add(MailboxWriterTests.mail(5, id: "filed@example.test"), to: "Receipts")
        }
        let id = try f.id("filed@example.test")
        #expect(try f.store.inboxLocations()[id]?.filedIn == "Receipts")

        // Read and pin work on the folder it is in.
        try await f.writer.setFlag(.seen, on: true, msgID: id)
        #expect(await f.server.flags(uid: 1, in: "Receipts")?.contains("\\Seen") == true)

        let tok = try await f.writer.archive(msgID: id)
        guard case .move(_, let from, let role, let to, _) = tok else { Issue.record("not a move"); return }
        #expect(from.folder == "Receipts" && role == .filed && to.folder == "Archive")
        #expect(await f.server.messages("Receipts").isEmpty)
        #expect(await f.server.messages("Archive")[UInt32(to.uid)]?.mail.messageID == "filed@example.test")
        #expect(try f.store.inboxLocations()[id] == nil)
        let cmds = await f.server.commands
        #expect(cmds.contains("UID COPY 1 \"Archive\"") && cmds.filter { $0.hasPrefix("UID EXPUNGE") } == ["UID EXPUNGE 1"])
        MailboxWriterTests.expectNoForbidden(cmds)

        try await f.writer.undo()
        #expect(await f.server.messages("Receipts").count == 1)
        #expect(try f.store.inboxLocations()[id]?.filedIn == "Receipts")
    }

    @Test func gmailLabelledMailIsNotArchivedHere() async throws {
        let f = try await MailboxWriterTests.Fixture(account: MailboxWriterTests.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS X-GM-EXT-1" }
            await s.addAllMail(MailboxWriterTests.mail(1, id: "label@example.test"), labels: ["Receipts"])
            await s.addFolder("Receipts")
        }
        let id = try f.id("label@example.test")
        #expect(try f.store.inboxLocations()[id]?.filedByLabel == true)
        await #expect(throws: MailWriteError.filedUnderLabel) { try await f.writer.archive(msgID: id) }
        #expect(await f.server.commands.allSatisfy { !$0.contains("STORE") && !$0.contains("MOVE") && !$0.contains("COPY") })
    }
}
