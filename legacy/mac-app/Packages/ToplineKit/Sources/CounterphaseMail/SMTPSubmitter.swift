// Send (Marc, 2 December 2026): the one path by which a message leaves this Mac. SMTP submission on port 587 with
// STARTTLS (RFC 6409, RFC 3207): iCloud and Gmail log in with the app password already in the Keychain (AUTH PLAIN),
// Outlook.com with its OAuth token (AUTH XOAUTH2, which needs the SMTP.Send scope).
//
// Never retried. The outcome is one of three:
//   - accepted: the server said 250 after the message;
//   - not sent: refused before the message was handed over, or refused outright after it (a 4xx/5xx reply);
//   - uncertain: the connection failed after the message bytes started to go. The server may have it. The caller marks the
//     send uncertain and never sends it again on its own; the reader checks Sent.
// Server text is never surfaced; errors carry fixed text.

import Foundation
import NIOCore
import ToplineSources

/// Where an account submits mail.
public struct SMTPEndpoint: Sendable, Hashable {
    public var host: String
    public var port: Int
    public init(host: String, port: Int = 587) { self.host = host; self.port = port }
}

extension MailAccount {
    /// The submission server for this account, or nil when Counterphase has no route (other servers: save to Drafts).
    public var submission: SMTPEndpoint? {
        switch provider {
        case .icloud: SMTPEndpoint(host: "smtp.mail.me.com")
        case .gmail: SMTPEndpoint(host: "smtp.gmail.com")
        case .outlook: SMTPEndpoint(host: "smtp-mail.outlook.com")
        case .other: nil
        }
    }

    /// The provider files a copy of what its SMTP server accepts in Sent itself (Gmail does; Outlook.com is expected to,
    /// unverified live). iCloud does not, so Counterphase appends the copy there.
    public var serverFilesSent: Bool { provider == .gmail || provider == .outlook }
}

/// One message for SMTP: the envelope and the exact bytes (CRLF, 7-bit) that go after DATA.
public struct SMTPEnvelope: Sendable, Hashable {
    public var from: String
    public var recipients: [String]
    public var data: Data
    public init(from: String, recipients: [String], data: Data) { self.from = from; self.recipients = recipients; self.data = data }
}

public enum SubmitError: Error, Sendable, Equatable {
    /// Nothing was handed over, or the server refused the message outright: it was not sent.
    case notSent
    /// The server refused the login (wrong app password, or an OAuth token without SMTP.Send).
    case loginRefused
    /// The connection failed after the message started to go: it may have been delivered. Never retried.
    case uncertain
}

/// Submits one message. The live one speaks SMTP; tests pass a stub.
public protocol MailSubmitting: Sendable {
    func submit(_ envelope: SMTPEnvelope, account: MailAccount, login: MailLogin) async throws
}

/// SMTP over `NIOTSMailWire` with STARTTLS done by the framer before the session sees the wire.
public struct SMTPSubmitter: MailSubmitting {
    package typealias Connector = @Sendable (SMTPEndpoint) async throws -> any MailWire
    let connect: Connector

    public init() {
        connect = { endpoint in try await NIOTSMailWire.connect(host: endpoint.host, port: endpoint.port, startTLS: true) }
    }

    package init(connect: @escaping Connector) { self.connect = connect }

    public func submit(_ envelope: SMTPEnvelope, account: MailAccount, login: MailLogin) async throws {
        guard let endpoint = account.submission else { throw SubmitError.notSent }
        let wire: any MailWire
        do { wire = try await connect(endpoint) } catch { throw SubmitError.notSent }
        var session = SMTPClientSession(wire: wire)
        do {
            try await session.submit(envelope, username: account.username, login: login)
            await wire.close()
        } catch {
            await wire.close()
            throw error
        }
    }
}

/// The SMTP dialogue after TLS: EHLO, AUTH, MAIL FROM, RCPT TO, DATA, the message, QUIT.
struct SMTPClientSession {
    let wire: any MailWire
    private var buffer: [UInt8] = []
    /// The message bytes have started to go: from here a failure is uncertain.
    private(set) var committed = false

    init(wire: any MailWire) { self.wire = wire }

    struct Reply: Equatable { var code: Int; var lines: [String] }

