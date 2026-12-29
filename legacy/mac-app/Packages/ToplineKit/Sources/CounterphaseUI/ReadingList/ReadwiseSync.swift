// Readwise Reader ⇄ Reading list (9 December 2026, release 0.1.2). The token is in the Keychain
// (`ReadwiseAPI.keychainAccount`) and goes only to https://readwise.io, through a pinned ephemeral session.
// With sync on: Reader's Later comes into the Reading list (incremental by `updatedAfter`, a few pages a pass), a new
// Read later save (Q) goes to Reader, and Done here archives it there. Pushes are best-effort and never block the list;
// a failure leaves the item here and says so quietly in Settings.

import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

public enum ReadwiseError: Error, Equatable, Sendable {
    case noToken
    case unauthorised
    case rateLimited(retryAfter: TimeInterval?)
    case http(Int)
    case unreadable
    case transport(String)

    public var message: String {
        switch self {
        case .noToken: "No Readwise token saved"
        case .unauthorised: "Readwise did not accept the token"
        case .rateLimited: "Readwise asked to wait; trying again later"
        case .http(let c): "Readwise answered \(c)"
        case .unreadable: "Readwise's answer could not be read"
        case .transport(let w): "Could not reach Readwise: \(w)"
        }
    }
}

/// The four calls, over any transport. Tests pass a fake; nothing in a test reaches the network.
public struct ReadwiseClient: Sendable {
    let http: any HTTPTransport
    let token: String

    public init(http: any HTTPTransport, token: String) { self.http = http; self.token = token }

    func send(_ r: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let out: (Data, HTTPURLResponse)
        do { out = try await http.send(r) } catch { throw ReadwiseError.transport(error.localizedDescription) }
        switch out.1.statusCode {
        case 200..<300: return out
        case 401, 403: throw ReadwiseError.unauthorised
        case 429:
            let after = (out.1.value(forHTTPHeaderField: "Retry-After")).flatMap(TimeInterval.init)
            throw ReadwiseError.rateLimited(retryAfter: after)
        default: throw ReadwiseError.http(out.1.statusCode)
        }
    }

    /// True when Readwise answers 204 to the token.
    public func verify() async throws {
        let (_, r) = try await send(ReadwiseAPI.verify(token: token))
        guard r.statusCode == 204 || r.statusCode == 200 else { throw ReadwiseError.http(r.statusCode) }
    }

    public func list(updatedAfter: String?, cursor: String?) async throws -> ReadwisePage {
        let (data, _) = try await send(ReadwiseAPI.list(token: token, updatedAfter: updatedAfter, cursor: cursor))
        guard let page = ReadwisePage.parse(data) else { throw ReadwiseError.unreadable }
        return page
    }

    /// Saves a page to Reader; the Reader id (new, or the one it already had).
    public func save(url: URL, title: String) async throws -> String? {
        let (data, _) = try await send(ReadwiseAPI.save(token: token, url: url, title: title))
        return ReadwiseSaved.parse(data)?.id
    }

    public func move(_ id: String, to location: String) async throws {
        _ = try await send(ReadwiseAPI.move(token: token, id: id, to: location))
    }
}

/// One pull: Reader's Later into the store, from where the last one got to. Off the main actor; tests call it directly.
public struct ReadwisePull: Sendable {
    public struct Result: Sendable, Equatable {
        public var added = 0
        public var linked = 0
        public var updated = 0
        public var pages = 0
        public var complete = false
    }

    let store: CounterphaseStore
    let client: ReadwiseClient
    let maxPages: Int

    public init(store: CounterphaseStore, client: ReadwiseClient, maxPages: Int = ReadwiseAPI.maxPagesPerSync) {
        self.store = store; self.client = client; self.maxPages = maxPages
    }

    /// Reads up to `maxPages` pages and merges every top-level document. The state moves on only for pages merged: a
    /// complete pass sets the next `updatedAfter` to when it started; a capped one keeps the cursor to carry on.
    public func run(state: inout ReadwiseSyncState, now: Date) async throws -> Result {
        var result = Result()
        let started = state.passStarted ?? ReadwiseDates.string(now)
        var cursor = state.resumeCursor
        while result.pages < maxPages {
            let page = try await client.list(updatedAfter: state.updatedAfter, cursor: cursor)
            result.pages += 1
            // One transaction a page.
            let items = page.results.compactMap { CounterphaseStore.readwiseItem($0, now: now) }
            for merge in try store.mergeReadwise(items, now: now) {
                switch merge {
                case .added: result.added += 1
                case .linked: result.linked += 1
                case .updated: result.updated += 1
                case .unchanged: break
                }
            }
            cursor = page.nextPageCursor
            if cursor == nil { break }
        }
        if let cursor {
            state.resumeCursor = cursor
            state.passStarted = started
        } else {
            state.resumeCursor = nil
            state.passStarted = nil
            state.updatedAfter = started
            result.complete = true
        }
        return result
    }
}

