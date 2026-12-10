import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Guarded writes against the scripted fake server: every change is read back before the store changes, each stop
/// condition leaves the original alone, and each undoable change can be undone. Synthetic data only.
@Suite struct MailboxWriterTests {
    static let now = MailSyncTests.now
    static var statsDay: String { ReadingStats.day(now, calendar: ReadingStats.localCalendar()) }
    static let icloud = MailAccount.iCloud(username: "reader@example.test")
    static let gmail = MailAccount.gmail(username: "reader@example.test")
    /// Gmail read through INBOX (All Mail not read): the path kept for servers without All Mail.
    static var gmailInboxOnly: MailAccount {
        var a = MailAccount.gmail(username: "reader@example.test")
        a.folders = a.folders.map { $0.role == .all ? MailFolder($0.name, .all, sync: false) : $0 }
        return a
    }

    struct Fixture {
        let server: FakeIMAPServer
        let store: CounterphaseStore
        let writer: MailboxWriter
        let account: MailAccount

        init(account: MailAccount = MailboxWriterTests.icloud, seed: (FakeIMAPServer) async -> Void) async throws {
            server = FakeIMAPServer()
            store = try CounterphaseStore.inMemory()
            self.account = account
            try MailAccounts.save([account], to: store)
            await seed(server)
            let server = server
            let credentials = FakeCredentials(passwords: [account.id: "synthetic-app-password"])
            let sync = MailSync(store: store, credentials: credentials, clock: { MailboxWriterTests.now }) { _ in await server.connection() }
            let report = await sync.sync(account)
            #expect(report.succeeded)
            writer = MailboxWriter(store: store, credentials: credentials, clock: { MailboxWriterTests.now },
                                   timeZone: TimeZone(secondsFromGMT: 0)!) { _ in await server.connection() }
            await server.clearLog()
        }

        func id(_ mid: String) throws -> Int64 { try #require(try store.message(mid: mid)).id }
        func row(_ mid: String) throws -> InboxRow? { try store.inboxRows().first { $0.mid == mid } }
        func counts() async -> [String: Int] { await server.folders.mapValues(\.messages.count) }
    }

    static func mail(_ n: Int, id: String? = nil, to: String = "reader@example.test") -> FakeMail {
        FakeMail(messageID: id ?? "m\(n)@example.test", fromName: "Sender \(n)", from: "sender\(n)@example.test", to: to,
                 subject: "Synthetic subject \(n)", date: now.addingTimeInterval(-Double(n) * 3600),
                 plain: "Are you free on day \(n)?\nThanks.")
    }

    /// Three inbox mails (one read), an Archive mailbox with one mail, an empty Drafts mailbox.
    static func seedICloud(_ s: FakeIMAPServer) async {
        await s.add(mail(1))
        await s.add(mail(2), flags: ["\\Seen"])
        await s.add(mail(3))
        await s.addFolder("Archive", validity: 9)
        await s.add(mail(9), to: "Archive")
        await s.addFolder("Drafts", validity: 11)
    }

