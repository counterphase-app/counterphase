// The write path's IMAP connection: a small line-and-literal client on a `WriteGuardedWire`. Separate from the read
// path on purpose (the read path cannot write; this one can only do what WriteGuard allows). One command at a time.
// Server text is never surfaced: errors carry fixed text and, at most, the response code.

import Foundation
import NIOCore
import ToplineSources

struct WriteSession {
    /// One untagged response: its text outside literals, and the literals in order.
    struct Untagged {
        var text: String
        var literals: [Data]
    }

    struct Reply {
        var untagged: [Untagged]
        /// "OK", "NO" or "BAD".
        var status: String
        /// A bracketed response code on the completion, e.g. "NONEXISTENT", "TRYCREATE"; never free text.
        var code: String?
        var ok: Bool { status == "OK" }

        /// RFC 4315 COPYUID (on a COPY's completion, or on an untagged OK before a MOVE's EXPUNGEs, RFC 6851 §4.3):
        /// the destination's UIDVALIDITY and the destination UID of each source UID.
        var copyUID: (validity: Int64, map: [UInt32: UInt32])? {
            let codes = [code] + untagged.map { u -> String? in
                guard u.text.uppercased().hasPrefix("* OK ["), let end = u.text.firstIndex(of: "]") else { return nil }
                return String(u.text[u.text.index(u.text.startIndex, offsetBy: 6)..<end]).uppercased()
            }
            for case let c? in codes {
                let words = c.split(separator: " ")
                guard words.count == 4, words[0] == "COPYUID", let v = Int64(words[1]) else { continue }
                let src = Self.uidList(words[2]), dst = Self.uidList(words[3])
                guard !src.isEmpty, src.count == dst.count else { continue }
                return (v, Dictionary(zip(src, dst), uniquingKeysWith: { a, _ in a }))
            }
            return nil
        }

        /// A UID set in its own order ("4,7:9" → 4 7 8 9), at most 10,000 entries.
        static func uidList(_ set: Substring) -> [UInt32] {
            var out: [UInt32] = []
            for part in set.split(separator: ",") {
                let ends = part.split(separator: ":").compactMap { UInt32($0) }
                if ends.count == 2, ends[0] <= ends[1], ends[1] - ends[0] < 10_000 { out += Array(ends[0]...ends[1]) }
                else if ends.count == 2, ends[0] > ends[1], ends[0] - ends[1] < 10_000 { out += Array((ends[1]...ends[0]).reversed()) }
                else if ends.count == 1 { out.append(ends[0]) } else { return [] }
            }
            return out
        }
    }

    struct ProtocolError: Error, CustomStringConvertible {
        let reason: String
        var description: String { reason }
    }

    private let wire: WriteGuardedWire
    private var buffer: [UInt8] = []
    private var sequence = 0
    private(set) var capabilities: Set<String> = []
    /// UIDVALIDITY and UIDNEXT of the mailbox last selected or examined.
    var selectedValidity: Int64?
    var selectedUIDNext: UInt32?
    /// A change was sent and its answer not yet read: a lost connection now leaves its outcome unknown.
    var mutating = false

    private init(wire: WriteGuardedWire) { self.wire = wire }

    /// The login was refused (a bad password, or an OAuth token the server no longer accepts).
    struct LoginRefused: Error {}

    static func open(_ inner: any MailWire, username: String, password: String, drafts: Set<String>) async throws -> WriteSession {
        try await open(inner, username: username, login: .password(password), drafts: drafts)
    }