/// Settings → Accounts → Readwise Reader, and the hooks the Reading list calls. One per app, owned by the runtime.
@MainActor @Observable
public final class ReadwiseSync {
    public private(set) var settings = ReadwiseSettings()
    public private(set) var state = ReadwiseSyncState()
    public private(set) var connected = false
    public var tokenDraft = ""
    public private(set) var testing = false
    public private(set) var syncing = false
    /// One quiet line under the card: what the last click did.
    public var notice: String?

    @ObservationIgnored let store: CounterphaseStore
    @ObservationIgnored let secrets: any SecretWriting
    @ObservationIgnored let http: any HTTPTransport
    @ObservationIgnored let now: @Sendable () -> Date
    /// After a pull added or changed rows: the Reading list reloads.
    @ObservationIgnored public var listChanged: @MainActor () -> Void = {}
    /// After connect, disconnect or the switch: "Everywhere Counterphase connects" and the like.
    @ObservationIgnored public var settingsChanged: @MainActor () -> Void = {}
    /// Pushes in flight (tests await them).
    @ObservationIgnored private(set) var pending: [Task<Void, Never>] = []

    public init(store: CounterphaseStore, secrets: any SecretWriting, http: any HTTPTransport, now: @escaping @Sendable () -> Date) {
        self.store = store; self.secrets = secrets; self.http = http; self.now = now
        reload()
    }

    /// The app's: Keychain token, a session pinned to https://readwise.io.
    public static func live(store: CounterphaseStore, secrets: any SecretWriting, now: @escaping @Sendable () -> Date) -> ReadwiseSync {
        ReadwiseSync(store: store, secrets: secrets, http: URLSessionTransport(pinnedTo: ReadwiseAPI.origin), now: now)
    }

    public func reload() {
        settings = (try? store.setting(ReadwiseSettings.key, as: ReadwiseSettings.self)) ?? ReadwiseSettings()
        state = ((try? store.meta(ReadwiseSyncState.key, as: ReadwiseSyncState.self)) ?? nil) ?? ReadwiseSyncState()
        connected = token() != nil
    }

    private func token() -> String? {
        guard let t = (try? secrets.get(ReadwiseAPI.keychainAccount)) ?? nil else { return nil }
        let clean = t.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? nil : clean
    }

    /// Connected and switched on: pulls and/or pushes run per `settings.direction`.
    public var isActive: Bool { connected && settings.enabled }
    public var canPull: Bool { isActive && settings.direction.pulls }
    public var canPush: Bool { isActive && settings.direction.pushes }

    public var statusLine: String { ReadwiseCopy.status(state, now: now()) }

    private func client() -> ReadwiseClient? { token().map { ReadwiseClient(http: http, token: $0) } }

    private func saveState() { try? store.setMeta(ReadwiseSyncState.key, state) }

    // MARK: Connect

    /// Test & Connect: checks the draft token with Readwise, then keeps it in the Keychain, switches sync on and pulls.
    public func connect() async {
        let t = tokenDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, !testing else { return }
        testing = true
        defer { testing = false }
        do {
            try await ReadwiseClient(http: http, token: t).verify()
        } catch let e as ReadwiseError {
            notice = e == .unauthorised ? "That token did not work. Copy it again from readwise.io/access_token." : e.message
            return
        } catch {
            notice = ReadwiseError.transport(error.localizedDescription).message
            return
        }
        do { try secrets.set(t, for: ReadwiseAPI.keychainAccount) } catch {
            notice = "Could not keep the token in the Keychain."
            return
        }
        tokenDraft = ""
        state.succeeded()
        saveState()
        setEnabled(true)
        connected = true
        notice = "Connected to Readwise Reader."
        settingsChanged()
        if canPull { await syncNow() }
    }

