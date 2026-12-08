// Send (Marc, 2 December 2026): the SMTP dialogue against a scripted wire, and the writer's send path against the fake
// IMAP server with a stub submitter. Nothing here opens a socket or sends mail. Synthetic data only (example.test).

import CounterphaseCore
import CounterphaseStore
import Foundation
import NIOCore
import Testing
@testable import CounterphaseMail
import ToplineSources

// MARK: - The SMTP dialogue

/// A scripted SMTP server: answers each command line in turn and records everything written.
actor ScriptedSMTPWire: MailWire {
    enum Fault: Sendable { case none, dropAfterData, dropBeforeData, refuseMessage, garbleAfterData }
    private var pending: [UInt8] = []
    private(set) var written = ""
    private var inData = false
    private var greeted = false
    let auth: String
    let fault: Fault
    let refuseRecipient: String?
    private(set) var closed = false

    init(auth: String = "PLAIN", fault: Fault = .none, refuseRecipient: String? = nil) {
        self.auth = auth; self.fault = fault; self.refuseRecipient = refuseRecipient
    }

    func read() async throws -> ByteBuffer {
        guard !pending.isEmpty else { throw SMTPTestDrop() }
        defer { pending = [] }
        return ByteBuffer(bytes: pending)
    }

    func write(_ bytes: ByteBuffer) async throws {
        let text = String(buffer: bytes)
        written += text
        if inData {
            guard text.hasSuffix("\r\n.\r\n") else { return }
            inData = false
            switch fault {
            case .dropAfterData: throw SMTPTestDrop()
            case .refuseMessage: answer("554 5.7.1 refused")
            case .garbleAfterData: answer("??")
            default: answer("250 2.0.0 queued")
            }
            return
        }
        let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let upper = line.uppercased()
        if upper.hasPrefix("EHLO") { answer("250-smtp.example.test\r\n250-AUTH \(auth)\r\n250 8BITMIME") }
        else if upper.hasPrefix("AUTH PLAIN") { answer("235 2.7.0 ok") }
        else if upper.hasPrefix("AUTH XOAUTH2") { answer("235 2.7.0 ok") }
        else if upper.hasPrefix("MAIL FROM") { answer("250 ok") }
        else if upper.hasPrefix("RCPT TO") {
            answer(refuseRecipient.map { line.contains($0) } == true ? "550 no such user" : "250 ok")
        } else if upper == "DATA" {
            if fault == .dropBeforeData { throw SMTPTestDrop() }
            inData = true
            answer("354 go ahead")
        } else if upper == "QUIT" { answer("221 bye") }
        else { answer("500 what") }
    }

    func close() async { closed = true }

    private func answer(_ s: String) { pending = Array((s + "\r\n").utf8) }
}

struct SMTPTestDrop: Error {}

@Suite struct SMTPSessionTests {
    static let account = MailAccount.iCloud(username: "reader@example.test")
    static let message = Data("From: reader@example.test\r\nTo: sam@example.test\r\nSubject: Hi\r\n\r\nLine one\r\n.hidden dot\r\n".utf8)
    static let envelope = SMTPEnvelope(from: "reader@example.test", recipients: ["sam@example.test", "bcc@example.test"], data: message)

    func submit(_ wire: ScriptedSMTPWire, login: MailLogin = .password("synthetic-app-password"),
                account: MailAccount = Self.account) async throws {
        try await SMTPSubmitter { _ in wire }.submit(Self.envelope, account: account, login: login)
    }

    @Test func acceptedMessageIsDotStuffedAndAuthenticated() async throws {
        let wire = ScriptedSMTPWire()
        try await submit(wire)
        let w = await wire.written
        #expect(w.hasPrefix("EHLO counterphase.local\r\n"))
        let token = Data("\0reader@example.test\0synthetic-app-password".utf8).base64EncodedString()
        #expect(w.contains("AUTH PLAIN \(token)\r\n"))
        #expect(w.contains("MAIL FROM:<reader@example.test>\r\nRCPT TO:<sam@example.test>\r\nRCPT TO:<bcc@example.test>\r\nDATA\r\n"))
        #expect(w.contains("\r\n..hidden dot\r\n.\r\n"), "a line starting with a dot is doubled; the message ends with a lone dot")
        #expect(w.hasSuffix("QUIT\r\n"))
        #expect(await wire.closed)
    }