    mutating func submit(_ e: SMTPEnvelope, username: String, login: MailLogin) async throws {
        do {
            guard Self.plain(e.from), !e.recipients.isEmpty, e.recipients.allSatisfy(Self.plain) else { throw SubmitError.notSent }
            let hello = try await command("EHLO counterphase.local")
            guard hello.code == 250 else { throw SubmitError.notSent }
            let mechanisms = Set(hello.lines.flatMap { line -> [String] in
                let words = line.uppercased().split(whereSeparator: { $0 == " " || $0 == "=" }).map(String.init)
                return words.first == "AUTH" ? Array(words.dropFirst()) : []
            })
            try await authenticate(username: username, login: login, mechanisms: mechanisms)
            guard try await command("MAIL FROM:<\(e.from)>").code == 250 else { throw SubmitError.notSent }
            for r in e.recipients {
                let reply = try await command("RCPT TO:<\(r)>")
                guard reply.code == 250 || reply.code == 251 else { throw SubmitError.notSent }
            }
            guard try await command("DATA").code == 354 else { throw SubmitError.notSent }
            committed = true
            try await wire.write(ByteBuffer(bytes: Self.dotStuffed(e.data)))
            let done = try await readReply()
            guard done.code == 250 else { throw done.code >= 400 ? SubmitError.notSent : SubmitError.uncertain }
        } catch let e as SubmitError {
            throw e
        } catch {
            // A dropped connection or a garbled answer: before the message went, nothing was sent; after, it may have been.
            throw committed ? SubmitError.uncertain : SubmitError.notSent
        }
        // Accepted. QUIT is a courtesy: its failure must not turn a sent message into an error.
        _ = try? await command("QUIT")
    }

    private mutating func authenticate(username: String, login: MailLogin, mechanisms: Set<String>) async throws {
        let reply: Reply
        switch login {
        case .password(let password):
            guard mechanisms.contains("PLAIN") else { throw SubmitError.loginRefused }
            guard !password.contains("\0"), !username.contains("\0") else { throw SubmitError.loginRefused }
            let token = Data("\0\(username)\0\(password)".utf8).base64EncodedString()
            reply = try await command("AUTH PLAIN \(token)")
        case .bearer(let bearer):
            guard mechanisms.contains("XOAUTH2") else { throw SubmitError.loginRefused }
            guard let ir = try? XOAUTH2.initialResponse(user: username, token: bearer) else { throw SubmitError.loginRefused }
            var r = try await command("AUTH XOAUTH2 \(ir)")
            // RFC 7628 style: on failure the server sends a 334 challenge with an error; answer empty, then it says no.
            if r.code == 334 { r = try await command("") }
            reply = r
        }
        guard reply.code == 235 else { throw SubmitError.loginRefused }
    }

    /// A plain address with no characters that could break out of `<…>` on the command line.
    static func plain(_ address: String) -> Bool {
        SendReadinessAddress.ok(address)
    }

    /// The message with CRLF line ends, lines starting with "." doubled (RFC 5321 §4.5.2), and the closing "." line.
    static func dotStuffed(_ data: Data) -> [UInt8] {
        let text = String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var lines = text.split(separator: "\n", omittingEmptySubsequences: false).map { $0.hasPrefix(".") ? "." + $0 : String($0) }
        if lines.last == "" { lines.removeLast() }
        return Array((lines.joined(separator: "\r\n") + "\r\n.\r\n").utf8)
    }

    private mutating func command(_ line: String) async throws -> Reply {
        try await wire.write(ByteBuffer(string: line + "\r\n"))
        return try await readReply()
    }

    /// One reply, possibly multi-line ("250-…" then "250 …").
    mutating func readReply() async throws -> Reply {
        var code: Int?
        var lines: [String] = []
        while lines.count < 64 {
            if let i = Self.crlf(buffer) {
                let line = String(decoding: buffer[..<i], as: UTF8.self)
                buffer.removeFirst(i + 2)
                let bytes = Array(line.utf8)
                guard bytes.count >= 3, let c = Int(String(decoding: bytes.prefix(3), as: UTF8.self)), (200...599).contains(c),
                      code == nil || code == c else { throw SMTPProtocolError() }
                code = c
                lines.append(String(line.dropFirst(4)))
                if bytes.count == 3 || bytes[3] == 32 { return Reply(code: c, lines: lines) }
                guard bytes[3] == 45 else { throw SMTPProtocolError() }
            } else {
                guard buffer.count < 4096 else { throw SMTPProtocolError() }
                let more = try await wire.read()
                guard more.readableBytes > 0 else { throw SMTPProtocolError() }
                buffer.append(contentsOf: more.readableBytesView)
            }
        }
        throw SMTPProtocolError()
    }

    private static func crlf(_ b: [UInt8]) -> Int? {
        guard b.count >= 2 else { return nil }
        for i in 0..<(b.count - 1) where b[i] == 13 && b[i + 1] == 10 { return i }
        return nil
    }
}

struct SMTPProtocolError: Error {}

/// Address check shared by the submitter and the writer (same rule as `SendReadiness.isAddress` in CounterphaseCore).
enum SendReadinessAddress {
    static func ok(_ s: String) -> Bool {
        s.utf8.count <= 254 && s.wholeMatch(of: /[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/) != nil
    }
}
