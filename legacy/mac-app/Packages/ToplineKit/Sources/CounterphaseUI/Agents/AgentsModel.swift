// R2-D / R3-A Agents: the granted sources (security-scoped bookmarks in the `setting` table), a snapshot read off the
// main actor, and the tab's model: Needs you → Running → Status unavailable → Recent (replied or done, collapsed), then
// Shipped today. Actions only on a click or key: Open, Mark done, Dismiss. Dismissing hides that state of that thread
// until it changes; Mark done lasts until the agent does more.
// Attention first (3 December 2026): Needs you shows the agent's own question; each row has one status line, the
// model's line on where the work stands (AgentSummaryPlan: only when the activity changed meaningfully, at most once a
// minute per row, one call in flight per row; the previous line stays while a new one loads), else a line written by
// rule (AgentActivityText: never raw shell or code; the raw last step is on hover);
// helpers (subagents) sit under their parent; Open brings the app that hosts the agent to the front.

import Foundation
import Observation
import AppKit
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore

/// A file or folder the user picked. The bookmark carries the sandbox grant; `path` is shown and used when there is
/// no bookmark (tests, the unsandboxed command line).
public struct GrantedPath: Codable, Sendable, Hashable, Identifiable {
    public var path: String
    public var bookmark: Data?
    public var id: String { path }

    public init(path: String, bookmark: Data? = nil) { self.path = path; self.bookmark = bookmark }

    /// A read-only security-scoped bookmark for a URL that came from an open panel.
    public static func grant(_ url: URL) -> GrantedPath {
        let data = try? url.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
                                         includingResourceValuesForKeys: nil, relativeTo: nil)
        return GrantedPath(path: url.path, bookmark: data)
    }

    public var name: String { (path as NSString).lastPathComponent }

    /// Runs `body` with access to the granted URL, and gives it up afterwards.
    public func withAccess<T>(_ body: (URL) throws -> T) rethrows -> T {
        var stale = false
        if let bookmark, let url = try? URL(resolvingBookmarkData: bookmark, options: [.withSecurityScope, .withoutUI],
                                            relativeTo: nil, bookmarkDataIsStale: &stale) {
            let ok = url.startAccessingSecurityScopedResource()
            defer { if ok { url.stopAccessingSecurityScopedResource() } }
            return try body(url)
        }
        return try body(URL(fileURLWithPath: path))
    }
}

/// Settings → Agents.
public struct AgentSourceSettings: Codable, Sendable, Hashable {
    public static let key = "agents.sources"
    /// T3 Code's userdata folder (statev2.sqlite and its -wal/-shm neighbours). A file grant from before R3-A still works.
    public var t3: GrantedPath?
    /// `~/.codex`, shared by the Codex CLI and desktop app.
    public var codex: GrantedPath?
    /// `~/.claude`, Claude Code's sessions and project logs.
    public var claude: GrantedPath?
    public var dropFolder: GrantedPath?
    public var repos: [GrantedPath] = []

    public init(t3: GrantedPath? = nil, codex: GrantedPath? = nil, claude: GrantedPath? = nil, dropFolder: GrantedPath? = nil,
                repos: [GrantedPath] = []) {
        self.t3 = t3; self.codex = codex; self.claude = claude; self.dropFolder = dropFolder; self.repos = repos
    }

    public var isEmpty: Bool { t3 == nil && codex == nil && claude == nil && dropFolder == nil && repos.isEmpty }

    public static func load(from store: CounterphaseStore) -> AgentSourceSettings {
        (try? store.setting(key, as: AgentSourceSettings.self)) ?? AgentSourceSettings()
    }

    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    static func home(_ path: String) -> URL {
        FileManager.default.homeDirectoryForCurrentUser.appending(path: path, directoryHint: .isDirectory)
    }
    /// Where each app keeps its state, for the open panels.
    public static var t3Default: URL { home(".t3/userdata") }
    public static var codexDefault: URL { home(".codex") }
    public static var claudeDefault: URL { home(".claude") }
}

public struct AgentSnapshot: Sendable, Hashable {
    public var items: [AgentStatus] = []
    public var shipped: [ShippedRepo] = []
    /// Plain problems with a source ("The T3 Code state could not be read"), never file contents.
    public var problems: [String] = []
    public var configured = false
    /// Sources that could not be read this time; their rows come from the last good read, marked "Status unavailable".
    public var failed: Set<AgentStatus.Source> = []
    /// T3 Code's state was read: sessions it hosts are shown under its threads, never on their own.
    public var t3Read = false
    /// T3 Code's folder is granted (read or not).
    public var t3Granted = false

    public init(items: [AgentStatus] = [], shipped: [ShippedRepo] = [], problems: [String] = [], configured: Bool = false) {
        self.items = items; self.shipped = shipped; self.problems = problems; self.configured = configured
    }

