import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Read-only sync against the in-process fake server. Synthetic data only; no sockets, no Keychain.
@Suite struct MailSyncTests {
    static let now = Date(timeIntervalSince1970: 1_796_083_200) // 1 December 2026, 00:00 UTC
    static let day: TimeInterval = 86_400
    static let account = MailAccount.iCloud(username: "reader@example.test")

    final class Clock: @unchecked Sendable {
        private let lock = NSLock()
        private var value: Date
        init(_ value: Date) { self.value = value }
        var date: Date { lock.withLock { value } }
        func advance(days: Double) { lock.withLock { value = value.addingTimeInterval(days * MailSyncTests.day) } }
    }

    struct Fixture {
        let server: FakeIMAPServer
        let store: CounterphaseStore
        let clock: Clock
        let sync: MailSync

        init(days: Int = 90, passwords: [String: String] = ["icloud": "synthetic-app-password"]) throws {
            server = FakeIMAPServer()
            store = try CounterphaseStore.inMemory()
            clock = Clock(MailSyncTests.now)
            var options = MailSync.Options()
            options.firstPullDays = days
            options.headerBatch = 2 // several batches even on a small fixture
            let server = server
            let clock = clock
            sync = MailSync(store: store, credentials: FakeCredentials(passwords: passwords), options: options,
                            clock: { clock.date }) { _ in await server.connection() }
        }
    }

    static func mail(_ n: Int, daysAgo: Double, html: Bool = false, id: String? = nil) -> FakeMail {
        FakeMail(messageID: id ?? "m\(n)@example.test", fromName: "Sender \(n)", from: "sender\(n)@example.test",
                 subject: "Synthetic subject \(n)", date: now.addingTimeInterval(-daysAgo * day),
                 plain: "Plain body \(n). See https://example.test/x\n> quoted line\nThanks.",
                 html: html ? "<html><body><p>HTML body \(n)</p></body></html>" : nil)
    }

    /// Three inbox mails in the window (one unread with HTML, one flagged) and one older than the window.
    static func seed(_ server: FakeIMAPServer) async {
        await server.add(mail(1, daysAgo: 1, html: true))                       // UID 1, unread
        await server.add(mail(2, daysAgo: 2), flags: ["\\Seen"])                // UID 2
        await server.add(mail(3, daysAgo: 3), flags: ["\\Seen", "\\Flagged"])   // UID 3
        await server.add(mail(4, daysAgo: 200))                                 // UID 4, outside 90 days, unread
        await server.addFolder("Archive", validity: 9)
        await server.add(mail(5, daysAgo: 1), to: "Archive")
    }

    /// The commands after login must all be EXAMINE, UID SEARCH or UID FETCH (or the one fixed LIST), and every body
    /// read a PEEK.
    static func expectSilent(_ commands: [String]) {
        for c in commands where !c.hasPrefix("LOGIN ") && c != "CAPABILITY" && c != ReadGuard.listAll {
            #expect(c.hasPrefix("EXAMINE ") || c.hasPrefix("UID SEARCH ") || c.hasPrefix("UID FETCH "), "unexpected verb")
            #expect(!c.contains("BODY["), "body read without PEEK")
            #expect(!c.uppercased().contains("SELECT") && !c.uppercased().contains("STORE"))
        }
    }

    @Test func firstPullStoresHeadersSnippetsAndInboxBodies() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        let report = await f.sync.sync(Self.account)
        #expect(report.succeeded && report.faults.isEmpty)
        let run = try #require(report.folders.first)
        // Every role folder is read; those missing on this server are skipped, never created.
        #expect(report.folders.map(\.folder) == Self.account.syncedFolders.map(\.name))
        #expect(report.folders.filter { !$0.skipped }.map(\.folder) == ["INBOX", "Archive"])
        #expect(await f.server.folders.keys.sorted() == ["Archive", "INBOX"])
        #expect(run.firstPull && run.inWindow == 3 && run.newMessages == 3 && run.bodies == 3)

