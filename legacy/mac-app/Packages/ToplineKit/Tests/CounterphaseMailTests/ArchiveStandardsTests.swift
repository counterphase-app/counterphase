import CounterphaseCore
import CounterphaseStore
import Foundation
import Synchronization
import Testing
@testable import CounterphaseMail
import ToplineSources

/// The archive fix of 2 December 2026 and the standards it now follows: RFC 6851 MOVE, RFC 4315 COPYUID and
/// UID EXPUNGE, RFC 6154 special-use, Gmail's X-GM-EXT-1, Outlook's XOAUTH2. Synthetic data only.
@Suite struct ArchiveStandardsTests {
    typealias W = MailboxWriterTests
    static let now = MailSyncTests.now
    /// Mixed case, as most real Message-IDs are; the store keeps it lower-cased.
    static let mixed = "AbC.123-XyZ@Mail.Example.test"

    static func mail(_ n: Int, id: String) -> FakeMail { W.mail(n, id: id) }

    /// An iCloud-like server: header search is case-sensitive, and the inbox holds one mixed-case message.
    static func seedICloud(_ caps: String, _ change: @escaping @Sendable (isolated FakeIMAPServer) -> Void = { _ in })
        -> @Sendable (FakeIMAPServer) async -> Void {
        { s in
            await s.add(mail(1, id: mixed))
            await s.add(W.mail(2))
            await s.addFolder("Archive", validity: 9)
            await s.add(W.mail(9), to: "Archive")
            await s.addFolder("Drafts", validity: 11)
            await s.configure {
                $0.capabilities = caps
                $0.caseSensitiveSearch = true
                change($0)
            }
        }
    }

    static func writer(_ f: W.Fixture, pauses: Pauses = Pauses()) -> MailboxWriter {
        let server = f.server
        return MailboxWriter(store: f.store, credentials: FakeCredentials(passwords: [f.account.id: "synthetic-app-password"]),
                             clock: { Self.now }, timeZone: TimeZone(secondsFromGMT: 0)!, pause: { await pauses.record($0) }) { _ in
            await server.connection()
        }
    }

    actor Pauses {
        var waited: [Double] = []
        func record(_ d: Double) { waited.append(d) }
    }

    // MARK: The bug of 1–2 December