    /// Loads the recent chronological turns for one observed session on demand (T3 Code, Claude Code, Codex).
    public static func timeline(for status: AgentStatus, sources s: AgentSourceSettings, limit: Int = 24) -> [AgentTimelineTurn] {
        switch status.source {
        case .t3:
            guard let t3 = s.t3 else { return [] }
            return t3.withAccess { url in
                var isDir: ObjCBool = false
                FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir)
                let file = isDir.boolValue ? url.appending(path: "statev2.sqlite") : url
                return T3StateReader.timeline(path: file.path, thread: status.thread, limit: limit)
            }
        case .claude:
            guard let claude = s.claude else { return [] }
            return claude.withAccess { url in
                ClaudeCodeReader.timeline(folder: url, session: status.thread, limit: limit)
            }
        case .codex:
            guard let codex = s.codex else { return [] }
            return codex.withAccess { url in
                CodexReader.timeline(folder: url, thread: status.thread, limit: limit)
            }
        case .drop:
            return []
        }
    }

    static func problem(_ name: String, _ error: Error) -> String {
        if case AgentReadError.schema = error {
            return "\(name): Status unavailable. Its storage format has changed, so Counterphase stopped reading it."
        }
        return "\(name): Status unavailable. Showing the last good read; if this lasts, choose it again in Settings → Agents."
    }

    /// Rows of sources that failed this time, from `previous` (the last good read), marked "Status unavailable".
    public func carryingOver(_ previous: AgentSnapshot) -> AgentSnapshot {
        guard !failed.isEmpty else { return self }
        var out = self
        let present = Set(items.map(\.id))
        let kept = previous.items.filter { failed.contains($0.source) && !present.contains($0.id) }
            .map { item -> AgentStatus in var i = item; i.state = .unavailable; return i }
        out.items += kept
        return out
    }

    /// Reads every granted source. File work only; run it off the main actor.
    /// - Parameter ignoringHooksOf: agents that push: their hook lines in the drop folder are dropped (their own
    ///   folders are still read for names, questions and log).
    public static func read(_ s: AgentSourceSettings, now: Date, calendar: Calendar,
                            isAlive: (Int32) -> Bool = ClaudeCodeReader.processAlive,
                            ignoringHooksOf pushing: Set<AgentStatus.Source> = []) -> AgentSnapshot {
        var out = AgentSnapshot(configured: !s.isEmpty)
        out.t3Granted = s.t3 != nil
        var items: [AgentStatus] = []
        if let t3 = s.t3 {
            t3.withAccess { url in
                var isDir: ObjCBool = false
                FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir)
                let file = isDir.boolValue ? url.appending(path: "statev2.sqlite") : url
                do { items += try T3StateReader.read(path: file.path, now: now); out.t3Read = true }
                catch { out.problems.append(problem("T3 Code", error)); out.failed.insert(.t3) }
            }
        }
        if let codex = s.codex {
            codex.withAccess { url in
                do { items += try CodexReader.read(folder: url, now: now) }
                catch { out.problems.append(problem("Codex", error)); out.failed.insert(.codex) }
            }
        }
        if let claude = s.claude {
            claude.withAccess { url in
                do { items += try ClaudeCodeReader.read(folder: url, now: now, isAlive: isAlive) }
                catch { out.problems.append(problem("Claude Code", error)); out.failed.insert(.claude) }
            }
        }
        if let drop = s.dropFolder {
            drop.withAccess { url in
                do {
                    let r = try AgentDropFolder.read(folder: url)
                    items += r.items.filter { !pushing.contains($0.source) }
                    if r.skipped > 0 { out.problems.append("\(r.skipped) line\(r.skipped == 1 ? "" : "s") in the drop folder could not be read.") }
                } catch {
                    out.problems.append("The drop folder could not be read. Choose it again in Settings → Agents.")
                }
            }
        }
        out.items = merge(items, t3Covers: out.t3Read)
        let midnight = calendar.startOfDay(for: now)
        for repo in s.repos {
            if let r = repo.withAccess({ GitShipped.read(repo: $0, since: midnight) }) { out.shipped.append(r) }
        }
        out.shipped.sort { $0.ts > $1.ts }
        return out
    }

    /// One row per thread. A hook line and a reader row for the same session merge: the newest state wins, and the
    /// reader's title, project, branch, link, log and host fill what the push left out. Then sessions T3 Code hosts
    /// fold into their T3 Code thread (`fold`).
    public static func merge(_ items: [AgentStatus], t3Covers: Bool = false) -> [AgentStatus] {
        var groups: [String: [AgentStatus]] = [:]
        for item in items { groups[item.id, default: []].append(item) }
        let merged = groups.values.map { list -> AgentStatus in
            var newest = list.max { $0.ts < $1.ts }!
            for r in list where r != newest { newest.fill(from: r) }
            return newest
        }
        return fold(merged, t3Covers: t3Covers).sorted { $0.ts > $1.ts }
    }

    /// A Claude Code or Codex session working in a T3 Code thread's worktree is that thread: it folds into the thread's
    /// row (its question too, when it waits on the owner), and its helpers move under the thread. With T3 Code read, a
    /// session T3 Code hosts whose thread is not in view is left out rather than shown with a machine name.
    static func fold(_ items: [AgentStatus], t3Covers: Bool) -> [AgentStatus] {
        var out = items
        var byFolder: [String: Int] = [:]
        for (i, r) in out.enumerated() where r.source == .t3 {
            guard let f = r.folder, !f.isEmpty else { continue }
            if let j = byFolder[f], out[j].ts >= r.ts { continue }
            byFolder[f] = i
        }
        guard !byFolder.isEmpty || t3Covers else { return items }
        var dropped = Set<String>()
        var moved: [String: String] = [:]
        for i in out.indices where out[i].source != .t3 && out[i].parentID == nil {
            let r = out[i]
            guard let f = r.folder, let j = byFolder[f] else {
                if t3Covers && r.host == .t3Code { dropped.insert(r.id) }
                continue
            }
            var t = out[j]
            if r.state == .needsYou, r.ts >= t.ts || t.state != .needsYou {
                t = t.with(.needsYou, detail: r.detail)
                t.question = r.question ?? t.question
                t.ts = max(t.ts, r.ts)
            }
            if t.tail.isEmpty { t.tail = r.tail }
            out[j] = t
            dropped.insert(r.id)
            moved[r.id] = t.id
        }
        for i in out.indices {
            guard let p = out[i].parentID else { continue }
            if let n = moved[p] { out[i].parentID = n } else if dropped.contains(p) { dropped.insert(out[i].id) }
        }
        return out.filter { !dropped.contains($0.id) }
    }
}

// MARK: - Status summaries

/// The model's one-line status for a row, and when it was written. `digest` is the activity it read
/// (`AgentStatusInput.digest`).
public struct AgentSummaryEntry: Codable, Sendable, Hashable {
    public var digest: String
    /// Nil when the model could not be asked (AI off, failed): the rule-written line shows until the activity changes.
    public var text: String?
    public var at: Date
    public init(digest: String, text: String?, at: Date) { self.digest = digest; self.text = text; self.at = at }
}

/// Summaries and model-written titles, kept between launches (the `setting` table, `agents.summaries`).
public struct AgentSummaryBook: Codable, Sendable, Hashable {
    public static let key = "agents.summaries"
    public static let cap = 300
    public var entries: [String: AgentSummaryEntry] = [:]
    /// Row id → a short title written from the opening prompt.
    public var titles: [String: String] = [:]
    /// Row id → the model's verdict on its closing message (AgentAskPlan).
    public var asks: [String: AgentAskEntry] = [:]
    public init() {}

