// Share (3 December 2026): a new message as multipart/alternative, and the writer's once-only send of it against the
// fake IMAP server with the stub submitter. Nothing here opens a socket or sends mail. Synthetic data only.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseMail

@Suite struct NewMessageBuilderTests {
    static let request = NewMessageRequest(to: ["Sam@Example.test"], cc: ["alex@example.test"], bcc: ["hidden@example.test"],
                                           subject: "Why tides turn — a read", plain: "Thought you'd like this.\n\nhttps://letters.example.test/tides\n",
                                           html: "<p>Thought you'd like this.</p><a href=\"https://letters.example.test/tides\">Why tides turn</a>")

    @Test func multipartWithBothParts() throws {
        let d = try NewMessageBuilder.build(Self.request, from: "reader@example.test", now: Date(timeIntervalSince1970: 1_796_000_000),
                                            timeZone: TimeZone(secondsFromGMT: 0)!, makeID: { "id-1" }, boundary: "b1")
        let raw = String(decoding: d.raw, as: UTF8.self)
        let wire = String(decoding: d.transmit, as: UTF8.self)
        for part in ["From: reader@example.test", "To: sam@example.test", "Cc: alex@example.test", "Message-ID: <id-1@example.test>",
                     "MIME-Version: 1.0", "Content-Type: multipart/alternative; boundary=\"b1\"", "--b1\r\nContent-Type: text/plain; charset=utf-8",
                     "--b1\r\nContent-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: quoted-printable", "--b1--",
                     "https://letters.example.test/tides", "Subject: =?UTF-8?B?"] {
            #expect(wire.contains(part), "missing \(part)")
        }
        #expect(!wire.contains("In-Reply-To") && !wire.contains("References:"), "a new message, not a reply")
        #expect(raw.contains("Bcc: hidden@example.test") && !wire.contains("hidden@example.test"), "Bcc in the envelope only")
        #expect(d.envelope == ["sam@example.test", "alex@example.test", "hidden@example.test"])
        #expect(wire.utf8.allSatisfy { $0 < 128 }, "7-bit for SMTP")
    }

    @Test func refusesBadRecipientsAndEmptyText() {
        #expect(throws: MailWriteError.invalidRecipient) {
            try NewMessageBuilder.build(NewMessageRequest(to: ["sam"], subject: "S", plain: "x"), from: "reader@example.test", now: Date())
        }
        #expect(throws: MailWriteError.invalidRecipient) {
            try NewMessageBuilder.build(NewMessageRequest(to: [], subject: "S", plain: "x"), from: "reader@example.test", now: Date())
        }
        #expect(throws: MailWriteError.emptyReply) {
            try NewMessageBuilder.build(NewMessageRequest(to: ["sam@example.test"], subject: "S", plain: "  "), from: "reader@example.test", now: Date())
        }
    }
}

@Suite struct ShareSendTests {
    @Test func sendsOnceFromTheChosenAccountAndFilesTheCopy() async throws {
        let r = try await SendTests.Rig()
        let account = MailboxWriterTests.icloud.id
        let receipt = try await r.writer.sendNew(accountID: account, request: NewMessageBuilderTests.request, session: "share-1")
        #expect(receipt.sentCopy == .appended && !receipt.answered && receipt.from == "reader@example.test")
        let envelopes = await r.submitter.envelopes
        #expect(envelopes.count == 1)
        #expect(envelopes.first?.recipients == ["sam@example.test", "alex@example.test", "hidden@example.test"])
        let copy = try #require(await r.f.server.messages("Sent Messages").values.first)
        #expect(copy.mail.messageID == receipt.mid)

        await #expect(throws: MailWriteError.alreadySent) {
            try await r.writer.sendNew(accountID: account, request: NewMessageBuilderTests.request, session: "share-1")
        }
        #expect(await r.submitter.envelopes.count == 1, "the same share never goes twice")
    }

    @Test func anUncertainShareIsNeverRetried() async throws {
        let r = try await SendTests.Rig(answers: [.uncertain, .accept])
        let account = MailboxWriterTests.icloud.id
        await #expect(throws: MailWriteError.sendUncertain) {
            try await r.writer.sendNew(accountID: account, request: NewMessageBuilderTests.request, session: "share-2")
        }
        await #expect(throws: MailWriteError.sendUncertain) {
            try await r.writer.sendNew(accountID: account, request: NewMessageBuilderTests.request, session: "share-2")
        }
        #expect(await r.submitter.envelopes.count == 1)
    }

    @Test func badRecipientsStopBeforeAnythingGoes() async throws {
        let r = try await SendTests.Rig()
        await #expect(throws: MailWriteError.invalidRecipient) {
            try await r.writer.sendNew(accountID: MailboxWriterTests.icloud.id,
                                       request: NewMessageRequest(to: ["sam"], subject: "S", plain: "x"), session: "share-3")
        }
        #expect(await r.submitter.envelopes.isEmpty)
    }
}