    /// Nothing ever sends, creates a mailbox, moves more than one message, or expunges more than one message.
    static func expectNoForbidden(_ commands: [String]) {
        for c in commands {
            let u = c.uppercased()
            if u.hasPrefix("UID MOVE ") { #expect(c.wholeMatch(of: /UID MOVE [0-9]+ "[^"]+"/) != nil) }
            #expect(!u.hasPrefix("CREATE") && !(u.contains("MOVE") && !u.hasPrefix("UID MOVE ")) && u != "EXPUNGE" && u != "CLOSE" && !u.contains("SEND")
                    && !u.hasPrefix("DELETE ") && !u.hasPrefix("RENAME"), "forbidden command")
            if u.hasPrefix("UID EXPUNGE ") { #expect(UInt32(c.dropFirst("UID EXPUNGE ".count)) != nil) }
            if u.hasPrefix("APPEND ") { #expect(c.hasSuffix("}") && c.contains("(\\Draft)") && !c.contains("\\Seen")) }
        }
    }

    // MARK: Pin and Read

    @Test func pinAndReadAreReadBackAndUndone() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        let id = try f.id("m1@example.test")
        let before = await f.counts()

        let tok = try await f.writer.setFlag(.flagged, on: true, msgID: id)
        #expect(await f.server.flags(uid: 1)?.contains("\\Flagged") == true)
        #expect(try f.row("m1@example.test")?.pinned == true)
        #expect(try await f.writer.lastUndo() == tok)
        try await f.writer.undo()
        #expect(await f.server.flags(uid: 1)?.contains("\\Flagged") == false)
        #expect(try f.row("m1@example.test")?.pinned == false)
        #expect(try f.row("m1@example.test")?.unread == true)
        #expect(try await f.writer.lastUndo() == nil)

        try await f.writer.setFlag(.seen, on: true, msgID: id)
        #expect(try f.row("m1@example.test")?.unread == false)
        try await f.writer.undo()
        #expect(try f.row("m1@example.test")?.unread == true)
        #expect(await f.server.unseen().contains(1))
        #expect(await f.counts() == before)

        let cmds = await f.server.commands
        Self.expectNoForbidden(cmds)
        #expect(cmds.contains("UID STORE 1 +FLAGS.SILENT (\\Flagged)") && cmds.contains("UID STORE 1 -FLAGS.SILENT (\\Seen)"))
        // Each change: look, select, store, look again.
        let actions = try f.store.writeLog().map(\.action)
        #expect(actions == ["+Flagged", "-Flagged", "+Seen", "-Seen"])
        #expect(try f.store.writeLog().allSatisfy { $0.result == "ok" && $0.folder == "INBOX" && $0.uid == 1 })
    }

    @Test func aFlagThatDoesNotStickLeavesTheStoreUnchanged() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        await f.server.configure { $0.ignoresStores = true }
        let id = try f.id("m1@example.test")
        await #expect(throws: MailWriteError.readBackFailed) { try await f.writer.setFlag(.flagged, on: true, msgID: id) }
        #expect(try f.row("m1@example.test")?.pinned == false)
        #expect(try f.store.undoToken() == nil)
        #expect(try f.store.writeLog().map(\.result) == ["failed: the change could not be read back"])
    }

    @Test func aMessageThatMovedElsewhereIsNotTouched() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        await f.server.remove(uid: 1)
        await f.server.add(Self.mail(7))   // UID 4: another message
        let id = try f.id("m1@example.test")
        await #expect(throws: MailWriteError.notWhereItWas) { try await f.writer.setFlag(.flagged, on: true, msgID: id) }
        await #expect(throws: MailWriteError.notWhereItWas) { try await f.writer.archive(msgID: id) }
        #expect(!(await f.server.commands).contains { $0.hasPrefix("UID STORE") || $0.hasPrefix("UID COPY") })
    }

    // MARK: Archive (iCloud)

    @Test func archiveCopiesVerifiesThenRemovesOneAndUndoBringsItBack() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        let id = try f.id("m3@example.test")
        let before = await f.counts()

        let tok = try await f.writer.archive(msgID: id)
        guard case .move(_, let from, _, let to, _) = tok else { Issue.record("not a move"); return }
        #expect(from.folder == "INBOX" && from.uid == 3 && to.folder == "Archive" && to.uidvalidity == 9)
        #expect(try f.row("m3@example.test") == nil)
        #expect(await f.server.messages("INBOX").count == before["INBOX"]! - 1)
        #expect(await f.server.messages("Archive")[UInt32(to.uid)]?.mail.messageID == "m3@example.test")
        #expect(await f.server.folders.values.allSatisfy { $0.messages.values.allSatisfy { !$0.flags.contains("\\Deleted") } })

        var cmds = await f.server.commands
        let copy = try #require(cmds.firstIndex(of: "UID COPY 3 \"Archive\""))
        let expunge = try #require(cmds.firstIndex(of: "UID EXPUNGE 3"))
        #expect(copy < expunge)
        #expect(cmds.filter { $0.hasPrefix("UID EXPUNGE") }.count == 1)
        // The copy was found by Message-ID and read back before the original was marked.
        let readBack = try #require(cmds.lastIndex(of: "UID FETCH \(to.uid) (UID FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"))
        #expect(copy < readBack && readBack < cmds.firstIndex(of: "UID STORE 3 +FLAGS.SILENT (\\Deleted)")!)
        Self.expectNoForbidden(cmds)
        #expect(try f.store.writeLog().map(\.action) == ["copy<-INBOX", "move->Archive"])
        #expect(try f.store.writeLog().map(\.result) == ["verified", "ok"])