    /// The old path searched iCloud with the lower-cased Message-ID and never found the copy. Reproduce the server's
    /// behaviour (case-sensitive search, COPY without COPYUID): the archive now succeeds and leaves no stray copy.
    @Test func icloudCaseSensitiveSearchNoLongerBreaksArchive() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS") { $0.omitsCopyUID = true })
        let id = try f.id(Self.mixed.lowercased())
        let tok = try await Self.writer(f).archive(msgID: id)
        guard case .move(_, _, _, let to, _) = tok else { Issue.record("not a move"); return }
        #expect(await f.server.messages("INBOX").values.allSatisfy { $0.mail.messageID != Self.mixed })
        let copies = await f.server.messages("Archive").filter { $0.value.mail.messageID == Self.mixed }
        #expect(copies.count == 1 && copies.keys.first == UInt32(to.uid))
        #expect(try f.row(Self.mixed.lowercased()) == nil)
        let cmds = await f.server.commands
        // Found among the new arrivals past UIDNEXT: no search index involved.
        #expect(cmds.contains("UID FETCH 2:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"))
        #expect(cmds.contains("UID EXPUNGE 1") && cmds.filter { $0.hasPrefix("UID EXPUNGE") }.count == 1)
        W.expectNoForbidden(cmds)
    }

    @Test func searchUsesTheHeadersOwnSpellingAndRetriesWhileTheIndexLags() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS") {
            $0.omitsCopyUID = true; $0.omitsUIDNext = true; $0.searchLag = 2
        })
        let pauses = Pauses()
        try await Self.writer(f, pauses: pauses).archive(msgID: try f.id(Self.mixed.lowercased()))
        #expect(await f.server.messages("Archive").values.filter { $0.mail.messageID == Self.mixed }.count == 1)
        // The exact spelling is searched; the copy appears on the second retry.
        let cmds = await f.server.commands
        #expect(cmds.contains("UID SEARCH HEADER Message-ID \"<\(Self.mixed)>\""))
        #expect(await pauses.waited == [0.5])
        W.expectNoForbidden(cmds)
    }

    @Test func aCopyThatNeverShowsIsReportedAndTheOriginalStays() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS") {
            $0.omitsCopyUID = true; $0.omitsUIDNext = true; $0.searchLag = 99
        })
        let pauses = Pauses()
        await #expect(throws: MailWriteError.copyNotFound) {
            try await Self.writer(f, pauses: pauses).archive(msgID: try f.id(Self.mixed.lowercased()))
        }
        #expect(await pauses.waited == MailboxWriter.searchRetries)
        #expect(await f.server.messages("INBOX")[1] != nil)
        #expect(!(await f.server.commands).contains { $0.hasPrefix("UID EXPUNGE") || $0.contains("(\\Deleted)") })
    }

    // MARK: RFC 6851 MOVE with RFC 4315 COPYUID

    @Test func moveWithCopyUIDNeedsNoSearchAndNoExpungeOfOurOwn() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS MOVE"))
        let id = try f.id(Self.mixed.lowercased())
        let tok = try await Self.writer(f).archive(msgID: id)
        guard case .move(_, let from, _, let to, _) = tok else { Issue.record("not a move"); return }
        #expect(to.folder == "Archive" && to.uidvalidity == 9 && to.uid == 2 && from.uid == 1)
        var cmds = await f.server.commands
        #expect(cmds.contains("UID MOVE 1 \"Archive\""))
        #expect(!cmds.contains { $0.hasPrefix("UID SEARCH") || $0.hasPrefix("UID COPY") || $0.hasPrefix("UID EXPUNGE") || $0.contains("Deleted") })
        // Read back by the COPYUID's destination UID.
        #expect(cmds.contains("UID FETCH 2 (UID FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"))
        #expect(try f.store.writeLog().map(\.action) == ["move->Archive"])
        #expect(try f.row(Self.mixed.lowercased()) == nil)

        // Undo: MOVE back by the destination UID, verified the same way.
        await f.server.clearLog()
        try await Self.writer(f).undo()
        cmds = await f.server.commands
        #expect(cmds.contains("UID MOVE 2 \"INBOX\""))
        #expect(await f.server.messages("INBOX").values.contains { $0.mail.messageID == Self.mixed })
        #expect(await f.server.messages("Archive").values.allSatisfy { $0.mail.messageID != Self.mixed })
        #expect(try f.row(Self.mixed.lowercased()) != nil)
        W.expectNoForbidden(cmds)
    }

    @Test func moveWithoutCopyUIDFindsTheArrivalPastUIDNext() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 MOVE") { $0.omitsCopyUID = true })
        try await Self.writer(f).archive(msgID: try f.id(Self.mixed.lowercased()))
        let cmds = await f.server.commands
        #expect(cmds.contains("UID FETCH 2:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"))
        #expect(await f.server.messages("Archive").values.filter { $0.mail.messageID == Self.mixed }.count == 1)
    }

    // MARK: RFC 6154 special-use

    @Test func theArchiveIsTheServersSpecialUseMailboxUnlessTheOwnerPickedOne() async throws {
        let f = try await W.Fixture { s in
            await s.add(W.mail(1))
            await s.add(W.mail(2))
            await s.addFolder("Archives", validity: 21)     // no "Archive" at all: the default name is missing
            await s.addFolder("Filed", validity: 22)
            await s.configure { $0.specialUse = ["Archives": "\\Archive"]; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE SPECIAL-USE" }
        }
        #expect(SpecialUse.load(account: "icloud", from: f.store)[.archive] == "Archives")
        let tok = try await Self.writer(f).archive(msgID: try f.id("m1@example.test"))
        guard case .move(_, _, _, let to, _) = tok else { Issue.record("not a move"); return }
        #expect(to.folder == "Archives")

        // A folder picked in Settings wins over the attribute.
        var account = f.account
        account.folders.removeAll { $0.role == .archive }
        account.folders.insert(MailFolder("Filed", .archive), at: 1)
        try MailAccounts.save([account], to: f.store)
        let again = try await Self.writer(f).archive(msgID: try f.id("m2@example.test"))
        guard case .move(_, _, _, let filed, _) = again else { Issue.record("not a move"); return }
        #expect(filed.folder == "Filed")
        #expect(await f.server.folders["Archive"] == nil, "nothing created")
    }

    @Test func localisedGmailIsReadAndArchivedThroughItsSpecialUseNames() async throws {
        let all = "[Google Mail]/All Mail"
        let f = try await W.Fixture(account: W.gmail) { s in
            await s.configure {
                $0.gmail = true
                $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1"
                $0.specialUse = [all: "\\All", "[Google Mail]/Drafts": "\\Drafts"]
            }
            await s.addFolder(all, validity: 31)
            await s.addFolder("[Google Mail]/Drafts", validity: 32)
            let uid = await s.add(W.mail(1), to: all)
            await s.setLabels(["\\Inbox"], uid: uid, in: all)
            await s.add(W.mail(1))
        }
        // The configured "[Gmail]/All Mail" is absent: All Mail is read under its localised name, INBOX is covered.
        let row = try #require(try f.row("m1@example.test"))
        #expect(try f.store.location(msgID: row.id, account: "gmail", folder: all) != nil)
        try await Self.writer(f).archive(msgID: row.id)
        #expect(await f.server.labels(uid: 1, in: all) == [])
        let cmds = await f.server.commands
        #expect(cmds.contains("UID STORE 1 -X-GM-LABELS.SILENT (\\Inbox)"))
        #expect(!cmds.contains { $0.contains("Deleted") || $0.hasPrefix("UID EXPUNGE") || $0.hasPrefix("UID MOVE") })
    }

    // MARK: Gmail rails

    @Test func gmailLabelChangesNeedXGMEXT1AndGmailIsNeverExpunged() async throws {
        let f = try await W.Fixture(account: W.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(W.mail(1))
        }
        await f.server.configure { $0.capabilities = "IMAP4rev1 UIDPLUS MOVE" }   // a proxy that hides the extension
        await #expect(throws: MailWriteError.noGmailExtensions) { try await Self.writer(f).archive(msgID: try f.id("m1@example.test")) }
        #expect(await f.server.labels(uid: 1, in: FakeIMAPServer.allMail) == ["\\Inbox"])
        await #expect(throws: MailWriteError.notOnGmail) { try await Self.writer(f).removeStrayCopies(accountID: "gmail") }
        #expect(!(await f.server.commands).contains { $0.hasPrefix("UID STORE") || $0.hasPrefix("UID EXPUNGE") })
    }

    // MARK: Stale UIDs and uncertain outcomes

    @Test func aChangedUIDValidityOnTheAuthorisingSelectStopsTheChange() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS MOVE"))
        await f.server.configure { $0.bumpValidityOnSelect = "INBOX" }
        let id = try f.id("m2@example.test")
        await #expect(throws: MailWriteError.notWhereItWas) { try await Self.writer(f).setFlag(.flagged, on: true, msgID: id) }
        #expect(!(await f.server.commands).contains { $0.hasPrefix("UID STORE") })
        await f.server.configure { $0.bumpValidityOnSelect = "INBOX" }
        await #expect(throws: MailWriteError.notWhereItWas) { try await Self.writer(f).archive(msgID: id) }
        #expect(!(await f.server.commands).contains { $0.hasPrefix("UID MOVE") || $0.hasPrefix("UID COPY") })
        await #expect(throws: MailWriteError.nothingToUndo) { try await Self.writer(f).undo() }
    }

    @Test func aConnectionLostAfterTheMoveIsUncertainAndNotRetried() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS MOVE") { $0.dropAfter = "UID MOVE" })
        let id = try f.id(Self.mixed.lowercased())
        await #expect(throws: MailWriteError.uncertain) { try await Self.writer(f).archive(msgID: id) }
        #expect((await f.server.commands).filter { $0.hasPrefix("UID MOVE") }.count == 1)
        #expect(try f.store.writeLog().last?.result == "failed: " + MailWriteError.uncertain.description)
        #expect(try f.store.undoToken() == nil)
        // The next sync shows what really happened: the move went through.
        await f.server.configure { $0.dropAfter = nil }
        let sync = MailSync(store: f.store, credentials: FakeCredentials(passwords: ["icloud": "synthetic-app-password"]),
                            clock: { Self.now }) { [server = f.server] _ in await server.connection() }
        _ = await sync.sync(f.account)
        #expect(try f.row(Self.mixed.lowercased()) == nil)
    }

    @Test func aDraftWhoseAnswerWasLostIsFoundAgainNotSavedTwice() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS MOVE") { $0.dropAfterAppend = true })
        let writer = Self.writer(f)
        let id = try f.id("m2@example.test")
        await #expect(throws: MailWriteError.uncertain) { try await writer.saveReplyDraft(msgID: id, text: "Yes, that works.") }
        #expect(await f.server.messages("Drafts").count == 1)
        let receipt = try await writer.saveReplyDraft(msgID: id, text: "Yes, that works.")
        #expect(await f.server.messages("Drafts").count == 1, "the same draft, not a second one")
        #expect(await f.server.messages("Drafts").values.first?.mail.messageID == receipt.mid)
        #expect((await f.server.commands).filter { $0.hasPrefix("APPEND") }.count == 1)
    }

    // MARK: Logins

    @Test func passwordsAreNeverSentToALoginDisabledServer() async throws {
        let server = FakeIMAPServer()
        await server.configure { $0.loginDisabled = true }
        let result = await MailConnectionTester(connector: { _ in await server.connection() })
            .test(W.icloud, password: "synthetic-app-password")
        #expect(!result.ok)
        #expect(!(await server.commands).contains { $0.hasPrefix("LOGIN") })
        await #expect(throws: (any Error).self) {
            _ = try await WriteSession.open(await server.connection(), username: "reader@example.test",
                                            login: .password("synthetic-app-password"), drafts: [])
        }
        #expect(!(await server.commands).contains { $0.hasPrefix("LOGIN") })
    }

    /// Outlook: XOAUTH2 on both the read and the write path; a token the server refuses is refreshed once.
    @Test func outlookSignsInWithXOAUTH2AndRefreshesARejectedToken() async throws {
        let account = MailAccount.outlook(username: "reader@example.test", clientID: "11111111-2222-3333-4444-555555555555")
        let server = FakeIMAPServer()
        await server.configure {
            $0.capabilities = "IMAP4rev1 UIDPLUS MOVE SPECIAL-USE AUTH=XOAUTH2"
            $0.validTokens = ["synthetic-fresh"]
            $0.specialUse = ["Archive": "\\Archive", "Drafts": "\\Drafts"]
        }
        await server.add(W.mail(1))
        await server.addFolder("Archive", validity: 41)
        await server.addFolder("Drafts", validity: 42)
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([account], to: store)
        let tokens = TokenCredentials(current: "synthetic-expired", fresh: "synthetic-fresh")

        let report = await MailSync(store: store, credentials: tokens, clock: { Self.now }) { _ in await server.connection() }.sync(account)
        #expect(report.succeeded)
        #expect(tokens.refreshes == 1)
        let cmds = await server.commands
        #expect(!cmds.contains { $0.hasPrefix("LOGIN") })
        let auth = try #require(cmds.last { $0.hasPrefix("AUTHENTICATE XOAUTH2 ") })
        let decoded = Data(base64Encoded: String(auth.dropFirst("AUTHENTICATE XOAUTH2 ".count))).map { String(decoding: $0, as: UTF8.self) }
        #expect(decoded == "user=reader@example.test\u{01}auth=Bearer synthetic-fresh\u{01}\u{01}")
        #expect(cmds.contains("<sasl answer>"), "the refused attempt was answered with an empty line")

        let writer = MailboxWriter(store: store, credentials: tokens, clock: { Self.now }) { _ in await server.connection() }
        try await writer.archive(msgID: try #require(try store.message(mid: "m1@example.test")).id)
        #expect(await server.messages("Archive").count == 1)
        #expect(OutlookOAuth.validClientID(account.oauthClientID ?? ""))
    }

    @Test func outlookOAuthSettingsFollowMicrosoftsRequirements() {
        let c = OAuthConfiguration.outlookIMAP(clientID: "11111111-2222-3333-4444-555555555555")
        #expect(c.scopes == ["https://outlook.office.com/IMAP.AccessAsUser.All", "https://outlook.office.com/SMTP.Send", "offline_access"])
        #expect(c.clientSecret == nil, "a public client: PKCE, no secret")
        #expect(c.authorizationEndpoint.absoluteString == "https://login.microsoftonline.com/common/oauth2/v2.0/authorize")
        #expect(c.tokenEndpoint.absoluteString == "https://login.microsoftonline.com/common/oauth2/v2.0/token")
        #expect(c.redirectURI.scheme == "msauth.dev.mpuricelli.counterphase", "a custom scheme ASWebAuthenticationSession catches")
        #expect(!OutlookOAuth.validClientID("not-a-guid") && !OutlookOAuth.validClientID(""))
        let a = MailAccount.outlook(username: "reader@example.test", clientID: "11111111-2222-3333-4444-555555555555")
        #expect(a.host == "outlook.office365.com" && a.port == 993 && a.usesOAuth)
        let decoded = try? JSONDecoder().decode(MailAccount.self, from: JSONEncoder().encode(a))
        #expect(decoded == a)
    }

    // MARK: Stray copies

    /// The failed archives left copies in Archive. The check reads only; the clean-up removes exactly those copies,
    /// each read back first, while the original stays in the inbox.
    @Test func strayCopiesAreCountedReadOnlyAndRemovedOnlyOnRequest() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS MOVE"))
        await f.server.add(Self.mail(1, id: Self.mixed), to: "Archive")   // UID 2
        await f.server.add(Self.mail(1, id: Self.mixed), to: "Archive")   // UID 3
        let failed = "failed: " + MailWriteError.copyNotFound.description
        for _ in 0..<2 {
            try f.store.appendWriteLog(WriteLogEntry(ts: 1, account: "icloud", folder: "INBOX", uid: 1, action: "move->Archive", result: failed))
        }
        let writer = Self.writer(f)
        let before = await f.server.folders.mapValues { $0.messages.keys.sorted() }
        let report = try await writer.strayCopies(accountID: "icloud")
        #expect(report.items.count == 1 && report.affected == 1 && report.copies == 2 && report.items[0].copies == [2, 3])
        #expect(report.summary.hasPrefix("2 stray copies of 1 message"))
        #expect(await f.server.folders.mapValues { $0.messages.keys.sorted() } == before, "the check changes nothing")
        #expect(!(await f.server.commands).contains { $0.hasPrefix("UID STORE") || $0.hasPrefix("UID EXPUNGE") || $0.hasPrefix("SELECT") })

        #expect(try await writer.removeStrayCopies(accountID: "icloud") == 2)
        #expect(await f.server.messages("Archive").keys.sorted() == [1], "the unrelated archived mail stays")
        #expect(await f.server.messages("INBOX")[1]?.mail.messageID == Self.mixed, "the original stays")
        let expunged = (await f.server.commands).filter { $0.hasPrefix("UID EXPUNGE") }
        #expect(expunged == ["UID EXPUNGE 2", "UID EXPUNGE 3"])
        #expect(try f.store.writeLog().suffix(2).map(\.result) == ["removed", "removed"])
        #expect(try await writer.strayCopies(accountID: "icloud").copies == 0)
        W.expectNoForbidden(await f.server.commands)
    }

    @Test func nothingIsRemovedWhenTheOriginalHasGone() async throws {
        let f = try await W.Fixture(seed: Self.seedICloud("IMAP4rev1 UIDPLUS MOVE"))
        await f.server.add(Self.mail(1, id: Self.mixed), to: "Archive")
        try f.store.appendWriteLog(WriteLogEntry(ts: 1, account: "icloud", folder: "INBOX", uid: 1, action: "move->Archive",
                                                 result: "failed: " + MailWriteError.copyNotFound.description))
        await f.server.remove(uid: 1)   // archived elsewhere since: the Archive copy is now the only one
        #expect(try await Self.writer(f).removeStrayCopies(accountID: "icloud") == 0)
        #expect(await f.server.messages("Archive").count == 2)
    }
}

