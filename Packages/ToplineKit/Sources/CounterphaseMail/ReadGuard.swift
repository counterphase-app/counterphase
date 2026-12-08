// The read guard. Port of tools/nc/nclib/imap.py `_check`: reading is silent.
//
// Live mail (2 December 2026): `IDLE` (RFC 2177) is allowed as an exact command, and the client's `DONE` line that
// ends it only while an IDLE is outstanding. IDLE asks the server to report changes; it changes nothing.
//
// Nothing that reaches the wire through the read path can change a mailbox. The allow-list is three verbs:
// EXAMINE (read-only by RFC 3501), UID SEARCH and UID FETCH, and a fetch may only read a body through
// BODY.PEEK, which never sets \Seen. One fixed listing, `LIST "" "*"`, is also allowed, so folders missing on the
// server are skipped rather than examined (LIST names mailboxes; it cannot create or change one). The guard checks the exact bytes written to the socket (`GuardedWire`),
// so it also covers commands built inside IMAPSession.

import Foundation
import NIOCore
import ToplineSources

public enum ReadGuard {
    /// Why a command was refused. The reason is fixed text: never the command, which can carry data.
    public struct Refusal: Error, Sendable, Equatable, CustomStringConvertible {
        public let reason: String
        public var description: String { "refused: \(reason)" }
    }

    static let allowed = ["EXAMINE ", "UID SEARCH ", "UID FETCH "]
    /// The only LIST the read path sends: every mailbox name, nothing else.
    public static let listAll = "LIST \"\" \"*\""
    /// RFC 2177: wait for the server to report changes to the examined mailbox. Exact, no arguments.
    public static let idle = "IDLE"
    /// The untagged line that ends IDLE. The wire allows it only while an IDLE is outstanding.
    public static let done = "DONE"