    enum CodingKeys: String, CodingKey { case entries, titles, asks }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        entries = try c.decodeIfPresent([String: AgentSummaryEntry].self, forKey: .entries) ?? [:]
        titles = try c.decodeIfPresent([String: String].self, forKey: .titles) ?? [:]
        asks = try c.decodeIfPresent([String: AgentAskEntry].self, forKey: .asks) ?? [:]
    }

    mutating func trim() {
        if entries.count > Self.cap {
            let keep = Set(entries.sorted { $0.value.at > $1.value.at }.prefix(Self.cap).map(\.key))
            entries = entries.filter { keep.contains($0.key) }
        }
        if asks.count > Self.cap {
            let keep = Set(asks.sorted { $0.value.at > $1.value.at }.prefix(Self.cap).map(\.key))
            asks = asks.filter { keep.contains($0.key) }
        }
        if titles.count > Self.cap { titles = Dictionary(uniqueKeysWithValues: titles.sorted { $0.key < $1.key }.suffix(Self.cap).map { ($0.key, $0.value) }) }
    }
}

/// When a row's status is (re)written: only when its activity changed meaningfully (the digest), at most once a minute
/// per row, never while a call for that row is in flight, and a few rows per pass. Until the new line comes, the
/// previous one stays: while its call runs, and for five minutes after the activity changed; then the rule's line.
public enum AgentSummaryPlan {
    public static let interval: TimeInterval = 60
    public static let showStale: TimeInterval = 300
    public static let perPass = 4

    /// The digest a row's line is cached under, without its helpers (the model adds them).
    public static func digest(_ s: AgentStatus) -> String { AgentsModel.statusInput(s, helpers: []).digest }

    public static func due(_ rows: [AgentStatus], book: AgentSummaryBook, now: Date, busy: Set<String> = [],
                           digest: (AgentStatus) -> String = digest) -> [AgentStatus] {
        let candidates = rows.filter { s in
            guard !s.tail.isEmpty, !busy.contains(s.id) else { return false }
            switch s.state {
            case .running, .needsYou, .stopped: break
            case .replied: guard now.timeIntervalSince(s.ts) < 6 * 3600 else { return false }
            case .done, .unavailable: return false
            }
            guard let e = book.entries[s.id] else { return true }
            return now.timeIntervalSince(e.at) >= interval && e.digest != digest(s)
        }
        // Waiting and working first, then the newest.
        func rank(_ s: AgentStatus) -> Int { s.state == .needsYou ? 0 : s.state == .running ? 1 : 2 }
        return Array(candidates.sorted { rank($0) != rank($1) ? rank($0) < rank($1) : $0.ts > $1.ts }.prefix(perPass))
    }

    /// The model's line to show, or nil for the rule's. `pending`: a call for this row is running.
    public static func shown(_ s: AgentStatus, book: AgentSummaryBook, now: Date, pending: Bool = false,
                             digest: (AgentStatus) -> String = digest) -> String? {
        guard let e = book.entries[s.id], let text = e.text, !text.isEmpty else { return nil }
        if pending || now.timeIntervalSince(e.at) < showStale || e.digest == digest(s) { return text }
        return nil
    }

    /// Rows whose title a model may write: no title of their own, an opening prompt, none written yet.
    public static func untitled(_ rows: [AgentStatus], book: AgentSummaryBook, busy: Set<String> = []) -> [AgentStatus] {
        Array(rows.filter { $0.needsTitle && book.titles[$0.id] == nil && !busy.contains($0.id) }.prefix(3))
    }

    /// A model's answer as one plain line: no quotes, no trailing full stop, at most `max` characters.
    public static func clean(_ text: String?, max: Int = 110) -> String? {
        guard let text else { return nil }
        var t = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        t = t.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "\"'“”‘’*`")))
        for prefix in ["Status:", "Title:", "Summary:"] where t.hasPrefix(prefix) { t = String(t.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces) }
        if t.hasSuffix(".") && !t.hasSuffix("...") { t.removeLast() }
        return t.isEmpty ? nil : AgentQuestion.clip(t, max)
    }

    /// A model's status line: `clean`, then no code, file names only, at most 12 words. Nil when it reads as code.
    public static func cleanStatus(_ text: String?) -> String? { AgentActivityText.tidy(clean(text)) }
}

public enum AgentTier: String, Sendable, CaseIterable {
    case needsYou, running, unavailable, recent

    public var title: String {
        switch self {
        case .needsYou: "Needs you"
        case .running: "Running"
        case .unavailable: "Status unavailable"
        case .recent: "Recent"
        }
    }

    public var subtitle: String {
        switch self {
        case .needsYou: "Waiting for your answer or approval, or stopped"
        case .running: "Working now"
        case .unavailable: "Counterphase could not tell what these are doing"
        case .recent: "Replied or done in the last two days"
        }
    }

    /// At most this many Recent rows.
    public static let recentCap = 5

    /// Needs you: a pending request, or stopped in the last day. Running: working. Recent: replied or done in the last
    /// two days. A replied turn is never done by itself.
    public static func of(_ s: AgentStatus, now: Date) -> AgentTier? {
        let age = now.timeIntervalSince(s.ts)
        switch s.state {
        case .needsYou: return .needsYou
        case .stopped: return age < 86_400 ? .needsYou : (age < AgentWindows.recent ? .recent : nil)
        case .running: return age < 2 * 86_400 ? .running : nil
        case .unavailable: return age < AgentWindows.recent ? .unavailable : nil
        case .replied, .done: return age < AgentWindows.recent ? .recent : nil
        }
    }
}

@MainActor @Observable
public final class AgentsModel {
    public private(set) var snapshot: AgentSnapshot
    public var selectedID: String? {
        didSet { if selectedID != t3Reading?.selectedID { t3Reading = nil } }
    }
    var t3Reading: T3ActivityReading?
    /// Dismissed rows: dismiss key → the status time that was dismissed. A newer status, or a new request, shows again.
    public private(set) var dismissed: [String: Double]
    /// Marked done: "source:thread" → when. Activity after that brings the thread back.
    public private(set) var doneMarks: [String: Double]
    /// The Recent line is collapsed until clicked.
    public var recentExpanded = false
    /// Noise cancellation's sorting model (nil with AI off); the personal agents model reads it when it is made.
    @ObservationIgnored public var noiseJudge: (any NoiseJudge)?
    public private(set) var loading = false
    public private(set) var notice: String?
    public var now: () -> Date
    public let calendar: Calendar

