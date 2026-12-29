import Foundation
import NIOCore
import NIOIMAP
import ToplineCore

/// A short-lived, single-command-at-a-time IMAP session. swift-nio-imap parses typed
/// responses and streams FETCH literals. Commands use validated argument encoders below.
package struct IMAPSession {
    private static let commandLiteralLimit = 8 * 1024 * 1024
    private let wire: any MailWire
    private var buffer = ByteBuffer()
    private var parser: ResponseParser
    private var sequence = 0
    private(set) var capabilities: Set<Capability> = []

    package init(wire: any MailWire, readsFullBody: Bool = false) {
        self.wire = wire
        // Keep the existing sync limit. The reader may use the command's full literal budget.
        parser = ResponseParser(options: .init(
            bufferLimit: 4 * 1024 * 1024, messageAttributeLimit: 64,
            bodySizeLimit: readsFullBody ? UInt64(Self.commandLiteralLimit) + 1 : 256 * 1024,
            literalSizeLimit: 64 * 1024
        ))
    }

    package mutating func login(username: String, password: String) async throws {
        guard case .response(.untagged(.conditionalState(.ok(let greeting)))) = try await next() else {
            throw SourceError.invalidResponse("The IMAP server did not provide a usable greeting.")
        }
        // RFC 3501 §6.2.3: a server advertising LOGINDISABLED (in its greeting) refuses LOGIN; do not send the password.
        if case .capability(let offered) = greeting.code, offered.contains(.loginDisabled) {
            throw SourceError.unauthorised("This server does not accept a password login.")
        }
        do {
            _ = try await command("LOGIN \(Self.quoted(username)) \(Self.quoted(password))")
        } catch is CommandRejected {
            throw SourceError.unauthorised("IMAP authentication failed.")
        }
        let response = try await command("CAPABILITY")
        for part in response {
            if case .untagged(.capabilityData(let values)) = part { capabilities.formUnion(values) }
        }
    }

    /// OAuth login (Outlook, RFC 7628-style XOAUTH2 with SASL-IR, RFC 4959): one line carrying the bearer token. A
    /// refused token comes back as a continuation with an error document; it is answered with an empty line, as the
    /// mechanism requires, and the login fails without surfacing the server's text.
    package mutating func authenticate(username: String, bearer token: String) async throws {
        guard case .response(.untagged(.conditionalState(.ok))) = try await next() else {
            throw SourceError.invalidResponse("The IMAP server did not provide a usable greeting.")
        }
        let tag = makeTag()
        try await write("\(tag) AUTHENTICATE XOAUTH2 \(try XOAUTH2.initialResponse(user: username, token: token))\r\n")
        while true {
            switch try await next() {
            case .continuationRequest:
                try await wire.write(ByteBuffer(string: "\r\n"))
            case .response(.tagged(let completion)):
                do { try Self.check(completion, tag: tag) } catch is CommandRejected {
                    throw SourceError.unauthorised("IMAP authentication failed.")
                }
                let response = try await command("CAPABILITY")
                for part in response {
                    if case .untagged(.capabilityData(let values)) = part { capabilities.formUnion(values) }
                }
                return
            default: continue
            }
        }
    }

    package struct Selection {
        package let validity: UInt32
        package let modSequence: UInt64?
        package let count: Int?
        package let nextUID: UInt32?
        package let supportsKeywords: Bool
    }

    package mutating func select(_ mailbox: String, readOnly: Bool = false) async throws -> Selection {
        let supportsModSequence = capabilities.contains(.condStore) || capabilities.contains(.qresync)
        let response = try await command(
            "\(readOnly ? "EXAMINE" : "SELECT") \(Self.quoted(mailbox))\(supportsModSequence ? " (CONDSTORE)" : "")"
        )
        var validity: UInt32?
        var modSequence: UInt64?
        var count: Int?
        var nextUID: UInt32?
        var supportsKeywords = false
        for part in response {
            let code: ResponseTextCode?
            switch part {
            case .untagged(.conditionalState(.ok(let text))): code = text.code
            case .tagged(let tagged):
                if case .ok(let text) = tagged.state { code = text.code } else { code = nil }
            case .untagged(.mailboxData(.exists(let exists))):
                count = exists
                code = nil
            default: code = nil
            }
            switch code {
            case .uidValidity(let value): validity = UInt32(value)
            case .uidNext(let value): nextUID = value.rawValue
            case .highestModificationSequence(let value): modSequence = UInt64(value)
            case .permanentFlags(let flags): supportsKeywords = flags.contains(.wildcard)
            case .readOnly where !readOnly:
                throw SourceError.permissionDenied("The IMAP mailbox is read-only.")
            default: break
            }
        }
        guard let validity else { throw SourceError.invalidResponse("The IMAP mailbox did not return UIDVALIDITY.") }
        return Selection(validity: validity, modSequence: modSequence, count: count, nextUID: nextUID, supportsKeywords: supportsKeywords)
    }

    mutating func list(using selection: String = "", pattern: String = "*") async throws -> [MailboxInfo] {
        let response = try await command("LIST \(selection)\"\" \(Self.quoted(pattern))")
        return response.compactMap {
            guard case .untagged(.mailboxData(.list(let mailbox))) = $0 else { return nil }
            return mailbox
        }
    }

    package mutating func search(_ criteria: String) async throws -> Set<UInt32> {
        let response = try await command("UID SEARCH \(criteria)")
        for part in response {
            switch part {
            case .untagged(.mailboxData(.search(let identifiers, _))):
                return Set(identifiers.map(\.rawValue))
            case .untagged(.mailboxData(.extendedSearch(let search))):
                return Set((search.matchedUIDs.map { Array($0) } ?? []).map(\.rawValue))
            default: continue
            }
        }
        // RFC 3501 requires an untagged SEARCH even with no matches, but some servers (iCloud among
        // them) omit it. The command completed OK, so treat a missing response as no matches and let
        // callers fall back to their other lookups.
        return []
    }

    package struct Fetch {
        package var uid: UInt32?
        package var flags: [Flag]?
        package var envelope: Envelope?
        package var internalDate: ServerMessageDate?
        package var structure: MessageAttribute.BodyStructure?
        package var size: Int?
        /// X-GM-LABELS, when asked for (Gmail), e.g. `\Inbox`, `\Sent`, `Receipts`.
        package var gmailLabels: [String]?
        package var literal = Data()
    }

    package mutating func fetch(_ uids: [UInt32], attributes: String) async throws -> [Fetch] {
        guard !uids.isEmpty else { return [] }
        let set = uids.map(String.init).joined(separator: ",")
        let response = try await command("UID FETCH \(set) (UID \(attributes))")
        var results: [Fetch] = []
        var fetch: Fetch?
        for part in response {
            guard case .fetch(let value) = part else { continue }
            switch value {
            case .start: fetch = Fetch()
            case .startUID(let uid): fetch = Fetch(uid: uid.rawValue)
            case .simpleAttribute(let attribute):
                switch attribute {
                case .uid(let uid): fetch?.uid = uid.rawValue
                case .flags(let flags): fetch?.flags = flags
                case .envelope(let envelope): fetch?.envelope = envelope
                case .internalDate(let date): fetch?.internalDate = date
                case .body(let structure, _): fetch?.structure = structure
                case .rfc822Size(let size): fetch?.size = size
                case .gmailLabels(let labels): fetch?.gmailLabels = labels.map { $0.makeDisplayString() }
                default: break
                }
            case .streamingBytes(let bytes): fetch?.literal.append(contentsOf: bytes.readableBytesView)
            case .finish:
                if let fetch, let uid = fetch.uid, uids.contains(uid) { results.append(fetch) }
                fetch = nil
            default: break
            }
        }
        return results
    }

    mutating func append(_ raw: String, to mailbox: String) async throws {
        let tag = makeTag()
        let bytes = ByteBuffer(string: raw)
        try await write("\(tag) APPEND \(Self.quoted(mailbox)) (\\Seen) {\(bytes.readableBytes)}\r\n")
        while true {
            let response = try await next()
            if case .continuationRequest = response { break }
            if case .response(.tagged(let completion)) = response {
                do { try Self.check(completion, tag: tag) } catch let rejection as CommandRejected {
                    throw CommandRejected(code: rejection.code, command: "APPEND")
                }
                throw SourceError.invalidResponse("IMAP APPEND completed before receiving a literal.")
            }
        }
        var literal = bytes
        literal.writeString("\r\n")
        try await wire.write(literal)
        do {
            _ = try await complete(tag: tag)
        } catch let rejection as CommandRejected {
            throw CommandRejected(code: rejection.code, command: "APPEND")
        }
    }

    @discardableResult
    mutating func command(_ command: String) async throws -> [Response] {
        let tag = makeTag()
        try await write("\(tag) \(command)\r\n")
        do {
            return try await complete(tag: tag)
        } catch let rejection as CommandRejected {
            throw CommandRejected(code: rejection.code, command: Self.verb(of: command))
        }
    }

    struct CommandRejected: Error {
        let code: ResponseTextCode?
        /// The command's name only (for example "UID COPY"), never its arguments.
        var command: String?
    }

    /// The command name, safe to show: arguments can carry credentials or message data.
    static func verb(of command: String) -> String {
        let words = command.split(separator: " ", maxSplits: 2).map { $0.uppercased() }
        guard let first = words.first, first.allSatisfy({ $0.isLetter }) else { return "IMAP" }
        if first == "UID", words.count > 1, words[1].allSatisfy({ $0.isLetter }) { return "UID \(words[1])" }
        return first
    }

    private mutating func complete(tag: String) async throws -> [Response] {
        var responses: [Response] = []
        var literalBytes = 0
        while responses.count < 32_768 {
            guard case .response(let response) = try await next() else {
                throw SourceError.invalidResponse("Unexpected continuation from the IMAP server.")
            }
            responses.append(response)
            if case .fetch(.streamingBytes(let bytes)) = response {
                literalBytes += bytes.readableBytes
                guard literalBytes <= Self.commandLiteralLimit else { break }
            }
            if case .tagged(let completion) = response {
                try Self.check(completion, tag: tag)
                return responses
            }
        }
        throw SourceError.invalidResponse("The IMAP response exceeded the command limit.")
    }

    private static func check(_ response: TaggedResponse, tag: String) throws {
        guard response.tag.description == tag else { throw SourceError.invalidResponse("Unexpected IMAP response tag.") }
        switch response.state {
        case .ok: break
        case .no(let text), .bad(let text):
            // Server text and arbitrary response codes can echo commands or data.
            let code: ResponseTextCode? = switch text.code {
            case .alreadyExists, .nonExistent, .noPermission: text.code
            default: nil
            }
            throw CommandRejected(code: code, command: nil)
        }
    }

    private mutating func makeTag() -> String {
        sequence += 1
        return "T\(sequence)"
    }

    // MARK: IDLE (RFC 2177)

    /// What the server said while idling. Only new and removed mail matter here; flag changes wait for the next sync.
    package enum IdleEvent: Equatable, Sendable {
        case exists(Int)
        case expunge
        case other
    }

    /// The server supports IDLE (its CAPABILITY after login lists it).
    package var supportsIdle: Bool { capabilities.contains(.idle) }

    /// Starts IDLE and waits for the server's continuation. Updates the server sends first are returned.
    package mutating func beginIdle() async throws -> (tag: String, early: [IdleEvent]) {
        let tag = makeTag()
        try await write("\(tag) IDLE\r\n")
        var early: [IdleEvent] = []
        while true {
            switch try await next() {
            case .continuationRequest:
                return (tag, early)
            case .response(.tagged(let completion)):
                try Self.check(completion, tag: tag)
                throw SourceError.invalidResponse("The IMAP server ended IDLE before it began.")
            case .response(let response):
                early.append(Self.idleEvent(response))
            }
        }
    }

    /// The next updates while idling, or nil when nothing arrived within `limit` (the connection stays open).
    package mutating func idleEvents(within limit: Duration) async throws -> [IdleEvent]? {
        guard case .response(let first)? = try await next(within: limit) else { return nil }
        if case .tagged = first { throw SourceError.invalidResponse("The IMAP server ended IDLE.") }
        var events = [Self.idleEvent(first)]
        // Whatever else is already buffered belongs to the same burst.
        while let more = try parseBuffered() {
            guard case .response(let response) = more else { continue }
            if case .tagged = response { throw SourceError.invalidResponse("The IMAP server ended IDLE.") }
            events.append(Self.idleEvent(response))
        }
        return events
    }

    /// Ends IDLE with DONE. Throws `idleUnanswered` when the tagged reply does not come within `limit`.
    package mutating func endIdle(tag: String, within limit: Duration) async throws -> [IdleEvent] {
        try await wire.write(ByteBuffer(string: "DONE\r\n"))
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: limit)
        var events: [IdleEvent] = []
        while true {
            let left = clock.now.duration(to: deadline)
            guard left > .zero, let value = try await next(within: left) else { throw Self.idleUnanswered }
            guard case .response(let response) = value else { continue }
            if case .tagged(let completion) = response {
                try Self.check(completion, tag: tag)
                return events
            }
            events.append(Self.idleEvent(response))
        }
    }

    package static let idleUnanswered = SourceError.transient("The IMAP server did not answer DONE in time.")

    static func idleEvent(_ response: Response) -> IdleEvent {
        switch response {
        case .untagged(.mailboxData(.exists(let n))): .exists(n)
        case .untagged(.messageData(.expunge)), .untagged(.messageData(.vanished)): .expunge
        default: .other
        }
    }

    private mutating func parseBuffered() throws -> ResponseOrContinuationRequest? {
        do {
            guard let value = try parser.parseResponseStream(buffer: &buffer) else { return nil }
            switch value {
            case .response(.fatal), .response(.untagged(.conditionalState(.bye))): throw MailConnection.closedByServer
            default: return value
            }
        } catch let error as SourceError {
            throw error
        } catch {
            throw SourceError.invalidResponse("Could not parse the IMAP server response.")
        }
    }

    /// Like `next()`, but a read that stays quiet for `limit` returns nil instead of failing.
    private mutating func next(within limit: Duration) async throws -> ResponseOrContinuationRequest? {
        while true {
            if let value = try parseBuffered() { return value }
            guard buffer.readableBytes <= 4 * 1024 * 1024 else {
                throw SourceError.invalidResponse("The IMAP response exceeded the buffer limit.")
            }
            guard var bytes = try await wire.read(within: limit) else { return nil }
            buffer.discardReadBytes()
            buffer.writeBuffer(&bytes)
        }
    }

    private mutating func next() async throws -> ResponseOrContinuationRequest {
        while true {
            do {
                if let value = try parser.parseResponseStream(buffer: &buffer) {
                    switch value {
                    case .response(.fatal), .response(.untagged(.conditionalState(.bye))):
                        throw MailConnection.closedByServer
                    default: return value
                    }
                }
            } catch let error as SourceError {
                throw error
            } catch {
                throw SourceError.invalidResponse("Could not parse the IMAP server response.")
            }
            guard buffer.readableBytes <= 4 * 1024 * 1024 else {
                throw SourceError.invalidResponse("The IMAP response exceeded the buffer limit.")
            }
            var bytes = try await wire.read()
            buffer.discardReadBytes()
            buffer.writeBuffer(&bytes)
        }
    }

    private func write(_ string: String) async throws {
        try await wire.write(ByteBuffer(string: string))
    }

    static func quoted(_ value: String) throws -> String {
        guard value.utf8.allSatisfy({ (32...126).contains($0) }) else {
            throw SourceError.invalidResponse("An IMAP argument contains unsupported characters.")
        }
        return "\"" + value.replacing("\\", with: "\\\\").replacing("\"", with: "\\\"") + "\""
    }
}

/// The XOAUTH2 initial client response (Google and Microsoft): `user=<address>^Aauth=Bearer <token>^A^A`, Base64.
public enum XOAUTH2 {
    public static func initialResponse(user: String, token: String) throws -> String {
        guard !user.isEmpty, !token.isEmpty, (user + token).unicodeScalars.allSatisfy({ (33...126).contains($0.value) }) else {
            throw SourceError.invalidResponse("The OAuth login has unsupported characters.")
        }
        return Data("user=\(user)\u{01}auth=Bearer \(token)\u{01}\u{01}".utf8).base64EncodedString()
    }
}
