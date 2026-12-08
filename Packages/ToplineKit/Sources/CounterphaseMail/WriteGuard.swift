// The write guard. Port of tools/nc/nclib/imapw.py `ALLOWED` and `_check`: the only changes a mailbox can see.
//
// Allowed, and nothing else:
//   - set or clear one flag (\Flagged, \Seen, \Deleted, \Draft) on one UID;
//   - add or remove the Gmail Inbox label on one UID;
//   - copy or move one UID to a named mailbox (which must exist). UID MOVE (RFC 6851) is atomic on the server: the
//     message leaves the source only as it arrives in the destination;
//   - agent mail (7 December 2026, Marc: keep agent exchanges out of every inbox): create the one mailbox named
//     "Counterphase" (`AgentMailbox.name`), and on Gmail add the "Counterphase" label to one UID. No other name, ever;
//   - expunge one UID (UID EXPUNGE, RFC 4315), never a plain EXPUNGE or CLOSE;
//   - append one message to the configured Drafts mailbox with \Draft only (never \Seen, never anywhere else);
//   - Send (approved by Marc on 2 December 2026): append the sent message to the configured Sent mailbox with \Seen only
//     (the copy iCloud's SMTP does not file), and set \Answered on the original. The message itself leaves by SMTP
//     (`SMTPSubmitter`), never through this IMAP path;
//   - the reads that verify those changes: CAPABILITY, SELECT/EXAMINE, a Message-ID search, a DELETED search, a
//     flags + Message-ID fetch of one UID, and the Message-IDs of the UIDs from one UID on (new arrivals).
// Special-use mailboxes (RFC 6154) come from the read sync's listing (`SpecialUse`), not from this path.
// There is no MOVE of more than one UID, plain EXPUNGE, CLOSE, CREATE of any other name, DELETE, RENAME, removing a
// label other than Inbox, or anything that sends over IMAP. The guard checks the exact
// bytes written to the socket (`WriteGuardedWire`), so a command built anywhere else cannot slip past it.

import Foundation
import NIOCore
import ToplineSources

public enum WriteGuard {
    /// Why a command was refused. Fixed text: never the command, which can carry data.
    public struct Refusal: Error, Sendable, Equatable, CustomStringConvertible {
        public let reason: String
        public var description: String { "refused: \(reason)" }
    }