    /// A body read that is not a PEEK sets \Seen: `BODY[`, `BINARY[` (RFC 3516) or `RFC822` other than
    /// `RFC822.SIZE` and `RFC822.HEADER`… kept as the prototype: every RFC822 form but SIZE is refused.
    private static var peekless: Regex<Substring> { /(?i)BODY\[|BINARY\[|RFC822(?!\.SIZE)/ }

    /// Check one command (without tag). Returns it unchanged when allowed.
    @discardableResult
    public static func check(_ command: String) throws -> String {
        if command == listAll || command == idle { return command }
        guard allowed.contains(where: command.hasPrefix) else {
            throw Refusal(reason: "only EXAMINE, UID SEARCH, UID FETCH and IDLE are allowed")
        }
        // One command per line and no line breaks, so a second command cannot be smuggled in.
        // Scalars, not Characters: Swift treats "\r\n" as one Character equal to neither "\r" nor "\n".
        if hasLineBreak(command) || command.contains("\\r") || command.contains("\\n") {
            throw Refusal(reason: "line break in command")
        }
        // Printable ASCII only (mailbox names are ASCII on this path), so no Character can hide a quote or bracket.
        guard command.unicodeScalars.allSatisfy({ (32...126).contains($0.value) }) else {
            throw Refusal(reason: "non-ASCII character in command")
        }
        let outside = unquoted(command)
        if outside.contains("{") { throw Refusal(reason: "literal in command") }
        if outside.contains(peekless) { throw Refusal(reason: "body fetch without PEEK") }
        return command
    }

    /// `AUTHENTICATE XOAUTH2 <base64>` (one line, SASL-IR, RFC 4959): Outlook's OAuth login. Only before arming.
    static func isXOAUTH2(_ command: String) -> Bool {
        command.wholeMatch(of: /AUTHENTICATE XOAUTH2 [A-Za-z0-9+\/]+={0,2}/) != nil
    }

    static func hasLineBreak(_ s: some StringProtocol) -> Bool {
        s.unicodeScalars.contains { $0 == "\r" || $0 == "\n" }
    }

    /// The command text outside quoted strings (mailbox names may legitimately contain anything).
    static func unquoted(_ command: String) -> String {
        var out = ""
        var quoted = false
        var escaped = false
        for c in command.unicodeScalars {
            if quoted {
                if escaped { escaped = false } else if c == "\\" { escaped = true } else if c == "\"" { quoted = false }
            } else if c == "\"" {
                quoted = true
                out.append(" ")
            } else {
                out.unicodeScalars.append(c)
            }
        }
        return out
    }

    /// A quoted mailbox name. Refuses characters that would need escaping, as the prototype does.
    public static func quote(_ mailbox: String) throws -> String {
        guard !mailbox.contains(where: { "\r\n\\\"".contains($0) }), mailbox.unicodeScalars.allSatisfy({ (32...126).contains($0.value) })
        else { throw Refusal(reason: "unsupported character in mailbox name") }
        return "\"" + mailbox + "\""
    }

    public static func examine(_ mailbox: String) throws -> String { try check("EXAMINE " + quote(mailbox)) }

    public static func search(_ criteria: String) throws -> String { try check("UID SEARCH " + criteria) }

    public static func fetch(_ uids: some Collection<UInt32>, _ items: String) throws -> String {
        try check("UID FETCH \(uidSet(uids)) \(items)")
    }

    /// Compress UIDs into an IMAP sequence set: [1, 2, 3, 7] → "1:3,7".
    public static func uidSet(_ uids: some Collection<UInt32>) -> String {
        let sorted = Set(uids).sorted()
        var out: [String] = []
        var i = 0
        while i < sorted.count {
            var j = i
            while j + 1 < sorted.count, sorted[j + 1] == sorted[j] + 1 { j += 1 }
            out.append(i == j ? "\(sorted[i])" : "\(sorted[i]):\(sorted[j])")
            i = j + 1
        }
        return out.joined(separator: ",")
    }

    /// IMAP date for SEARCH SINCE, e.g. "1-Dec-2026" (UTC).
    public static func imapDate(_ date: Date) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        let c = cal.dateComponents([.day, .month, .year], from: date)
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        return "\(c.day!)-\(months[c.month! - 1])-\(c.year!)"
    }
}

/// Every byte the read path writes passes here. Before `arm()` only LOGIN and CAPABILITY may pass; after it,
/// only single lines that `ReadGuard.check` accepts, and one untagged `DONE` after each IDLE. A refused write never
/// reaches the inner wire.
package actor GuardedWire: MailWire {
    private let inner: any MailWire
    private var armed = false
    package private(set) var refusals = 0

    package init(_ inner: any MailWire) { self.inner = inner }

    package func arm() { armed = true }

    package func read() async throws -> ByteBuffer { try await inner.read() }

    package func read(within limit: Duration) async throws -> ByteBuffer? { try await inner.read(within: limit) }

    package func write(_ bytes: ByteBuffer) async throws {
        do {
            try admit(String(decoding: bytes.readableBytesView, as: UTF8.self))
        } catch {
            refusals += 1
            throw error
        }
        try await inner.write(bytes)
    }

    package func close() async { await inner.close() }

    private var saslAnswer = false
    /// An IDLE was sent and not yet ended: the next line may be DONE, and nothing else.
    private var idling = false

    private func admit(_ raw: String) throws {
        if !armed, saslAnswer, raw == "\r\n" { saslAnswer = false; return }
        if armed, idling {
            guard raw == ReadGuard.done + "\r\n" else { throw ReadGuard.Refusal(reason: "only DONE may follow IDLE") }
            idling = false
            return
        }
        let scalars = raw.unicodeScalars
        guard scalars.count > 2, scalars.suffix(2).elementsEqual("\r\n".unicodeScalars) else {
            throw ReadGuard.Refusal(reason: "not a single command line")
        }
        let line = String(String.UnicodeScalarView(scalars.dropLast(2)))
        guard !ReadGuard.hasLineBreak(line) else { throw ReadGuard.Refusal(reason: "line break in command") }
        guard let space = line.firstIndex(of: " ") else { throw ReadGuard.Refusal(reason: "untagged command") }
        let tag = line[..<space]
        guard !tag.isEmpty, tag.allSatisfy({ $0.isLetter || $0.isNumber }) else { throw ReadGuard.Refusal(reason: "bad tag") }
        let command = String(line[line.index(after: space)...])
        if armed {
            try ReadGuard.check(command)
            if command == ReadGuard.idle { idling = true }
        } else {
            guard command.hasPrefix("LOGIN ") || command == "CAPABILITY" || ReadGuard.isXOAUTH2(command) else {
                throw ReadGuard.Refusal(reason: "only LOGIN and CAPABILITY before the session is armed")
            }
            saslAnswer = ReadGuard.isXOAUTH2(command)
        }
    }
}