    /// Reads the sources (off the main actor). Nil in the fixture shell.
    @ObservationIgnored public var load: (@Sendable () async -> AgentSnapshot)?
    /// On-demand chronological timeline loader for the currently selected observed session.
    @ObservationIgnored public var loadTimeline: (@Sendable (AgentStatus) async -> [AgentTimelineTurn])?
    @ObservationIgnored public var saveDismissed: (@MainActor ([String: Double]) -> Void)?
    /// The Brief, told of a Dismiss on one of its cards so its own Z takes it back.
    @ObservationIgnored public var briefDismissed: (@MainActor (AgentStatus) -> Void)?
    /// Stores a Mark done (source, thread, when) on this Mac.
    @ObservationIgnored public var saveDone: (@MainActor (AgentStatus.Source, String, Date) -> Void)?
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { AgentLinkOpener.open($0) }
    /// A link Counterphase made itself for an app it already reads (a T3 Code chat): opened without the first-time ask.
    @ObservationIgnored public var openAppLink: @MainActor (URL) -> Void = { NSWorkspace.shared.open($0) }
    /// Opens Settings → Agents.
    @ObservationIgnored public var openSettings: (@MainActor () -> Void)?
    /// "Add an agent…": opens Settings → Agents with the set-up sheet up. Nil falls back to opening Settings.
    @ObservationIgnored public var addAgent: (@MainActor () -> Void)?

    /// "Add an agent…" on the Agents page: straight into the set-up, not just the Settings pane.
    public func startAddingAgent() { (addAgent ?? openSettings)?() }
    public var canAddAgent: Bool { addAgent != nil || openSettings != nil }
    /// R4: personal agents (Hermes and the like), shown as their own group. Nil until the runtime or a fixture sets it.
    public var personal: PersonalAgentsModel?
    /// Send to agent's log (Agents/Dispatch). Set by the runtime.
    public var dispatch: AgentSendModel?
    /// Messages to email agents (AgentEmailSend.swift). Set by the runtime once Mail can send.
    public var email: AgentEmailOutbox?
    /// Agents that push through counterphase-agent: their Allow requests, and their status rows (PushInbox.swift).
    public var push: PushAgentsModel?
    /// Headless local CLI runner client (Slice 2; lazy XPC connection to CounterphaseRunner.xpc). Set by the runtime.
    public var cliRunner: AgentCLIRunnerClient?

    /// The supported local CLI for an agent row key (Claude Code, Codex, Antigravity CLI), if any.
    public func cliAgent(for key: String) -> AgentCLIAgent? {
        AgentCLIAgent(agentKey: key)
    }
    /// An agent's own mail on accounts shared with it, by agent key (RuntimeAttribution.swift): what it sent, and the
    /// replies. "What it sent" under the agent. The runtime fills it after each attribution pass.
    public var agentMail: [String: [AttributedMailRow]] = [:]
    /// Opens one of those mails in Mail's reader.
    @ObservationIgnored public var openAgentMail: (@MainActor (Int64) -> Void)?
    /// Rows pushed by agents (statuses, needs input). Merged with what the fallback readers found.
    public private(set) var pushed: [AgentStatus] = []

    /// Summaries and model-written titles.
    public private(set) var book = AgentSummaryBook()
    /// Writes one row's status line (title, log tail, helpers, what it waits for); nil when no model may be asked.
    @ObservationIgnored public var summarise: (@Sendable (AgentStatusInput) async -> String?)?
    /// Writes a short title from an opening prompt (agent, opening); nil when no model may be asked.
    var projectLabels = ProjectLabels()
    @ObservationIgnored var labelProject: (@Sendable (String, [String]) async -> String?)?
    @ObservationIgnored var persistLabels: ((ProjectLabels) -> Void)?
    @ObservationIgnored var labelAttempts: [String: String] = [:]
    @ObservationIgnored public var nameThread: (@Sendable (_ agent: String, _ opening: String) async -> String?)?
    @ObservationIgnored public var saveBook: (@MainActor (AgentSummaryBook) -> Void)?
    /// The working indicator while a model writes.
    @ObservationIgnored public var working: (@MainActor (Bool) -> Void)?
    /// Rows whose status line a model is writing: at most one call each; the row shows a quiet working indicator.
    public private(set) var pendingStatus: Set<String> = []
    @ObservationIgnored private var naming: Set<String> = []
    /// The model's second look at a finished turn's closing message (AgentClosingAsk.swift): nil when no on-Mac model.
    @ObservationIgnored public var checkAsk: (@Sendable (String) async -> AgentAskVerdict?)?
    @ObservationIgnored private var checkingAsks: Set<String> = []
    @ObservationIgnored private var modelPasses = 0
    /// Brings the app that hosts an agent to the front; returns a plain reason when it could not.
    @ObservationIgnored public var openApp: @MainActor (AgentHost, Int32?) -> String? = { AgentAppOpener.live().open($0, pid: $1) }
    /// Parents whose helpers are shown.
    public var expandedHelpers: Set<String> = []
    /// The page as a list beside a conversation: selection, what has been read (AgentsPage.swift).
    public let page = AgentsPage()
    /// Rows, exchanges and conversations, built once per change (AgentsDerived.swift).
    @ObservationIgnored let derived = AgentsDerived()
    /// Bumped when a derived value expires: every read of one reads this too, so views drawn from a cache redraw.
    var derivedRevision = 0
    /// Copies text (the pasteboard; tests replace it).
    @ObservationIgnored public var copyText: @MainActor (String) -> Void = { text in
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }
    /// Opens an item by its knowledge key in its own tab (the shell sets it).
    @ObservationIgnored public var openItemKey: (@MainActor (String) -> Void)?
    /// Saves an answer to the Reading list; returns the line to show (the shell sets it).
    @ObservationIgnored public var saveAnswer: (@MainActor (SavedItem) -> String?)?
    /// ‹ Back to the tab a View came from (the shell sets it).
    @ObservationIgnored public var goBack: (@MainActor (ShellTab) -> Void)?
    /// Agent questions: T3 Code replies while Settings → Agents → T3 Code → Allow replies is on (the runtime sets it).
    public var t3Replier: T3Replier?
    /// The reply waiting out its pause (AgentReplies.swift).
    @ObservationIgnored var replyTask: Task<Void, Never>?
    /// How long Send waits before anything goes (Undo works until then). Tests shorten it.
    @ObservationIgnored public var replyPause: Duration = .seconds(5)
    /// How long "Sent to T3 Code." stays.
    @ObservationIgnored public var replyOutcomeSeconds: Duration = .seconds(2)
    /// T3 Code is on this Mac (the runtime checks): when its chats are not read, the tab offers to allow it.
    public var t3Installed = false
    public var t3NotRead: Bool { t3Installed && hasSources && !snapshot.t3Granted }

