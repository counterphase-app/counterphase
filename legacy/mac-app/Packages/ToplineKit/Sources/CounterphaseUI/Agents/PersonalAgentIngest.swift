// R4 Personal agents: folder ingest and receipts (docs/specs/counterphase-post-1.md).
// Posts arrive as `posts/<agent>/*.json` in a folder the user granted read-only. Import is idempotent by (agent, id):
// the same post again is a no-op, a different post under a used id is rejected. Unpaired folders become a holding row
// in Settings → Agents and are never read. Counterphase writes only to the separate `counterphase-out/` folder:
// `<agent>/status.json` and `<agent>/feedback.jsonl`, each replaced atomically.

import Foundation
import CryptoKit
import Darwin
import CounterphaseCore
import CounterphaseStore

/// Settings → Agents → Personal agents: the two folders.
public struct PersonalAgentFolders: Codable, Sendable, Hashable {
    public static let key = "agents.personal.folders"
    /// Read-only: `<posts>/<agent>/*.json`.
    public var posts: GrantedPath?
    /// Read-write: receipts and feedback.
    public var out: GrantedPath?

    public init(posts: GrantedPath? = nil, out: GrantedPath? = nil) { self.posts = posts; self.out = out }

    /// True when one folder is the other or inside it. The read-only posts grant and the read-write counterphase-out
    /// grant must stay apart, so Counterphase never writes where agents post.
    public static func overlap(_ a: String, _ b: String) -> Bool {
        let x = URL(fileURLWithPath: a).standardizedFileURL.path, y = URL(fileURLWithPath: b).standardizedFileURL.path
        return x == y || x.hasPrefix(y.hasSuffix("/") ? y : y + "/") || y.hasPrefix(x.hasSuffix("/") ? x : x + "/")
    }

    public static func load(from store: CounterphaseStore) -> PersonalAgentFolders {
        (try? store.setting(key, as: PersonalAgentFolders.self)) ?? PersonalAgentFolders()
    }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }
}

extension GrantedPath {
    /// A read-write security-scoped bookmark (the counterphase-out folder only).
    public static func grantReadWrite(_ url: URL) -> GrantedPath {
        let data = try? url.bookmarkData(options: [.withSecurityScope], includingResourceValuesForKeys: nil, relativeTo: nil)
        return GrantedPath(path: url.path, bookmark: data)
    }
}

/// A folder under posts/ whose agent is not paired: shown as "New agent wants to post · Allow", never read.
public struct PendingPersonalAgent: Sendable, Hashable, Identifiable {
    public var id: String
    public var files: Int
    public init(id: String, files: Int) { self.id = id; self.files = files }
}

public struct PersonalScanReport: Sendable, Hashable {
    /// The posts folder could be listed. Health lines need a successful scan.
    public var ok = false
    public var at: Date
    public var accepted = 0
    public var held = 0
    public var expired = 0
    public var rejected = 0
    public var pending: [PendingPersonalAgent] = []
    public var problem: String?

    public init(at: Date) { self.at = at }
}

public enum PersonalAgentIngest {
    /// At most this many files per agent folder are looked at in one scan (newest names last).
    public static let maxFiles = 300
    /// At most this many directory entries are examined per agent folder so huge drop folders stay bounded (S8).
    public static let maxListed = 1_000
    /// At most this many agent folders under `posts/` are examined per scan.
    public static let maxAgents = 100

