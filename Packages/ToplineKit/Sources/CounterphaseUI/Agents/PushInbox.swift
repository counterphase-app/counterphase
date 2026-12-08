// Push-first agents (docs/proposals/2026-12-03-agent-setup.md, slice 3; owner, 3 December 2026: "agents should decide
// what to push to Counterphase when they are ready, so Counterphase never reads from them or pings them while they
// are hard at work"). Agents run the bundled `counterphase-agent`; it drops one envelope per event into
// ~/.counterphase/inbox (CounterphaseAgentKit). This file is the app's side, off the main actor:
//
//   drain     every envelope in the inbox, oldest first: from an allowed agent it is checked (its HMAC with the
//             agent's token; unsigned is always refused) and imported, then deleted;
//             from an agent the owner said Not now to, deleted unread; from an unknown agent, moved to held/<agent>/
//             and the owner is asked "Allow <agent> to send you updates?".
//   allow     mints the agent's token (Keychain), leaves it in grants/<request>.json for the helper to collect into
//             the agent's own config, pairs it as a personal agent, then imports what it held under the request the
//             owner saw. Each step is read back; a failure undoes them all (see PushInboxEngine's trust notes).
//   not now   forgets what it held; its envelopes are ignored until the owner sets it up again.
//
// Posts become personal-agent posts (the Agents tab, the Brief's From your agents): update and done as results, a
// question with options as a question. Needs-input, a question without options and every status line become rows in
// the coding agents' list (needs you, running, replied, done). The on-Mac model then writes each post's Brief line.

import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore

// MARK: - Stored state

/// One agent that pushes, or asked to.
public struct PushAgentRecord: Codable, Sendable, Hashable, Identifiable {
    public enum State: String, Codable, Sendable { case pending, allowed, declined }
    public var id: String
    public var name: String
    public var state: State
    /// The pairing request its helper waits on.
    public var request: String?
    public var firstSeen: Date
    public var allowed: Date?
    /// When the first signed envelope after Allow arrived: the helper holds the key. Nil until then.
    public var verified: Date?
    /// Envelopes held until the owner answers.
    public var held: Int
    /// What its hello said it is; nil for one that never said (decided by its id).
    public var kind: AgentKind?

    public init(id: String, name: String, state: State = .pending, request: String? = nil, firstSeen: Date, allowed: Date? = nil, held: Int = 0) {
        self.id = id; self.name = name; self.state = state; self.request = request; self.firstSeen = firstSeen; self.allowed = allowed
        self.held = held
    }

    /// Coding or personal: Claude Code and Codex are always coding agents.
    public var agentKind: AgentKind { AgentKind.of(agent: id, declared: kind) }
}

public struct PushRegistry: Codable, Sendable, Hashable {
    public static let key = "agents.push"
    public var agents: [String: PushAgentRecord] = [:]
    public init(agents: [String: PushAgentRecord] = [:]) { self.agents = agents }

    public static func load(from store: CounterphaseStore) -> PushRegistry {
        ((try? store.setting(key, as: PushRegistry.self)) ?? nil) ?? PushRegistry()
    }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    /// Agents connected through the helper: their folders are no longer watched (only read for names and logs).
    public var allowed: Set<String> { Set(agents.values.filter { $0.state == .allowed }.map(\.id)) }
    public var pending: [PushAgentRecord] { agents.values.filter { $0.state == .pending }.sorted { $0.firstSeen < $1.firstSeen } }
    /// Coding agents that push (any state): never cards under Personal agents.
    public var coding: Set<String> { Set(agents.values.filter { $0.agentKind == .coding }.map(\.id)) }
    public func kind(of agent: String) -> AgentKind { agents[agent]?.agentKind ?? AgentKind.of(agent: agent) }
}

/// A status row as kept between launches (AgentStatus itself is not stored).
public struct PushedStatus: Codable, Sendable, Hashable {
    public var id: String
    public var source: AgentStatus.Source
    public var thread: String
    public var agent: String
    public var project: String
    public var line: String
    public var state: AgentStatus.State
    public var detail: String
    public var ts: Date
    public var link: String?
    public var request: String?
    /// The line is a fixed label (hooks send no text).
    public var hooked: Bool
    /// Which pushing agent (its id): Disconnect clears its rows.
    public var owner: String
    /// The agent's own question while it waits (`ask`).
    public var question: String?
    public var branch: String?
    /// The working folder's own name, to match a T3 Code thread.
    public var folder: String?
    /// The bundle id of the app it runs in, for Open.
    public var host: String?
    /// Set when the update was unsigned and trusted by its sender's address (AgentMailUpdates.swift).
    public var trust: String?
    /// Agent questions: the question's own words and its options, for the question card (a reply carries the option id).
    public var askText: String?
    public var options: [AgentPushOption]?
    /// Read from a transcript, not reported as waiting: New, not Needs you (decision 8).
    public var guessed: Bool?
    /// A permission prompt: the tool step it waits at (an approval, never a question). 7 December 2026.
    public var approval: AgentEnvelopeApproval?
    /// The model the session runs on, as its id.
    public var model: String?

    public init(id: String, source: AgentStatus.Source, thread: String, agent: String, project: String, line: String,
                state: AgentStatus.State, detail: String, ts: Date, link: String?, request: String?, hooked: Bool, owner: String,
                question: String? = nil, branch: String? = nil, folder: String? = nil, host: String? = nil) {
        self.id = id; self.source = source; self.thread = thread; self.agent = agent; self.project = project; self.line = line
        self.state = state; self.detail = detail; self.ts = ts; self.link = link; self.request = request; self.hooked = hooked
        self.owner = owner; self.question = question; self.branch = branch; self.folder = folder; self.host = host
    }