    public init(snapshot: AgentSnapshot = AgentSnapshot(), dismissed: [String: Double] = [:], doneMarks: [String: Double] = [:],
                now: @escaping () -> Date = { Date() }, calendar: Calendar = .current) {
        self.snapshot = snapshot; self.dismissed = dismissed; self.doneMarks = doneMarks; self.now = now; self.calendar = calendar
        derived.onExpire = { [weak self] in self?.derivedRevision &+= 1 }
    }

    public static let dismissedKey = "agents.dismissed"

    /// A status as the user sees it: Mark done turns it done until there is newer activity.
    public func effective(_ s: AgentStatus) -> AgentStatus {
        guard s.state != .done, let mark = doneMarks[s.doneKey], mark >= s.ts.timeIntervalSince1970 else { return s }
        return s.with(.done, detail: "Marked done")
    }

    /// Something feeds the list: a granted folder, or an agent that pushes.
    public var hasSources: Bool { snapshot.configured || !pushed.isEmpty || !(push?.registry.allowed.isEmpty ?? true) }

    /// Pushed rows replace what a reader found for the same thread.
    public func setPushed(_ rows: [AgentStatus]) {
        pushed = rows
        updateT3Reading()
        reconcileActivitySelection()
        scheduleModelWork()
    }

    /// The fallback readers' rows and the pushed ones, one per thread: the newer state wins.
    var allItems: [AgentStatus] {
        pushed.isEmpty ? snapshot.items : AgentSnapshot.merge(snapshot.items + pushed, t3Covers: snapshot.t3Read)
    }

    /// The model its newest session ran on, as a short name and an id ("Opus 5.5", "claude-opus-5-5"); nil when no
    /// session of this agent reported one.
    func latestModel(of key: String) -> (name: String, id: String)? {
        let newest = visible.filter { belongs($0, to: key) && $0.model != nil }.max { $0.ts < $1.ts }
        guard let id = newest?.model, let name = newest?.modelName else { return nil }
        return (name, id)
    }

    /// A row with its model-written title and status line.
    func decorate(_ s: AgentStatus) -> AgentStatus {
        decorate(s, digest: statusDigest)
    }

    private func decorate(_ s: AgentStatus, digest: (AgentStatus) -> String) -> AgentStatus {
        var s = AgentAskPlan.apply(s, book: book)
        if let t = book.titles[s.id], s.needsTitle || s.needsTitleSource { s.line = t; s.hooked = false }
        s.summary = AgentSummaryPlan.shown(s, book: book, now: now(), pending: pendingStatus.contains(s.id), digest: digest)
        return s
    }

    /// What the status model reads about a row: its title, phase, question, log tail and helpers' counts.
    nonisolated static func statusInput(_ s: AgentStatus, helpers: [AgentStatus]) -> AgentStatusInput {
        let phase: AgentStatusInput.Phase = switch s.state {
        case .needsYou: .waiting
        case .stopped: .stopped
        case .running: .working
        case .replied, .done, .unavailable: .answered
        }
        let done = helpers.filter { [.done, .replied, .stopped, .unavailable].contains($0.state) }.count
        return AgentStatusInput(agent: s.agent, title: s.title, phase: phase,
                                waitingFor: s.state == .needsYou ? (s.question ?? s.detail) : nil,
                                helpersWorking: helpers.filter { $0.state == .running }.count,
                                helpersWaiting: helpers.filter { $0.state == .needsYou }.count, helpersDone: done,
                                lines: s.tail)
    }

    /// A row's input with its helpers as they are now.
    func statusInput(_ s: AgentStatus) -> AgentStatusInput {
        Self.statusInput(s, helpers: s.parentID == nil ? allItems.filter { $0.parentID == s.id } : [])
    }

    func statusDigest(_ s: AgentStatus) -> String { statusInput(s).digest }

    /// Cached `visible` list so switching agents or scrolling never re-hashes `allItems` on every render.
    @ObservationIgnored private var visibleCache: (key: VisibleCacheKey, items: [AgentStatus])?
    private struct VisibleCacheKey: Equatable {
        var snapshot: AgentSnapshot
        var pushed: [AgentStatus]
        var dismissed: [String: Double]
        var doneMarks: [String: Double]
        var book: AgentSummaryBook
    }

    var visible: [AgentStatus] {
        let key = VisibleCacheKey(snapshot: snapshot, pushed: pushed, dismissed: dismissed, doneMarks: doneMarks, book: book)
        if let hit = visibleCache, hit.key == key { return hit.items }
        let items = allItems
        var helpersByParent: [String: [AgentStatus]] = [:]
        for item in items where item.parentID != nil {
            helpersByParent[item.parentID!, default: []].append(item)
        }
        let digest: (AgentStatus) -> String = { row in
            Self.statusInput(row, helpers: row.parentID == nil ? (helpersByParent[row.id] ?? []) : []).digest
        }
        let result = items.compactMap { raw in
            let row = decorate(effective(raw), digest: digest)
            return isVisible(row) ? row : nil
        }
        visibleCache = (key, result)
        return result
    }

    private func isVisible(_ s: AgentStatus) -> Bool {
        guard let d = dismissed[s.dismissKey] else { return true }
        return s.ts.timeIntervalSince1970 > d
    }

