// Agent exchanges into the Counterphase folder (7 December 2026), against the scripted fake server: iCloud-like
// accounts move inbox and Sent copies into a folder made once; Gmail labels them and drops the Inbox label; without the
// folder, inbox mail is archived; nothing leaves an undo token; deletion goes to Trash from that folder only.
// Synthetic data only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail
import ToplineSources

@Suite struct AgentMailFolderWriterTests {
    typealias Fixture = MailboxWriterTests.Fixture
    static let now = MailboxWriterTests.now

    static func update(_ n: Int) -> FakeMail {
        FakeMail(messageID: "agent\(n)@agents.example", fromName: "Muse", from: "muse@agents.example", to: "reader@example.test",
                 subject: "[Counterphase] Update \(n)", date: now.addingTimeInterval(-Double(n) * 3600), plain: "Synthetic update \(n).")
    }

    static func ownerSend(_ n: Int) -> FakeMail {
        FakeMail(messageID: "send\(n)@example.test", fromName: "Reader", from: "reader@example.test", to: "muse@agents.example",
                 subject: "[Counterphase] Request \(n)", date: now.addingTimeInterval(-Double(n) * 3600), plain: "Synthetic request \(n).")
    }

    /// An inbox with one update and one ordinary mail, Sent with the owner's message to the agent, Archive and Trash.
    static func seed(_ s: FakeIMAPServer) async {
        await s.add(update(1))
        await s.add(MailboxWriterTests.mail(2))
        await s.addFolder("Sent Messages", validity: 13)
        await s.add(ownerSend(3), to: "Sent Messages", flags: ["\\Seen"])
        await s.addFolder("Archive", validity: 9)
        await s.addFolder("Deleted Messages", validity: 15)
        await s.addFolder("Drafts", validity: 11)
    }

    func live(_ f: Fixture, _ mid: String) throws -> [LocationKey] {
        let id = try f.id(mid)
        return try ["INBOX", "Sent Messages", "Archive", AgentMailbox.name, "Deleted Messages", "[Gmail]/All Mail"]
            .compactMap { try f.store.location(msgID: id, account: f.account.id, folder: $0)?.key }
    }

    @Test func inboxAndSentCopiesMoveIntoAFolderMadeOnceAndUndoIsUntouched() async throws {
        let f = try await Fixture(seed: Self.seed)
        try f.store.setUndoToken("{\"owner\":\"last action\"}", now: 1)
        let update = try #require(try live(f, "agent1@agents.example").first)
        let sent = try #require(try live(f, "send3@example.test").first)
        #expect(update.folder == "INBOX" && sent.folder == "Sent Messages")

        #expect(try await f.writer.fileAgentMail(msgID: try f.id("agent1@agents.example"), at: update) == .filed)
        #expect(try await f.writer.fileAgentMail(msgID: try f.id("send3@example.test"), at: sent) == .filed)
        #expect(await f.server.messages(AgentMailbox.name).count == 2)
        #expect(await f.server.messages("INBOX").values.map(\.mail.messageID) == ["m2@example.test"], "the owner's mail stays")
        #expect(await f.server.messages("Sent Messages").isEmpty)
        #expect(try live(f, "agent1@agents.example").map(\.folder) == [AgentMailbox.name])
        #expect(try live(f, "send3@example.test").map(\.folder) == [AgentMailbox.name])
        #expect(try f.row("agent1@agents.example") == nil && f.row("m2@example.test") != nil)

        let cmds = await f.server.commands
        #expect(cmds.filter { $0.hasPrefix("CREATE") } == ["CREATE \"Counterphase\""], "made once, by that one name")
        #expect(try f.store.undoToken() == "{\"owner\":\"last action\"}", "the owner's Undo is untouched")
        #expect(try f.store.writeLog().map(\.action).contains("create"))
        // Already there: nothing more to do.
        let filed = try #require(try live(f, "agent1@agents.example").first)
        #expect(try await f.writer.fileAgentMail(msgID: try f.id("agent1@agents.example"), at: filed) == .skipped)
    }