    public var status: AgentStatus {
        var s = AgentStatus(id: id, source: source, thread: thread, agent: agent, project: project, branch: branch ?? "", line: line,
                            state: state, detail: detail, ts: ts, link: link.flatMap { AgentLinks.link($0) }, request: request)
        s.hooked = hooked
        s.question = state == .needsYou ? question : nil
        if state == .needsYou, let request {
            let text = askText ?? question ?? line
            if approval != nil || ((options ?? []).isEmpty && AgentRequestParse.isApprovalText(text)) {
                let r = AgentRequestParse.pushedApproval(id: request, step: approval.flatMap { $0.what.isEmpty ? nil : $0 }, asked: ts)
                s.requests = [r]
                s.question = r.headline
                if s.detail == "Needs your input" { s.detail = "Waiting for approval" }
            } else {
                s.requests = [AgentRequestParse.pushed(id: request, text: text, options: (options ?? []).map { ($0.id, $0.label) }, asked: ts)]
            }
        }
        s.model = model
        if guessed == true, state == .needsYou {
            // A question read from the end of a transcript: shown as New with its words (decision 8).
            s = s.with(.replied, detail: AgentStatus.asksDetail)
            s.guess = question
            s.closing = AgentStatus.closingTail(question)
        }
        s.folder = folder
        s.host = host.map(AgentHost.init(bundleID:))
        s.trustNote = trust
        return s
    }
}

public struct PushStatusBook: Codable, Sendable, Hashable {
    public static let key = "agents.push.status"
    /// How long a row is kept after its last change.
    public static let keep: TimeInterval = 48 * 3600
    public var rows: [String: PushedStatus] = [:]
    public init(rows: [String: PushedStatus] = [:]) { self.rows = rows }

    public static func load(from store: CounterphaseStore) -> PushStatusBook {
        ((try? store.setting(key, as: PushStatusBook.self)) ?? nil) ?? PushStatusBook()
    }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    public var statuses: [AgentStatus] { statuses(lines: [:]) }

    /// The rows, each request led by the line the on-Mac model wrote for it ("agent:request id" → judgement).
    public func statuses(lines: [String: AgentPushJudgement]) -> [AgentStatus] {
        rows.values.map { row in
            var s = row.status
            if s.state == .needsYou, let request = row.request {
                s.lineKey = row.owner + ":" + request
                if let t = lines[row.owner + ":" + request]?.title, !t.isEmpty { s.briefLine = t }
            }
            return s
        }.sorted { $0.ts > $1.ts }
    }

    mutating func prune(now: Date) { rows = rows.filter { now.timeIntervalSince($0.value.ts) < Self.keep } }
}

/// What the model said about pushed posts: "agent:postID" → its Brief line and verdict. Asked once per post.
public struct PushJudgements: Codable, Sendable, Hashable {
    public static let key = "agents.push.judged"
    /// The newest this many are kept.
    public static let cap = 400
    public var byPost: [String: AgentPushJudgement] = [:]
    /// Keys of posts that came through the helper (the model, not word lists, decides those).
    public var pushed: [String: Date] = [:]
    public init() {}

    public static func load(from store: CounterphaseStore) -> PushJudgements {
        ((try? store.setting(key, as: PushJudgements.self)) ?? nil) ?? PushJudgements()
    }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    mutating func trim() {
        guard pushed.count > Self.cap else { return }
        let keep = Set(pushed.sorted { $0.value > $1.value }.prefix(Self.cap).map(\.key))
        pushed = pushed.filter { keep.contains($0.key) }
        byPost = byPost.filter { keep.contains($0.key) }
    }
}

// MARK: - A pass

/// A post the model should look at.
public struct PushedPost: Sendable, Hashable {
    public var key: String
    public var input: AgentPushInput
}

public struct PushDrainReport: Sendable, Hashable {
    public var imported = 0
    public var posts: [PushedPost] = []
    public var statusesChanged = false
    /// Agents newly asking to be allowed.
    public var asking: [String] = []
    public var held = 0
    public var ignored = 0
    public var rejected = 0
    /// Plain reasons, newest last (for Settings' hover and the tests).
    public var reasons: [String] = []
    /// More files wait than one pass reads: the caller runs another.
    public var more = false
    /// An answer (Allow, Disconnect) or the pass itself did not go through; nothing half-done was kept.
    public var failure: String?
    public init() {}

    public var changedAnything: Bool { imported > 0 || statusesChanged || !asking.isEmpty || held > 0 }
}

/// One file as read from the inbox.
enum PushFileRead: Equatable {
    case data(Data)
    /// Gone, or still being written: left for the next pass.
    case skip
    /// Refused before parsing (not a regular file, not the owner's, too large): deleted.
    case refuse(String)
}