    /// Visible rows by tier, newest first within a tier; Recent holds at most five. Helpers sit under their parent,
    /// except one that needs you, which also shows under Needs you naming its parent.
    public var tiers: [(tier: AgentTier, items: [AgentStatus])] {
        let t = now()
        let list = visible
        let ids = Set(list.map(\.id))
        let top = list.filter { s in
            guard let p = s.parentID, ids.contains(p) else { return true }
            return AgentTier.of(s, now: t) == .needsYou
        }
        return AgentTier.allCases.compactMap { tier in
            var items = top.filter { AgentTier.of($0, now: t) == tier }.sorted { $0.ts > $1.ts }
            if tier == .recent { items = Array(items.prefix(AgentTier.recentCap)) }
            return items.isEmpty ? nil : (tier, items)
        }
    }

    /// A parent's helpers in view: working first, then the newest.
    public func helpers(of id: String) -> [AgentStatus] {
        let t = now()
        return allItems.filter { $0.parentID == id }.map(effective).map(decorate).filter {
            isVisible($0) && (AgentTier.of($0, now: t) != nil ||
                ($0.source == .t3 && [.replied, .stopped, .done].contains($0.state)))
        }
            .sorted { ($0.state == .running) != ($1.state == .running) ? $0.state == .running : $0.ts > $1.ts }
    }

    /// "3 helpers: 2 working, 1 done" for a parent row; "1 helper working · 119 done" with many; nil without helpers.
    public func helperLine(of id: String) -> String? { Self.helperLine(helpers(of: id)) }

    /// From this many helpers the line leads with the busy ones and folds the rest into "done".
    static let manyHelpers = 10

    static func helperLine(_ list: [AgentStatus]) -> String? {
        guard !list.isEmpty else { return nil }
        if list.count >= manyHelpers { return manyHelperLine(list) }
        let working = list.filter { $0.state == .running }.count, waiting = list.filter { $0.state == .needsYou }.count
        let done = list.filter { $0.state == .done }.count, other = list.count - working - waiting - done
        let noun = list.count == 1 ? "helper" : "helpers"
        let parts = [working > 0 ? "\(working) working" : nil, waiting > 0 ? "\(waiting) waiting on you" : nil,
                     done > 0 ? "\(done) done" : nil, other > 0 ? "\(other) finished" : nil].compactMap { $0 }
        return "\(list.count) \(noun): " + parts.joined(separator: ", ")
    }

    /// "1 helper working · 119 done", "2 helpers waiting on you · 40 done", "120 helpers, all finished".
    static func manyHelperLine(_ list: [AgentStatus]) -> String {
        let working = list.filter { $0.state == .running }.count, waiting = list.filter { $0.state == .needsYou }.count
        let finished = list.count - working - waiting
        func noun(_ n: Int) -> String { n == 1 ? "helper" : "helpers" }
        var parts: [String] = []
        if working > 0 { parts.append("\(working) \(noun(working)) working") }
        if waiting > 0 { parts.append(parts.isEmpty ? "\(waiting) \(noun(waiting)) waiting on you" : "\(waiting) waiting on you") }
        if parts.isEmpty { return "\(list.count) helpers, all finished" }
        if finished > 0 { parts.append("\(finished) done") }
        return parts.joined(separator: " · ")
    }

    /// The parent's title, for a helper.
    public func parentTitle(_ s: AgentStatus) -> String? {
        guard let p = s.parentID else { return nil }
        return allItems.first { $0.id == p }.map { decorate($0).title }
    }

    /// One line of status: the model's line on where the work stands, else one written by rule from the log (never
    /// raw shell or code), else the state's own words.
    public func statusLine(_ s: AgentStatus) -> String {
        // A closing question leads with its own words, not a summary of the work.
        if let g = s.guess, s.state == .replied || s.state == .needsYou { return AgentLogLines.one(g, max: 160) }
        if let sum = s.summary { return sum }
        return Self.ruleLine(s)
    }

    /// The line without a model: the newest log step as a plain verb ("Running tests", "Editing BriefTests.swift").
    static func ruleLine(_ s: AgentStatus) -> String {
        if s.state == .needsYou, s.question != nil { return "Waiting for your answer" }
        return AgentActivityText.status(tail: s.tail) ?? s.detail
    }

    /// Hover text for the status line: who wrote it, and the raw last step for those who want it.
    public func statusHelp(_ s: AgentStatus) -> String {
        let source = s.summary != nil ? "Written by your summaries model from the latest activity"
            : (pendingStatus.contains(s.id) ? "Your summaries model is writing a fresh line" : "From the latest step in its log")
        guard let raw = s.lastActivity, !raw.isEmpty else { return source }
        return source + "\nLast step: " + AgentActivityText.raw(raw)
    }

    /// A Needs you card without the agent's own question: the model's line, else what it waits for (a stopped run: the
    /// rule's line about its last step).
    public func cardLine(_ s: AgentStatus) -> String {
        if let sum = s.summary { return sum }
        return s.state == .stopped ? Self.ruleLine(s) : s.detail
    }

    /// Whether a model is writing this row's line now.
    public func isWritingStatus(_ s: AgentStatus) -> Bool { pendingStatus.contains(s.id) }

    /// What the Brief shows: only unresolved, unviewed, non-archived, non-stale requests for you and stopped runs.
    public var briefItems: [AgentStatus] {
        let t = now()
        return (tiers.first { $0.tier == .needsYou }?.items ?? []).filter { s in
            !isArchived(s)
            && !isViewedInAgents(s)
            && t.timeIntervalSince(s.ts) < AgentFeedBuilder.quietWarningThreshold
        }
    }

    /// Rows the keys move through: Recent only when it is open, and the helpers of parents that are open.
    public var rows: [AgentStatus] {
        tiers.filter { $0.tier != .recent || recentExpanded }.flatMap(\.items).flatMap { s in
            [s] + (expandedHelpers.contains(s.id) && s.parentID == nil ? helpers(of: s.id) : [])
        }
    }
    public var selected: AgentStatus? {
        if let reading = t3Reading {
            return decorate(effective(reading.selected))
        }
        return rows.first { $0.id == selectedID }
    }

    public func toggleHelpers(_ id: String) {
        if expandedHelpers.contains(id) {
            expandedHelpers.remove(id)
            if t3Reading?.parent.id == id { endT3Reading() }
        } else {
            expandedHelpers.insert(id)
        }
    }