        let rows = try f.store.inboxRows()
        #expect(rows.map(\.mid) == ["m1@example.test", "m2@example.test", "m3@example.test"])
        #expect(rows.map(\.unread) == [true, false, false])
        #expect(rows[2].pinned && rows.allSatisfy(\.hasBody))
        #expect(rows[0].fromName == "Sender 1" && rows[0].fromAddr == "sender1@example.test")
        #expect(rows[0].subject == "Synthetic subject 1")
        // Snippet from the plain part, with links and quoted lines removed, as the prototype's tidy().
        #expect(rows[0].snippet == "Plain body 1. See Thanks.")
        #expect(rows[0].ts == Int(Self.now.timeIntervalSince1970 - Self.day))

        let body = try #require(try f.store.body(msgID: rows[0].id))
        // A bare <p> is not a designed mail (no img or table), so it gets no miniature (MessageRender.isRich).
        #expect(body.kind == "html" && !body.rich && body.text.contains("Plain body 1"))
        #expect(String(decoding: body.raw, as: UTF8.self).contains("HTML body 1"))
        let header = try #require(try f.store.message(mid: "m1@example.test")?.header)
        #expect(header.toAddrs == "reader@example.test" && (header.size ?? 0) > 0)
        #expect(try f.store.message(mid: "m4@example.test") == nil)
        Self.expectSilent(await f.server.commands)
    }

    @Test func readsArchivedMessageWithoutMarkingItReadOrKeepingItsBodyOnDisk() async throws {
        let f = try Fixture()
        try MailAccounts.save([Self.account], to: f.store)
        await Self.seed(f.server)
        _ = await f.sync.sync(Self.account)
        let message = try #require(try f.store.message(mid: "m5@example.test"))
        #expect(try f.store.body(msgID: message.id) == nil)
        #expect(message.header.replyLine?.hasPrefix("Plain body 5.") == true)

        let before = await f.server.allFlags()
        await f.server.clearLog()
        let raw = try #require(try await f.sync.readStoredMessage(id: message.id, accountID: Self.account.id))
        #expect(String(decoding: raw, as: UTF8.self).contains("Thanks."))
        #expect(await f.server.allFlags() == before)
        #expect(try f.store.body(msgID: message.id) == nil)
        Self.expectSilent(await f.server.commands)

        await f.server.resetValidity("Archive", to: 99)
        await f.server.clearLog()
        #expect(try await f.sync.readStoredMessage(id: message.id, accountID: Self.account.id) == nil)
        #expect(await f.server.commands.allSatisfy { !$0.hasPrefix("UID FETCH") })
    }

    @Test func unreadSetAndEveryFlagAreUnchangedBySync() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        let before = await f.server.allFlags()
        let report = await f.sync.sync(Self.account)
        #expect(await f.server.allFlags() == before)
        let run = try #require(report.folders.first)
        #expect(run.unreadBefore == 2 && run.unreadAfter == 2 && run.unreadLost == 0 && run.fault == nil)
        // A second, incremental sync is just as silent.
        _ = await f.sync.sync(Self.account)
        #expect(await f.server.allFlags() == before)
        #expect(try f.store.syncRuns().allSatisfy { $0.unreadLost == 0 && $0.fault == nil })
    }

    @Test func peekIsEnforcedOnTheWireEvenForCommandsBuiltInsideIMAPSession() async throws {
        let server = FakeIMAPServer()
        await server.add(Self.mail(1, daysAgo: 1))
        let wire = GuardedWire(await server.connection())
        var session = IMAPSession(wire: wire, readsFullBody: true)
        try await session.login(username: "reader@example.test", password: "synthetic-app-password")
        await wire.arm()
        _ = try await session.select("INBOX", readOnly: true)
        await #expect(throws: ReadGuard.Refusal.self) { _ = try await session.fetch([1], attributes: "BODY[]") }
        await #expect(throws: ReadGuard.Refusal.self) { _ = try await session.fetch([1], attributes: "RFC822") }
        await #expect(throws: ReadGuard.Refusal.self) { _ = try await session.select("INBOX", readOnly: false) }
        // The refused commands never reached the server, and the mail is still unread.
        #expect(await server.unseen() == [1])
        #expect(await server.commands.allSatisfy { !$0.contains("BODY[") && !$0.contains("RFC822") && !$0.hasPrefix("SELECT") })

        // The session's own builder refuses before writing.
        var readOnly = try await ReadOnlySession.open(await server.connection(), username: "reader@example.test",
                                                      password: "synthetic-app-password")
        _ = try await readOnly.examine("INBOX")
        await #expect(throws: ReadGuard.Refusal.self) { _ = try await readOnly.fetch([1], "BODY[TEXT]") }
        #expect(try await readOnly.fetch([1], "BODY.PEEK[TEXT]").first?.literal.isEmpty == false)
        #expect(await server.unseen() == [1])
    }

    @Test func incrementalPullFetchesOnlyNewUIDs() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        _ = await f.sync.sync(Self.account)
        await f.server.clearLog()
        let six = await f.server.add(Self.mail(6, daysAgo: 0))
        let seven = await f.server.add(Self.mail(7, daysAgo: 0, html: true))
        let report = await f.sync.sync(Self.account)
        let run = try #require(report.folders.first)
        #expect(!run.firstPull && run.newMessages == 2 && run.bodies == 2 && run.gone == 0)
        #expect(try f.store.inboxRows().count == 5)
        // Header and body fetches touch only the new UIDs; known ones get a FLAGS refresh only.
        let fetches = await f.server.commands.filter { $0.hasPrefix("UID FETCH ") }
        for c in fetches where !c.hasSuffix("(UID FLAGS)") {
            let set = c.split(separator: " ")[2]
            #expect(set == "\(six)" || set == "\(seven)" || set == "\(six),\(seven)" || set == "\(seven),\(six)", "re-fetched a known UID")
        }
        #expect(fetches.contains { $0.hasSuffix("(UID FLAGS)") })
        Self.expectSilent(await f.server.commands)
    }

    @Test func flagRefreshPicksUpChangesMadeElsewhere() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        _ = await f.sync.sync(Self.account)
        await f.server.setFlags(["\\Seen", "\\Flagged", "\\Answered"], uid: 1) // read, flagged and replied on the phone
        await f.server.setFlags([], uid: 2)                                     // marked unread again
        let report = await f.sync.sync(Self.account)
        let run = try #require(report.folders.first)
        #expect(run.flagUpdates == 2 && run.newMessages == 0)
        #expect(run.fault == nil) // the change happened between syncs, not during one
        let rows = try f.store.inboxRows()
        #expect(rows[0].unread == false && rows[0].pinned && rows[0].replied)
        #expect(rows[1].unread)
    }

    @Test func aMessageLeavingTheInboxIsMarkedGoneAndItsBodyDropped() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        _ = await f.sync.sync(Self.account)
        let m2 = try #require(try f.store.message(mid: "m2@example.test")?.id)
        #expect(try f.store.bodyIDs().contains(m2))
        await f.server.remove(uid: 2) // archived elsewhere
        let report = await f.sync.sync(Self.account)
        #expect(report.folders.first?.gone == 1)
        #expect(try f.store.inboxRows().map(\.mid) == ["m1@example.test", "m3@example.test"])
        #expect(!(try f.store.bodyIDs().contains(m2)))
        #expect(try f.store.message(mid: "m2@example.test") != nil) // headers stay for history
    }

    @Test func messagesAgeingOutOfTheWindowAreNotGone() async throws {
        let f = try Fixture(days: 10)
        await f.server.add(Self.mail(1, daysAgo: 5))
        _ = await f.sync.sync(Self.account)
        f.clock.advance(days: 20)
        let report = await f.sync.sync(Self.account)
        let run = try #require(report.folders.first)
        #expect(run.inWindow == 0 && run.gone == 0)
        #expect(try f.store.inboxRows().count == 1)
    }

    @Test func changedUIDValidityRepullsTheFolder() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        _ = await f.sync.sync(Self.account)
        await f.server.resetValidity("INBOX", to: 99)
        let report = await f.sync.sync(Self.account)
        let run = try #require(report.folders.first)
        #expect(run.firstPull && run.newMessages == 0) // same messages by Message-ID, new locations
        let inbox = try f.store.inboxLocations()
        #expect(inbox.count == 3 && inbox.values.allSatisfy { $0.location.uidvalidity == 99 })
    }

    @Test func rebuiltMailboxRemapsByMessageIDAndPreservesStateAcrossARetry() async throws {
        let f = try Fixture()
        await f.server.add(Self.mail(1, daysAgo: 85))
        await f.server.add(Self.mail(2, daysAgo: 2))
        #expect(await f.sync.sync(Self.account).succeeded)
        let old = try f.store.inboxLocations()
        let id = try #require(try f.store.message(mid: "m1@example.test")?.id)
        let cached = try #require(try f.store.body(msgID: id))
        let stamp = Timestamp(Self.now.timeIntervalSince1970)
        try f.store.appendFeedback(kind: "teach_imp", msgID: id, now: stamp)

        await f.server.addFolder("INBOX", validity: 99)
        await f.server.add(Self.mail(2, daysAgo: 2))
        await f.server.add(Self.mail(1, daysAgo: 85), flags: ["\\Seen"])
        await f.server.configure { $0.hidesFetchIn = ["INBOX"] }
        let failed = await f.sync.sync(Self.account)
        #expect(!failed.succeeded && failed.folders.first?.error == MailSyncError.incompleteUIDRemap.description)
        #expect(try f.store.inboxLocations().mapValues(\.location) == old.mapValues(\.location))

        await f.server.configure { $0.hidesFetchIn = [] }
        let recovered = await f.sync.sync(Self.account)
        #expect(recovered.succeeded && recovered.folders.first?.newMessages == 0)
        let remapped = try #require(try f.store.inboxLocations()[id])
        #expect(remapped.location.uidvalidity == 99 && remapped.location.uid == 2)
        #expect(remapped.flags.contains("\\Seen"))
        #expect(try f.store.body(msgID: id)?.fetched == cached.fetched)
        #expect(try f.store.feedback(kind: "teach_imp", msgID: id).count == 1)
    }

    @Test func aChangedUnreadSetIsReportedAsAFault() async throws {
        let f = try Fixture()
        await Self.seed(f.server)
        await f.server.setMarksReadOnPeek(true) // a server that ignores PEEK
        let report = await f.sync.sync(Self.account)
        let run = try #require(report.faults.first)
        #expect(run.unreadBefore == 2 && run.unreadLost == 1 && run.fault != nil)
        #expect(try f.store.syncRuns().first { $0.folder == "INBOX" }?.unreadLost == 1)
    }

    @Test func anUnreadMessageLeavingDuringSyncIsNotAFault() async throws {
        // Unread before and absent after (archived elsewhere mid-sync) is not a read.
        let f = try Fixture()
        await f.server.add(Self.mail(1, daysAgo: 1))
        await f.server.add(Self.mail(2, daysAgo: 1))
        _ = await f.sync.sync(Self.account)
        await f.server.removeDuringNextFetch(1)
        let report = await f.sync.sync(Self.account)
        let run = try #require(report.folders.first)
        #expect(run.unreadBefore == 2 && run.unreadAfter == 1)
        #expect(run.unreadLost == 0 && run.fault == nil)
    }

    @Test func missingPasswordOrWrongPasswordFailsWithoutData() async throws {
        let f = try Fixture(passwords: [:])
        await Self.seed(f.server)
        let report = await f.sync.sync(Self.account)
        #expect(report.error == MailSyncError.missingPassword.description && !report.succeeded)
        #expect(await f.server.connections == 0)

        let wrong = try Fixture(passwords: ["icloud": "not-the-password"])
        await Self.seed(wrong.server)
        let refused = await wrong.sync.sync(Self.account)
        #expect(refused.error != nil && refused.error?.contains("not-the-password") == false)
        #expect(try wrong.store.messageCount() == 0)
        #expect(try wrong.store.syncRuns().first?.folder == "*")
    }

    @Test func syncAllReadsAccountsFromSettingsAndKeepsSeparateCopiesPerAccount() async throws {
        let store = try CounterphaseStore.inMemory()
        let icloud = FakeIMAPServer()
        let gmail = FakeIMAPServer(username: "reader@gmail.example.test")
        await icloud.add(Self.mail(1, daysAgo: 1, id: "shared@example.test"))
        await gmail.add(Self.mail(1, daysAgo: 1, id: "shared@example.test"))
        await gmail.add(Self.mail(2, daysAgo: 1))
        try MailAccounts.save([Self.account, .gmail(username: "reader@gmail.example.test")], to: store)
        let sync = MailSync(store: store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password",
                                                                                   "gmail": "synthetic-app-password"]),
                            clock: { Self.now }) { account in
            account.provider == .gmail ? await gmail.connection() : await icloud.connection()
        }
        let reports = await sync.syncAll()
        #expect(reports.map(\.account) == ["icloud", "gmail"] && reports.allSatisfy(\.succeeded))
        #expect(try store.messageCount() == 3)
        #expect(try store.inboxRows().count == 3)
        // Each account keeps its own copy and location for the shared Message-ID.
        let icloudCopy = try #require(try store.message(mid: "shared@example.test", account: "icloud"))
        let gmailCopy = try #require(try store.message(mid: "shared@example.test", account: "gmail"))
        #expect(icloudCopy.id != gmailCopy.id)
        #expect(try store.flags(at: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: 1)) != nil)
        #expect(try store.flags(at: LocationKey(account: "gmail", folder: "INBOX", uidvalidity: 7, uid: 1)) != nil)
    }

    @Test func accountsRoundTripThroughSettings() throws {
        let store = try CounterphaseStore.inMemory()
        #expect(try MailAccounts.load(from: store).isEmpty)
        let accounts = [MailAccount.iCloud(username: "a@example.test"), .gmail(username: "b@example.test")]
        try MailAccounts.save(accounts, to: store)
        #expect(try MailAccounts.load(from: store) == accounts)
        // The prototype's sources by default, without Junk (off by default since 2 December 2026); Drafts and Trash
        // are for the guarded writes only. Every provider reads its Sent folder, Gmail's Sent Mail too.
        #expect(accounts[0].syncedFolders.map(\.name) == ["INBOX", "Archive", "Archive/2025", "Archive/2026", "Important", "Newsletters",
                                                          "Sent Messages", "Sent", "Starred", "Trash/To Read"])
        #expect(accounts[0].syncedFolders.map(\.role) == [.inbox, .archive, .archive, .archive, .important, .newsletters, .sent,
                                                          .sent, .starred, .later])
        #expect(accounts[1].syncedFolders.map(\.name) == ["INBOX", "[Gmail]/All Mail", "[Gmail]/Sent Mail"]
                && accounts[1].folder(.drafts)?.name == "[Gmail]/Drafts")
        #expect(accounts[1].folder(.junk)?.sync == false, "Spam stays off")
        #expect(KeychainMailCredentials.keychainAccount(for: accounts[0]) == "imap:a@example.test@imap.mail.me.com")
        #expect(KeychainMailCredentials.service == "dev.mpuricelli.counterphase")
    }
    @Test func archiveFolderFetchesBoundedRecentDeliveryAndReceiptBodies() async throws {
        let server = FakeIMAPServer()
        let store = try CounterphaseStore.inMemory()
        var options = MailSync.Options()
        options.firstPullDays = 90
        options.archiveTrackerBodyLimit = 2
        let sync = MailSync(store: store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password"]),
                            options: options, clock: { Self.now }) { _ in await server.connection() }
        await server.addFolder("Archive", validity: 9)
        await server.add(Self.mail(10, daysAgo: 2), to: "Archive")    // recent delivery
        await server.add(Self.mail(11, daysAgo: 5), to: "Archive")    // recent receipt (3rd newest, beyond limit 2)
        await server.add(Self.mail(12, daysAgo: 25), to: "Archive")   // old delivery (> 21 days)
        await server.add(Self.mail(13, daysAgo: 1), to: "Archive")    // recent newsletter (not delivery/receipt)
        await server.add(Self.mail(14, daysAgo: 1), to: "Archive")    // newest delivery

        // First sync records Archive headers; before classification, no archive bodies are fetched.
        let first = await sync.sync(Self.account)
        #expect(first.succeeded)
        #expect(try store.bodyIDs().isEmpty)

        let id10 = try #require(try store.message(mid: "m10@example.test")?.id)
        let id11 = try #require(try store.message(mid: "m11@example.test")?.id)
        let id12 = try #require(try store.message(mid: "m12@example.test")?.id)
        let id13 = try #require(try store.message(mid: "m13@example.test")?.id)
        let id14 = try #require(try store.message(mid: "m14@example.test")?.id)
        let stamp = Int(Self.now.timeIntervalSince1970)
        try await store.db.write { db in
            for (id, cat) in [(id10, "delivery"), (id11, "receipt"), (id12, "delivery"), (id13, "newsletter"), (id14, "delivery")] {
                try db.execute(sql: """
                    INSERT INTO decision(msg_id, category, score, bucket, detail, matters, why, updated)
                    VALUES (?, ?, 0.5, 'quiet', '{}', 0, '', ?)
                    """, arguments: [id, cat, stamp])
            }
        }

        // Second sync fetches up to archiveTrackerBodyLimit (2) newest recent delivery/receipt bodies in Archive.
        let second = await sync.sync(Self.account)
        #expect(second.succeeded && second.faults.isEmpty)
        Self.expectSilent(await server.commands)
        #expect(try store.bodyIDs() == [id14, id10])
        // Pruning on a subsequent sync keeps those recent archive delivery bodies.
        #expect(try store.pruneBodies(now: stamp) == 0)
        #expect(try store.bodyIDs() == [id14, id10])
    }
}