/// The inbox, the registry and the imports. Sendable; runs off the main actor. Tokens live in the Keychain in the app
/// (closures here, so tests never touch it).
///
/// Trust (final review, 3 December 2026; Astra #2 and #3, Fable S5 and S6):
/// - Every envelope from an allowed agent must carry a valid signature, even while its token still waits in grants/.
///   Envelopes that arrived before Allow are held, and only those carrying the pairing request the owner saw are
///   imported on Allow.
/// - Allow fails closed: the token is written to the Keychain and read back, the grant is written and read back, the
///   registry and the pairing are saved, in that order; any failure undoes the steps before it and says so.
/// - The first signed envelope proves the helper holds the token (`verified`); a grant nobody collects within
///   `grantExpiry` is revoked, and a request nobody answers within `pendingExpiry` is forgotten.
/// - Reads are bounded before anything is allocated, sorted or parsed: at most `maxListed` names are looked at,
///   `maxFiles` files and `maxPassBytes` bytes are read per pass, each file is checked with `lstat` (a regular file
///   the owner owns, at most 64 KB) and opened without following links; at most `maxPending` agents may wait.
/// - Folders that are links, or belong to someone else, are never read.
public struct PushInboxEngine: Sendable {
    public var home: AgentHome
    public var store: CounterphaseStore
    public var token: @Sendable (String) -> String?
    public var setToken: @Sendable (String, String?) throws -> Void
    public var now: @Sendable () -> Date
    public var calendar: Calendar
    /// One pass or answer at a time: a drain must not save over an Allow made while it ran.
    let gate = PushGate()

    /// Files looked at in one pass, oldest first; held files kept per agent.
    public static let maxFiles = 500
    public static let maxHeld = 50
    /// Names looked at in a folder before sorting (the rest wait for the next pass).
    public static let maxListed = 2_000
    /// Bytes read in one pass.
    public static let maxPassBytes = 8 << 20
    /// Agents that may wait for an answer at once.
    public static let maxPending = 8
    /// A request nobody answers is forgotten after this long; a grant nobody collects is revoked.
    public static let pendingExpiry: TimeInterval = 7 * 86_400
    public static let grantExpiry: TimeInterval = 7 * 86_400
    /// Posts a day a pushing agent may make before the rest are held (personal agents default to 6).
    public static let dailyBudget = 24

    public init(home: AgentHome, store: CounterphaseStore, token: @escaping @Sendable (String) -> String?,
                setToken: @escaping @Sendable (String, String?) throws -> Void, now: @escaping @Sendable () -> Date = { Date() },
                calendar: Calendar = .current) {
        self.home = home; self.store = store; self.token = token; self.setToken = setToken; self.now = now; self.calendar = calendar
    }

    public static func tokenAccount(_ agent: String) -> String { "push-agent.\(agent)" }