    /// Lists the posts folder and imports every new file of every paired, unrevoked agent.
    /// - Parameter key: the agent's key (hex) from the Keychain, or nil.
    public static func scan(root: URL, store: CounterphaseStore, agents list: [PersonalAgent]? = nil, key: (String) -> String?, now: Date,
                            calendar: Calendar) -> PersonalScanReport {
        var report = PersonalScanReport(at: now)
        guard let dirs = agentFolders(root) else {
            report.problem = "The posts folder could not be read. Choose it again in Settings → Agents."
            return report
        }
        report.ok = true
        let agents = Dictionary((list ?? (try? store.personalAgents()) ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for dir in dirs {
            let name = dir.lastPathComponent
            let files = postFiles(dir)
            guard let agent = agents[name] else {
                if !files.isEmpty, name.range(of: AgentPostLimits.agentPattern, options: .regularExpression) != nil {
                    report.pending.append(PendingPersonalAgent(id: name, files: files.count))
                }
                continue
            }
            // Revocation applies before the next import, including files already waiting.
            guard agent.active else { continue }
            importFiles(files, agent: agent, store: store, key: key(agent.id), now: now, calendar: calendar, report: &report)
        }
        return report
    }

    /// Bounded enumeration of direct subdirectories of `root`, never following symlinks (S8, 5 December 2026).
    static func agentFolders(_ root: URL, limit: Int = maxAgents) -> [URL]? {
        guard let d = opendir(root.path) else { return nil }
        defer { closedir(d) }
        var names: [String] = []
        var seen = 0
        while let entry = readdir(d) {
            seen += 1
            if seen > limit * 4 || names.count >= limit { break }
            let n = Int(entry.pointee.d_namlen)
            let name = withUnsafeBytes(of: entry.pointee.d_name) { String(decoding: $0.prefix(n), as: UTF8.self) }
            guard !name.hasPrefix("."), name.utf8.count <= 160 else { continue }
            let url = root.appending(path: name)
            var st = stat()
            guard lstat(url.path, &st) == 0, st.st_mode & S_IFMT == S_IFDIR else { continue }
            names.append(name)
        }
        return names.sorted().map { root.appending(path: $0) }
    }

    /// `*.json`, not hidden (writers use a hidden temporary name and rename), bounded enumeration, oldest names first.
    static func postFiles(_ dir: URL, limit: Int = maxFiles, maxListed: Int = maxListed) -> [URL] {
        guard let d = opendir(dir.path) else { return [] }
        defer { closedir(d) }
        var names: [String] = []
        var seen = 0
        while let entry = readdir(d) {
            seen += 1
            if seen > maxListed * 2 || names.count >= maxListed { break }
            let n = Int(entry.pointee.d_namlen)
            let name = withUnsafeBytes(of: entry.pointee.d_name) { String(decoding: $0.prefix(n), as: UTF8.self) }
            guard !name.hasPrefix("."), name.lowercased().hasSuffix(".json"), name.utf8.count <= 160 else { continue }
            names.append(name)
        }
        names.sort()
        return Array(names.suffix(limit)).map { dir.appending(path: $0) }
    }

    struct Candidate {
        var file: String
        /// Canonical digest (whitespace, key order and `sig` aside): what idempotence compares for imported posts.
        var digest: String
        /// SHA-256 of the exact bytes: what a rejection remembers, so a corrected file is looked at again.
        var raw: String
        var post: AgentPost?
        var data: Data
        var rejection: String?
    }

    static func sha(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    static func importFiles(_ files: [URL], agent: PersonalAgent, store: CounterphaseStore, key: String?, now: Date, calendar: Calendar,
                            report: inout PersonalScanReport) {
        var candidates: [Candidate] = []
        for url in files {
            let file = url.lastPathComponent
            switch PushInboxEngine.readBounded(url, limit: AgentPostLimits.maxBytes) {
            case .skip:
                continue   // being written or removed; next scan
            case .refuse(let why):
                candidates.append(Candidate(file: file, digest: "refused:\(why)", raw: "refused:\(why)", post: nil, data: Data(), rejection: why))
            case .data(let data):
                let raw = sha(data), digest = AgentPostCanonical.digest(data) ?? raw
                switch AgentPostValidator.validate(data) {
                case .success(let post): candidates.append(Candidate(file: file, digest: digest, raw: raw, post: post, data: data))
                case .failure(let r): candidates.append(Candidate(file: file, digest: digest, raw: raw, post: nil, data: data, rejection: r.reason))
                }
            }
        }
        // Oldest post first, so budgets and editions do not depend on the order files arrived in.
        candidates.sort { ($0.post?.date ?? .distantPast, $0.file) < ($1.post?.date ?? .distantPast, $1.file) }
        for c in candidates { importOne(c, agent: agent, store: store, key: key, now: now, calendar: calendar, report: &report) }
    }

    static func importOne(_ c: Candidate, agent: PersonalAgent, store: CounterphaseStore, key: String?, now: Date, calendar: Calendar,
                          report: inout PersonalScanReport) {
        func reject(_ id: String, _ reason: String, post: AgentPost? = nil) {
            if let old = try? store.agentPost(agent: agent.id, id: id), old.digest == c.raw { return }
            let row = StoredAgentPost(agent: agent.id, postID: id, digest: c.raw, status: .rejected, reason: reason,
                                      ts: post?.date ?? now, imported: now, file: c.file)
            try? store.insertAgentPost(row)
            report.rejected += 1
        }
        guard var post = c.post else { reject("file:" + c.file, c.rejection ?? "could not be read"); return }

        if let old = try? store.agentPost(agent: agent.id, id: post.id) {
            if old.status == .rejected {
                if old.digest == c.raw { return }                      // the same rejected file again
                // A corrected file under the same id (signed this time, say) is looked at afresh.
            } else if old.digest == c.digest {
                return                                                 // the same post again: nothing to do
            } else {
                reject(post.id + "#" + String(c.digest.prefix(12)), "id \(post.id) was already used for a different post; use a new id", post: post)
                return
            }
        }
        guard post.agent == agent.id else { reject(post.id, "agent \(post.agent) does not match the folder \(agent.id)"); return }
        if let sig = post.sig {
            guard let key, AgentPostSignature.verify(c.data, sig: sig, keyHex: key) else {
                reject(post.id, key == nil ? "no key is stored for this agent; pair it again" : "signature does not match"); return
            }
        } else if !agent.unsignedAllowed {
            reject(post.id, "signature missing"); return
        }
        guard agent.kinds.contains(post.kind) else { reject(post.id, "kind \(post.kind.rawValue) is not allowed for this agent"); return }
        if !agent.series.isEmpty, let s = post.series, !agent.series.contains(s) {
            reject(post.id, "series \(s) is not allowed for this agent"); return
        }
        post.sig = nil
        let ts = post.date ?? now
        var row = StoredAgentPost(agent: agent.id, postID: post.id, digest: c.digest, status: .accepted, ts: ts, expires: post.expiresDate,
                                  imported: now, file: c.file, post: post)
        if let e = post.expiresDate, e <= now {
            row.status = .expired
            row.reason = "expired before it was imported"
            report.expired += 1
        } else {
            let day = calendar.startOfDay(for: ts)
            let used = (try? store.acceptedAgentPostCount(agent: agent.id, from: day, to: calendar.date(byAdding: .day, value: 1, to: day)!)) ?? 0
            if used >= agent.dailyBudget {
                row.status = .held
                row.reason = "daily limit of \(agent.dailyBudget) posts reached"
                report.held += 1
            } else {
                report.accepted += 1
            }
        }
        try? store.insertAgentPost(row)
        guard row.status == .accepted else { return }
        applyReplaces(post, agent: agent.id, store: store, calendar: calendar)
        for item in post.items ?? [] {
            try? store.upsertAgentItem(agent: agent.id, series: post.seriesKey, key: item.key, postID: post.id, digest: itemDigest(item), at: ts)
        }
    }

    /// `replaces: series-day`: of the accepted editions of this series on that local day, only the newest stays.
    /// `replaces: <id>`: that post steps aside for this one.
    static func applyReplaces(_ post: AgentPost, agent: String, store: CounterphaseStore, calendar: Calendar) {
        guard let r = post.replaces else { return }
        if r == "series-day", let series = post.series, let ts = post.date {
            let same = ((try? store.agentPosts(agent: agent)) ?? []).filter {
                $0.status == .accepted && $0.post?.series == series && calendar.isDate($0.ts, inSameDayAs: ts)
            }
            guard let newest = same.max(by: { ($0.ts, $0.postID) < ($1.ts, $1.postID) }) else { return }
            for p in same { try? store.setAgentPostSuperseded(agent: agent, id: p.postID, p.postID != newest.postID) }
        } else if r != "series-day" {
            try? store.setAgentPostSuperseded(agent: agent, id: r)
        }
    }

    /// What makes an item "updated": its visible fields, not its position.
    static func itemDigest(_ item: AgentPostItem) -> String {
        let data = (try? JSONEncoder.sortedKeys.encode(item)) ?? Data()
        return String(sha(data).prefix(16))
    }
}

extension JSONEncoder {
    static var sortedKeys: JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        e.dateEncodingStrategy = .iso8601
        return e
    }
}

// MARK: - Receipts

public enum PersonalAgentReceipts {
    public static let statusSchema = "counterphase.status/1"
    /// Posts listed in status.json, newest first.
    public static let statusPosts = 50

    /// The status.json body: last posts with their status and reason, today's budget, the app version. No content
    /// beyond the agent's own ids and titles it chose.
    public static func status(agent: PersonalAgent, posts: [StoredAgentPost], now: Date, calendar: Calendar, appVersion: String) -> Data {
        let day = calendar.startOfDay(for: now)
        let today = posts.filter { calendar.isDate($0.ts, inSameDayAs: day) }
        let accepted = today.filter { $0.status == .accepted }.count
        let list: [[String: Any]] = posts.prefix(statusPosts).map { p in
            var d: [String: Any] = ["id": p.postID, "status": p.status.rawValue, "ts": AgentPostDates.iso(p.ts),
                                    "imported": AgentPostDates.iso(p.imported), "file": p.file]
            if let r = p.reason { d["reason"] = r }
            if let s = p.post?.series { d["series"] = s }
            if p.superseded { d["superseded"] = true }
            return d
        }
        let body: [String: Any] = [
            "schema": statusSchema, "agent": agent.id, "app_version": appVersion,
            "revoked": !agent.active,
            "budget": ["daily": agent.dailyBudget, "remaining_today": max(0, agent.dailyBudget - accepted),
                       "held_today": today.filter { $0.status == .held }.count],
            "posts": list,
            "note": "accepted means imported, not necessarily shown: Counterphase still filters what reaches the Brief.",
        ]
        return (try? JSONSerialization.data(withJSONObject: body, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])) ?? Data()
    }

    /// feedback.jsonl: one event per line, opaque ids only.
    public static func feedback(_ events: [AgentFeedbackEvent]) -> Data {
        var out = Data()
        for e in events {
            var d: [String: Any] = ["ts": AgentPostDates.iso(e.ts), "event": e.event.rawValue]
            if let s = e.series { d["series"] = s }
            if let i = e.item { d["item"] = i }
            if let p = e.post { d["post"] = p }
            if let o = e.option { d["option"] = o }
            if let line = try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys, .withoutEscapingSlashes]) {
                out.append(line)
                out.append(0x0A)
            }
        }
        return out
    }

    /// Writes both files for every agent, replacing each atomically and only when it changed. Returns a problem line or nil.
    @discardableResult
    public static func write(root: URL, store: CounterphaseStore, agents: [PersonalAgent]? = nil, now: Date, calendar: Calendar,
                             appVersion: String) -> String? {
        let fm = FileManager.default
        for agent in agents ?? (try? store.personalAgents()) ?? [] {
            let dir = root.appending(path: agent.id, directoryHint: .isDirectory)
            do {
                try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                let posts = (try? store.agentPosts(agent: agent.id, limit: statusPosts)) ?? []
                try replace(dir.appending(path: "status.json"), with: status(agent: agent, posts: posts, now: now, calendar: calendar,
                                                                               appVersion: appVersion))
                try replace(dir.appending(path: "feedback.jsonl"), with: feedback((try? store.agentFeedback(agent: agent.id)) ?? []))
            } catch {
                return "Counterphase could not write to counterphase-out. Choose it again in Settings → Agents."
            }
        }
        return nil
    }

    static func replace(_ url: URL, with data: Data) throws {
        if let old = try? Data(contentsOf: url), old == data { return }
        try PrivateFile.replace(data, at: url)
    }
}

