import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Every role folder, read as the prototype's ingest reads it, against the scripted fake server: roles stored per copy,
/// folders missing on the server skipped (never created), Gmail inbox membership from X-GM-LABELS, the unread set
/// unchanged, nothing but read commands on the wire, and sent mail feeding the history the pipeline computes.
/// Synthetic data only.
@Suite struct FolderSyncTests {
    static let now = MailSyncTests.now
    static let day = MailSyncTests.day
    /// Every role folder read: Junk, off by default since 2 December 2026, is switched on here. Inbox only, so the
    /// filed folders are context as before 3 December 2026 (`FiledFolderTests` covers them shown).
    static let icloud: MailAccount = {
        var a = MailAccount.iCloud(username: "reader@example.test")
        for i in a.folders.indices where a.folders[i].role == .junk { a.folders[i].sync = true }
        a.folderChoice = .inboxOnly
        return a
    }()
    static let gmail = MailAccount.gmail(username: "reader@example.test")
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
                            clock: { FolderSyncTests.now }) { _ in await server.connection() }
        }

        /// Message-ID → the roles of its live copies, as the pipeline loads them.
        func roles() throws -> [String: String] {
            Dictionary(try store.pipelineMessages().map { ($0.mid, $0.roles.sorted().joined(separator: ",")) },
                       uniquingKeysWith: { a, _ in a })
        }

        func snippet(_ mid: String) throws -> String { try #require(try store.message(mid: mid)).header.snippet }
        func id(_ mid: String) throws -> Int64 { try #require(try store.message(mid: mid)).id }
    }

    static func mail(_ name: String, from: String = "person@example.test", fromName: String = "Synthetic Person",
                     to: String = me, subject: String? = nil, daysAgo: Double, inReplyTo: String? = nil) -> FakeMail {
        FakeMail(messageID: "\(name)@example.test", fromName: fromName, from: from, to: to, subject: subject ?? "Subject \(name)",
                 date: now.addingTimeInterval(-daysAgo * day), plain: "Body of \(name). Thanks.", inReplyTo: inReplyTo)
    }

    /// One mail in each of the prototype's iCloud folders that exist here; "Archive/2026" and "Sent" are missing.
    static func seedICloud(_ s: FakeIMAPServer) async {
        await s.add(mail("inbox", daysAgo: 1))
        await s.add(mail("inbox-read", daysAgo: 2), flags: ["\\Seen"])
        for (folder, name) in [("Archive", "archived"), ("Archive/2025", "archived-2025"), ("Important", "important"),
                               ("Newsletters", "newsletter"), ("Junk", "junk"), ("Starred", "starred"), ("Trash/To Read", "later")] {
            await s.add(mail(name, daysAgo: 3), to: folder)
        }
        await s.add(mail("sent", from: me, fromName: "Reader", to: "person@example.test", daysAgo: 2), to: "Sent Messages", flags: ["\\Seen"])
        await s.add(mail("draft", from: me, fromName: "Reader", to: "person@example.test", daysAgo: 1), to: "Drafts",
                    flags: ["\\Seen", "\\Draft"])
    }

    /// Every flag in every folder, to prove a sync changed none.
    static func allFlags(_ s: FakeIMAPServer) async -> [String: [UInt32: Set<String>]] {
        var out: [String: [UInt32: Set<String>]] = [:]
        for name in await s.folders.keys { out[name] = await s.allFlags(name) }
        return out
    }

    // MARK: Folder roles

    @Test func everyRoleFolderIsReadAndMissingFoldersAreSkipped() async throws {
        let f = try Fixture()
        await Self.seedICloud(f.server)
        let foldersBefore = await f.server.folders.keys.sorted()
        let flagsBefore = await Self.allFlags(f.server)

        let report = await f.sync.sync(Self.icloud)
        #expect(report.succeeded && report.faults.isEmpty)
        #expect(report.skipped == ["Archive/2026", "Sent"])
        // Drafts are read too since 8 December 2026 (headers only, read-only) so Ask and Search find a draft.
        #expect(report.folders.map(\.folder) == Self.icloud.syncedFolders.map(\.name) + ["Drafts"])
        // Missing folders are reported in the counts, never examined and never created; Trash is not read.
        #expect(await f.server.folders.keys.sorted() == foldersBefore)
        let commands = await f.server.commands
        #expect(!commands.contains { $0.hasPrefix("EXAMINE") && ($0.contains("Archive/2026") || $0.hasSuffix("\"Sent\"")) })
        #expect(commands.contains { $0 == "EXAMINE \"Drafts\"" })
        #expect(!commands.contains { $0.hasPrefix("EXAMINE") && $0.contains("Deleted Messages") })
        #expect(commands.filter { $0 == ReadGuard.listAll }.count == 1)
        #expect(try f.store.syncRuns().filter(\.skipped).map(\.folder).sorted() == ["Archive/2026", "Sent"])

        // Each copy keeps its folder's role, as the prototype's sources name them.
        #expect(try f.roles() == [
            "inbox@example.test": "inbox", "inbox-read@example.test": "inbox", "archived@example.test": "archive",
            "archived-2025@example.test": "archive", "important@example.test": "important", "newsletter@example.test": "newsletters",
            "junk@example.test": "junk", "starred@example.test": "starred", "later@example.test": "later", "sent@example.test": "sent",
        ])
        // Headers and a body peek for every role, full bodies only for inbox mail. Sent has been peeked too since
        // 6 December 2026 (60b9a064): conversations show your own turns ("You: …") from the stored preview.
        #expect(try f.snippet("archived@example.test") == "Body of archived. Thanks.")
        #expect(try f.snippet("junk@example.test") == "Body of junk. Thanks.")
        #expect(try f.snippet("sent@example.test") == "Body of sent. Thanks.")
        #expect(try f.store.message(mid: "sent@example.test")?.header.toAddrs == "person@example.test")
        #expect(try f.store.bodyIDs() == [try f.id("inbox@example.test"), try f.id("inbox-read@example.test")])
        // The draft is stored with its role but never reaches the pipeline, the inbox or a body; Sent mail's text is in
        // the search index (no body row).
        #expect(try f.store.message(mid: "draft@example.test") != nil)
        #expect(try f.store.inboxLocations()[try f.id("draft@example.test")] == nil)
        #expect(try f.store.indexedText(msgID: try f.id("sent@example.test")) == "Body of sent. Thanks.")

        // The unread set and every flag are unchanged; the proof is taken on the inbox only.
        #expect(await Self.allFlags(f.server) == flagsBefore)
        let inbox = try #require(report.folders.first { $0.folder == "INBOX" })
        #expect(inbox.unreadBefore == 1 && inbox.unreadAfter == 1 && inbox.unreadLost == 0 && inbox.bodies == 2)
        #expect(report.folders.filter { $0.folder != "INBOX" }.allSatisfy { $0.unreadBefore == 0 && $0.bodies == 0 })
        let examined = commands.filter { $0.hasPrefix("EXAMINE") }
        #expect(commands.filter { $0.hasPrefix("UID SEARCH UNSEEN") }.count == 2)   // before and after, INBOX only
        #expect(examined.count >= 9)
        Self.expectReadOnly(commands)

        // Incremental: a second sync reads only what is new, and is just as silent.
        await f.server.clearLog()
        await f.server.add(Self.mail("archived-later", daysAgo: 0), to: "Archive")
        let again = await f.sync.sync(Self.icloud)
        #expect(again.folders.first { $0.folder == "Archive" }?.newMessages == 1)
        #expect(again.folders.filter { $0.folder != "Archive" }.allSatisfy { $0.newMessages == 0 && !$0.firstPull })
        #expect(await Self.allFlags(f.server).filter { $0.key != "Archive" } == flagsBefore.filter { $0.key != "Archive" })
        Self.expectReadOnly(await f.server.commands)
    }

    @Test func aServerThatWillNotListStillCreatesNothing() async throws {
        let f = try Fixture()
        await Self.seedICloud(f.server)
        await f.server.configure { $0.refusesList = true }
        let before = await f.server.folders.keys.sorted()
        let report = await f.sync.sync(Self.icloud)
        // Every folder is tried; the missing ones fail on EXAMINE alone.
        #expect(report.folders.filter { $0.error != nil }.map(\.folder) == ["Archive/2026", "Sent"])
        #expect(report.folders.filter { $0.error == nil }.count == 9)
        #expect(await f.server.folders.keys.sorted() == before)
        Self.expectReadOnly(await f.server.commands)
    }

    // MARK: Gmail

    /// All Mail with labels; INBOX holds the two \Inbox mails, as Gmail shows it.
    static func seedGmail(_ s: FakeIMAPServer) async {
        await s.configure { $0.gmail = true }
        await s.addGmail(mail("g-inbox", daysAgo: 1))
        let important = await s.addGmail(mail("g-important", daysAgo: 2), flags: ["\\Seen"])
        await s.setLabels(["\\Inbox", "\\Important"], uid: important.all, in: FakeIMAPServer.allMail)
        await s.addAllMail(mail("g-archived", daysAgo: 3), labels: [], flags: ["\\Seen"])
        await s.addAllMail(mail("g-sent", from: me, fromName: "Reader", to: "person@example.test", daysAgo: 2), labels: ["\\Sent"],
                           flags: ["\\Seen"])
        await s.addFolder("[Gmail]/Drafts")
        await s.addFolder("[Gmail]/Sent Mail")
    }

    @Test func gmailInboxMembershipComesFromTheInboxLabel() async throws {
        let f = try Fixture()
        await Self.seedGmail(f.server)
        let flagsBefore = await Self.allFlags(f.server)
        let report = await f.sync.sync(Self.gmail)
        #expect(report.succeeded && report.skipped.isEmpty)
        // All Mail is read with its labels, then Sent Mail (read by default since 2 December 2026); INBOX is not read.
        #expect(report.folders.map(\.folder) == ["[Gmail]/All Mail", "[Gmail]/Sent Mail"])
        let commands = await f.server.commands
        #expect(!commands.contains("EXAMINE \"INBOX\""))
        #expect(commands.contains { $0.hasPrefix("UID FETCH") && $0.contains("X-GM-LABELS") })

        #expect(try f.store.inboxRows().map(\.mid) == ["g-inbox@example.test", "g-important@example.test"])
        #expect(try f.store.bodyIDs() == [try f.id("g-inbox@example.test"), try f.id("g-important@example.test")])
        // Labels become the prototype's roles for the pipeline.
        let roles = Dictionary(try f.store.pipelineMessages().map { ($0.mid, $0.roles) }, uniquingKeysWith: { a, _ in a })
        #expect(roles["g-inbox@example.test"] == ["inbox"])
        #expect(roles["g-important@example.test"] == ["inbox", "gm_important"])
        #expect(roles["g-archived@example.test"] == ["archive"])
        #expect(roles["g-sent@example.test"] == ["sent"])

        // The unread set (All Mail within the window) is unchanged, and so is every flag and label.
        let run = try #require(report.folders.first)
        #expect(run.unreadBefore == 1 && run.unreadAfter == 1 && run.unreadLost == 0 && run.fault == nil)
        #expect(await Self.allFlags(f.server) == flagsBefore)
        Self.expectReadOnly(commands)

        // Archived elsewhere: the label goes, the next sync sees it leave the inbox and drops its body.
        let uid = try #require(await f.server.messages(FakeIMAPServer.allMail).first { $0.value.mail.messageID == "g-inbox@example.test" }?.key)
        await f.server.setLabels([], uid: uid, in: FakeIMAPServer.allMail)
        let again = await f.sync.sync(Self.gmail)
        #expect(again.folders.first?.flagUpdates == 1)
        #expect(try f.store.inboxRows().map(\.mid) == ["g-important@example.test"])
        #expect(try f.store.bodyIDs() == [try f.id("g-important@example.test")])
    }

    @Test func gmailWithoutAllMailKeepsReadingInbox() async throws {
        let f = try Fixture()
        await f.server.add(Self.mail("only-inbox", daysAgo: 1))
        let report = await f.sync.sync(Self.gmail)
        #expect(report.succeeded && report.skipped == ["[Gmail]/All Mail", "[Gmail]/Sent Mail"])
        #expect(report.folders.filter { !$0.skipped }.map(\.folder) == ["INBOX"])
        #expect(GmailAllMailHealth.load(account: Self.gmail.id, from: f.store) == .unavailable)
        #expect(try f.store.inboxRows().map(\.mid) == ["only-inbox@example.test"])
        #expect(await f.server.folders.keys.sorted() == ["INBOX"])
        Self.expectReadOnly(await f.server.commands)
    }

    @Test func gmailAllMailHealthFollowsSelectableFoldersAndSurvivesAnUnsuccessfulList() async throws {
        let f = try Fixture()
        let key = Self.gmail.id
        #expect(GmailAllMailHealth.load(account: key, from: f.store) == nil)
        await f.server.add(Self.mail("inbox", daysAgo: 1))
        await f.server.addFolder(FakeIMAPServer.allMail)
        await f.server.configure { $0.specialUse[FakeIMAPServer.allMail] = "\\All \\Noselect" }
        let hidden = await f.sync.sync(Self.gmail)
        #expect(hidden.succeeded && hidden.skipped.contains(FakeIMAPServer.allMail))
        #expect(GmailAllMailHealth.load(account: key, from: f.store) == .unavailable)

        await f.server.configure { $0.refusesList = true }
        _ = await f.sync.sync(Self.gmail)
        #expect(GmailAllMailHealth.load(account: key, from: f.store) == .unavailable)

        await f.server.addFolder("[Google Mail]/Alle Nachrichten")
        await f.server.configure {
            $0.refusesList = false
            $0.specialUse["[Google Mail]/Alle Nachrichten"] = "\\All"
        }
        let restored = await f.sync.sync(Self.gmail)
        #expect(restored.succeeded && restored.folders.contains { $0.folder == "[Google Mail]/Alle Nachrichten" && !$0.skipped })
        #expect(GmailAllMailHealth.load(account: key, from: f.store) == .available)
    }

    @Test func gmailInboxCopiesFromBeforeAllMailWasReadAreRetired() async throws {
        let f = try Fixture()
        await Self.seedGmail(f.server)
        var inboxOnly = Self.gmail
        inboxOnly.folders = inboxOnly.folders.map { $0.role == .all ? MailFolder($0.name, .all, sync: false) : $0 }
        _ = await f.sync.sync(inboxOnly)
        #expect(try f.store.inboxLocations().values.allSatisfy { $0.location.folder == "INBOX" })
        _ = await f.sync.sync(Self.gmail)
        let inbox = try f.store.inboxLocations()
        #expect(inbox.count == 2 && inbox.values.allSatisfy { $0.location.folder == "[Gmail]/All Mail" })
        #expect(try f.store.inboxRows().count == 2)
    }

    @Test func accountsSavedBeforeFolderRolesGainTheDefaultFolders() throws {
        let store = try CounterphaseStore.inMemory()
        // As saved by the previous build: six folders, no sync choice, no version.
        let old = """
            [{"id":"icloud","provider":"icloud","host":"imap.mail.me.com","port":993,"username":"a@example.test","folders":[
              {"name":"INBOX","role":"inbox"},{"name":"Archive","role":"archive"},{"name":"Drafts","role":"drafts"},
              {"name":"Sent Messages","role":"sent"},{"name":"Junk","role":"junk"},{"name":"Deleted Messages","role":"trash"}]},
             {"id":"gmail","provider":"gmail","host":"imap.gmail.com","port":993,"username":"b@example.test","folders":[
              {"name":"INBOX","role":"inbox"},{"name":"[Gmail]/All Mail","role":"all"},{"name":"[Gmail]/Drafts","role":"drafts"},
              {"name":"[Gmail]/Sent Mail","role":"sent"},{"name":"[Gmail]/Spam","role":"junk"},{"name":"[Gmail]/Trash","role":"trash"}]}]
            """
        try store.setSetting(MailAccounts.settingKey, old)
        let accounts = try MailAccounts.load(from: store)
        #expect(Set(accounts[0].syncedFolders.map(\.name)) == Set(MailAccount.iCloud(username: "a@example.test").syncedFolders.map(\.name)))
        #expect(accounts[0].folder(.drafts)?.sync == false && accounts[0].folder(.trash)?.sync == false)
        #expect(accounts[1].syncedFolders.map(\.name) == ["INBOX", "[Gmail]/All Mail", "[Gmail]/Sent Mail"])
        // Saved again, the choices stand: a folder turned off stays off.
        var edited = accounts
        edited[0].folders.removeAll { $0.name == "Starred" }
        try MailAccounts.save(edited, to: store)
        #expect(try MailAccounts.load(from: store) == edited)
    }

    // MARK: History parity

    /// Sent evidence feeds history as `pipeline.py` does: a reply in Sent marks the original as replied, and the
    /// sender's next mail carries that history (reply rate, written-to count).
    @Test func aReplyInSentMarksTheOriginalRepliedAndRaisesTheSendersHistory() async throws {
        func run(withSent: Bool) async throws -> (Pipeline.RunResult, [String: Int64]) {
            let f = try Fixture()
            let alice = "alice@example.test"
            await f.server.add(Self.mail("first", from: alice, fromName: "Alice Example", subject: "Lunch plans next week", daysAgo: 10),
                               flags: ["\\Seen"])
            await f.server.add(Self.mail("second", from: alice, fromName: "Alice Example", subject: "Another thing entirely", daysAgo: 1))
            await f.server.add(Self.mail("other", from: "bob@example.test", fromName: "Bob Example", daysAgo: 1))
            if withSent {
                await f.server.add(Self.mail("reply", from: Self.me, fromName: "Reader", to: alice, subject: "Re: Lunch plans next week",
                                             daysAgo: 9, inReplyTo: "first@example.test"), to: "Sent Messages", flags: ["\\Seen"])
            }
            let report = await f.sync.sync(Self.icloud)
            #expect(report.succeeded)
            let msgs = try f.store.pipelineMessages()
            let ids = Dictionary(msgs.map { ($0.mid, $0.id) }, uniquingKeysWith: { a, _ in a })
            return (Pipeline.run(msgs, now: Int(Self.now.timeIntervalSince1970)), ids)
        }

        let (with, ids) = try await run(withSent: true)
        let (without, idsWithout) = try await run(withSent: false)
        func inbound(_ r: Pipeline.RunResult, _ id: Int64?) throws -> PipelineMessage { try #require(r.inbound.first { $0.id == id }) }
        func x(_ r: Pipeline.RunResult, _ id: Int64?) throws -> [String: Double] {
            let key = try #require(id)
            let (fv, _) = try #require(r.features[key])
            return Dictionary(fv.map { ($0.key, $0.value) }, uniquingKeysWith: { a, _ in a })
        }

        #expect(with.sent.map(\.mid) == ["reply@example.test"] && with.me.contains(Self.me))
        #expect(!with.inbound.contains { $0.mid == "reply@example.test" })
        // The original is replied, within 48 hours.
        let first = try inbound(with, ids["first@example.test"])
        #expect(first.signals.replied && first.signals.replied48 && first.signals.latency == 86_400)
        #expect(try !inbound(without, idsWithout["first@example.test"]).signals.replied)
        // The sender's next mail carries that history: replied 1 of 1, written to once.
        let raised = try x(with, ids["second@example.test"])
        let flat = try x(without, idsWithout["second@example.test"])
        #expect(raised["reply_rate"] == 0.25 && flat["reply_rate"] == nil)
        #expect((raised["wrote_before"] ?? 0) > 0 && flat["wrote_before"] == nil)
        #expect((with.decisions[try #require(ids["second@example.test"])]?.p ?? 0)
                > (without.decisions[try #require(idsWithout["second@example.test"])]?.p ?? 1))
        // Another sender's history is untouched.
        #expect(try x(with, ids["other@example.test"])["reply_rate"] == nil)
    }

    // MARK: Helpers

    /// After login: only EXAMINE, UID SEARCH, UID FETCH with PEEK, and the one fixed LIST. Never a write.
    static func expectReadOnly(_ commands: [String]) {
        MailSyncTests.expectSilent(commands)
        for c in commands {
            let u = c.uppercased()
            #expect(!u.hasPrefix("CREATE") && !u.hasPrefix("APPEND") && !u.contains("STORE") && !u.contains("COPY") && !u.contains("MOVE")
                    && !u.contains("EXPUNGE") && !u.hasPrefix("DELETE") && !u.hasPrefix("RENAME") && !u.hasPrefix("SUBSCRIBE"),
                    "write command on the read path")
            if u.hasPrefix("LIST") { #expect(c == ReadGuard.listAll) }
        }
    }
}