    /// Log in (LOGIN, or AUTHENTICATE XOAUTH2 for OAuth), read the capabilities again after authentication (they can
    /// change, RFC 3501 §7.2.1), then arm the guard. Extensions (MOVE, UIDPLUS, X-GM-EXT-1) are used only when this
    /// post-login list names them.
    static func open(_ inner: any MailWire, username: String, login: MailLogin, drafts: Set<String>,
                     sent: Set<String> = []) async throws -> WriteSession {
        let wire = WriteGuardedWire(inner, drafts: drafts, sent: sent)
        var s = WriteSession(wire: wire)
        do {
            let greeting = try await s.readResponseLine()
            guard greeting.text.hasPrefix("* OK") || greeting.text.hasPrefix("* PREAUTH") else {
                throw ProtocolError(reason: "the server did not greet")
            }
            switch login {
            case .password(let password):
                // RFC 3501 §6.2.3: never send a password to a server that advertises LOGINDISABLED.
                if greeting.text.uppercased().contains("LOGINDISABLED") { throw LoginRefused() }
                let reply = try await s.command("LOGIN \(try quoted(username)) \(try quoted(password))")
                guard reply.ok else { throw LoginRefused() }
            case .bearer(let token):
                let tag = s.nextTag()
                let ir = try XOAUTH2.initialResponse(user: username, token: token)
                try await wire.write(ByteBuffer(string: "\(tag) AUTHENTICATE XOAUTH2 \(ir)\r\n"))
                while true {
                    let line = try await s.readResponseLine()
                    if line.text.hasPrefix("+") { try await wire.write(ByteBuffer(string: "\r\n")); continue }
                    if line.text.hasPrefix(tag + " ") {
                        guard Self.completion(line.text, tag: tag, untagged: []).ok else { throw LoginRefused() }
                        break
                    }
                }
            }
            let caps = try await s.command("CAPABILITY")
            for u in caps.untagged where u.text.uppercased().hasPrefix("* CAPABILITY ") {
                s.capabilities.formUnion(u.text.uppercased().split(separator: " ").dropFirst(2).map(String.init))
            }
        } catch {
            await wire.close()
            throw error
        }
        await wire.arm()
        return s
    }

    func close() async { await wire.close() }

    // MARK: Commands

    /// Send one command and read until its completion. A NO or BAD is returned, not thrown.
    mutating func command(_ command: String) async throws -> Reply {
        let tag = nextTag()
        try await wire.write(ByteBuffer(string: "\(tag) \(command)\r\n"))
        return try await complete(tag)
    }

    /// APPEND with a literal: send the command, wait for the continuation, send the bytes.
    mutating func append(_ command: String, literal: Data) async throws -> Reply {
        let tag = nextTag()
        try await wire.write(ByteBuffer(string: "\(tag) \(command)\r\n"))
        while true {
            let line = try await readResponseLine()
            if line.text.hasPrefix("+") { break }
            if line.text.hasPrefix(tag + " ") {
                await wire.cancelLiteral()
                return Self.completion(line.text, tag: tag, untagged: [])
            }
        }
        var bytes = ByteBuffer(bytes: literal)
        bytes.writeString("\r\n")
        try await wire.write(bytes)
        return try await complete(tag)
    }

    private mutating func complete(_ tag: String) async throws -> Reply {
        var untagged: [Untagged] = []
        while untagged.count < 100_000 {
            let line = try await readResponseLine()
            if line.text.hasPrefix(tag + " ") { return Self.completion(line.text, tag: tag, untagged: untagged) }
            if line.text.hasPrefix("* ") { untagged.append(line) }
        }
        throw ProtocolError(reason: "the IMAP response exceeded the command limit")
    }

    private static func completion(_ text: String, tag: String, untagged: [Untagged]) -> Reply {
        let rest = text.dropFirst(tag.count + 1)
        let status = String(rest.prefix(while: { $0 != " " })).uppercased()
        let after = rest.dropFirst(status.count).drop(while: { $0 == " " })
        var code: String?
        if after.hasPrefix("["), let end = after.firstIndex(of: "]") {
            code = String(after[after.index(after: after.startIndex)..<end]).uppercased()
        }
        return Reply(untagged: untagged, status: status, code: code)
    }

    fileprivate mutating func nextTag() -> String {
        sequence += 1
        return "W\(sequence)"
    }

    // MARK: Reading

    /// One response line with its literals, e.g. `* 1 FETCH (UID 4 BODY[…] {20}\r\n<20 bytes>)`.
    private mutating func readResponseLine() async throws -> Untagged {
        var text = ""
        var literals: [Data] = []
        while true {
            let line = try await readLine()
            if let size = Self.trailingLiteral(line) {
                guard size <= 8 * 1024 * 1024 else { throw ProtocolError(reason: "the IMAP literal is too large") }
                text += String(decoding: line, as: UTF8.self) + " "
                literals.append(try await readBytes(size))
                continue
            }
            text += String(decoding: line, as: UTF8.self)
            return Untagged(text: text, literals: literals)
        }
    }