    // `[0-9]` rather than `\d`: Swift's `\d` also matches non-ASCII digits.
    private static var patterns: [Regex<Substring>] { [
        /CAPABILITY/,
        /(?:SELECT|EXAMINE) "[^"\\]+"/,
        /UID SEARCH HEADER Message-ID "<[^"\\ <>]+>"/,
        /UID SEARCH DELETED/,
        /UID FETCH [0-9]+ \(UID FLAGS(?: X-GM-LABELS)? BODY\.PEEK\[HEADER\.FIELDS \(MESSAGE-ID\)\]\)/,
        /UID FETCH [0-9]+:(?:[0-9]+|\*) \(UID BODY\.PEEK\[HEADER\.FIELDS \(MESSAGE-ID\)\]\)/,
        /UID STORE [0-9]+ [+-]FLAGS\.SILENT \(\\(?:Flagged|Seen|Deleted|Draft|Answered)\)/,
        /UID STORE [0-9]+ [+-]X-GM-LABELS\.SILENT \(\\Inbox\)/,
        /UID STORE [0-9]+ \+X-GM-LABELS\.SILENT \("Counterphase"\)/,
        /CREATE "Counterphase"/,
        /UID COPY [0-9]+ "[^"\\]+"/,
        /UID MOVE [0-9]+ "[^"\\]+"/,
        /UID EXPUNGE [0-9]+/,
    ] }
    private static var append: Regex<(Substring, Substring, Substring)> { /APPEND "([^"\\]+)" \(\\Draft\) \{([0-9]{1,9})\}/ }
    private static var appendSent: Regex<(Substring, Substring, Substring)> { /APPEND "([^"\\]+)" \(\\Seen\) \{([0-9]{1,9})\}/ }

    /// Check one command (without tag). `drafts` names the mailboxes a \Draft APPEND may target, `sent` the mailboxes a
    /// \Seen APPEND (the copy of a sent message) may target. Returns the declared literal size for an allowed APPEND.
    @discardableResult
    public static func check(_ command: String, drafts: Set<String> = [], sent: Set<String> = []) throws -> Int? {
        // One command per line: no line breaks, real or escaped as text (as a CLI would have passed them).
        if ReadGuard.hasLineBreak(command) || command.contains("\\r") || command.contains("\\n") {
            throw Refusal(reason: "line break in command")
        }
        guard !command.isEmpty, command.unicodeScalars.allSatisfy({ (32...126).contains($0.value) }) else {
            throw Refusal(reason: "non-ASCII character in command")
        }
        if let m = command.wholeMatch(of: append) {
            guard drafts.contains(String(m.1)) else { throw Refusal(reason: "APPEND only to the Drafts mailbox") }
            return Int(m.2)
        }
        if let m = command.wholeMatch(of: appendSent) {
            guard sent.contains(String(m.1)) else { throw Refusal(reason: "a sent copy only to the Sent mailbox") }
            return Int(m.2)
        }
        guard patterns.contains(where: { command.wholeMatch(of: $0) != nil }) else {
            throw Refusal(reason: "not an allowed change")
        }
        return nil
    }

    // MARK: Builders (each one passes `check`)

    static func select(_ mailbox: String) throws -> String { "SELECT " + (try ReadGuard.quote(mailbox)) }
    static func examine(_ mailbox: String) throws -> String { "EXAMINE " + (try ReadGuard.quote(mailbox)) }
    /// Search by Message-ID exactly as the message carries it. Pass the header's own spelling: iCloud matches the
    /// header case-sensitively, so a lower-cased Message-ID finds nothing (the archive failures of 1–2 December 2026).
    static func searchMessageID(_ mid: String) throws -> String {
        guard MailIDs.usable(mid) else { throw Refusal(reason: "unusable Message-ID") }
        return "UID SEARCH HEADER Message-ID \"<\(mid)>\""
    }
    /// Message-IDs of the UIDs from `first` on (the stray-copy check reads the newest part of a mailbox).
    static func lookFrom(_ first: UInt32) -> String { "UID FETCH \(first):* (UID BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])" }
    static let searchDeleted = "UID SEARCH DELETED"
    static func look(_ uid: UInt32, labels: Bool = false) -> String {
        "UID FETCH \(uid) (UID FLAGS\(labels ? " X-GM-LABELS" : "") BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])"
    }
    static func store(_ uid: UInt32, _ flag: String, on: Bool) throws -> String {
        guard ["Flagged", "Seen", "Deleted", "Draft", "Answered"].contains(flag) else { throw Refusal(reason: "flag not allowed") }
        return "UID STORE \(uid) \(on ? "+" : "-")FLAGS.SILENT (\\\(flag))"
    }
    static func inboxLabel(_ uid: UInt32, on: Bool) -> String { "UID STORE \(uid) \(on ? "+" : "-")X-GM-LABELS.SILENT (\\Inbox)" }
    /// Gmail: add the agent label (never remove it, never any other).
    static func agentLabel(_ uid: UInt32) -> String { "UID STORE \(uid) +X-GM-LABELS.SILENT (\"\(AgentMailbox.name)\")" }
    /// The agent mailbox, created once when it is missing.
    static var createAgentMailbox: String { "CREATE \"\(AgentMailbox.name)\"" }
    static func copy(_ uid: UInt32, to mailbox: String) throws -> String { "UID COPY \(uid) " + (try ReadGuard.quote(mailbox)) }
    static func move(_ uid: UInt32, to mailbox: String) throws -> String { "UID MOVE \(uid) " + (try ReadGuard.quote(mailbox)) }
    static func expunge(_ uid: UInt32) -> String { "UID EXPUNGE \(uid)" }
    static func appendDraft(to mailbox: String, size: Int) throws -> String {
        "APPEND \(try ReadGuard.quote(mailbox)) (\\Draft) {\(size)}"
    }
    static func appendSent(to mailbox: String, size: Int) throws -> String {
        "APPEND \(try ReadGuard.quote(mailbox)) (\\Seen) {\(size)}"
    }
}