    /// The inbox and its neighbours, owner-only.
    public func prepare() {
        for dir in [home.inbox, home.held, home.grants, home.bin] {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
        _ = folderProblem()
    }

    /// The stable path hooks call, pointed at this app's helper.
    public func linkHelper(_ helper: URL) {
        let fm = FileManager.default
        guard fm.isExecutableFile(atPath: helper.path) else { return }
        if (try? fm.destinationOfSymbolicLink(atPath: home.helperLink.path)) == helper.path { return }
        try? fm.createDirectory(at: home.bin, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? fm.removeItem(at: home.helperLink)
        try? fm.createSymbolicLink(at: home.helperLink, withDestinationURL: helper)
    }

    // MARK: Bounded reading

    /// Why the folders cannot be trusted, or nil. Each existing folder must be a real folder (not a link) owned by
    /// this account; one open to others is closed to owner-only.
    func folderProblem() -> String? {
        for dir in [home.root, home.inbox, home.held, home.grants] {
            var st = stat()
            guard lstat(dir.path, &st) == 0 else { continue }               // made on demand
            guard st.st_mode & S_IFMT == S_IFDIR else { return "\(dir.lastPathComponent) is not a plain folder" }
            guard st.st_uid == getuid() else { return "\(dir.lastPathComponent) belongs to another account" }
            if st.st_mode & 0o077 != 0 { chmod(dir.path, 0o700) }
        }
        return nil
    }

    struct Read { var url: URL; var data: Data; var envelope: AgentEnvelope }

    /// Envelope files, oldest first by name: at most `maxListed` names are looked at, at most `limit` are returned.
    static func envelopeFiles(_ dir: URL, limit: Int = maxFiles) -> (files: [URL], more: Bool) {
        guard let d = opendir(dir.path) else { return ([], false) }
        defer { closedir(d) }
        var names: [String] = []
        var seen = 0, more = false
        while let entry = readdir(d) {
            seen += 1
            if seen > maxListed * 2 || names.count >= maxListed { more = true; break }
            let n = Int(entry.pointee.d_namlen)
            let name = withUnsafeBytes(of: entry.pointee.d_name) { String(decoding: $0.prefix(n), as: UTF8.self) }
            guard !name.hasPrefix("."), name.hasSuffix(".json"), name.utf8.count <= 160 else { continue }
            names.append(name)
        }
        names.sort()
        if names.count > limit { more = true }
        return (names.prefix(limit).map { dir.appending(path: $0) }, more)
    }

    /// Reads one file without following links: a regular file this account owns, at most the envelope limit.
    static func readBounded(_ url: URL, limit: Int = AgentEnvelopeLimits.maxBytes) -> PushFileRead {
        var st = stat()
        guard lstat(url.path, &st) == 0 else { return .skip }
        guard st.st_mode & S_IFMT == S_IFREG else { return .refuse("not a regular file") }
        guard st.st_uid == getuid() else { return .refuse("not written by this account") }
        guard st.st_size <= off_t(limit) else { return .refuse("larger than 64 KB") }
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        guard fd >= 0 else { return errno == ELOOP ? .refuse("a link") : .skip }
        defer { close(fd) }
        var fst = stat()
        guard fstat(fd, &fst) == 0, fst.st_mode & S_IFMT == S_IFREG, fst.st_ino == st.st_ino, fst.st_dev == st.st_dev else {
            return .refuse("changed while it was read")
        }
        var out = Data()
        var buffer = [UInt8](repeating: 0, count: 16_384)
        while true {
            let n = buffer.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            if n < 0 { return .skip }
            if n == 0 { break }
            out.append(contentsOf: buffer[0..<n])
            if out.count > limit { return .refuse("larger than 64 KB") }
        }
        return .data(out)
    }

    /// Removes a refused or finished file; never follows a link and never removes a folder.
    static func discard(_ url: URL) { unlink(url.path) }

    /// Oldest first; a hello before anything else from the same moment.
    static func order(_ a: Read, _ b: Read) -> Bool {
        let ta = a.envelope.date ?? .distantPast, tb = b.envelope.date ?? .distantPast
        if ta != tb { return ta < tb }
        if (a.envelope.event == .hello) != (b.envelope.event == .hello) { return a.envelope.event == .hello }
        return a.url.lastPathComponent < b.url.lastPathComponent
    }

    func read(_ files: [URL], report: inout PushDrainReport) -> [Read] {
        var out: [Read] = []
        var bytes = 0
        for url in files {
            if bytes >= Self.maxPassBytes { report.more = true; break }
            switch Self.readBounded(url) {
            case .skip: continue                                              // being written; the next pass
            case .refuse(let why):
                report.rejected += 1
                report.reasons.append("\(url.lastPathComponent): \(why)")
                Self.discard(url)
            case .data(let data):
                bytes += data.count
                switch AgentEnvelopeCheck.decode(data) {
                case .success(let e): out.append(Read(url: url, data: data, envelope: e))
                case .failure(let r):
                    report.rejected += 1
                    report.reasons.append("\(url.lastPathComponent): \(r.reason)")
                    Self.discard(url)
                }
            }
        }
        return out.sorted(by: Self.order)
    }

    /// One pass over the inbox.
    @discardableResult
    public func drain() -> PushDrainReport { gate.run { drainLocked() } }

    func drainLocked() -> PushDrainReport {
        var report = PushDrainReport()
        if let problem = folderProblem() {
            report.failure = "Counterphase didn't read ~/.counterphase: \(problem)."
            return report
        }
        var registry = PushRegistry.load(from: store)
        var book = PushStatusBook.load(from: store)
        var judged = PushJudgements.load(from: store)
        expire(&registry, report: &report)
        if migrateKinds(registry) { report.statusesChanged = true }
        let listed = Self.envelopeFiles(home.inbox)
        if listed.more { report.more = true }
        var finished: [URL] = []
        for r in read(listed.files, report: &report) {
            let e = r.envelope
            switch registry.agents[e.agent]?.state {
            case .allowed?:
                if let why = refusal(r, record: registry.agents[e.agent]!) {
                    report.rejected += 1
                    report.reasons.append("\(e.agent): \(why)")
                    Self.discard(r.url)
                } else {
                    proved(e.agent, registry: &registry)
                    if e.event == .hello, let name = e.name { registry.agents[e.agent]?.name = name }
                    if e.event == .hello, let k = e.kind { registry.agents[e.agent]?.kind = k }
                    let rec = registry.agents[e.agent]!
                    apply(e, name: rec.name, kind: rec.agentKind, book: &book, judged: &judged, report: &report)
                    finished.append(r.url)
                }
            case .declined?:
                report.ignored += 1
                Self.discard(r.url)
            case .pending?, nil:
                hold(r, registry: &registry, report: &report)
            }
        }
        let before = book.rows.count
        book.prune(now: now())
        if book.rows.count != before { report.statusesChanged = true }
        // What was imported is deleted only once the state it changed is saved; otherwise the next pass reads it again.
        do {
            try registry.save(to: store)
            if report.statusesChanged { try book.save(to: store) }
            if !report.posts.isEmpty { judged.trim(); try judged.save(to: store) }
            finished.forEach(Self.discard)
        } catch {
            report.failure = "Counterphase couldn't save what agents sent; it tries again on the next update."
        }
        return report
    }

    /// Why an allowed agent's envelope is refused, or nil when it is accepted. Always a signature: an unsigned file
    /// is refused even while the agent's token waits in grants/ (any process of this account could have written it).
    func refusal(_ r: Read, record: PushAgentRecord) -> String? {
        guard r.envelope.sig != nil else { return "signature missing" }
        guard let t = token(r.envelope.agent) else { return "no key is kept for it; disconnect it and set it up again" }
        return AgentToken.verify(r.data, token: t) ? nil : "signature does not match"
    }

    /// A signed envelope verified: the helper holds the token, so a grant still lying in grants/ goes.
    func proved(_ agent: String, registry: inout PushRegistry) {
        guard var rec = registry.agents[agent], rec.verified == nil else { return }
        rec.verified = now()
        registry.agents[agent] = rec
        if let req = rec.request { Self.discard(home.grant(req)) }
    }

    /// An envelope from an agent nobody has answered yet: held under the pairing request it carries. The first request
    /// is the one the owner sees; a different one is a new pairing (the helper's config was made again), so what the
    /// old one held goes and the owner is asked afresh. Without a request it cannot be paired, so it is refused.
    func hold(_ r: Read, registry: inout PushRegistry, report: inout PushDrainReport) {
        let e = r.envelope
        guard let req = e.request else {
            report.rejected += 1
            report.reasons.append("\(e.agent): no pairing request")
            Self.discard(r.url)
            return
        }
        var rec: PushAgentRecord
        if let old = registry.agents[e.agent] {
            rec = old
            if rec.request != req {
                try? FileManager.default.removeItem(at: heldFolder(e.agent))
                rec = PushAgentRecord(id: e.agent, name: e.name ?? e.agent, request: req, firstSeen: now())
                report.asking.append(e.agent)
            }
            if e.event == .hello, let k = e.kind { rec.kind = k }
        } else {
            guard registry.pending.count < Self.maxPending else {
                report.rejected += 1
                report.reasons.append("\(e.agent): \(Self.maxPending) agents already wait for an answer")
                Self.discard(r.url)
                return
            }
            rec = PushAgentRecord(id: e.agent, name: e.name ?? e.agent, request: req, firstSeen: now())
            rec.kind = e.event == .hello ? e.kind : nil
            report.asking.append(e.agent)
        }
        rec.held = move(r.url, agent: e.agent)
        registry.agents[e.agent] = rec
        report.held += 1
    }

    func heldFolder(_ agent: String) -> URL { home.held.appending(path: agent, directoryHint: .isDirectory) }

    /// Moves a file into held/<agent>/, keeping the newest `maxHeld`. Returns how many are held.
    func move(_ url: URL, agent: String) -> Int {
        let fm = FileManager.default
        let dir = heldFolder(agent)
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let dest = dir.appending(path: url.lastPathComponent)
        Self.discard(dest)
        if rename(url.path, dest.path) != 0 { Self.discard(url) }
        var files = Self.envelopeFiles(dir, limit: Self.maxListed).files
        while files.count > Self.maxHeld { Self.discard(files.removeFirst()) }
        return files.count
    }

    /// Requests nobody answered are forgotten; a token nobody collected is revoked, so the agent asks again.
    func expire(_ registry: inout PushRegistry, report: inout PushDrainReport) {
        let t = now()
        for rec in registry.agents.values {
            switch rec.state {
            case .pending where t.timeIntervalSince(rec.firstSeen) > Self.pendingExpiry:
                try? FileManager.default.removeItem(at: heldFolder(rec.id))
                registry.agents[rec.id] = nil
            case .allowed where rec.verified == nil && t.timeIntervalSince(rec.allowed ?? rec.firstSeen) > Self.grantExpiry:
                // Only while the grant still lies uncollected: an agent allowed before `verified` existed has collected it.
                guard let req = rec.request, FileManager.default.fileExists(atPath: home.grant(req).path) else { continue }
                Self.discard(home.grant(req))
                try? setToken(rec.id, nil)
                unpair(rec.id)
                registry.agents[rec.id] = nil
                report.reasons.append("\(rec.id): never collected its key; it asks again next time")
            default: continue
            }
        }
    }

    // MARK: Owner's answers

    /// Allow: a token, the grant for the helper, the agent paired for posts, then what it held is imported.
    /// `reviewed` is the pairing request the owner was shown; a different one (asked again meanwhile) is refused.
    /// Every step is checked; a failure undoes the ones before it and the agent stays waiting.
    @discardableResult
    public func allow(_ agent: String, reviewed: String? = nil) -> PushDrainReport {
        gate.run {
            let before = drainLocked()      // envelopes that landed before the answer are held first, under their request
            // An agent set up by email already has its token (AgentMailUpdates.swift); nothing is minted or left in grants/.
            var report = EmailPairingBook.load(from: store).pairings[agent] != nil
                ? allowEmailLocked(agent, reviewed: reviewed) : allowLocked(agent, reviewed: reviewed)
            report.imported += before.imported
            report.posts = before.posts + report.posts
            report.statusesChanged = report.statusesChanged || before.statusesChanged
            report.rejected += before.rejected
            report.reasons = before.reasons + report.reasons
            return report
        }
    }

    func allowLocked(_ agent: String, reviewed: String?) -> PushDrainReport {
        var report = PushDrainReport()
        let registry = PushRegistry.load(from: store)
        guard var rec = registry.agents[agent], rec.state == .pending else {
            report.failure = "Nothing from \(agent) waits for an answer."
            return report
        }
        guard let req = rec.request else {
            report.failure = "\(rec.name) didn't say how to reach it. Run its set-up line again."
            return report
        }
        if let reviewed, reviewed != req {
            report.failure = "\(rec.name) asked again in the meantime. Look at the new request and answer that one."
            return report
        }
        let t = AgentToken.mint()
        let grant = home.grant(req)
        func undo(_ why: String) -> PushDrainReport {
            Self.discard(grant)
            try? setToken(agent, nil)
            report.failure = "Couldn't allow \(rec.name): \(why). Nothing was changed; try Allow again."
            return report
        }
        do { try setToken(agent, t) } catch { return undo("the Keychain didn't save its key") }
        guard token(agent) == t else { return undo("the Keychain didn't keep its key") }
        do { try AgentGrant(agent: agent, token: t).write(to: grant) } catch { return undo("the key couldn't be left for it") }
        guard AgentGrant.read(grant)?.token == t else { return undo("the key left for it couldn't be read back") }
        rec.state = .allowed
        rec.allowed = now()
        rec.verified = nil
        rec.held = 0
        var allowed = registry
        allowed.agents[agent] = rec
        do { try allowed.save(to: store) } catch { return undo("its answer couldn't be saved") }
        do { if rec.agentKind == .personal { try pair(rec) } else { unpair(agent) } } catch {
            try? registry.save(to: store)
            return undo("it couldn't be added to your agents")
        }
        // What it held: sent before the owner answered, under the request the owner saw. Anything else held is dropped.
        var book = PushStatusBook.load(from: store)
        var judged = PushJudgements.load(from: store)
        let dir = heldFolder(agent)
        var held = PushDrainReport()
        for r in read(Self.envelopeFiles(dir, limit: Self.maxHeld).files, report: &held)
        where r.envelope.agent == agent && r.envelope.request == req {
            apply(r.envelope, name: rec.name, kind: rec.agentKind, book: &book, judged: &judged, report: &report)
        }
        if rec.agentKind == .coding { report.statusesChanged = true }
        try? FileManager.default.removeItem(at: dir)
        try? book.save(to: store)
        judged.trim()
        try? judged.save(to: store)
        return report
    }

    /// Coding agents allowed before kinds existed were paired as personal agents (and showed as "Nothing posted yet"
    /// cards): their pairing is revoked. True when one was.
    func migrateKinds(_ registry: PushRegistry) -> Bool {
        let coding = registry.coding
        guard !coding.isEmpty else { return false }
        var changed = false
        for var a in (try? store.personalAgents()) ?? [] where a.active && coding.contains(a.id) {
            a.revoked = now()
            try? store.savePersonalAgent(a)
            changed = true
        }
        return changed
    }

    /// A personal agent as a paired personal agent, so its posts go where Hermes's do. A revoked one is taken back.
    func pair(_ rec: PushAgentRecord) throws {
        if var a = try store.personalAgents().first(where: { $0.id == rec.id }) {
            a.revoked = nil
            a.name = rec.name
            a.kinds = AgentPostKind.allCases
            a.dailyBudget = max(a.dailyBudget, Self.dailyBudget)
            try store.savePersonalAgent(a)
        } else {
            try store.savePersonalAgent(PersonalAgent(id: rec.id, name: rec.name, dailyBudget: Self.dailyBudget, created: now()))
        }
    }

    /// Its posts stop: the paired personal agent is revoked.
    func unpair(_ agent: String) {
        guard var a = ((try? store.personalAgents()) ?? []).first(where: { $0.id == agent }), a.active else { return }
        a.revoked = now()
        try? store.savePersonalAgent(a)
    }

    /// Not now: what it held is deleted and its envelopes are ignored until it is set up again.
    public func decline(_ agent: String) {
        gate.run {
            var registry = PushRegistry.load(from: store)
            guard var rec = registry.agents[agent] else { return }
            rec.state = .declined
            rec.held = 0
            registry.agents[agent] = rec
            try? registry.save(to: store)
            try? FileManager.default.removeItem(at: heldFolder(agent))
            // By email: its pinned key goes too, so its mail is ordinary mail until it is set up again.
            dropEmailPairing(agent)
        }
    }

    /// Disconnect: it is ignored from now on, its key leaves the Keychain, every grant left for it goes and its rows
    /// go. Ignoring comes first, so a step that fails later still leaves nothing it sends accepted. Returns what
    /// could not be removed (Disconnect again retries), or nil.
    @discardableResult
    public func disconnect(_ agent: String) -> String? {
        gate.run {
            var problems: [String] = []
            var registry = PushRegistry.load(from: store)
            var rec = registry.agents[agent] ?? PushAgentRecord(id: agent, name: agent, firstSeen: now())
            rec.state = .declined
            rec.verified = nil
            rec.held = 0
            registry.agents[agent] = rec
            do { try registry.save(to: store) } catch { problems.append("its answer couldn't be saved") }
            do { try setToken(agent, nil) } catch { problems.append("its key couldn't be removed from the Keychain") }
            if token(agent) != nil, !problems.contains(where: { $0.contains("Keychain") }) { problems.append("its key is still in the Keychain") }
            for url in grants(of: agent, request: rec.request) {
                Self.discard(url)
                if FileManager.default.fileExists(atPath: url.path) { problems.append("a key left for it couldn't be deleted") }
            }
            try? FileManager.default.removeItem(at: heldFolder(agent))
            dropEmailPairing(agent)         // its mail is ordinary mail again
            unpair(agent)
            var book = PushStatusBook.load(from: store)
            book.rows = book.rows.filter { $0.value.owner != agent }
            try? book.save(to: store)
            return problems.isEmpty ? nil : "Couldn't fully disconnect \(rec.name): " + problems.joined(separator: "; ") + ". Try again."
        }
    }

    /// Grants left for an agent: its own request's, and any other in grants/ naming it.
    func grants(of agent: String, request: String?) -> [URL] {
        var out = request.map { [home.grant($0)] } ?? []
        for url in Self.envelopeFiles(home.grants, limit: Self.maxListed).files where !out.contains(url) {
            if case .data(let d) = Self.readBounded(url), let g = try? JSONDecoder().decode(AgentGrant.self, from: d), g.agent == agent {
                out.append(url)
            }
        }
        return out
    }

    /// Set up again (Settings): a declined agent may ask once more.
    public func forget(_ agent: String) {
        gate.run {
            var registry = PushRegistry.load(from: store)
            guard registry.agents[agent]?.state == .declined else { return }
            registry.agents[agent] = nil
            try? registry.save(to: store)
        }
    }

    // MARK: Import

    static func source(_ agent: String) -> AgentStatus.Source? {
        switch agent {
        case "claude-code": .claude
        case "codex": .codex
        default: nil
        }
    }

    /// One envelope. A coding agent's posts are rows (Needs you for a question, Recent for an update or a finished
    /// job), never personal-agent posts.
    func apply(_ e: AgentEnvelope, name: String, kind: AgentKind, book: inout PushStatusBook, judged: inout PushJudgements,
               report: inout PushDrainReport) {
        switch e.event {
        case .hello: break
        case .status: if let s = e.status { upsertStatus(e, s, name: name, book: &book); report.statusesChanged = true }
        case .post:
            guard let p = e.post else { return }
            if p.kind == .needsInput || (p.kind == .question && (kind == .coding || (p.options ?? []).count < 2)) {
                upsertNeed(e, p, name: name, book: &book)
                report.statusesChanged = true
                // Its short line ("Approve the draft reply to the landlord") comes from the same line-writer as posts.
                let key = e.agent + ":" + e.id
                judged.pushed[key] = now()
                report.posts.append(PushedPost(key: key, input: AgentPushInput(agent: name, kind: "needs_input", priority: p.priority?.rawValue ?? "",
                                                                             title: p.title, body: p.body ?? "", hasLink: p.link != nil)))
            } else if kind == .coding {
                upsertResult(e, p, name: name, book: &book)
                report.statusesChanged = true
            } else if importPost(e, p, report: &report) {
                let key = e.agent + ":" + e.id
                judged.pushed[key] = now()
                if p.kind != .question {
                    report.posts.append(PushedPost(key: key, input: AgentPushInput(agent: name, kind: p.kind.rawValue, priority: p.priority?.rawValue ?? "",
                                                                                 title: p.title, body: p.body ?? "", hasLink: p.link != nil)))
                }
            }
        }
    }

    /// A status line: one row per agent and session; a later line replaces an earlier one.
    func upsertStatus(_ e: AgentEnvelope, _ s: AgentEnvelopeStatus, name: String, book: inout PushStatusBook) {
        let source = Self.source(e.agent)
        let thread = s.session ?? "main"
        let id = source.map { "\($0.rawValue):\(thread)" } ?? "drop:\(e.agent):\(thread)"
        let ts = e.date ?? now()
        if let old = book.rows[id], old.ts > ts { return }          // an older line arriving late
        let state: AgentStatus.State = switch s.state {
        case .working: .running
        case .waiting: .needsYou
        case .idle: .replied
        case .done: .done
        }
        let line = s.line.map { AgentPostSanitiser.text($0) }.flatMap { $0.isEmpty ? nil : $0 }
        let previous = book.rows[id]
        // A turn that ends after a question keeps the session's title; a pushed line replaces it.
        let keepTitle = line == nil && previous?.hooked == false && previous?.line.isEmpty == false
        book.rows[id] = PushedStatus(id: id, source: source ?? .drop, thread: thread, agent: name,
                                     project: s.project.map { AgentPostSanitiser.text($0) } ?? previous?.project ?? "",
                                     line: line ?? (keepTitle ? previous!.line : AgentDropFolder.label(state, kind: "")),
                                     state: state, detail: state == .needsYou ? "Waiting for you" : AgentStatus.defaultDetail(state), ts: ts,
                                     link: s.link ?? previous?.link, request: state == .needsYou ? e.id : nil,
                                     hooked: line == nil && !keepTitle, owner: e.agent,
                                     branch: s.branch.map { AgentPostSanitiser.text($0) } ?? previous?.branch,
                                     folder: s.folder ?? previous?.folder, host: s.host ?? previous?.host)
        book.rows[id]?.model = s.model ?? previous?.model
    }

    /// Needs input, or a question without choices: under Needs you until it is dismissed or marked done. With a session
    /// (`ask` from a hook) it lands on that session's row, the question in the agent's own words.
    func upsertNeed(_ e: AgentEnvelope, _ p: AgentEnvelopePost, name: String, book: inout PushStatusBook) {
        let source = Self.source(e.agent)
        let thread = p.session ?? ("post-" + e.id)
        let id = source.map { "\($0.rawValue):\(thread)" } ?? "drop:\(e.agent):\(thread)"
        let previous = book.rows[id]
        var question = AgentPostSanitiser.text(p.body ?? p.title)
        if let options = p.options, !options.isEmpty {        // a coding agent's choices: answered where it runs
            question += " (" + options.map { AgentPostSanitiser.text($0.label) }.joined(separator: " · ") + ")"
        }
        // On a session's row the title stays the session's; a free-standing ask is titled by its question.
        let line: String = p.session == nil ? AgentUpdateLine.fallback(title: AgentPostSanitiser.text(p.title), kind: "needs_input", agent: "")
            : (previous.flatMap { $0.hooked ? nil : $0.line } ?? AgentDropFolder.label(.needsYou, kind: "question"))
        book.rows[id] = PushedStatus(id: id, source: source ?? .drop, thread: thread, agent: name,
                                     project: p.project.map { AgentPostSanitiser.text($0) } ?? previous?.project ?? "",
                                     line: line, state: .needsYou,
                                     detail: p.kind == .question ? "Asks a question" : "Needs your input", ts: e.date ?? now(),
                                     link: p.link ?? previous?.link, request: e.id, hooked: p.session != nil && (previous?.hooked ?? true),
                                     owner: e.agent, question: p.session == nil && p.body == nil && (p.options ?? []).isEmpty ? nil : question,
                                     branch: p.branch.map { AgentPostSanitiser.text($0) } ?? previous?.branch,
                                     folder: p.folder ?? previous?.folder, host: p.host ?? previous?.host)
        book.rows[id]?.askText = AgentPostSanitiser.text(p.body ?? p.title)
        book.rows[id]?.options = p.options?.map { AgentPushOption(id: $0.id, label: AgentPostSanitiser.text($0.label)) }
        book.rows[id]?.guessed = p.guessed
        book.rows[id]?.approval = p.approval
        if p.approval != nil { book.rows[id]?.detail = "Waiting for approval" }
        book.rows[id]?.model = p.model ?? previous?.model
    }

    /// A coding agent's update or finished job: its session's row (or a row of its own), under Recent.
    func upsertResult(_ e: AgentEnvelope, _ p: AgentEnvelopePost, name: String, book: inout PushStatusBook) {
        let source = Self.source(e.agent)
        let thread = p.session ?? ("post-" + e.id)
        let id = source.map { "\($0.rawValue):\(thread)" } ?? "drop:\(e.agent):\(thread)"
        let ts = e.date ?? now()
        let previous = book.rows[id]
        if let previous, previous.ts > ts { return }
        let state: AgentStatus.State = p.kind == .done ? .done : .replied
        book.rows[id] = PushedStatus(id: id, source: source ?? .drop, thread: thread, agent: name,
                                     project: p.project.map { AgentPostSanitiser.text($0) } ?? previous?.project ?? "",
                                     line: AgentPostSanitiser.text(p.title), state: state, detail: AgentStatus.defaultDetail(state), ts: ts,
                                     link: p.link ?? previous?.link, request: nil, hooked: false, owner: e.agent,
                                     branch: p.branch.map { AgentPostSanitiser.text($0) } ?? previous?.branch,
                                     folder: p.folder ?? previous?.folder, host: p.host ?? previous?.host)
        book.rows[id]?.model = p.model ?? previous?.model
    }

    /// Update, done, or a question with options, as a personal-agent post. True when it is newly accepted.
    func importPost(_ e: AgentEnvelope, _ p: AgentEnvelopePost, report: inout PushDrainReport) -> Bool {
        let post = Self.agentPost(e, p)
        guard var agent = (try? store.personalAgents())?.first(where: { $0.id == e.agent }), agent.active else {
            report.rejected += 1
            report.reasons.append("\(e.agent): not paired")
            return false
        }
        agent.unsignedAllowed = true        // the envelope's own signature was checked; the post carries none
        agent.kinds = AgentPostKind.allCases
        agent.series = []
        let data = (try? JSONEncoder.sortedKeys.encode(post)) ?? Data()
        let digest = AgentPostCanonical.digest(data) ?? PersonalAgentIngest.sha(data)
        var scan = PersonalScanReport(at: now())
        let candidate = PersonalAgentIngest.Candidate(file: "push:" + e.id, digest: digest, raw: PersonalAgentIngest.sha(data), post: post, data: data)
        PersonalAgentIngest.importOne(candidate, agent: agent, store: store, key: nil, now: now(), calendar: calendar, report: &scan)
        report.imported += scan.accepted
        report.held += scan.held
        report.rejected += scan.rejected
        return scan.accepted > 0
    }

    /// The envelope's post in counterphase.post/1 terms, sanitised. A link or a priority rides on one item.
    static func agentPost(_ e: AgentEnvelope, _ p: AgentEnvelopePost) -> AgentPost {
        let kind: AgentPostKind = p.kind == .question ? .question : .result
        var items: [AgentPostItem]?
        if p.link != nil || p.priority != nil {
            items = [AgentPostItem(key: "main", title: p.title, ref: p.link.map { AgentPostRef(url: $0) },
                                   hint: p.priority.map { $0 == .normal ? "normal" : $0.rawValue })]
        }
        let post = AgentPost(agent: e.agent, id: e.id, kind: kind, title: p.title, ts: e.ts, body: p.body, items: items,
                             handoverID: p.handover, options: p.kind == .question ? p.options?.map { AgentPostOption(id: $0.id, label: $0.label) } : nil)
        return AgentPostSanitiser.clean(post)
    }

    // MARK: Model

    /// Stores the model's line and verdict for a post.
    public func record(_ j: AgentPushJudgement, for key: String) {
        gate.run {
            var judged = PushJudgements.load(from: store)
            judged.byPost[key] = j
            try? judged.save(to: store)
        }
    }
}

/// Serialises the engine's passes and answers (the engine is a value; copies share this).
final class PushGate: @unchecked Sendable {
    private let lock = NSRecursiveLock()
    func run<T>(_ body: () throws -> T) rethrows -> T { lock.lock(); defer { lock.unlock() }; return try body() }
}

// MARK: - The fallback for agents not set up

/// The reading path (folders, transcripts and databases, read-only). An agent that pushes is not watched; its folder,
/// when granted, is still read on each refresh for its sessions' names, questions and log (owner, 3 December 2026:
/// "summarise the status … based on latest logs"), while its pushes carry its state. Its hook lines in the drop folder
/// are ignored.
public enum PushFallback {
    /// Reader sources that belong to agents that push (helper ids).
    public static func sources(_ pushing: Set<String>) -> Set<AgentStatus.Source> {
        Set(pushing.compactMap { PushInboxEngine.source($0) })
    }

    public static func settings(_ s: AgentSourceSettings, pushing: Set<String>) -> AgentSourceSettings {
        var out = s
        if pushing.contains("claude-code") { out.claude = nil }
        if pushing.contains("codex") { out.codex = nil }
        return out
    }

    /// The read: every granted source, without drop-folder hook lines of agents that push.
    public static func read(_ s: AgentSourceSettings, pushing: Set<String>, now: Date, calendar: Calendar) -> AgentSnapshot {
        AgentSnapshot.read(s, now: now, calendar: calendar, ignoringHooksOf: sources(pushing))
    }
}