        await f.server.clearLog()
        try await f.writer.undo()
        let back = try #require(try f.row("m3@example.test"))
        #expect(back.unread)   // flags travel with the message
        #expect(await f.counts() == before)
        cmds = await f.server.commands
        #expect(cmds.contains("UID COPY \(to.uid) \"INBOX\"") && cmds.contains("UID EXPUNGE \(to.uid)"))
        Self.expectNoForbidden(cmds)
        // The store follows the copy: the Archive location is gone, the new INBOX one is live.
        #expect(try f.store.location(msgID: id, account: "icloud", folder: "Archive") == nil)
        #expect(try f.store.location(msgID: id, account: "icloud", folder: "INBOX")?.key.uid == 4)
        #expect(try f.store.stats(from: Self.statsDay, through: Self.statsDay).mail == [
            MailActionStat(day: Self.statsDay, action: .archived, count: 0),
        ])
    }

    @Test func undoAfterMidnightDecrementsOnlyTheOriginalDaysCount() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        let id = try f.id("m3@example.test")
        let token = try await f.writer.archive(msgID: id)
        let tomorrow = Self.now.addingTimeInterval(86_400)
        let later = MailboxWriter(store: f.store, credentials: FakeCredentials(passwords: [f.account.id: "synthetic-app-password"]),
                                  clock: { tomorrow }, timeZone: .gmt) { _ in await f.server.connection() }
        let tomorrowDay = ReadingStats.day(tomorrow, calendar: ReadingStats.localCalendar())
        try f.store.appendWriteLog(WriteLogEntry(ts: Int(tomorrow.timeIntervalSince1970), account: f.account.id,
                                                 folder: "INBOX", uid: 91, action: "move->Archive", result: "ok"),
                                   statsAction: .archived)
        try await later.undo(token)
        #expect(try f.store.stats(from: Self.statsDay, through: tomorrowDay).mail == [
            MailActionStat(day: Self.statsDay, action: .archived, count: 0),
            MailActionStat(day: tomorrowDay, action: .archived, count: 1),
        ])
    }

    // MARK: Delete (the row checkmark, Settings → Mail → Checkmark: Delete)

    @Test func deleteMovesToTrashVerifiedAndUndoBringsItBack() async throws {
        let f = try await Fixture { s in
            await Self.seedICloud(s)
            await s.addFolder("Deleted Messages", validity: 13)
        }
        let id = try f.id("m1@example.test")
        let before = await f.counts()
        let tok = try await f.writer.trash(msgID: id)
        guard case .move(_, let from, _, let to, let role) = tok else { Issue.record("not a move"); return }
        #expect(from.folder == "INBOX" && to.folder == "Deleted Messages" && role == .trash)
        #expect(try f.row("m1@example.test") == nil)
        #expect(await f.server.messages("Deleted Messages")[UInt32(to.uid)]?.mail.messageID == "m1@example.test")
        Self.expectNoForbidden(await f.server.commands)
        #expect(try f.store.writeLog().last?.action == "move->Deleted Messages")

        try await f.writer.undo()
        #expect(try f.row("m1@example.test") != nil)
        #expect(await f.counts() == before)
        #expect(try f.store.stats(from: Self.statsDay, through: Self.statsDay).mail == [
            MailActionStat(day: Self.statsDay, action: .deleted, count: 0),
        ])
    }

    @Test func deleteNeedsATrashMailboxAndIsNeverOnGmail() async throws {
        let f = try await Fixture(seed: Self.seedICloud)          // no "Deleted Messages" on this server
        let id = try f.id("m1@example.test")
        await #expect(throws: MailWriteError.mailboxMissing) { try await f.writer.trash(msgID: id) }
        #expect(try f.row("m1@example.test") != nil)

        let g = try await Fixture(account: Self.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(Self.mail(1))
            await s.addFolder("[Gmail]/Drafts")
        }
        await #expect(throws: MailWriteError.trashOnGmail) { try await g.writer.trash(msgID: try g.id("m1@example.test")) }
        #expect(await !g.server.commands.contains { $0.hasPrefix("UID MOVE") || $0.hasPrefix("UID COPY") || $0.contains("FLAGS") })
    }

    @Test(arguments: StopCase.allCases)
    func archiveStopsAndKeepsTheOriginal(_ stop: StopCase) async throws {
        let f = try await Fixture { s in
            await Self.seedICloud(s)
            await s.add(FakeMail(messageID: nil, subject: "No id", date: Self.now.addingTimeInterval(-60), plain: "x"))   // UID 4
            switch stop {
            case .copyLost: await s.configure { $0.losesCopies = true }
            case .noDestination: break
            case .noUIDPLUS: await s.configure { $0.capabilities = "IMAP4rev1" }
            case .copyNotReadable: await s.configure { $0.hidesFetchIn = ["Archive"] }
            case .noMessageID: break
            }
        }
        if stop == .noDestination {
            var account = f.account
            account.folders.removeAll { $0.role == .archive }
            account.folders.append(MailFolder("Archive Box", .archive))   // configured, but not on the server
            try MailAccounts.save([account], to: f.store)
        }
        let mid = stop == .noMessageID ? try #require(try f.store.inboxRows().first { $0.mid.hasPrefix("nomid:") }).mid : "m1@example.test"
        let id = try f.id(mid)
        let before = await f.server.folders.mapValues { $0.messages.keys.sorted() }

        await #expect(throws: stop.error) { try await f.writer.archive(msgID: id) }

        let after = await f.server.folders.mapValues { $0.messages.keys.sorted() }
        if stop == .copyNotReadable {
            #expect(after["INBOX"] == before["INBOX"])   // the unverifiable copy stays; the original is untouched
        } else {
            #expect(after == before)                     // nothing moved, nothing removed
        }
        let cmds = await f.server.commands
        #expect(!cmds.contains { $0.hasPrefix("UID EXPUNGE") || $0.contains("+FLAGS.SILENT (\\Deleted)") })
        Self.expectNoForbidden(cmds)
        #expect(try f.row(mid) != nil)                   // still in the inbox, locally too
        #expect(try f.store.undoToken() == nil)
        #expect(try f.store.writeLog().last?.result == "failed: " + stop.error.description)
    }

    enum StopCase: String, CaseIterable, Sendable {
        case copyLost, noDestination, noUIDPLUS, copyNotReadable, noMessageID
        var error: MailWriteError {
            switch self {
            case .copyLost: .copyNotFound
            case .noDestination: .mailboxMissing
            case .noUIDPLUS: .noUIDPLUS
            case .copyNotReadable: .copyNotVerified
            case .noMessageID: .noMessageID
            }
        }
    }

    @Test func aRefusedExpungeIsReportedAndClearsTheMark() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        await f.server.configure { $0.refusesExpunge = true }
        let id = try f.id("m1@example.test")
        await #expect(throws: MailWriteError.originalNotRemoved) { try await f.writer.archive(msgID: id) }
        #expect(await f.server.flags(uid: 1)?.contains("\\Deleted") == false)
        #expect(await f.server.messages("INBOX")[1] != nil)
        #expect(try f.row("m1@example.test") != nil)   // the store was not changed
        #expect(try f.store.undoToken() == nil)
    }

    // MARK: Archive (Gmail)

    @Test(arguments: [true, false])
    func gmailArchiveRemovesTheInboxLabelAndUndoAddsItBack(readsAllMail: Bool) async throws {
        let f = try await Fixture(account: readsAllMail ? Self.gmail : Self.gmailInboxOnly) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(Self.mail(1))
            await s.addGmail(Self.mail(2))
            await s.addFolder("[Gmail]/Drafts")
        }
        let id = try f.id("m1@example.test")
        let tok = try await f.writer.archive(msgID: id)
        guard case .inboxLabel(_, let all, let inbox) = tok else { Issue.record("not a label change"); return }
        // Read through All Mail, the inbox is the label; read through INBOX, the INBOX copy leaves with it.
        #expect(all.folder == "[Gmail]/All Mail" && inbox?.folder == (readsAllMail ? nil : "INBOX"))
        #expect(await f.server.labels(uid: UInt32(all.uid), in: "[Gmail]/All Mail") == [])
        #expect(await f.server.messages("INBOX").values.allSatisfy { $0.mail.messageID != "m1@example.test" })
        #expect(await f.server.messages("[Gmail]/All Mail").count == 2)   // the message stays in All Mail
        #expect(try f.row("m1@example.test") == nil)
        var cmds = await f.server.commands
        #expect(cmds.contains("UID STORE \(all.uid) -X-GM-LABELS.SILENT (\\Inbox)"))
        #expect(!cmds.contains { $0.hasPrefix("UID COPY") || $0.hasPrefix("UID EXPUNGE") })
        Self.expectNoForbidden(cmds)

        await f.server.clearLog()
        try await f.writer.undo()
        #expect(await f.server.labels(uid: UInt32(all.uid), in: "[Gmail]/All Mail") == ["\\Inbox"])
        #expect(try f.row("m1@example.test") != nil)
        cmds = await f.server.commands
        Self.expectNoForbidden(cmds)
        let actions = try f.store.writeLog().map(\.action)
        #expect(actions.prefix(2) == ["-InboxLabel", "+InboxLabel"])
        #expect(actions.count == 3 && actions.last?.hasPrefix("undo-stat:") == true)
        #expect(try f.store.stats(from: Self.statsDay, through: Self.statsDay).mail == [
            MailActionStat(day: Self.statsDay, action: .archived, count: 0),
        ])
    }

    @Test func gmailLabelThatDoesNotStickLeavesTheStoreUnchanged() async throws {
        let f = try await Fixture(account: Self.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(Self.mail(1))
        }
        await f.server.configure { $0.ignoresStores = true }
        await #expect(throws: MailWriteError.readBackFailed) { try await f.writer.archive(msgID: try f.id("m1@example.test")) }
        #expect(try f.row("m1@example.test") != nil)
    }

    // MARK: Later

    @Test func laterIsLocalAndUndoable() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        let id = try f.id("m1@example.test")
        let until = Int(Self.now.timeIntervalSince1970) + 86_400
        try await f.writer.later(msgID: id, until: until)
        #expect(try f.store.snoozed(kind: "mail", now: Int(Self.now.timeIntervalSince1970)) == [String(id): until])
        try await f.writer.undo()
        #expect(try f.store.snoozed(kind: "mail", now: Int(Self.now.timeIntervalSince1970)).isEmpty)
        await #expect(throws: MailWriteError.pickFutureTime) { try await f.writer.later(msgID: id, until: until - 2 * 86_400) }
        #expect(await f.server.commands.isEmpty)   // no server change
        #expect(try f.store.writeLog().isEmpty)
        await #expect(throws: MailWriteError.nothingToUndo) { try await f.writer.undo() }
    }

    // MARK: Reply to Drafts

    @Test func replyIsSavedAsADraftReadBackAndNeverSent() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        let id = try f.id("m1@example.test")
        try await f.writer.setFlag(.flagged, on: true, msgID: id)
        let undo = try await f.writer.lastUndo()
        await f.server.clearLog()

        let receipt = try await f.writer.saveReplyDraft(msgID: id, text: "Yes, day one works. Café at noon?")
        #expect(receipt.folder == "Drafts" && receipt.from == "reader@example.test" && receipt.to == "sender1@example.test")
        let stored = try #require(await f.server.messages("Drafts")[UInt32(receipt.uid)])
        #expect(stored.flags == ["\\Draft"])                         // \Draft, not \Seen
        #expect(stored.mail.messageID == receipt.mid)
        let raw = try #require(await f.server.lastRaw(in: "Drafts"))
        for part in ["From: reader@example.test", "To: sender1@example.test", "Subject: Re: Synthetic subject 1",
                     "In-Reply-To: <m1@example.test>", "References: <m1@example.test>", "Yes, day one works. Caf=C3=A9 at noon?",
                     "> Are you free on day 1?", "Content-Transfer-Encoding: quoted-printable"] {
            #expect(raw.contains(part), "missing \(part)")
        }
        #expect(raw.utf8.allSatisfy { $0 < 128 })
        #expect(receipt.openInMail?.scheme == "message")

        let cmds = await f.server.commands
        Self.expectNoForbidden(cmds)
        #expect(cmds.filter { $0.hasPrefix("APPEND") } == ["APPEND \"Drafts\" (\\Draft) {\(raw.utf8.count)}"])
        // Found by Message-ID before and after, then read back.
        #expect(cmds.filter { $0 == "UID SEARCH HEADER Message-ID \"<\(receipt.mid)>\"" }.count == 2)
        #expect(try await f.writer.lastUndo() == undo)               // a draft has no undo; the last undo stays
        #expect(try f.store.writeLog().last.map { [$0.action, $0.result, $0.folder] } == ["draft", "ok", "Drafts"])

        await #expect(throws: MailWriteError.emptyReply) { try await f.writer.saveReplyDraft(msgID: id, text: "  \n ") }
    }

    @Test func aDraftThatCannotBeReadBackIsReported() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        await f.server.configure { $0.ignoresAppends = true }
        await #expect(throws: MailWriteError.readBackFailed) {
            try await f.writer.saveReplyDraft(msgID: try f.id("m1@example.test"), text: "Hello")
        }
        #expect(try f.store.writeLog().last?.result == "failed: the change could not be read back")
    }

    @Test func aMissingDraftsMailboxIsNeverCreated() async throws {
        let f = try await Fixture { s in
            await s.add(Self.mail(1))
            await s.addFolder("Archive")
        }
        await #expect(throws: MailWriteError.mailboxMissing) {
            try await f.writer.saveReplyDraft(msgID: try f.id("m1@example.test"), text: "Hello")
        }
        let cmds = await f.server.commands
        #expect(!cmds.contains { $0.hasPrefix("APPEND") || $0.hasPrefix("CREATE") })
        #expect(await f.server.folders["Drafts"] == nil)
    }

    // MARK: One at a time, and the log

    @Test func oneChangeAtATime() async throws {
        let gate = Gate()
        let server = FakeIMAPServer()
        await Self.seedICloud(server)
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([Self.icloud], to: store)
        let credentials = FakeCredentials(passwords: ["icloud": "synthetic-app-password"])
        _ = await MailSync(store: store, credentials: credentials, clock: { Self.now }) { _ in await server.connection() }.sync(Self.icloud)
        let writer = MailboxWriter(store: store, credentials: credentials, clock: { Self.now }) { _ in
            await gate.wait()
            return await server.connection()
        }
        let id = try #require(try store.message(mid: "m1@example.test")).id
        let first = Task { try await writer.setFlag(.flagged, on: true, msgID: id) }
        while !(await gate.waiting) { await Task.yield() }
        await #expect(throws: MailWriteError.busy) { try await writer.archive(msgID: id) }
        await gate.open()
        _ = try await first.value
        #expect(await server.flags(uid: 1)?.contains("\\Flagged") == true)
        #expect(await server.messages("INBOX")[1] != nil)   // the archive never ran
    }

    @Test func theWriteLogCarriesNoContent() async throws {
        let f = try await Fixture(seed: Self.seedICloud)
        let id = try f.id("m1@example.test")
        try await f.writer.setFlag(.flagged, on: true, msgID: id)
        try await f.writer.archive(msgID: id)
        try await f.writer.undo()
        _ = try await f.writer.saveReplyDraft(msgID: id, text: "Private words")
        await f.server.configure { $0.losesCopies = true }
        _ = try? await f.writer.archive(msgID: id)
        let log = try f.store.writeLog()
        #expect(log.count == 8)
        #expect(log.count(where: { $0.action.hasPrefix("undo-stat:") }) == 1)
        let text = log.map { "\($0.account) \($0.folder) \($0.uid ?? 0) \($0.action) \($0.result)" }.joined(separator: "\n")
        for secret in ["m1@", "example.test", "Synthetic", "Sender", "Private", "subject"] { #expect(!text.contains(secret)) }
    }

    // MARK: Reply builder

    @Test func replyBuilderPicksTheAddressAndEncodes() throws {
        let h = MessageHeader(mid: "x1@example.test", account: "icloud", ts: 1_796_083_200, fromName: "Ana", fromAddr: "ana@example.test",
                              toAddrs: "team@example.test second@example.test", ccAddrs: "", replyTo: "list@example.test",
                              subject: "RE: Café plans", refs: "r0@example.test")
        #expect(try ReplyBuilder.myAddress(header: h, known: ["first@example.test", "second@example.test"]) == "second@example.test")
        #expect(try ReplyBuilder.myAddress(header: h, known: ["first@example.test"]) == "first@example.test")
        #expect(throws: MailWriteError.noSendingAddress) { try ReplyBuilder.myAddress(header: h, known: []) }
        let d = try ReplyBuilder.build(header: h, quoteText: "Line one\nLine two", text: "Fine.", known: ["second@example.test"],
                                       now: Self.now, timeZone: TimeZone(secondsFromGMT: 0)!, makeID: { "fixed" })
        let raw = String(decoding: d.raw, as: UTF8.self)
        #expect(d.to == "list@example.test" && d.mid == "fixed@example.test" && d.subject == "RE: Café plans")
        #expect(raw.contains("Subject: =?UTF-8?B?") && raw.contains("Message-ID: <fixed@example.test>"))
        #expect(raw.contains("References: <r0@example.test> <x1@example.test>"))
        #expect(raw.contains("On 01 December 2026 at 00:00, Ana wrote:\r\n> Line one\r\n> Line two"))
        #expect(!raw.contains("\n\n") && raw.utf8.allSatisfy { $0 < 128 })
        var noID = h
        noID.mid = "nomid:abc"
        let plain = String(decoding: try ReplyBuilder.build(header: noID, quoteText: "", text: "x", known: ["a@example.test"], now: Self.now).raw,
                           as: UTF8.self)
        #expect(!plain.contains("In-Reply-To") && !plain.contains("References"))
        #expect(ReplyBuilder.quotedPrintable(String(repeating: "a", count: 100)).split(separator: "\r\n").allSatisfy { $0.count <= 76 })
        #expect(ReplyBuilder.oneLine("a\r\nBcc: x@y") == "a Bcc: x@y")
    }

    // MARK: Batch archive (session reuse)

    @Test func archiveBatchReusesOneSessionPerAccountOnICloudAndGmail() async throws {
        let icloudServer = FakeIMAPServer()
        await Self.seedICloud(icloudServer)
        let gmailServer = FakeIMAPServer()
        await gmailServer.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
        await gmailServer.addGmail(Self.mail(10))
        await gmailServer.addGmail(Self.mail(11))
        await gmailServer.addFolder("[Gmail]/Drafts")

        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([Self.icloud, Self.gmail], to: store)
        let credentials = FakeCredentials(passwords: ["icloud": "synthetic-app-password", "gmail": "synthetic-app-password"])
        _ = await MailSync(store: store, credentials: credentials, clock: { Self.now }) { a in
            a.id == "gmail" ? await gmailServer.connection() : await icloudServer.connection()
        }.syncAll()

        actor Counter {
            var counts: [String: Int] = [:]
            func bump(_ id: String) { counts[id, default: 0] += 1 }
        }
        let connections = Counter()
        let writer = MailboxWriter(store: store, credentials: credentials, clock: { Self.now }, pause: { _ in }) { a in
            await connections.bump(a.id)
            return a.id == "gmail" ? await gmailServer.connection() : await icloudServer.connection()
        }

        let ids = [
            try #require(try store.message(mid: "m1@example.test")).id,
            try #require(try store.message(mid: "m10@example.test")).id,
            try #require(try store.message(mid: "m2@example.test")).id,
            try #require(try store.message(mid: "m11@example.test")).id,
            try #require(try store.message(mid: "m3@example.test")).id,
        ]
        actor Progress {
            var seen: [Int] = []
            func add(_ n: Int) { seen.append(n) }
        }
        let progress = Progress()
        let out = await writer.archiveBatch(msgIDs: ids) { n in
            Task { await progress.add(n) }
        }

        #expect(Set(out.archived) == Set(ids))
        #expect(out.failed.isEmpty)
        #expect(out.undo.count == 5)
        #expect(await connections.counts["icloud"] == 1, "all 3 iCloud messages should share one IMAP session")
        #expect(await connections.counts["gmail"] == 1, "both Gmail messages should share one IMAP session")
        #expect(await icloudServer.messages("INBOX").isEmpty)
        #expect(await icloudServer.messages("Archive").count == 4)
        #expect(await gmailServer.messages("INBOX").isEmpty)
        #expect(await gmailServer.messages("[Gmail]/All Mail").count == 2)
        #expect(try store.inboxRows().isEmpty)
        Self.expectNoForbidden(await icloudServer.commands)
        Self.expectNoForbidden(await gmailServer.commands)
    }
}

/// Holds connections until the test opens it.
actor Gate {
    private var continuations: [CheckedContinuation<Void, Never>] = []
    private var isOpen = false
    var waiting: Bool { !continuations.isEmpty }
    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { continuations.append($0) }
    }
    func open() {
        isOpen = true
        continuations.forEach { $0.resume() }
        continuations = []
    }
}
