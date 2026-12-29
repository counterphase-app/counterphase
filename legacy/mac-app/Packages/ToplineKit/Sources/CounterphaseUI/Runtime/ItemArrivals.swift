// Items arrived (3 December 2026; Marc: "any feed or agent items we think the user will care about need to show on the
// Brief as soon as they come in"). `SourceSync` rebuilds the Brief when a *source* is added or removed; this is the
// signal for new *items* from sources already there:
//
//   feeds           every change to the Feeds model's items (a fetch stored new items and Feeds loaded them, a gist,
//                   an archive or a seen mark in Feeds) → the Brief re-picks From your feeds from memory;
//   personalAgents  a post file landed in the posts folder (FolderEvents) → the posts folder is rescanned;
//   agents          a coding agent's state changed on disk (hook lines in the drop folder, T3 Code's or Codex's
//                   database, Claude Code's sessions) → the agent sources are read again.
//
// Posts gather for `debounce` (about a second) from the first one, then one pass runs for every kind posted, so a burst
// (a feed refresh that loads, writes gists and loads again) is one re-pick. The Brief's agent sections read their
// models directly, so a rescan shows there at once. No reload of mail, Calendar or Reminders, and no network.

import Foundation
import CoreServices

/// What arrived.
public enum ArrivalKind: String, Sendable, Hashable, CaseIterable, Comparable {
    /// An envelope in ~/.counterphase/inbox from an agent that pushes (counterphase-agent).
    case feeds, personalAgents, agents, pushed

    public static func < (a: ArrivalKind, b: ArrivalKind) -> Bool {
        allCases.firstIndex(of: a)! < allCases.firstIndex(of: b)!
    }
}

@MainActor
public final class ItemArrivals {
    /// How long posts gather, from the first in a burst, before the pass.
    public var debounce: Duration = .seconds(1)
    /// The window a pushed envelope opens: shorter, so what an agent pushes shows within about a second.
    public var pushedDebounce: Duration = .milliseconds(250)
    /// What a pass does for the kinds that arrived. The runtime sets it.
    public var apply: @MainActor (Set<ArrivalKind>) async -> Void = { _ in }
    /// Posts so far, and passes so far (tests: a burst is one pass).
    public private(set) var posts = 0
    public private(set) var passes = 0
    /// The window the last burst opened (tests: a pushed envelope opens the short one).
    public private(set) var lastWindow: Duration?

    private var pending: Set<ArrivalKind> = []
    private var timer: Task<Void, Never>?
    private var running: Task<Void, Never>?

    public init() {}

    /// Something arrived. The first post of a burst opens the window; the rest join it.
    public func post(_ kind: ArrivalKind) {
        posts += 1
        pending.insert(kind)
        guard timer == nil else { return }
        let delay = kind == .pushed ? min(debounce, pushedDebounce) : debounce
        lastWindow = delay
        timer = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard let self, !Task.isCancelled else { return }
            timer = nil
            fire()
        }
    }

    private func fire() {
        guard running == nil else { return }       // the running pass takes what is pending when it finishes
        running = Task { [weak self] in
            guard let self else { return }
            while !pending.isEmpty {
                let kinds = pending
                pending = []
                passes += 1
                await apply(kinds)
            }
            running = nil
        }
    }

    public var isBusy: Bool { timer != nil || running != nil }

    /// Waits until no window or pass is left (tests, `waitUntilIdle`).
    public func settled() async {
        while true {
            if let t = timer { await t.value; continue }
            if let r = running { await r.value; continue }
            return
        }
    }

    public func stop() {
        timer?.cancel()
        timer = nil
        pending = []
    }
}

// MARK: - Watching folders

/// One folder to watch and which file names in it matter.
public struct WatchedFolder: Sendable, Hashable {
    public var path: String
    public var kind: ArrivalKind
    /// File-name test: a post's `.json`, a hook's `.jsonl`, a database and its -wal.
    public var matches: @Sendable (String) -> Bool

    public init(path: String, kind: ArrivalKind, matches: @escaping @Sendable (String) -> Bool) {
        self.path = path; self.kind = kind; self.matches = matches
    }

    public static func == (a: WatchedFolder, b: WatchedFolder) -> Bool { a.path == b.path && a.kind == b.kind }
    public func hash(into h: inout Hasher) { h.combine(path); h.combine(kind) }

    /// "/private/var/…" and "/var/…" are the same folder: FSEvents reports the real path.
    static func normalised(_ path: String) -> String {
        var p = (path as NSString).standardizingPath
        if p.hasPrefix("/private/") { p.removeFirst("/private".count) }
        return p.hasSuffix("/") ? String(p.dropLast()) : p
    }

    /// The kind an event path belongs to, if it is a file that matters in one of these folders.
    static func kind(of path: String, in folders: [WatchedFolder]) -> ArrivalKind? {
        let p = normalised(path)
        let name = (p as NSString).lastPathComponent
        for f in folders {
            let root = normalised(f.path)
            guard p == root || p.hasPrefix(root + "/") else { continue }
            if f.matches(name) { return f.kind }
        }
        return nil
    }
}

/// File-system events (FSEvents, file-level) for a few granted folders. Read-only: it only learns that something
/// changed, and keeps each folder's security scope open while it watches. Events arrive on its own queue, coalesced by
/// the stream's latency; `onArrival` is called on the main actor once per kind per batch.
public final class FolderEvents: @unchecked Sendable {
    private let queue = DispatchQueue(label: "counterphase.folder-events", qos: .utility)
    private let lock = NSLock()
    private var stream: FSEventStreamRef?
    private var folders: [WatchedFolder] = []
    private var scoped: [URL] = []
    private let onArrival: @MainActor @Sendable (ArrivalKind) -> Void

