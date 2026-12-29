// The only IMAP surface the read sync has: EXAMINE, UID SEARCH and UID FETCH with PEEK, one fixed LIST, and IDLE
// with its DONE (live mail), on a guarded wire.

import Foundation
import ToplineSources

struct ReadOnlySession {
    private var session: IMAPSession
    private let wire: GuardedWire

    /// Log in on a guarded wire, then arm the guard: from here on only the three read verbs pass.
    static func open(_ inner: any MailWire, username: String, password: String) async throws -> ReadOnlySession {
        try await open(inner, username: username, login: .password(password))
    }

    /// Log in with a password (LOGIN) or an OAuth token (AUTHENTICATE XOAUTH2), then arm the guard.
    static func open(_ inner: any MailWire, username: String, login: MailLogin) async throws -> ReadOnlySession {
        let wire = GuardedWire(inner)
        var session = IMAPSession(wire: wire, readsFullBody: true)
        do {
            switch login {
            case .password(let password): try await session.login(username: username, password: password)
            case .bearer(let token): try await session.authenticate(username: username, bearer: token)
            }
        } catch {
            await wire.close()
            throw error
        }
        await wire.arm()
        return ReadOnlySession(session: session, wire: wire)
    }

    /// EXAMINE a folder (read-only). Returns its UIDVALIDITY.
    mutating func examine(_ folder: String) async throws -> UInt32 {
        _ = try ReadGuard.examine(folder)
        return try await session.select(folder, readOnly: true).validity
    }

    /// EXAMINE a folder for IDLE: the number of messages in it, when the server says.
    mutating func examineCount(_ folder: String) async throws -> Int? {
        _ = try ReadGuard.examine(folder)
        return try await session.select(folder, readOnly: true).count
    }

    /// Names of the selectable folders on the server (`LIST "" "*"`).
    mutating func folderNames() async throws -> [String] {
        _ = try ReadGuard.check(ReadGuard.listAll)
        return try await session.selectableMailboxNames()
    }

    /// Selectable folders with their special-use attributes (lower case), from the same fixed listing.
    mutating func folders() async throws -> [(name: String, attributes: Set<String>)] {
        _ = try ReadGuard.check(ReadGuard.listAll)
        return try await session.selectableMailboxes()
    }

    mutating func search(_ criteria: String) async throws -> Set<UInt32> {
        _ = try ReadGuard.search(criteria)
        return try await session.search(criteria)
    }

    mutating func fetch(_ uids: [UInt32], _ items: String) async throws -> [IMAPSession.Fetch] {
        guard !uids.isEmpty else { return [] }
        _ = try ReadGuard.fetch(uids, "(UID \(items))")
        return try await session.fetch(uids, attributes: items)
    }

    /// The server lists IDLE in its capabilities.
    var supportsIdle: Bool { session.supportsIdle }

    /// IDLE on the examined mailbox; returns the tag to end it with and any updates sent before the continuation.
    mutating func beginIdle() async throws -> (tag: String, early: [IMAPSession.IdleEvent]) {
        _ = try ReadGuard.check(ReadGuard.idle)
        return try await session.beginIdle()
    }

    mutating func idleEvents(within limit: Duration) async throws -> [IMAPSession.IdleEvent]? {
        try await session.idleEvents(within: limit)
    }

    mutating func endIdle(tag: String, within limit: Duration) async throws -> [IMAPSession.IdleEvent] {
        try await session.endIdle(tag: tag, within: limit)
    }

    func close() async { await wire.close() }
}