    private static func trailingLiteral(_ line: [UInt8]) -> Int? {
        guard line.last == UInt8(ascii: "}"), let open = line.lastIndex(of: UInt8(ascii: "{")) else { return nil }
        let digits = line[(open + 1)..<(line.count - 1)]
        guard !digits.isEmpty, digits.count < 10, digits.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return Int(String(decoding: digits, as: UTF8.self))
    }

    private mutating func readLine() async throws -> [UInt8] {
        while true {
            if let i = Self.crlf(in: buffer) {
                let line = Array(buffer[..<i])
                buffer.removeFirst(i + 2)
                return line
            }
            guard buffer.count < 4 * 1024 * 1024 else { throw ProtocolError(reason: "the IMAP line exceeded the buffer limit") }
            let more = try await wire.read()
            buffer.append(contentsOf: more.readableBytesView)
        }
    }

    private mutating func readBytes(_ n: Int) async throws -> Data {
        while buffer.count < n {
            let more = try await wire.read()
            buffer.append(contentsOf: more.readableBytesView)
        }
        let out = Data(buffer[..<n])
        buffer.removeFirst(n)
        return out
    }

    private static func crlf(in bytes: [UInt8]) -> Int? {
        guard bytes.count >= 2 else { return nil }
        for i in 0..<(bytes.count - 1) where bytes[i] == 13 && bytes[i + 1] == 10 { return i }
        return nil
    }

    static func quoted(_ value: String) throws -> String {
        guard value.utf8.allSatisfy({ (32...126).contains($0) }) else {
            throw ProtocolError(reason: "an IMAP argument contains unsupported characters")
        }
        return "\"" + value.replacing("\\", with: "\\\\").replacing("\"", with: "\\\"") + "\""
    }
}

// MARK: - Parsing what the write path reads back

extension WriteSession.Reply {
    /// UIDVALIDITY from a SELECT or EXAMINE.
    var uidvalidity: Int64? {
        for u in untagged {
            if let m = u.text.firstMatch(of: /\[UIDVALIDITY ([0-9]+)\]/) { return Int64(m.1) }
        }
        return nil
    }

    /// UIDNEXT from a SELECT or EXAMINE.
    var uidnext: UInt32? {
        for u in untagged {
            if let m = u.text.firstMatch(of: /\[UIDNEXT ([0-9]+)\]/) { return UInt32(m.1) }
        }
        return nil
    }

    /// UIDs from `* SEARCH …` (none when the server omits the line, as iCloud does on no match).
    var searchUIDs: Set<UInt32> {
        var out = Set<UInt32>()
        for u in untagged where u.text.uppercased().hasPrefix("* SEARCH") {
            for w in u.text.split(separator: " ").dropFirst(2) { if let n = UInt32(w) { out.insert(n) } }
        }
        return out
    }

    struct Looked: Equatable {
        var uid: UInt32
        var flags: Set<String>
        var labels: Set<String>?
        /// Message-ID, lower case, no brackets; "" when the header is missing.
        var mid: String
        /// The Message-ID exactly as the header spells it (case kept), for searches; "" when missing.
        var rawMid: String
    }

    /// FETCH responses: UID, FLAGS, X-GM-LABELS and the Message-ID from the header literal.
    var fetched: [Looked] {
        untagged.compactMap { u in
            guard u.text.firstMatch(of: #/^\* [0-9]+ FETCH /#.ignoresCase()) != nil,
                  let uid = u.text.firstMatch(of: #/[( ]UID ([0-9]+)/#), let n = UInt32(uid.1) else { return nil }
            let flags = u.text.firstMatch(of: /FLAGS \(([^)]*)\)/).map { Self.atoms(String($0.1)) } ?? []
            let labels = u.text.firstMatch(of: /X-GM-LABELS \(([^)]*)\)/).map { Self.atoms(String($0.1)) }
            let header = u.literals.map { String(decoding: $0, as: UTF8.self) }.joined(separator: "\n")
            let raw = header.firstMatch(of: /<([^<>\s]+)>/).map { String($0.1) } ?? ""
            return Looked(uid: n, flags: flags, labels: labels, mid: raw.lowercased(), rawMid: raw)
        }
    }

    /// Space-separated atoms and quoted strings, quotes removed.
    static func atoms(_ list: String) -> Set<String> {
        Set(list.matches(of: /"((?:[^"\\]|\\.)*)"|([^\s"]+)/).map { String($0.1 ?? $0.2 ?? "") }.filter { !$0.isEmpty })
    }
}