    /// Disconnect: the token leaves the Keychain and sync stops. Items already pulled stay on the list.
    public func disconnect() {
        try? secrets.delete(ReadwiseAPI.keychainAccount)
        try? store.setSetting(ReadwiseSettings.key, json: ReadwiseSettings(enabled: false))
        state = ReadwiseSyncState()
        saveState()
        tokenDraft = ""
        reload()
        notice = "Disconnected. Items already on your Reading list stay."
        settingsChanged()
    }

    public func setEnabled(_ on: Bool) {
        settings.enabled = on
        try? store.setSetting(ReadwiseSettings.key, json: settings)
        settingsChanged()
    }

    public func setDirection(_ direction: ReadwiseSyncDirection) {
        settings.direction = direction
        try? store.setSetting(ReadwiseSettings.key, json: settings)
        settingsChanged()
    }

    // MARK: Pull

    /// Sync now: whatever the schedule.
    public func syncNow() async { await sync(manual: true) }

    /// After each feeds cycle: only when due.
    public func syncIfDue() async { await sync(manual: false) }

    func sync(manual: Bool) async {
        guard canPull, !syncing, let client = client() else { return }
        let n = now()
        if !manual, !state.isDue(now: n) { return }
        syncing = true
        defer { syncing = false }
        let start = state, store = store
        let outcome: Result<(ReadwisePull.Result, ReadwiseSyncState), Error> = await Task.detached {
            var s = start
            do {
                let r = try await ReadwisePull(store: store, client: client).run(state: &s, now: n)
                return .success((r, s))
            } catch { return .failure(error) }
        }.value
        switch outcome {
        case .success(let (r, moved)):
            state = moved
            state.lastSync = n
            state.lastAdded = r.added
            state.succeeded()
            if manual { notice = r.added > 0 ? "\(r.added) new from Readwise" : "Up to date with Readwise" }
            if r.added + r.linked + r.updated > 0 { listChanged() }
        case .failure(let e):
            let err = (e as? ReadwiseError) ?? .transport(e.localizedDescription)
            recordFailure(err, now: n)
            if manual { notice = err == .unauthorised ? ReadwiseCopy.tokenRefused : err.message }
        }
        saveState()
    }

    // MARK: Push

    /// A Read later save in Counterphase: sends the page to Reader and links the row. Mail and rows already linked stay.
    public func saved(_ item: SavedItem) {
        guard canPush, item.readwiseID == nil, item.kind != .mail, item.mailID == nil,
              let url = item.url, ["http", "https"].contains(url.scheme?.lowercased() ?? ""), let client = client() else { return }
        let store = store, id = item.id, title = item.title
        track { [weak self] in
            do {
                if let rid = try await client.save(url: url, title: title) { try? store.setReadwiseID(id, readwiseID: rid) }
            } catch {
                self?.pushFailed(error)
            }
        }
    }

    /// Done here archives in Reader; back on the list moves it to Later again. Removing does nothing there.
    public func statusChanged(_ items: [SavedItem], to status: SavedStatus) {
        guard canPush, let client = client() else { return }
        let location: String
        switch status {
        case .done: location = "archive"
        case .saved: location = "later"
        case .dismissed: return
        }
        let ids = items.compactMap(\.readwiseID)
        guard !ids.isEmpty else { return }
        track { [weak self] in
            for rid in ids {
                do { try await client.move(rid, to: location) } catch { self?.pushFailed(error) }
            }
        }
    }

    private func pushFailed(_ error: Error) {
        let e = (error as? ReadwiseError) ?? .transport(error.localizedDescription)
        if e == .unauthorised { state.failed(e.message, unauthorised: true, now: now()) } else { state.lastError = e.message }
        saveState()
    }

    /// A failed pull: a refused token pauses automatic pulls until reconnecting; anything else backs off (a 429's
    /// `Retry-After`, clamped to `ReadwiseSyncState.maxWait`, else 5 min doubling each failure).
    private func recordFailure(_ err: ReadwiseError, now n: Date) {
        switch err {
        case .unauthorised: state.failed(err.message, unauthorised: true, now: n)
        case .rateLimited(let after): state.failed(err.message, rateLimited: true, retryAfter: after, now: n)
        default: state.failed(err.message, now: n)
        }
    }

    private func track(_ body: @escaping @MainActor () async -> Void) {
        pending.removeAll { $0.isCancelled }
        pending.append(Task { @MainActor in await body() })
    }

    /// Waits for pushes in flight (tests, and before quitting).
    public func settle() async {
        let now = pending
        pending = []
        for t in now { await t.value }
    }
}
