import Foundation
import NIOCore
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Port of tools/nc/tests ImapTests.test_guard_refuses_anything_that_writes, plus the wire-level guard.
@Suite struct ReadGuardTests {
    @Test(arguments: [
        // From the prototype's test.
        "UID STORE 1 +FLAGS (\\Seen)", "SELECT \"Inbox\"", "UID FETCH 1 (BODY[TEXT])", "UID FETCH 1 (RFC822)",
        "UID MOVE 1 \"Trash\"", "EXAMINE \"Inbox\"\r\nt9 UID STORE 1 +FLAGS (\\Seen)", "APPEND \"Drafts\" {3}",
        // Escaped line breaks, as Himalaya would have passed them.
        "EXAMINE \"Inbox\"\\r\\nt9 UID STORE 1 +FLAGS (\\Seen)",
        // Further writes and Seen-setting reads.
        "STORE 1 +FLAGS (\\Seen)", "UID COPY 1 \"Archive\"", "EXPUNGE", "UID EXPUNGE 1", "CREATE \"New\"", "DELETE \"Inbox\"",
        "uid fetch 1 (body[])", "UID FETCH 1 (BINARY[1])", "UID FETCH 1 (RFC822.TEXT)", "UID FETCH 1 (body[header])",
        "UID FETCH 1 (UID BODY.PEEK[HEADER] BODY[TEXT])", "UID SEARCH CHARSET UTF-8 SUBJECT {4}",
        "UID FETCH 1 (FLAGS)\nUID STORE 1 +FLAGS (\\Seen)", "LOGIN \"a\" \"b\"", "",
        "UID FETCH 1 (UID \"\u{301} BODY[])", "UID FETCH 1 (BODY\u{FF3B}])",
        // Only the one fixed listing passes; any other LIST, LSUB or STATUS does not.
        "LIST \"\" \"%\"", "LIST \"\" *", "LIST (SPECIAL-USE) \"\" \"*\"", "LIST \"\" \"*\" RETURN (STATUS (UNSEEN))",
        "LIST \"\" \"*\"\r\nt9 UID STORE 1 +FLAGS (\\Seen)", "LSUB \"\" \"*\"", "STATUS \"INBOX\" (UNSEEN)", "SUBSCRIBE \"New\"",
    ])
    func refusesAnythingThatWrites(_ command: String) {
        #expect(throws: ReadGuard.Refusal.self) { try ReadGuard.check(command) }
    }

    @Test(arguments: [
        "UID FETCH 1:3 (UID FLAGS BODY.PEEK[HEADER.FIELDS (LIST-UNSUBSCRIBE)] BODY.PEEK[TEXT]<0.100>)",
        "UID FETCH 4 (UID FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE)", "UID FETCH 1,5 (UID BODY.PEEK[]<0.1500000>)",
        "EXAMINE \"INBOX\"", "EXAMINE \"INBOX\" (CONDSTORE)", "EXAMINE \"Odd BODY[ name\"", "UID SEARCH UNSEEN",
        "UID SEARCH SINCE 1-Sep-2026", "UID SEARCH UID 1:4,9", "UID SEARCH UNSEEN SINCE 1-Sep-2026", "LIST \"\" \"*\"",
        "UID FETCH 1:9 (UID FLAGS X-GM-LABELS)",
    ])
    func allowsSilentReads(_ command: String) throws {
        #expect(try ReadGuard.check(command) == command)
    }

    @Test func buildersQuoteAndCompress() throws {
        #expect(throws: ReadGuard.Refusal.self) { try ReadGuard.quote("In\"box") }
        #expect(throws: ReadGuard.Refusal.self) { try ReadGuard.quote("In\\box") }
        #expect(throws: ReadGuard.Refusal.self) { try ReadGuard.examine("In\r\nbox") }
        #expect(try ReadGuard.examine("[Gmail]/All Mail") == "EXAMINE \"[Gmail]/All Mail\"")
        #expect(ReadGuard.uidSet([7, 1, 2, 3, 9, 10, 3]) == "1:3,7,9:10")
        #expect(try ReadGuard.fetch([3, 1, 2], "(UID FLAGS)") == "UID FETCH 1:3 (UID FLAGS)")
        #expect(throws: ReadGuard.Refusal.self) { try ReadGuard.fetch([1], "(BODY[])") }
        #expect(ReadGuard.imapDate(Date(timeIntervalSince1970: 1_764_547_200)) == "1-Dec-2025")
    }

    @Test func wireGuardAllowsOnlyLoginBeforeArmingAndNeverForwardsARefusal() async throws {
        let server = FakeIMAPServer()
        let wire = GuardedWire(await server.connection())
        await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "T1 EXAMINE \"INBOX\"\r\n")) }
        try await wire.write(ByteBuffer(string: "T2 CAPABILITY\r\n"))
        await wire.arm()
        for bad in ["T3 UID STORE 1 +FLAGS (\\Seen)\r\n", "T4 LOGIN \"a\" \"b\"\r\n", "T5 EXAMINE \"INBOX\"\r\nT6 EXPUNGE\r\n",
                    "T7 UID FETCH 1 (BODY[])\r\n", "T8 UID FETCH 1 (FLAGS)", "UID FETCH 1 (FLAGS)\r\n"] {
            await #expect(throws: ReadGuard.Refusal.self) { try await wire.write(ByteBuffer(string: bad)) }
        }
        try await wire.write(ByteBuffer(string: "T9 EXAMINE \"INBOX\"\r\n"))
        #expect(await server.commands == ["CAPABILITY", "EXAMINE \"INBOX\""])
        #expect(await wire.refusals == 7)
    }
}
