import Foundation
import NIOCore
import Testing
@testable import CounterphaseMail
import ToplineSources

/// Port of tools/nc/tests WriteTests.test_guard_allows_only_the_named_changes, plus the wire-level write guard.
@Suite struct WriteGuardTests {
    static let drafts: Set<String> = ["Drafts"]

    @Test(arguments: [
        // From the prototype's test.
        "EXPUNGE", "CLOSE", "UID EXPUNGE 1:*", "UID EXPUNGE 1,2", "UID STORE 1:9 +FLAGS.SILENT (\\Deleted)", "UID MOVE 1:5 \"Trash\"",
        "CREATE \"x\"", "DELETE \"Inbox\"", "APPEND \"Drafts\" {3}", "UID COPY 5 \"A\"\r\nw9 EXPUNGE", "UID COPY 1:* \"Archive\"",
        "UID STORE 5 +FLAGS.SILENT (\\Deleted \\Seen)", "UID STORE 5 +FLAGS (\\Answered)", "UID EXPUNGE 5\n",
        // Escaped line breaks, as a CLI would have passed them.
        "UID COPY 5 \"A\"\\r\\nw9 EXPUNGE",
        // Sending, creating and other mailbox changes.
        "SEND", "UID SEND 5", "X-SEND 5", "SUBMIT", "RENAME \"Archive\" \"Old\"", "SUBSCRIBE \"Archive\"", "CREATE \"Archive\"",
        "UID MOVE 1,2 \"Archive\"", "UID MOVE 1:* \"Archive\"", "MOVE 1 \"Archive\"", "UID MOVE 5 Archive",
        "LIST \"\" \"%\"", "LIST \"\" \"*\"", "UID FETCH 5:* (UID FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])", "UID FETCH 1,5:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])",
        "AUTHENTICATE XOAUTH2 dXNlcj1h", "AUTHENTICATE PLAIN AGEAYg==", "STORE 1 +FLAGS.SILENT (\\Seen)", "COPY 1 \"Archive\"",
        // APPEND: Drafts only, \Draft only.
        "APPEND \"Drafts\" (\\Draft \\Seen) {10}", "APPEND \"Drafts\" (\\Seen) {10}", "APPEND \"INBOX\" (\\Draft) {10}",
        "APPEND \"Sent Messages\" (\\Draft) {10}", "APPEND \"Drafts\" (\\Draft) {10+}", "APPEND \"Drafts\" (\\Draft) {99999999999}",
        // Flags and labels outside the list.
        "UID STORE 5 +FLAGS.SILENT (\\Recent)", "UID STORE 5 FLAGS.SILENT (\\Seen)",
        // Sent copies: only to the named Sent mailbox, only \Seen, never without a Sent mailbox.
        "APPEND \"Sent Messages\" (\\Seen) {10}", "APPEND \"Sent Messages\" (\\Seen \\Draft) {10}", "UID STORE 5 +X-GM-LABELS.SILENT (\\Trash)",
        "UID STORE 5 +X-GM-LABELS.SILENT (\\Inbox \\Trash)", "UID STORE 5 +FLAGS.SILENT (\\Flagged)\r\nw2 EXPUNGE",
        // Reads outside the verifying set, and non-ASCII digits that Swift's \d would accept.
        "UID FETCH 5 (BODY[])", "UID FETCH 1:5 (UID FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])", "UID SEARCH ALL",
        "UID EXPUNGE \u{FF15}", "UID STORE \u{0661} +FLAGS.SILENT (\\Seen)", "LOGIN \"a\" \"b\"", "",
        "UID SEARCH HEADER Message-ID \"<a b@c>\"", "UID SEARCH HEADER Message-ID \"<a\"b@c>\"", "SELECT \"In\\\"box\"",
    ])
    func refusesAnythingElse(_ command: String) {
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check(command, drafts: Self.drafts) }
    }

    @Test(arguments: [
        "CAPABILITY", "SELECT \"INBOX\"", "EXAMINE \"[Gmail]/All Mail\"", "UID SEARCH HEADER Message-ID \"<m1@example.test>\"",
        "UID SEARCH DELETED", "UID FETCH 5 (UID FLAGS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])",
        "UID FETCH 5 (UID FLAGS X-GM-LABELS BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])", "UID STORE 5 +FLAGS.SILENT (\\Flagged)",
        "UID STORE 5 -FLAGS.SILENT (\\Seen)", "UID STORE 5 +FLAGS.SILENT (\\Deleted)", "UID STORE 5 -X-GM-LABELS.SILENT (\\Inbox)",
        "UID COPY 5 \"Archive\"", "UID EXPUNGE 5",
        // RFC 6851: one UID, atomically; the Message-IDs of new arrivals; the special-use listing.
        "UID MOVE 5 \"Archive\"", "UID FETCH 40:* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])",
        // Send: the original is marked answered.
        "UID STORE 5 +FLAGS.SILENT (\\Answered)",
    ])
    func allowsTheNamedChanges(_ command: String) throws {
        #expect(try WriteGuard.check(command, drafts: Self.drafts) == nil)
    }

    @Test func appendIsAllowedToDraftsWithDraftOnly() throws {
        #expect(try WriteGuard.check("APPEND \"Drafts\" (\\Draft) {123}", drafts: Self.drafts) == 123)
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check("APPEND \"Drafts\" (\\Draft) {123}", drafts: []) }
        #expect(try WriteGuard.appendDraft(to: "Drafts", size: 9) == "APPEND \"Drafts\" (\\Draft) {9}")
    }

    @Test func sentCopyAppendIsAllowedOnlyToTheSentMailboxSeenOnly() throws {
        let sent: Set<String> = ["Sent Messages"]
        #expect(try WriteGuard.check("APPEND \"Sent Messages\" (\\Seen) {42}", drafts: Self.drafts, sent: sent) == 42)
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check("APPEND \"INBOX\" (\\Seen) {42}", drafts: Self.drafts, sent: sent) }
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check("APPEND \"Drafts\" (\\Seen) {42}", drafts: Self.drafts, sent: sent) }
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check("APPEND \"Sent Messages\" (\\Draft) {42}", drafts: [], sent: sent) }
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.check("APPEND \"Sent Messages\" (\\Seen) {42}", drafts: Self.drafts) }
        #expect(try WriteGuard.appendSent(to: "Sent Messages", size: 9) == "APPEND \"Sent Messages\" (\\Seen) {9}")
    }

    @Test func buildersStayInsideTheGuard() throws {
        for c in [try WriteGuard.select("INBOX"), try WriteGuard.examine("Archive"), try WriteGuard.searchMessageID("a.b@example.test"),
                  WriteGuard.searchDeleted, WriteGuard.look(7), WriteGuard.look(7, labels: true), try WriteGuard.store(7, "Seen", on: false),
                  WriteGuard.inboxLabel(7, on: true), try WriteGuard.copy(7, to: "Archive"), WriteGuard.expunge(7),
                  try WriteGuard.move(7, to: "Archive"), WriteGuard.lookFrom(40)] {
            #expect(try WriteGuard.check(c) == nil)
        }
        #expect(try WriteGuard.check(try WriteGuard.store(7, "Answered", on: true)) == nil)
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.store(7, "Recent", on: true) }
        #expect(throws: WriteGuard.Refusal.self) { try WriteGuard.searchMessageID("nomid:abc") }
        #expect(throws: ReadGuard.Refusal.self) { try WriteGuard.copy(7, to: "Arch\"ive") }
    }

    @Test func messageIDsAndMailLinks() {
        #expect(MailIDs.usable("abc@example.test"))
        for bad in ["", "nomid:1", "a b@c", "a\"b", "a<b", "é@x"] { #expect(!MailIDs.usable(bad)) }
        #expect(MailIDs.openInMailURL("abc.1@example.test")?.absoluteString == "message://%3Cabc.1%40example.test%3E")
        #expect(MailIDs.openInMailURL("nomid:1") == nil)
    }

    @Test func wireGuardChecksEveryWriteAndEveryLiteral() async throws {
        let server = FakeIMAPServer()
        await server.addFolder("Drafts")
        let wire = WriteGuardedWire(await server.connection(), drafts: Self.drafts)
        await #expect(throws: WriteGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "T1 SELECT \"INBOX\"\r\n")) }
        try await wire.write(ByteBuffer(string: "T2 CAPABILITY\r\n"))
        await wire.arm()
        for bad in ["T3 UID MOVE 1:3 \"Archive\"\r\n", "T4 EXPUNGE\r\n", "T5 CREATE \"Archive\"\r\n", "T6 LOGIN \"a\" \"b\"\r\n",
                    "T7 SELECT \"INBOX\"\r\nT8 EXPUNGE\r\n", "T9 UID EXPUNGE 1", "UID EXPUNGE 1\r\n", "T10 APPEND \"INBOX\" (\\Draft) {3}\r\n"] {
            await #expect(throws: WriteGuard.Refusal.self) { try await wire.write(ByteBuffer(string: bad)) }
        }
        // An allowed APPEND admits exactly one literal of the declared size, then commands again.
        try await wire.write(ByteBuffer(string: "T11 APPEND \"Drafts\" (\\Draft) {3}\r\n"))
        await #expect(throws: WriteGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "abcd\r\n")) }
        try await wire.write(ByteBuffer(string: "T12 APPEND \"Drafts\" (\\Draft) {3}\r\n"))
        try await wire.write(ByteBuffer(string: "abc\r\n"))
        await #expect(throws: WriteGuard.Refusal.self) { try await wire.write(ByteBuffer(string: "abc\r\n")) }
        #expect(await wire.refusals == 11)
        let commands = await server.commands
        #expect(!commands.contains { $0.contains("MOVE") || $0 == "EXPUNGE" || $0.hasPrefix("CREATE") })
    }

    @Test func xoauth2IsOneLineBeforeArmingAndItsAnswerIsOneEmptyLine() async throws {
        let ir = try XOAUTH2.initialResponse(user: "reader@example.test", token: "synthetic-token")
        #expect(Data(base64Encoded: ir).map { String(decoding: $0, as: UTF8.self) } == "user=reader@example.test\u{01}auth=Bearer synthetic-token\u{01}\u{01}")
        #expect(throws: (any Error).self) { try XOAUTH2.initialResponse(user: "a b@example.test", token: "t") }
        for wire in [WriteGuardedWire(await FakeIMAPServer().connection(), drafts: []) as any MailWire,
                     GuardedWire(await FakeIMAPServer().connection())] {
            // A bare empty line is refused until an XOAUTH2 command asked for it, and only once.
            await #expect(throws: (any Error).self) { try await wire.write(ByteBuffer(string: "\r\n")) }
            try await wire.write(ByteBuffer(string: "A1 AUTHENTICATE XOAUTH2 \(ir)\r\n"))
            try await wire.write(ByteBuffer(string: "\r\n"))
            await #expect(throws: (any Error).self) { try await wire.write(ByteBuffer(string: "\r\n")) }
            await #expect(throws: (any Error).self) { try await wire.write(ByteBuffer(string: "A2 AUTHENTICATE PLAIN AGEAYg==\r\n")) }
        }
    }
}