@Suite struct HeaderFieldsTests {
    @Test func parsesAddressesDatesAndBulkSignals() {
        let raw = Data(("Message-ID: <ABC@Example.TEST>\r\nFrom: \"Doe, Jane\" <Jane@Example.test>\r\n"
            + "To: a@example.test, \"B\" <b@example.test>, undisclosed-recipients:;\r\nSubject: =?utf-8?q?Caf=C3=A9?= news\r\n"
            + "Date: Tue, 1 Dec 2026 09:30:00 +0100 (CET)\r\nList-Unsubscribe: <mailto:u@example.test>\r\nPrecedence: Bulk\r\n"
            + "Feedback-ID: 1:2:3\r\nReferences: <r1@x> <r2@x>\r\nIn-Reply-To: <r2@x>\r\n\r\n").utf8)
        let h = HeaderFields.parse(raw, account: "icloud", fallbackTS: 0)
        #expect(h.mid == "abc@example.test")
        #expect(h.fromName == "Doe, Jane" && h.fromAddr == "jane@example.test")
        #expect(h.toAddrs == "a@example.test b@example.test")
        #expect(h.subject == "Café news")
        #expect(h.hdrTs == 1_796_113_800) // 08:30 UTC
        #expect(h.listUnsub && h.esp && h.precedence == "bulk")
        #expect(h.refs == "r1@x r2@x" && h.inReplyTo == "r2@x")
    }

    @Test func messageWithoutIDGetsAStableHash() {
        let raw = Data("From: a@example.test\r\nSubject: Hi\r\n\r\n".utf8)
        let a = HeaderFields.parse(raw, account: "icloud", fallbackTS: 5)
        #expect(a.mid.hasPrefix("nomid:") && a.mid == HeaderFields.parse(raw, account: "gmail", fallbackTS: 9).mid)
        #expect(a.ts == 5)
    }

    @Test func snippetIsTidied() {
        #expect(HeaderFields.snippet("Hi\u{200B} there\n> old\n-----\nhttps://x.test/a more") == "Hi there more")
        #expect(HeaderFields.snippet(String(repeating: "a ", count: 400)).count == 300)
    }
}