    public func restore(book: AgentSummaryBook) { self.book = book }

    // MARK: Model work

    /// Summaries for rows whose log changed (AgentSummaryPlan), and titles for rows without one. Off the main actor;
    /// nothing is asked when no model may be (the closures return nil).
    public func scheduleModelWork() {
        guard MLXGate.allowsBackgroundWork else { return }
        let t = now()
        let all = visible
        let due = summarise == nil ? [] : AgentSummaryPlan.due(all, book: book, now: t, busy: pendingStatus, digest: statusDigest)
        let untitled = nameThread == nil ? [] : AgentSummaryPlan.untitled(all, book: book, busy: naming)
        let asks = checkAsk == nil ? [] : AgentAskPlan.due(all, book: book, now: t, busy: checkingAsks)
        guard !due.isEmpty || !untitled.isEmpty || !asks.isEmpty else { return }
        let askJobs = asks.compactMap { s in s.closing.map { (id: s.id, closing: $0) } }
        askJobs.forEach { checkingAsks.insert($0.id) }
        // Each row's input as it is now: the digest stored is the one the model read.
        let jobs = due.map { (row: $0, input: statusInput($0)) }
        due.forEach { pendingStatus.insert($0.id) }
        untitled.forEach { naming.insert($0.id) }
        let summarise = summarise, nameThread = nameThread, checkAsk = checkAsk
        modelPasses += 1
        if modelPasses == 1 { working?(true) }
        Task { [weak self] in
            // Asking first: a closing question decides whether the row needs the owner.
            for job in askJobs {
                guard let checkAsk else { continue }
                let verdict = await checkAsk(job.closing)
                guard let self else { return }
                self.checkingAsks.remove(job.id)
                self.book.asks[job.id] = AgentAskEntry(digest: AgentAskPrompt.digest(job.closing), verdict: verdict, at: self.now())
            }
            for s in untitled {
                guard let nameThread, let opening = s.opening else { continue }
                let title = AgentSummaryPlan.clean(await nameThread(s.agent, opening), max: 70)
                guard let self else { return }
                self.naming.remove(s.id)
                if let title { self.book.titles[s.id] = title }
            }
            for job in jobs {
                guard let summarise else { continue }
                let text = AgentSummaryPlan.cleanStatus(await summarise(job.input))
                guard let self else { return }
                self.pendingStatus.remove(job.row.id)
                self.book.entries[job.row.id] = AgentSummaryEntry(digest: job.input.digest, text: text, at: self.now())
            }
            guard let self else { return }
            self.book.trim()
            self.saveBook?(self.book)
            self.modelPasses -= 1
            if self.modelPasses == 0 { self.working?(false) }
        }
    }

    public func refresh() async {
        if let loadConnections = page.loadConnections { page.connections = loadConnections() }
        if let personal { await personal.refresh() }     // R4: rescans the posts folder too
        guard let load, !loading else { return }
        loading = true
        let snap = await load().carryingOver(snapshot)
        show(snap)
        page.noteFailures(snap.failed, now: now())
        loading = false
        noteHandledRequests()                             // questions answered elsewhere: Handled, with a History line
        settleQuickReplies()                              // the Brief's "Replied · 14:05" cards leave now
        recordHistory()
        reconcileActivitySelection()
        scheduleModelWork()
    }

    public func show(_ snap: AgentSnapshot) {
        if snapshot.t3Granted && !snap.t3Granted { endT3Reading() }
        snapshot = snap
        updateT3Reading()
    }

    private func reconcileActivitySelection() {
        guard t3Reading == nil, let id = selectedID, !rows.contains(where: { $0.id == id }) else { return }
        selectedID = rows.first?.id
    }

    func setDismissed(_ id: String, _ ts: Double) { dismissed[id] = ts }
    func setDoneMarks(_ marks: [String: Double]) { doneMarks = marks }

    // MARK: Actions

    /// Brings the app that hosts the agent to the front (T3 Code, its terminal, Claude, Codex); else opens its link.
    public func open(_ s: AgentStatus) {
        let host = s.host ?? s.parentID.flatMap { p in allItems.first { $0.id == p }?.host }
        // A T3 Code chat built from our local T3 reader opens straight on that chat; agent-supplied links ask via openURL.
        if s.source == .t3, let link = s.link, AgentLinks.isT3Thread(link) {
            openAppLink(link)
            notice = nil
            return
        }
        if let host {
            if let problem = openApp(host, s.pid) {
                if let link = s.link { openURL(link); notice = nil } else { notice = problem }
            } else {
                notice = nil
            }
            return
        }
        guard let link = s.link else { notice = "\(s.agent) gave no link to open."; return }
        openURL(link)
        notice = nil
    }

    /// Whether Open has somewhere to go.
    public func canOpen(_ s: AgentStatus) -> Bool {
        s.host != nil || s.link != nil || s.parentID.flatMap { p in allItems.first { $0.id == p }?.host } != nil
    }

    /// Done until the agent does more. Stored on this Mac, keyed by source and thread.
    public func markDone(_ s: AgentStatus) {
        let at = max(now(), s.ts).timeIntervalSince1970.rounded(.up)
        let list = rows
        let i = list.firstIndex { $0.id == s.id }
        doneMarks[s.doneKey] = at
        saveDone?(s.source, s.thread, Date(timeIntervalSince1970: at))
        recordHistory()                                   // Mark done writes its History line
        reselect(after: s.id, index: i)
        notice = "Marked done. It comes back if \(s.agent) does more."
    }

    /// Dismiss (E, or the card's pill): off Needs you and the Brief until the agent changes it, with Undo (the Agents
    /// page's bar and Z; on the Brief, its own Z). Email agents' questions too (7 December 2026).
    public func dismiss(_ s: AgentStatus) {
        if t3Reading?.parent.id == s.id { endT3Reading() }
        let list = rows
        let i = list.firstIndex { $0.id == s.id }
        let previous = dismissed[s.dismissKey]
        dismissed[s.dismissKey] = s.ts.timeIntervalSince1970
        // Old dismissals are forgotten after two days.
        let cutoff = now().timeIntervalSince1970 - 2 * 86_400
        dismissed = dismissed.filter { $0.value > cutoff }
        saveDismissed?(dismissed)
        reselect(after: s.id, index: i)
        notice = nil
        showUndo(AgentsUndo(kind: .dismiss, text: "Dismissed until \(s.agent) changes it.", key: s.dismissKey, requestID: nil,
                            wasUnviewed: false, opened: page.opened, serial: 0, previous: previous))
    }