    @Test func outlookUsesXOAUTH2() async throws {
        let wire = ScriptedSMTPWire(auth: "LOGIN XOAUTH2")
        try await submit(wire, login: .bearer("synthetic-token"), account: .outlook(username: "reader@example.test", clientID: "synthetic-client"))
        #expect(await wire.written.contains("AUTH XOAUTH2 "))
        await #expect(throws: SubmitError.loginRefused) {
            try await submit(ScriptedSMTPWire(auth: "LOGIN"), login: .bearer("synthetic-token"), account: .outlook(username: "reader@example.test", clientID: "synthetic-client"))
        }
    }

    @Test func aDropAfterTheMessageStartedIsUncertain() async throws {
        await #expect(throws: SubmitError.uncertain) { try await submit(ScriptedSMTPWire(fault: .dropAfterData)) }
        await #expect(throws: SubmitError.uncertain) { try await submit(ScriptedSMTPWire(fault: .garbleAfterData)) }
    }

    @Test func refusalsBeforeOrAfterTheMessageAreNotSent() async throws {
        await #expect(throws: SubmitError.notSent) { try await submit(ScriptedSMTPWire(fault: .dropBeforeData)) }
        await #expect(throws: SubmitError.notSent) { try await submit(ScriptedSMTPWire(fault: .refuseMessage)) }
        let refused = ScriptedSMTPWire(refuseRecipient: "bcc@example.test")
        await #expect(throws: SubmitError.notSent) { try await submit(refused) }
        #expect(await !refused.written.contains("DATA"), "a refused recipient stops before any of the message goes")
        await #expect(throws: SubmitError.loginRefused) { try await submit(ScriptedSMTPWire(auth: "XOAUTH2")) }
    }

    @Test func addressesThatCouldBreakTheCommandLineAreRefused() async throws {
        let wire = ScriptedSMTPWire()
        let bad = SMTPEnvelope(from: "reader@example.test", recipients: ["sam@example.test>\r\nRCPT TO:<x@example.test"], data: Self.message)
        await #expect(throws: SubmitError.notSent) { try await SMTPSubmitter { _ in wire }.submit(bad, account: Self.account, login: .password("p")) }
        #expect(await wire.written.isEmpty)
    }

    @Test func otherServersHaveNoRoute() {
        #expect(MailAccount.iCloud(username: "a@example.test").submission?.host == "smtp.mail.me.com")
        #expect(MailAccount.iCloud(username: "a@example.test").submission?.port == 587)
        #expect(MailAccount.gmail(username: "a@example.test").serverFilesSent)
        #expect(!MailAccount.iCloud(username: "a@example.test").serverFilesSent)
    }
}

// MARK: - The writer's send path

/// Stands in for SMTP: records each envelope, and answers as told. `files` puts the accepted message in a Sent mailbox
/// on the fake server, as Gmail's SMTP does.
actor StubSubmitter: MailSubmitting {
    enum Answer: Sendable { case accept, notSent, uncertain, loginRefused }
    var answers: [Answer]
    private(set) var envelopes: [SMTPEnvelope] = []
    let files: (server: FakeIMAPServer, mailbox: String)?

    init(_ answers: [Answer] = [.accept], files: (server: FakeIMAPServer, mailbox: String)? = nil) {
        self.answers = answers; self.files = files
    }

    func submit(_ envelope: SMTPEnvelope, account: MailAccount, login: MailLogin) async throws {
        envelopes.append(envelope)
        let answer = answers.isEmpty ? .accept : answers.removeFirst()
        switch answer {
        case .accept:
            if let files {
                await files.server.add(FakeMail.appended(String(decoding: envelope.data, as: UTF8.self), date: Date()), to: files.mailbox)
            }
        case .notSent: throw SubmitError.notSent
        case .uncertain: throw SubmitError.uncertain
        case .loginRefused: throw SubmitError.loginRefused
        }
    }
}

@Suite struct SendTests {
    static let now = MailboxWriterTests.now

    struct Rig {
        let f: MailboxWriterTests.Fixture
        let writer: MailboxWriter
        let submitter: StubSubmitter

        init(account: MailAccount = MailboxWriterTests.icloud, answers: [StubSubmitter.Answer] = [.accept], serverFiles: String? = nil,
             seed: @escaping (FakeIMAPServer) async -> Void = SendTests.seedICloud) async throws {
            f = try await MailboxWriterTests.Fixture(account: account, seed: seed)
            let server = f.server
            submitter = StubSubmitter(answers, files: serverFiles.map { (server, $0) })
            writer = MailboxWriter(store: f.store, credentials: FakeCredentials(passwords: [account.id: "synthetic-app-password"]),
                                   clock: { SendTests.now }, timeZone: TimeZone(secondsFromGMT: 0)!, pause: { _ in },
                                   submitter: submitter) { _ in await server.connection() }
        }
    }

    static func seedICloud(_ s: FakeIMAPServer) async {
        await MailboxWriterTests.seedICloud(s)
        await s.addFolder("Sent Messages", validity: 13)
    }