/// OAuth credentials with a scripted refresh: the first token is refused, the refreshed one works.
final class TokenCredentials: MailCredentials, @unchecked Sendable {
    private let state: Mutex<(current: String, fresh: String, refreshes: Int)>
    init(current: String, fresh: String) { state = Mutex((current, fresh, 0)) }
    var refreshes: Int { state.withLock { $0.refreshes } }
    func password(for account: MailAccount) throws -> String? { nil }
    func login(for account: MailAccount) async throws -> MailLogin? { .bearer(state.withLock { $0.current }) }
    func refreshedLogin(for account: MailAccount, rejecting login: MailLogin) async throws -> MailLogin? {
        state.withLock { s in
            if case .bearer(let t) = login, t == s.current { s.current = s.fresh; s.refreshes += 1 }
            return .bearer(s.current)
        }
    }
}

@Test func outlookPersonalAddressesUseTheConsumersAuthority() {
    let id = "11111111-2222-3333-4444-555555555555"
    #expect(OAuthConfiguration.outlookIMAP(clientID: id, username: "reader@outlook.example.com").authorizationEndpoint.absoluteString.contains("/consumers/"))
    #expect(OAuthConfiguration.outlookIMAP(clientID: id, username: "reader@hotmail.example.org").tokenEndpoint.absoluteString.contains("/consumers/"))
    #expect(OAuthConfiguration.outlookIMAP(clientID: id, username: "someone@example.org").authorizationEndpoint.absoluteString.contains("/common/"))
    #expect(OAuthConfiguration.outlookIMAP(clientID: id).authorizationEndpoint.absoluteString.contains("/common/"))
}