    /// Dismiss on a Brief card (its pill or E): the same, and the Brief's Z undoes it.
    public func dismissFromBrief(_ s: AgentStatus) {
        dismiss(s)
        briefDismissed?(s)
    }

    /// Undo of a dismiss: the mark as it was before.
    func restoreDismissal(_ key: String, previous: Double?) {
        dismissed[key] = previous
        saveDismissed?(dismissed)
    }

    /// The Brief's Z after a Dismiss there: undoes it when it is still the last thing to undo.
    @discardableResult
    public func undoDismiss() -> Bool {
        guard page.undo?.kind == .dismiss else { return false }
        undoLast()
        return true
    }

    /// Off Needs you after a reply from here, without the Dismiss line (the reply bar says what happened).
    func dismissQuietly(_ s: AgentStatus) {
        dismissed[s.dismissKey] = s.ts.timeIntervalSince1970
        saveDismissed?(dismissed)
    }

    private func reselect(after id: String, index i: Int?) {
        guard selectedID == id else { return }
        let rest = rows
        selectedID = i.flatMap { rest.indices.contains($0) ? rest[$0].id : rest.last?.id }
    }

    // MARK: Keys

    /// Live key handler attached by the redesigned Agents feed view (`AgentsTab`), taking precedence over legacy
    /// `handlePage` only while the view is on screen (leaving all `AgentsPageTests` untouched).
    @ObservationIgnored public var feedKeyHandler: (@MainActor (ShellKey) -> Bool)?

    @discardableResult
    public func handle(_ key: ShellKey) -> Bool {
        if let feedKeyHandler, feedKeyHandler(key) { return true }
        // The page's keys first (agents, answers, Ask, follow-up, copy); D and X still act on the selected chat.
        if handlePage(key, single: page.single) { return true }
        let list = rows
        switch key {
        case .down, .char("j"): move(1, list)
        case .up, .char("k"): move(-1, list)
        case .enter, .char("o"): if let s = selected { open(s) }
        case .char("d"): if let s = selected, s.state != .done { markDone(s) }
        case .char("x"), .char("e"): if let s = selected { dismiss(s) }
        case .char("r"): Task { await refresh() }
        case .escape: selectedID = nil
        default: return false
        }
        return true
    }

    private func move(_ d: Int, _ list: [AgentStatus]) {
        guard !list.isEmpty else { return }
        let i = list.firstIndex { $0.id == selectedID }.map { min(max($0 + d, 0), list.count - 1) } ?? 0
        selectedID = list[i].id
    }

    var status: String {
        if let notice { return notice }
        if !hasSources { return "No agent sources yet · Settings → Agents" }
        let n = briefItems.count
        return n == 0 ? "Nothing waiting on you" : "\(n) waiting on you"
    }

    static let keyHints: [(String, String)] = FooterHints.agents

    // MARK: Fixtures

    /// Invented agents and projects for the fixture shell and screenshots.
    public static func fixtures(now: Date = Date(timeIntervalSince1970: 1_780_000_000), calendar: Calendar = .current) -> AgentsModel {
        let t = { (m: Double) in now.addingTimeInterval(-m * 60) }
        func a(_ id: String, _ source: AgentStatus.Source, _ agent: String, _ project: String, _ branch: String, _ line: String,
               _ state: AgentStatus.State, _ minutes: Double, detail: String? = nil, link: URL? = nil, pr: String? = nil) -> AgentStatus {
            var s = AgentStatus(id: id, source: source, thread: String(id.split(separator: ":").last ?? ""), agent: agent, project: project,
                                branch: branch, line: line, state: state, detail: detail, ts: t(minutes), link: link)
            s.pullRequest = pr
            return s
        }
        let items = [
            a("t3:a", .t3, "T3 Code", "garden-planner", "frost-dates", "Export the planting calendar", .needsYou, 4,
              detail: "Asks a question", link: AgentLinks.t3App),
            a("claude:s1", .claude, "Claude Code", "recipe-site", "print-styles", "Tidy the print stylesheet", .needsYou, 11,
              detail: "Waiting for approval"),
            a("drop:hermes:review", .drop, "Hermes", "Inbox", "", "Three reply drafts are ready for you to check", .needsYou, 22,
              detail: "Awaiting your review"),
            a("t3:b", .t3, "T3 Code", "recipe-site", "ci-timeouts", "Make the test run reliable", .stopped, 75, link: AgentLinks.t3App),
            a("codex:c1", .codex, "Codex", "garden-planner", "main", "Add the frost-date lookup", .running, 2),
            a("drop:hermes:news", .drop, "Hermes", "Reading", "", "Summarising this morning's newsletters", .running, 9),
            a("codex:c2", .codex, "Codex", "bird-log", "", "Count the spring arrivals", .unavailable, 40),
            a("t3:d", .t3, "T3 Code", "recipe-site", "print-styles", "Fix the print stylesheet", .replied, 48, link: AgentLinks.t3App, pr: "#42"),
            a("claude:s2", .claude, "Claude Code", "garden-planner", "seed-list", "Sort the seed list by sowing month", .replied, 95),
            a("drop:hermes:backup", .drop, "Hermes", "Home server", "", "Weekly backup check: all green", .done, 130),
        ]
        let shipped = [ShippedRepo(repo: "garden-planner", count: 4, last: "Show frost dates on the planting calendar", ts: t(30)),
                       ShippedRepo(repo: "recipe-site", count: 1, last: "Fix the print stylesheet", ts: t(48))]
        let m = AgentsModel(snapshot: AgentSnapshot(items: items, shipped: shipped, configured: true), now: { now }, calendar: calendar)
        m.selectedID = "t3:a"
        m.page.fixtureExchanges = AgentExchange.fixtures(now: now)
        m.page.fixtureViewed = ["fx-answer-0"]
        return m
    }
}