// MARK: - Series health

public enum PersonalSeriesHealth {
    /// How long after the expected time a series may still arrive before it counts as late.
    public static let grace: TimeInterval = 30 * 60

    /// "08:00" → minutes after midnight.
    public static func minutes(_ hhmm: String) -> Int? {
        let parts = hhmm.split(separator: ":")
        guard parts.count == 2, let h = Int(parts[0]), let m = Int(parts[1]), (0..<24).contains(h), (0..<60).contains(m) else { return nil }
        return h * 60 + m
    }

    /// "Morning messages hasn't arrived today", only after a scan that succeeded past the expected time plus grace.
    public static func late(series name: String, expected: String?, lastEdition: Date?, lastScan: PersonalScanReport?, now: Date,
                            calendar: Calendar) -> String? {
        guard let expected, let mins = minutes(expected), let scan = lastScan, scan.ok else { return nil }
        let due = calendar.startOfDay(for: now).addingTimeInterval(TimeInterval(mins * 60) + grace)
        guard now >= due, scan.at >= due else { return nil }
        if let last = lastEdition, calendar.isDate(last, inSameDayAs: now) { return nil }
        return "\(name) hasn't arrived today"
    }

    /// "Daily by 08:00", "Next by 08:00 tomorrow" or nil.
    public static func next(expected: String?, lastEdition: Date?, now: Date, calendar: Calendar) -> String? {
        guard let expected, minutes(expected) != nil else { return nil }
        if let last = lastEdition, calendar.isDate(last, inSameDayAs: now) { return "Next by \(expected) tomorrow" }
        return "Daily by \(expected)"
    }

    /// "morning-messages" → "Morning messages".
    public static func name(_ series: String) -> String {
        if series.hasPrefix("post:") { return "One-off" }
        let words = series.replacingOccurrences(of: "_", with: "-").split(separator: "-").map(String.init)
        guard let first = words.first else { return series }
        return ([first.prefix(1).uppercased() + first.dropFirst()] + words.dropFirst()).joined(separator: " ")
    }
}