    @Test func withoutTheFolderInboxMailIsArchivedAndSentIsLeft() async throws {
        let f = try await Fixture(seed: Self.seed)
        await f.server.configure { $0.refusesCreate = true }
        let update = try #require(try live(f, "agent1@agents.example").first)
        let sent = try #require(try live(f, "send3@example.test").first)
        #expect(try await f.writer.fileAgentMail(msgID: try f.id("agent1@agents.example"), at: update) == .archived)
        #expect(try await f.writer.fileAgentMail(msgID: try f.id("send3@example.test"), at: sent) == .skipped)
        #expect(await f.server.messages("Archive").values.map(\.mail.messageID) == ["agent1@agents.example"])
        #expect(await f.server.messages("Sent Messages").count == 1)
        #expect(await f.server.messages(AgentMailbox.name).isEmpty)
        #expect(try f.store.undoToken() == nil)
    }

    @Test func gmailGetsTheLabelAndLosesTheInboxLabel() async throws {
        let f = try await Fixture(account: MailboxWriterTests.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(Self.update(1))
            await s.addGmail(MailboxWriterTests.mail(2))
            await s.addFolder("[Gmail]/Drafts")
        }
        let copy = try #require(try live(f, "agent1@agents.example").first)
        #expect(try await f.writer.fileAgentMail(msgID: try f.id("agent1@agents.example"), at: copy) == .filed)
        let all = await f.server.messages("[Gmail]/All Mail")
        let labelled = try #require(all.first { $0.value.mail.messageID == "agent1@agents.example" })
        #expect(labelled.value.labels == [AgentMailbox.name])
        #expect(all.first { $0.value.mail.messageID == "m2@example.test" }?.value.labels == ["\\Inbox"], "the owner's mail keeps its inbox")
        #expect(await f.server.messages("INBOX").values.map(\.mail.messageID) == ["m2@example.test"])
        let cmds = await f.server.commands
        #expect(cmds.contains("CREATE \"Counterphase\""))
        #expect(cmds.contains("UID STORE \(labelled.key) +X-GM-LABELS.SILENT (\"Counterphase\")"))
        #expect(cmds.contains("UID STORE \(labelled.key) -X-GM-LABELS.SILENT (\\Inbox)"))
        #expect(!cmds.contains { $0.hasPrefix("UID MOVE") || $0.hasPrefix("UID COPY") || $0.hasPrefix("UID EXPUNGE") })
        #expect(try f.row("agent1@agents.example") == nil && f.row("m2@example.test") != nil)
        #expect(try f.store.undoToken() == nil)
    }

    @Test func gmailWithoutTheLabelIsOnlyArchived() async throws {
        let f = try await Fixture(account: MailboxWriterTests.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1"; $0.refusesCreate = true }
            await s.addGmail(Self.update(1))
            await s.addFolder("[Gmail]/Drafts")
        }
        let copy = try #require(try live(f, "agent1@agents.example").first)
        #expect(try await f.writer.fileAgentMail(msgID: try f.id("agent1@agents.example"), at: copy) == .archived)
        #expect(await f.server.messages("[Gmail]/All Mail").values.first?.labels == [])
    }

    @Test func deletionGoesToTrashOnlyFromTheFolder() async throws {
        let f = try await Fixture(seed: Self.seed)
        let id = try f.id("agent1@agents.example")
        let inbox = try #require(try live(f, "agent1@agents.example").first)
        await #expect(throws: MailWriteError.notWhereItWas) { try await f.writer.deleteAgentMail(msgID: id, at: inbox) }
        #expect(try await f.writer.fileAgentMail(msgID: id, at: inbox) == .filed)
        let filed = try #require(try live(f, "agent1@agents.example").first)
        try await f.writer.deleteAgentMail(msgID: id, at: filed)
        #expect(await f.server.messages("Deleted Messages").values.map(\.mail.messageID) == ["agent1@agents.example"])
        #expect(await f.server.messages(AgentMailbox.name).isEmpty)
        #expect(try f.store.undoToken() == nil)
    }

    @Test func theGuardAllowsOnlyThatOneNameAndOnlyAddingTheLabel() throws {
        #expect(throws: Never.self) { try WriteGuard.check("CREATE \"Counterphase\"") }
        #expect(throws: Never.self) { try WriteGuard.check("UID STORE 7 +X-GM-LABELS.SILENT (\"Counterphase\")") }
        for bad in ["CREATE \"Archive\"", "CREATE \"Counterphase/x\"", "CREATE Counterphase", "UID STORE 7 -X-GM-LABELS.SILENT (\"Counterphase\")",
                    "UID STORE 7 +X-GM-LABELS.SILENT (\"Other\")", "UID STORE 1:9 +X-GM-LABELS.SILENT (\"Counterphase\")",
                    "DELETE \"Counterphase\""] {
            #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check(bad) }
        }
    }
}