    static let request = ReplyRequest(text: "Yes, day one works.", to: ["sender1@example.test"], cc: ["cc@example.test"],
                                      bcc: ["hidden@example.test"], signature: "Robin")

    @Test func iCloudSendsOnceFilesTheSentCopyAndMarksAnswered() async throws {
        let r = try await Rig()
        let id = try r.f.id("m1@example.test")
        let receipt = try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1")
        #expect(receipt.sentCopy == .appended && receipt.answered && receipt.sentFolder == "Sent Messages")

        let envelopes = await r.submitter.envelopes
        let sent = try #require(envelopes.first)
        #expect(envelopes.count == 1)
        #expect(sent.from == "reader@example.test")
        #expect(sent.recipients == ["sender1@example.test", "cc@example.test", "hidden@example.test"])
        let wire = String(decoding: sent.data, as: UTF8.self)
        for part in ["To: sender1@example.test", "Cc: cc@example.test", "Subject: Re: Synthetic subject 1", "Message-ID: <\(receipt.mid)>",
                     "Date: ", "In-Reply-To: <m1@example.test>", "References: <m1@example.test>", "MIME-Version: 1.0",
                     "Content-Type: text/plain; charset=utf-8", "Yes, day one works.", "\r\n--=20\r\nRobin", "> Are you free on day 1?"] {
            #expect(wire.contains(part), "missing \(part)")
        }
        #expect(!wire.contains("Bcc:") && !wire.contains("hidden@example.test"), "Bcc goes in the envelope only")
        #expect(wire.components(separatedBy: "Robin").count == 2, "the signature is added once")

        // The copy in Sent keeps the Bcc line, is \Seen, and is read back; the original is \Answered.
        let copy = try #require(await r.f.server.messages("Sent Messages").values.first)
        #expect(copy.flags == ["\\Seen"] && copy.mail.messageID == receipt.mid && copy.mail.raw.contains("Bcc: hidden@example.test"))
        let original = await r.f.server.messages("INBOX").values.first { $0.mail.messageID == "m1@example.test" }
        #expect(original?.flags.contains("\\Answered") == true)
        let cmds = await r.f.server.commands
        #expect(cmds.filter { $0.hasPrefix("APPEND") } == ["APPEND \"Sent Messages\" (\\Seen) {\(copy.mail.raw.utf8.count)}"])
        #expect(!cmds.contains { $0.uppercased().contains("EXPUNGE") || $0.uppercased().hasPrefix("UID MOVE") })

        // The log says what happened, never what was written or to whom.
        let log = try r.f.store.writeLog()
        #expect(log.map(\.action) == ["send", "sent-copy", "+Answered"])
        #expect(log.map(\.result) == ["ok", "appended", "verified"] || log.map(\.result).prefix(2) == ["ok", "appended"])
        for row in log {
            #expect(!row.result.contains("example.test") && !row.folder.contains("example.test") && !row.action.contains("Synthetic"))
        }
        #expect(await r.writer.sendState(session: "s1") == .sent)
    }

    @Test func aSecondSendOfTheSameSessionIsRefused() async throws {
        let r = try await Rig(answers: [.accept, .accept])
        let id = try r.f.id("m1@example.test")
        _ = try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1")
        await #expect(throws: MailWriteError.alreadySent) { try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1") }
        #expect(await r.submitter.envelopes.count == 1)
        let day = MailboxWriterTests.statsDay
        #expect(try r.f.store.stats(from: day, through: day).mail == [MailActionStat(day: day, action: .sent, count: 1)])
    }

    @Test func anUncertainSendIsNeverRetried() async throws {
        let r = try await Rig(answers: [.uncertain, .accept])
        let id = try r.f.id("m1@example.test")
        await #expect(throws: MailWriteError.sendUncertain) { try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1") }
        #expect(await r.submitter.envelopes.count == 1, "no automatic retry")
        #expect(await r.writer.sendState(session: "s1") == .uncertain)
        await #expect(throws: MailWriteError.sendUncertain) { try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1") }
        #expect(await r.submitter.envelopes.count == 1, "not even when asked again for the same reply")
        #expect(await r.f.server.messages("Sent Messages").isEmpty, "no copy filed for a send that may not have gone")
        #expect(try r.f.store.writeLog().map(\.action) == ["send"])
        #expect(MailWriteError.sendUncertain.description.contains("check Sent"))

        // Check Sent only looks; finding nothing leaves it uncertain.
        #expect(try await r.writer.checkSent(session: "s1") == false)
        #expect(await r.submitter.envelopes.count == 1)
        #expect(await r.writer.sendState(session: "s1") == .uncertain)
    }

