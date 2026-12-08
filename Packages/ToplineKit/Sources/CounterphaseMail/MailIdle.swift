// Live mail: one read-only IMAP IDLE session per account on INBOX (RFC 2177).
//
// The session is the read sync's: a guarded wire that, once armed, lets through only EXAMINE, UID SEARCH, UID FETCH
// with PEEK, the fixed LIST, IDLE and the DONE that ends it. Nothing here marks mail read or changes a mailbox; IDLE
// only asks the server to say when mail arrives or leaves. The watcher reports that, and the scheduler decides what
// to sync. A server without IDLE is reported once and left to polling.

import Foundation
import ToplineSources

/// What a watcher says about its account.
public enum IdleSignal: Sendable, Hashable {
    /// IDLE is running on the account's inbox.
    case watching(String)
    /// The server does not offer IDLE: the account is polled instead.
    case unsupported(String)
    /// Mail arrived in, or left, the inbox (or the session came back after a gap, so something may have).
    case changed(String)
    /// The session dropped; a reconnect follows after a jittered wait.
    case lost(String)

    public var account: String {
        switch self {
        case .watching(let a), .unsupported(let a), .changed(let a), .lost(let a): a
        }
    }
}

/// The live watcher as the scheduler needs it. `MailIdle` is the real one; tests pass a scripted fake.
public protocol MailLiveWatching: Sendable {
    /// Watches these accounts (replacing any earlier set) and reports through `signal`.
    func start(_ accounts: [MailAccount], signal: @escaping @Sendable (IdleSignal) async -> Void) async
    /// The Mac woke or the network changed: every session is dropped and opened again after a short jittered wait.
    func reconnect() async
    func stop() async
}

public actor MailIdle: MailLiveWatching {
    public struct Timing: Sendable {
        public var reissue = LiveMailTiming.reissue
        public var doneTimeout = LiveMailTiming.doneTimeout
        public var backoff = ReconnectBackoff()
        public init() {}
    }

    private let credentials: any MailCredentials
    private let connect: MailSync.Connector
    private let timing: Timing
    private var watchers: [String: Task<Void, Never>] = [:]
    private var accounts: [MailAccount] = []
    private var signal: (@Sendable (IdleSignal) async -> Void)?

    public init(credentials: any MailCredentials = KeychainMailCredentials(), timing: Timing = Timing()) {
        self.init(credentials: credentials, timing: timing) { account in
            try await NIOTSMailWire.connect(host: account.host, port: account.port)
        }
    }

    package init(credentials: any MailCredentials, timing: Timing = Timing(), connector: @escaping MailSync.Connector) {
        self.credentials = credentials
        self.timing = timing
        connect = connector
    }

    public func start(_ accounts: [MailAccount], signal: @escaping @Sendable (IdleSignal) async -> Void) {
        stopAll()
        self.accounts = accounts
        self.signal = signal
        for account in accounts { launch(account, firstAttempt: 0) }
    }

    public func reconnect() {
        guard let signal else { return }
        let accounts = accounts
        stopAll()
        self.signal = signal
        self.accounts = accounts
        // Waking Macs and flapping networks: wait a jittered moment before knocking again.
        for account in accounts { launch(account, firstAttempt: 1) }
    }

    public func stop() {
        stopAll()
        signal = nil
        accounts = []
    }

    private func stopAll() {
        for task in watchers.values { task.cancel() }
        watchers = [:]
    }

    private func launch(_ account: MailAccount, firstAttempt: Int) {
        guard let signal else { return }
        let credentials = credentials, connect = connect, timing = timing
        watchers[account.id] = Task {
            await Self.watch(account, credentials: credentials, connect: connect, timing: timing, firstAttempt: firstAttempt, signal: signal)
        }
    }

    /// One account's loop: connect, EXAMINE INBOX, then IDLE in rounds of `reissue`, until cancelled. A failure waits
    /// a jittered backoff and connects again; a server without IDLE ends the loop after saying so.
    static func watch(_ account: MailAccount, credentials: any MailCredentials, connect: @escaping MailSync.Connector,
                      timing: Timing, firstAttempt: Int, signal: @escaping @Sendable (IdleSignal) async -> Void) async {
        var attempt = firstAttempt
        while !Task.isCancelled {
            if attempt > 0 {
                try? await Task.sleep(for: timing.backoff.delay(attempt: attempt))
                if Task.isCancelled { return }
            }
            var session: ReadOnlySession?
            do {
                // `openSession` retries a refused OAuth login once with `refreshedLogin` (an expired token).
                var s = try await MailSync.openSession(account, credentials: credentials, connect: connect)
                session = s
                guard s.supportsIdle else {
                    await s.close()
                    await signal(.unsupported(account.id))
                    return
                }
                var count = try await s.examineCount("INBOX")
                session = s
                await signal(.watching(account.id))
                // Back after a gap: whatever happened meanwhile is read once.
                if attempt > 0 { await signal(.changed(account.id)) }
                attempt = 0
                try await idleRounds(&s, account: account.id, count: &count, timing: timing, signal: signal)
                session = s
            } catch {
                if let s = session { await s.close() }
                if Task.isCancelled { return }
                attempt += 1
                await signal(.lost(account.id))
                continue
            }
            if let s = session { await s.close() }
        }
    }

    /// IDLE until cancelled, re-issued every `reissue`. Throws when the server drops the session or DONE goes
    /// unanswered for `doneTimeout`.
    static func idleRounds(_ s: inout ReadOnlySession, account: String, count: inout Int?, timing: Timing,
                           signal: @escaping @Sendable (IdleSignal) async -> Void) async throws {
        let clock = ContinuousClock()
        while !Task.isCancelled {
            let (tag, early) = try await s.beginIdle()
            if changes(early, count: &count) { await signal(.changed(account)) }
            let deadline = clock.now.advanced(by: timing.reissue)
            while !Task.isCancelled {
                let left = clock.now.duration(to: deadline)
                guard left > .zero else { break }
                guard let events = try await s.idleEvents(within: left) else { break }
                if changes(events, count: &count) { await signal(.changed(account)) }
            }
            if Task.isCancelled { return }
            let tail = try await s.endIdle(tag: tag, within: timing.doneTimeout)
            if changes(tail, count: &count) { await signal(.changed(account)) }
        }
    }

    /// New or removed mail. Flag changes wait for the next sync, and an EXISTS repeating the count already known
    /// (some servers send one as a keep-alive) is not a change.
    static func changes(_ events: [IMAPSession.IdleEvent], count: inout Int?) -> Bool {
        var changed = false
        for event in events {
            switch event {
            case .exists(let n):
                if n != count { changed = true }
                count = n
            case .expunge:
                changed = true
                count = count.map { max(0, $0 - 1) }
            case .other:
                continue
            }
        }
        return changed
    }
}