    public init(onArrival: @escaping @MainActor @Sendable (ArrivalKind) -> Void) {
        self.onArrival = onArrival
    }

    deinit { stop() }

    /// What is watched now.
    public var watching: [WatchedFolder] { lock.withLock { folders } }

    /// Watches these folders instead of the ones before. `scopes` are the granted URLs to keep open while watching.
    public func watch(_ list: [WatchedFolder], scopes: [URL] = [], latency: TimeInterval = 0.3) {
        stop()
        let existing = list.filter { FileManager.default.fileExists(atPath: $0.path) }
        guard !existing.isEmpty else { scopes.forEach { $0.stopAccessingSecurityScopedResource() }; return }
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(),
                                           retain: nil, release: nil, copyDescription: nil)
        let callback: FSEventStreamCallback = { _, info, count, paths, _, _ in
            guard let info else { return }
            let me = Unmanaged<FolderEvents>.fromOpaque(info).takeUnretainedValue()
            let list = (unsafeBitCast(paths, to: NSArray.self) as? [String]) ?? []
            me.received(Array(list.prefix(count)))
        }
        let flags = FSEventStreamCreateFlags(kFSEventStreamCreateFlagUseCFTypes | kFSEventStreamCreateFlagFileEvents
                                             | kFSEventStreamCreateFlagNoDefer)
        guard let s = FSEventStreamCreate(nil, callback, &context, existing.map(\.path) as CFArray,
                                          FSEventStreamEventId(kFSEventStreamEventIdSinceNow), latency, flags) else {
            scopes.forEach { $0.stopAccessingSecurityScopedResource() }
            return
        }
        FSEventStreamSetDispatchQueue(s, queue)
        lock.withLock {
            folders = existing
            scoped = scopes
            stream = s
        }
        FSEventStreamStart(s)
    }

    public func stop() {
        let (s, urls): (FSEventStreamRef?, [URL]) = lock.withLock {
            defer { stream = nil; folders = []; scoped = [] }
            return (stream, scoped)
        }
        if let s {
            FSEventStreamStop(s)
            FSEventStreamInvalidate(s)
            FSEventStreamRelease(s)
        }
        urls.forEach { $0.stopAccessingSecurityScopedResource() }
    }

    private func received(_ paths: [String]) {
        let current = lock.withLock { folders }
        let kinds = Set(paths.compactMap { WatchedFolder.kind(of: $0, in: current) })
        guard !kinds.isEmpty else { return }
        let deliver = onArrival
        Task { @MainActor in for k in kinds.sorted() { deliver(k) } }
    }
}

extension GrantedPath {
    /// The granted URL with its security scope opened (the caller closes it), or the plain path without a bookmark.
    func openScope() -> (url: URL, scoped: Bool) {
        var stale = false
        if let bookmark, let url = try? URL(resolvingBookmarkData: bookmark, options: [.withSecurityScope, .withoutUI],
                                            relativeTo: nil, bookmarkDataIsStale: &stale) {
            return (url, url.startAccessingSecurityScopedResource())
        }
        return (URL(fileURLWithPath: path), false)
    }
}

/// The folders whose changes are item arrivals, from Settings → Agents. Pure, so it is tested.
public enum ArrivalFolders {
    /// A personal agent's post (`posts/<agent>/*.json`).
    static let post: @Sendable (String) -> Bool = { $0.hasSuffix(".json") }
    /// A hook line in the drop folder.
    static let hookLine: @Sendable (String) -> Bool = { $0.hasSuffix(".jsonl") }
    static let t3: @Sendable (String) -> Bool = { $0.hasPrefix("statev2.sqlite") }
    static let codex: @Sendable (String) -> Bool = { $0.hasPrefix(CodexReader.stateFile) || $0.hasPrefix(CodexReader.historyFile) }
    /// Claude Code's `sessions/*.json` (its status: busy, idle at a tool step).
    static let claudeSession: @Sendable (String) -> Bool = { $0.hasSuffix(".json") }

    /// An envelope the helper renamed into the inbox (its temporary name is hidden).
    static let envelope: @Sendable (String) -> Bool = { $0.hasSuffix(".json") && !$0.hasPrefix(".") }

    /// Each folder as (granted path, sub-folder to watch, kind, file test). The T3 grant may be the database file itself.
    /// Agents that push (`pushing`, helper ids) are not watched: their folders and transcripts are never read again.
    /// The inbox is watched when given; it needs no grant.
    public static func list(agents: AgentSourceSettings, personal: PersonalAgentFolders, pushing: Set<String> = [], inbox: URL? = nil)
        -> [(grant: GrantedPath, sub: String?, kind: ArrivalKind, matches: @Sendable (String) -> Bool)] {
        var out: [(GrantedPath, String?, ArrivalKind, @Sendable (String) -> Bool)] = []
        if let inbox { out.append((GrantedPath(path: inbox.path), nil, .pushed, envelope)) }
        if let p = personal.posts { out.append((p, nil, .personalAgents, post)) }
        if let d = agents.dropFolder { out.append((d, nil, .agents, hookLine)) }
        let fallback = PushFallback.settings(agents, pushing: pushing)
        if let t = fallback.t3 { out.append((t, nil, .agents, t3)) }
        if let c = fallback.codex { out.append((c, nil, .agents, codex)) }
        if let c = fallback.claude { out.append((c, "sessions", .agents, claudeSession)) }
        return out
    }
}