    @Test func checkSentFindsAMessageThatWent() async throws {
        let r = try await Rig(answers: [.uncertain])
        let id = try r.f.id("m1@example.test")
        await #expect(throws: MailWriteError.sendUncertain) { try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1") }
        let data = try #require(await r.submitter.envelopes.first?.data)
        await r.f.server.add(FakeMail.appended(String(decoding: data, as: UTF8.self), date: Date()), to: "Sent Messages")
        await r.f.server.clearLog()
        #expect(try await r.writer.checkSent(session: "s1"))
        #expect(await r.writer.sendState(session: "s1") == .sent)
        #expect(await !r.f.server.commands.contains { $0.hasPrefix("APPEND") || $0.contains("STORE") }, "Check Sent is read-only")
    }

    @Test func refusalsSendNothingAndLeaveTheSessionFree() async throws {
        let r = try await Rig(answers: [.notSent, .accept])
        let id = try r.f.id("m1@example.test")
        await #expect(throws: MailWriteError.sendRefused) { try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1") }
        #expect(await r.writer.sendState(session: "s1") == nil, "nothing left, so the reader may press Send again")
        _ = try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1")
        #expect(await r.submitter.envelopes.count == 2, "the second send is the reader's own action, not a retry")
    }

    @Test func gapsBadRecipientsAndNoRouteAreRefusedBeforeAnything() async throws {
        let r = try await Rig()
        let id = try r.f.id("m1@example.test")
        var gap = Self.request
        gap.text = "See you at [time]."
        await #expect(throws: MailWriteError.gapsInReply) { try await r.writer.sendReply(msgID: id, request: gap, session: "g") }
        var bad = Self.request
        bad.cc = ["not an address"]
        await #expect(throws: MailWriteError.invalidRecipient) { try await r.writer.sendReply(msgID: id, request: bad, session: "b") }
        #expect(await r.submitter.envelopes.isEmpty)
        #expect(await r.f.server.commands.isEmpty)
        let checks = try r.f.store.writeLog().filter { $0.action == "send-check" }
        #expect(checks.count == 2 && checks.allSatisfy { $0.result.hasPrefix("failed") }, "a refused send is logged, so it can be explained")
        let other = MailAccount(id: "other", provider: .other, host: "imap.example.test", username: "reader@example.test", folders: [])
        #expect(other.submission == nil, "servers without a known submission route save to Drafts only")
    }

    @Test func bracketsInTheQuotedOriginalNeverBlockSend() async throws {
        let r = try await Rig { s in
            await s.add(FakeMail(messageID: "q@example.test", from: "sam@example.test", subject: "Form",
                                 date: SendTests.now.addingTimeInterval(-60), plain: "Fill in [your name] please?"))
            await s.addFolder("Drafts", validity: 11)
            await s.addFolder("Sent Messages", validity: 13)
        }
        let receipt = try await r.writer.sendReply(msgID: try r.f.id("q@example.test"),
                                                   request: ReplyRequest(text: "Done, thanks.", to: ["sam@example.test"]), session: "q")
        #expect(receipt.sentCopy == .appended)
        #expect(String(decoding: try #require(await r.submitter.envelopes.first?.data), as: UTF8.self).contains("> Fill in [your name] please?"))
    }

    @Test func gmailFilesItsOwnCopySoNoneIsAppended() async throws {
        let r = try await Rig(account: MailboxWriterTests.gmail, serverFiles: "[Gmail]/Sent Mail") { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(MailboxWriterTests.mail(1))
            await s.addFolder("[Gmail]/Sent Mail", validity: 21)
        }
        let id = try r.f.id("m1@example.test")
        let receipt = try await r.writer.sendReply(msgID: id, request: Self.request, session: "s1")
        #expect(receipt.sentCopy == .filedByServer)
        #expect(await r.f.server.messages("[Gmail]/Sent Mail").count == 1, "one copy, the provider's")
        #expect(await !r.f.server.commands.contains { $0.hasPrefix("APPEND") })
    }

    @Test func gmailCopyThatNeverAppearsIsUnconfirmedNotDuplicated() async throws {
        let r = try await Rig(account: MailboxWriterTests.gmail) { s in
            await s.configure { $0.gmail = true; $0.capabilities = "IMAP4rev1 UIDPLUS MOVE X-GM-EXT-1" }
            await s.addGmail(MailboxWriterTests.mail(1))
            await s.addFolder("[Gmail]/Sent Mail", validity: 21)
        }
        let receipt = try await r.writer.sendReply(msgID: try r.f.id("m1@example.test"), request: Self.request, session: "s1")
        #expect(receipt.sentCopy == .unconfirmed)
        #expect(await !r.f.server.commands.contains { $0.hasPrefix("APPEND") })
        #expect(await r.writer.sendState(session: "s1") == .sent, "a sent message stays sent even when its copy is not seen")
    }
}