/// Message-IDs as stored: lower case, no angle brackets, `nomid:…` when the message has none.
public enum MailIDs {
    /// Port of imapw.py `_mid_ok`: printable ASCII without quotes, backslashes, brackets or spaces.
    public static func usable(_ mid: String) -> Bool {
        !mid.isEmpty && !mid.hasPrefix("nomid:") && mid.unicodeScalars.allSatisfy { (0x21...0x7E).contains($0.value) }
            && !mid.contains(where: { "\"\\<>".contains($0) })
    }

    /// Show one message in Apple Mail: `message://%3Cmid%3E`. Opened only from a click.
    public static func openInMailURL(_ mid: String) -> URL? {
        guard usable(mid) else { return nil }
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        guard let encoded = "<\(mid)>".addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "message://" + encoded)
    }
}

/// Every byte the write path sends passes here. Before `arm()` only LOGIN, AUTHENTICATE XOAUTH2 and CAPABILITY; after it, single lines
/// that `WriteGuard.check` accepts, and after an allowed APPEND exactly one literal of the declared size.
/// A refused write never reaches the inner wire.
package actor WriteGuardedWire: MailWire {
    private let inner: any MailWire
    private let drafts: Set<String>
    private let sent: Set<String>
    private var armed = false
    private var literal: Int?
    package private(set) var refusals = 0

    package init(_ inner: any MailWire, drafts: Set<String>, sent: Set<String> = []) {
        self.inner = inner
        self.drafts = drafts
        self.sent = sent
    }

    package func arm() { armed = true }

    /// The server refused an APPEND before its literal: the literal will not follow.
    package func cancelLiteral() { literal = nil }

    package func read() async throws -> ByteBuffer { try await inner.read() }

    package func write(_ bytes: ByteBuffer) async throws {
        do {
            try admit(Array(bytes.readableBytesView))
        } catch {
            refusals += 1
            throw error
        }
        try await inner.write(bytes)
    }

    package func close() async { await inner.close() }

    private var saslAnswer = false

    private func admit(_ bytes: [UInt8]) throws {
        if !armed, saslAnswer, bytes == [13, 10] { saslAnswer = false; return }
        if let size = literal {
            literal = nil
            guard bytes.count == size + 2, bytes.suffix(2) == [13, 10] else {
                throw WriteGuard.Refusal(reason: "literal does not match the declared size")
            }
            return
        }
        guard bytes.count > 2, bytes.suffix(2) == [13, 10] else { throw WriteGuard.Refusal(reason: "not a single command line") }
        let line = String(decoding: bytes.dropLast(2), as: UTF8.self)
        guard !ReadGuard.hasLineBreak(line) else { throw WriteGuard.Refusal(reason: "line break in command") }
        guard let space = line.firstIndex(of: " ") else { throw WriteGuard.Refusal(reason: "untagged command") }
        let tag = line[..<space]
        guard !tag.isEmpty, tag.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
            throw WriteGuard.Refusal(reason: "bad tag")
        }
        let command = String(line[line.index(after: space)...])
        if armed {
            literal = try WriteGuard.check(command, drafts: drafts, sent: sent)
        } else {
            guard command.hasPrefix("LOGIN ") || command == "CAPABILITY" || ReadGuard.isXOAUTH2(command) else {
                throw WriteGuard.Refusal(reason: "only LOGIN and CAPABILITY before the session is armed")
            }
            saslAnswer = ReadGuard.isXOAUTH2(command)
        }
    }
}

/// Where agent exchanges are kept on every account (7 December 2026): a folder, or a label on Gmail.
public enum AgentMailbox {
    public static let name = "Counterphase"
    /// Agent mail older than this may be deleted from the folder, when the owner switched that on.
    public static let keepDays = 30
}
