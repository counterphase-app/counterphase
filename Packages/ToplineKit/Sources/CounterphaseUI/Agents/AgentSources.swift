// R2-D / R3-A Agents: what your agents are doing, read from places the user grants in Settings → Agents, all read-only
// and on this Mac:
//   T3 Code, Codex and Claude Code state (AgentReaders.swift), opened read-only with column allowlists;
//   a drop folder of JSONL status lines any agent or hook can append to (docs/briefs/counterphase-agents-dropfolder.md);
//   git repositories, read from their reflogs for "Shipped today" (no git process, no network).
// R3-A: a finished run is "Replied", never done. Done needs an explicit signal (archived, `finished`, Mark done).
// Attention first (owner, 3 December 2026, reversing "never message text"): rows carry the thread's real name, the
// agent's own question while it waits, and the last ~40 log lines for a one-line status summary. Helpers (subagents)
// name their parent; Open knows which app hosts the agent.

import AppKit
import CounterphaseAgentKit
import CounterphaseCore
import Foundation

/// Where Open takes the owner: the app that hosts the agent.
public enum AgentHost: Sendable, Hashable, Codable {
    case t3Code
    /// A terminal of unknown kind (a CLI session): the one running its process, else the first terminal open.
    case terminal
    /// Any other app, by bundle id.
    case app(String)

    public static let t3CodeBundle = "com.t3tools.t3code"
    public static let claudeBundle = "com.anthropic.claudefordesktop"
    public static let codexBundle = "com.openai.codex"
    /// Terminals in the order Open tries them when it cannot tell which one runs the agent.
    public static let terminals = ["com.mitchellh.ghostty", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.apple.Terminal"]

    public init(bundleID: String) {
        self = bundleID == Self.t3CodeBundle ? .t3Code : .app(bundleID)
    }

    public var bundleID: String? {
        switch self {
        case .t3Code: Self.t3CodeBundle
        case .terminal: nil
        case .app(let id): id
        }
    }

    /// "T3 Code", "Ghostty", "Terminal"; for the Open button's hover.
    public var name: String {
        switch self {
        case .t3Code: "T3 Code"
        case .terminal: "its terminal"
        case .app(let id): Self.knownNames[id] ?? id.split(separator: ".").last.map(String.init) ?? id
        }
    }

    static let knownNames: [String: String] = [
        claudeBundle: "Claude", codexBundle: "Codex", "com.mitchellh.ghostty": "Ghostty", "com.googlecode.iterm2": "iTerm",
        "dev.warp.Warp-Stable": "Warp", "com.apple.Terminal": "Terminal", "com.microsoft.VSCode": "Visual Studio Code",
        "com.todesktop.230313mzl4w4u92": "Cursor",
    ]
}

/// One agent thread or task, as last seen: its name, state, and (attention first) the agent's own question and the
/// end of its log.
public struct AgentStatus: Identifiable, Sendable, Hashable {
    public enum State: String, Sendable, Hashable, Codable, CaseIterable {
        /// A pending approval or question.
        case needsYou = "needs_you"
        /// A run failed: shown under Needs you as "Stopped".
        case stopped
        case running
        /// The turn ended and the thread is open: the agent answered, nobody said it is done.
        case replied
        /// Only on an explicit signal: archived, a drop-folder `finished`, or Mark done in Counterphase.
        case done
        /// The source could be read but its freshness or layout could not be trusted.
        case unavailable

        /// How a drop-folder line names it; a few common words are accepted.
        public init?(word: String) {
            switch word.lowercased().replacingOccurrences(of: "-", with: "_").replacingOccurrences(of: " ", with: "_") {
            case "needs_you", "waiting", "waiting_on_you", "blocked", "question", "input", "awaiting_review", "approval": self = .needsYou
            case "failed", "error", "stopped": self = .stopped
            case "running", "working", "started", "queued", "in_progress", "busy": self = .running
            case "idle", "replied", "answered", "interrupted", "cancelled", "ended": self = .replied
            case "finished", "done", "completed", "complete", "succeeded": self = .done
            default: return nil
            }
        }

        public var label: String {
            switch self {
            case .needsYou: "Needs you"
            case .stopped: "Stopped"
            case .running: "Running"
            case .replied: "Replied"
            case .done: "Done"
            case .unavailable: "Status unavailable"
            }
        }
    }

    /// Where a row came from; with `thread` it keys Mark done.
    public enum Source: String, Sendable, Hashable, Codable {
        case t3, codex, claude, drop
    }

    public var id: String
    public var source: Source
    /// The thread, session or drop-folder task id (without the source prefix).
    public var thread: String
    /// "T3 Code", "Codex", "Claude Code", "Hermes".
    public var agent: String
    public var project: String
    var projectRoot: String?
    public var branch: String
    /// One line: the thread title or the drop-folder line. Never message text.
    public var line: String
    public var state: State
    /// A fixed label under the line ("Asks a question", "Finished").
    public var detail: String
    public var ts: Date
    /// Where Open goes. Only the schemes in `AgentLinks.allowed`.
    public var link: URL?
    /// The pending request's id, when the source names one: a new request brings a dismissed row back.
    public var request: String?
    /// "#128" when the thread has a linked pull request.
    public var pullRequest: String?
    /// The line is a fixed label from a hook, so a reader's title for the same thread is better.
    public var hooked = false
    /// The agent's own question while it waits, verbatim and trimmed (at most 400 characters).
    public var question: String?
    /// The end of its log in plain lines ("Ran swift test", "Edited AgentsTab.swift"), newest last, at most 40.
    public var tail: [String] = []
    /// The one-line status the model wrote from `tail` (AgentsModel fills it from its cache).
    public var summary: String?
    /// The opening prompt, for a model-written title when the thread has none. Never shown as is beyond a short line.
    public var opening: String?
    /// The app that hosts it, for Open.
    public var host: AgentHost?
    /// A CLI session's process, to find the terminal that runs it.
    public var pid: Int32?
    /// For a helper (a subagent): its parent row's id.
    public var parentID: String?
    /// How an update was trusted when it was not signed ("Unsigned: trusted by its address"), shown on hover.
    public var trustNote: String?
    /// The short line Counterphase's on-Mac model wrote for a pushed request ("Approve the draft reply to the
    /// landlord"): it leads the row and the Brief card; the agent's own words stay in `question` (AgentPushBrief.swift).
    public var briefLine: String?
    /// "agent:request id" for a pushed request, the key its line is written under.
    public var lineKey: String?
    /// The working folder's own name (a worktree's "t3-…"): matches a Claude Code or Codex session to its T3 Code thread.
    public var folder: String?
    /// Agent questions (slice 2): every request it waits on, read in full, newest first. Empty when the source gives
    /// no structure (then `question` holds its words).
    public var requests: [AgentRequest] = []
    /// The model running this thread or task, when the source reports it (e.g. "claude-fable-5-2", "gemini-4-neon").
    public var model: String?
    /// A question guessed from the end of a finished turn (not confirmed by the source): shown as New, not Needs you
    /// (owner, 4 December 2026, decision 8). Kept through `with(_:)`.
    public var guess: String?
    /// The end of the agent's last message when its turn finished on it (at most 2,000 characters): what the model's
    /// ask check reads (AgentClosingAsk.swift). Nil while working, waiting at a tool step, or when the last word was the
    /// owner's.
    public var closing: String?
    /// The model read `closing` and said it asks the owner (owner, 7 December 2026): Needs you, not New.
    public var askConfirmed = false

    /// The chip for a finished turn that ends by asking (the rule's or the model's guess).
    public static let asksDetail = "Asks you"

    /// A message's end, kept for the ask check.
    public static func closingTail(_ text: String?) -> String? {
        guard let t = text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return String(String.UnicodeScalarView(t.unicodeScalars.suffix(AgentAskPrompt.maxInput)))
    }

    public var isHelper: Bool { parentID != nil }

    public init(id: String, source: Source = .drop, thread: String? = nil, agent: String, project: String, branch: String = "",
                line: String, state: State, detail: String? = nil, ts: Date, link: URL? = nil, request: String? = nil) {
        self.id = id; self.source = source; self.thread = thread ?? id; self.agent = agent; self.project = project; self.branch = branch
        self.line = line; self.state = state; self.detail = detail ?? Self.defaultDetail(state); self.ts = ts; self.link = link
        self.request = request
    }

    public static func defaultDetail(_ state: State) -> String {
        switch state {
        case .needsYou: "Waiting for you"
        case .stopped: "The run failed"
        case .running: "Working now"
        case .replied: "Finished"
        case .done: "Done"
        case .unavailable: "Status unavailable"
        }
    }

    /// The key Mark done is stored under: source and thread id.
    public var doneKey: String { source.rawValue + ":" + thread }

    /// What Dismiss remembers: the state's time, and the request when there is one.
    public var dismissKey: String { id + (request.map { "#" + $0 } ?? "") }

    /// The text Copy puts on the pasteboard: who, where, the line and the agent's question.
    public var copyText: String {
        [agent + (project.isEmpty ? "" : " · " + project) + (branch.isEmpty ? "" : " · " + branch), line, question, link?.absoluteString]
            .compactMap { $0 }.joined(separator: "\n")
    }
}

/// Short human names for model ids (7 December 2026): "claude-opus-5-5" → "Opus 5.5", "gpt-6.2-sol" → "GPT-6.2 Sol",
/// "gemini-4-neon" → "Gemini 4 Neon". Dates, provider prefixes ("us.anthropic.", "openai/"), version suffixes
/// ("-v1:0") and context tags ("[1m]") are dropped; an unknown id is tidied (words capitalised), never shown raw.
public enum AgentModelFormat {
    static let families: Set<String> = ["opus", "sonnet", "haiku", "fable", "instant"]

    public static func display(_ raw: String?) -> String? {
        guard let raw else { return nil }
        var base = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty, !base.hasPrefix("<") else { return nil }
        if let slash = base.lastIndex(of: "/") { base = String(base[base.index(after: slash)...]) }
        if let r = base.range(of: "anthropic.", options: .backwards) { base = String(base[r.upperBound...]) }
        base = base.replacingOccurrences(of: #"\[[^\]]*\]$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"-v\d+(?::\d+)?$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"@\d{8}$"#, with: "", options: .regularExpression)
        let parts = base.split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init)
        guard !parts.isEmpty else { return nil }

        var out: [String] = []
        var i = 0
        while i < parts.count {
            let p = parts[i]
            let lower = p.lowercased()
            if p.count == 8, p.allSatisfy(\.isNumber) { i += 1; continue }                  // a date
            if lower == "latest" || lower == "preview" && i == parts.count - 1 { i += 1; continue }
            // "claude-opus-5-5": the family names it; "Claude" stays for old ids ("claude-3-5-sonnet").
            if lower == "claude", i + 1 < parts.count, families.contains(parts[i + 1].lowercased()) { i += 1; continue }
            if p.allSatisfy(\.isNumber), i + 1 < parts.count, parts[i + 1].allSatisfy(\.isNumber), parts[i + 1].count <= 2 {
                out.append("\(p).\(parts[i + 1])")
                i += 2
                continue
            }
            switch lower {
            case "gpt": out.append("GPT")
            case "o1", "o3", "o4": out.append(lower)
            default:
                // A lower-case word is capitalised ("neon" → "Neon", "qwen3" → "Qwen3"); "4o", "30B" and mixed case stay.
                if let f = p.first, f.isLetter, p == lower { out.append(f.uppercased() + p.dropFirst()) } else { out.append(p) }
            }
            i += 1
        }
        let joined = out.joined(separator: " ").replacingOccurrences(of: "GPT ", with: "GPT-")
        return joined.isEmpty ? nil : joined
    }
}

extension AgentStatus {

    /// "topline-app · reader-fix": the repository and a branch people named. Worktree hash names are never shown.
    public var place: String {
        let p = AgentWorkspace.isMachineName(project) ? "" : project
        let b = AgentWorkspace.isMachineName(branch) ? "" : branch
        return [p, b].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// The model's short name ("Opus 5.5"), when the source reported one.
    public var modelName: String? { AgentModelFormat.display(model) }

    /// Which agent, and on which model: "Claude Code · Opus 5.5". Leads every place a session appears (7 December 2026).
    public var who: String { [agent, modelName ?? ""].filter { !$0.isEmpty }.joined(separator: " · ") }

    /// The name to show: the model's short line for a request, else the title, else the start of the opening prompt,
    /// else where it worked ("Chat in Homelab").
    public var title: String {
        if let b = briefLine?.trimmingCharacters(in: .whitespaces), !b.isEmpty { return b }
        return ownTitle
    }

    /// Metadata safe to keep in History. An untitled thread's opening prompt stays in its source.
    var historyChatTitle: String {
        let title = line.trimmingCharacters(in: .whitespacesAndNewlines)
        return Self.isPlaceholderTitle(title) ? "Untitled chat" : title
    }

    /// The thread's own title (a chat's name), without the model's line.
    public var ownTitle: String {
        let t = line.trimmingCharacters(in: .whitespaces)
        if !Self.isPlaceholderTitle(t) { return t }
        if let o = opening?.split(whereSeparator: \.isNewline).first {
            return AgentQuestion.clip(String(o), 70)
        }
        // No name and no prompt: where it works ("Chat in Homelab", "Chat in your home folder"), never a machine,
        // user or tab name, and never "Untitled" (7 December 2026).
        let w = whereLabel
        if w == Self.homeFolderLabel { return "Chat in your home folder" }
        if !w.isEmpty { return "Chat in " + (w.components(separatedBy: " · ").first ?? w) }
        return agent.isEmpty ? "Chat" : agent + " chat"
    }

    /// Neither a written title nor an opening prompt: `ownTitle` is only where it worked.
    public var isUntitled: Bool { Self.isPlaceholderTitle(line.trimmingCharacters(in: .whitespaces)) && opening == nil }

    static let homeFolderLabel = "Home folder"

    /// Where it worked, for a session's line: "repo · branch", else the working folder's own name, else "Home folder"
    /// when it ran in the owner's home folder; never the owner's user or host name (e.g. "Untitled · alex"),
    /// never "Users". "" when nothing says.
    public var whereLabel: String { Self.whereLabel(project: project, branch: branch, folder: folder, root: projectRoot) }

    static func whereLabel(project: String, branch: String, folder: String?, root: String?,
                           home: String = NSHomeDirectory(), owner: Set<String> = AgentWorkspace.ownerNames) -> String {
        func usable(_ s: String?) -> String? {
            guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty, t != "/", t.lowercased() != "users",
                  !AgentWorkspace.isMachineName(t, owner: owner) else { return nil }
            return t
        }
        let homePath = URL(fileURLWithPath: home).standardizedFileURL.path
        let rootPath = root.map { URL(fileURLWithPath: $0).standardizedFileURL.path }
        if rootPath != homePath, let p = usable(project) {
            return [p, usable(branch) ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        }
        if rootPath != homePath, let f = usable(folder) ?? usable(rootPath.map { URL(fileURLWithPath: $0).lastPathComponent }) { return f }
        // The home folder: its path, or the owner's own name (or "Users", its parent) standing in for it.
        let homeName = URL(fileURLWithPath: homePath).lastPathComponent.lowercased()
        let names = [project, folder ?? ""].map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        if rootPath == homePath || names.contains(homeName) || names.contains("users") {
            return homeFolderLabel
        }
        return ""
    }

    /// The row has no title of its own (a model may write one from the opening prompt).
    public var needsTitle: Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        return (Self.isPlaceholderTitle(t) || hooked) && opening != nil
    }

    /// Words that are not a chat's name: empty, "(untitled)", a machine name, or a state word a tool put in the title
    /// slot ("Replied", "Finished"): the opening prompt or a written title is shown instead (7 December 2026).
    public static func isPlaceholderTitle(_ title: String) -> Bool {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty || t == "(untitled)" || AgentWorkspace.isMachineName(t) || AgentWorkspace.isDefaultTabTitle(t) { return true }
        // One lower-case word and a number ("alex-74", "session-3"): a name a tool counted, not a title.
        if t.range(of: #"^[a-z][a-z0-9._]{2,}[-_ ]\d{1,4}$"#, options: .regularExpression) != nil { return true }
        return stateWords.contains(t.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".!")))
    }

    static let stateWords: Set<String> = ["replied", "finished", "done", "completed", "complete", "working", "running", "stopped",
                                          "needs you", "asks you", "waiting", "waiting for you", "idle", "busy", "status unavailable",
                                          "untitled", "new chat", "new thread"]

    /// The last log line, plain.
    public var lastActivity: String? { tail.last }

    /// A stable digest of the log tail (FNV-1a), so a summary is written only when the tail changed.
    public var tailDigest: String {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for b in tail.joined(separator: "\n").utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }
        return String(h, radix: 16)
    }

    /// Empty fields filled from another row about the same thread (a reader's names and log, a push's state).
    mutating func fill(from r: AgentStatus) {
        if hooked && !r.hooked { line = r.line; hooked = false }
        if project.isEmpty || AgentWorkspace.isMachineName(project) { if !r.project.isEmpty { project = r.project } }
        if branch.isEmpty { branch = r.branch }
        link = link ?? r.link
        pullRequest = pullRequest ?? r.pullRequest
        if tail.isEmpty { tail = r.tail }
        opening = opening ?? r.opening
        host = host ?? r.host
        pid = pid ?? r.pid
        parentID = parentID ?? r.parentID
        folder = folder ?? r.folder
        if state == .needsYou {
            question = question ?? r.question
            if requests.isEmpty { requests = r.requests }
        }
        guess = guess ?? r.guess
        closing = closing ?? r.closing
        model = model ?? r.model
        // A hook's bare "waiting for approval" gives way to the reader's tool step, which says what it wants.
        if state == .needsYou, let mine = requests.first, mine.kind == .approval, (mine.approval?.prompt ?? "").isEmpty,
           let theirs = r.requests.first(where: { $0.kind == .approval && !($0.approval?.prompt ?? "").isEmpty }) {
            requests[0].approval = theirs.approval
            question = requests[0].headline
        }
    }

    /// The same status in another state, with that state's label.
    func with(_ state: State, detail: String? = nil) -> AgentStatus {
        var s = self
        s.state = state
        s.detail = detail ?? Self.defaultDetail(state)
        if state != .needsYou { s.question = nil; s.requests = [] }
        return s
    }
}

/// Commits made today in one repository.
public struct ShippedRepo: Identifiable, Sendable, Hashable {
    public var repo: String
    public var count: Int
    /// The latest commit's subject.
    public var last: String
    public var ts: Date
    public var id: String { repo }
}

public enum AgentLinks {
    /// Links an agent may hand us: https, and the coding and notes apps' own schemes (the same list as posts,
    /// `AgentPostLinks.schemes`). Plain http and anything else are dropped rather than opened.
    public static var allowed: Set<String> { AgentPostLinks.schemes }

    public static func link(_ text: String?) -> URL? {
        guard let text else { return nil }
        return AgentPostLinks.allowed(text)
    }

    /// T3 Code opens on `t3code://app`.
    public static let t3App = URL(string: "t3code://app")!

    /// One T3 Code chat: `t3code://threads/<environment>/<thread>` (T3 Code's own prompt-link route, checked against
    /// 0.1.13 on 4 December 2026). Each id is one path segment, so `/` and `%` are escaped.
    public static func t3Thread(environment: String, thread: String) -> URL? {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/%")
        guard !environment.isEmpty, !thread.isEmpty,
              let e = environment.addingPercentEncoding(withAllowedCharacters: allowed),
              let t = thread.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return URL(string: "t3code://threads/\(e)/\(t)")
    }

    /// Whether a link is one of T3 Code's own chat links (`t3code://threads/<env>/<id>`, no query or fragment).
    public static func isT3Thread(_ url: URL) -> Bool {
        LinkPolicy.allowsT3Thread(url)
    }

    /// What we call the app behind a scheme when macOS cannot name it.
    static func knownApp(_ scheme: String) -> String? {
        switch scheme {
        case "t3code": "T3 Code"
        case "vscode": "Visual Studio Code"
        case "cursor": "Cursor"
        case "obsidian": "Obsidian"
        default: nil
        }
    }
}

/// Opens an agent's link. https opens in the browser at once; any other allowed scheme (shape-allow-listed by
/// `LinkPolicy`) shows the full URL and asks the owner every time before opening.
@MainActor
public struct AgentLinkOpener {
    public static let confirmedKey = "agentLinks.confirmed"

    /// Kept for source compatibility; non-https links always ask and never cache confirmations.
    var defaults: UserDefaults
    /// The app macOS would open the link with, by name; nil when none would.
    var appName: (URL) -> String?
    /// (app name, full link) → the owner said open.
    var confirm: (String, URL) -> Bool
    var opener: (URL) -> Void

    public init(defaults: UserDefaults = .standard, appName: ((URL) -> String?)? = nil, confirm: ((String, URL) -> Bool)? = nil,
                opener: ((URL) -> Void)? = nil) {
        self.defaults = defaults
        self.appName = appName ?? Self.handlerName
        self.confirm = confirm ?? Self.ask
        self.opener = opener ?? { SafeOpen.open($0, provenance: .agent, confirm: { _, _ in true }) }
    }

    /// The app's own `openURL`.
    public static func open(_ url: URL) { _ = AgentLinkOpener().open(url) }

    /// True when the link was opened.
    @discardableResult
    public func open(_ url: URL) -> Bool {
        guard let safe = LinkPolicy.allows(url.absoluteString, provenance: .agent),
              let scheme = safe.scheme?.lowercased() else { return false }
        if scheme == "https" { opener(safe); return true }
        guard let app = appName(safe) else { return false }
        guard confirm(app, safe) else { return false }
        opener(safe)
        return true
    }

    static func handlerName(_ url: URL) -> String? {
        guard let app = NSWorkspace.shared.urlForApplication(toOpen: url) else { return nil }
        let bundle = Bundle(url: app)
        let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
            ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
            ?? app.deletingPathExtension().lastPathComponent
        return name.isEmpty ? AgentLinks.knownApp(url.scheme?.lowercased() ?? "") : name
    }

    static func ask(_ app: String, _ url: URL) -> Bool {
        let alert = NSAlert()
        alert.messageText = "Open in \(app)?"
        alert.informativeText = "An agent's link wants to open \(app):\n\n\(url.absoluteString)\n\nCounterphase asks every time for non-HTTPS links."
        alert.addButton(withTitle: "Open")
        alert.addButton(withTitle: "Cancel")
        return alert.runModal() == .alertFirstButtonReturn
    }
}

// MARK: - Dates

enum AgentDates {
    nonisolated(unsafe) static let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) static let plain = ISO8601DateFormatter()
    static let lock = NSLock()

    /// ISO 8601 with or without fractional seconds (a missing zone is read as UTC), or seconds since 1970
    /// (milliseconds are recognised).
    static func parse(_ value: Any?) -> Date? {
        switch value {
        case let n as NSNumber: return Date(timeIntervalSince1970: n.doubleValue > 1e11 ? n.doubleValue / 1000 : n.doubleValue)
        case let n as Int: return parse(NSNumber(value: n))
        case let n as Int64: return parse(NSNumber(value: n))
        case let n as Double: return parse(NSNumber(value: n))
        case let s as String:
            if let d = Double(s) { return parse(NSNumber(value: d)) }
            let zoned = s.hasSuffix("Z") || s.range(of: #"[+-]\d\d:?\d\d$"#, options: .regularExpression) != nil ? s : s + "Z"
            return lock.withLock { fractional.date(from: zoned) ?? plain.date(from: zoned) }
        default: return nil
        }
    }

    static func iso(_ date: Date) -> String { lock.withLock { plain.string(from: date) } }
}

// MARK: - Drop folder

/// Reads `*.jsonl` files in a folder. Each line is one status; a later line for the same agent and task replaces an
/// earlier one. Unreadable lines are counted and skipped. Only the last 256 KB of each file is read.
public enum AgentDropFolder {
    public static let tailBytes = 256 * 1024

    public struct Result: Sendable, Hashable {
        public var items: [AgentStatus]
        public var skipped: Int
    }

    public static func read(folder: URL) throws -> Result {
        let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])
            .filter { $0.pathExtension.lowercased() == "jsonl" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        var latest: [String: AgentStatus] = [:]
        var skipped = 0
        for file in files.prefix(50) {
            let r = parse(AgentFiles.tail(file, bytes: tailBytes), file: file.deletingPathExtension().lastPathComponent)
            skipped += r.skipped
            for item in r.items where (latest[item.id]?.ts ?? .distantPast) <= item.ts { latest[item.id] = item }
        }
        return Result(items: latest.values.sorted { $0.ts > $1.ts }, skipped: skipped)
    }

    /// One file's lines. `file` names the agent when a line does not.
    public static func parse(_ text: String, file: String) -> Result {
        var latest: [String: AgentStatus] = [:]
        var skipped = 0
        for raw in text.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty else { continue }
            guard let item = status(line, file: file) else { skipped += 1; continue }
            if (latest[item.id]?.ts ?? .distantPast) <= item.ts { latest[item.id] = item }
        }
        return Result(items: latest.values.sorted { $0.ts > $1.ts }, skipped: skipped)
    }

    /// Hooks name the agent they report for; their sessions then merge with the direct reader's rows.
    static let hookSources: [String: (AgentStatus.Source, String)] = [
        "claude-code": (.claude, "Claude Code"), "claude": (.claude, "Claude Code"),
        "codex": (.codex, "Codex"), "t3": (.t3, "T3 Code"), "t3code": (.t3, "T3 Code"),
    ]

    /// Fixed labels for a line that has none (hook lines carry no text).
    static func label(_ state: AgentStatus.State, kind: String) -> String {
        switch (state, kind) {
        case (.needsYou, "question"): "Asks you a question"
        case (.needsYou, "review"): "Ready for your review"
        case (.needsYou, _): "Waiting for your approval"
        case (.stopped, _): "Stopped"
        case (.running, _): "Working"
        case (.replied, _): "Replied"
        case (.done, _): "Finished"
        case (.unavailable, _): "Status unavailable"
        }
    }

    static func status(_ line: String, file: String) -> AgentStatus? {
        guard let obj = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any],
              let stateWord = obj["state"] as? String, let state = AgentStatus.State(word: stateWord),
              let ts = AgentDates.parse(obj["ts"]) else { return nil }
        func s(_ k: String, max: Int) -> String {
            let v: String = switch obj[k] { case let x as String: x; case let n as NSNumber: n.stringValue; default: "" }
            return String(v.split(whereSeparator: \.isNewline).joined(separator: " ").prefix(max)).trimmingCharacters(in: .whitespaces)
        }
        let hook = hookSources[s("source", max: 20).lowercased()]
        let agent = hook?.1 ?? (s("agent", max: 40).isEmpty ? file : s("agent", max: 40))
        let word = stateWord.lowercased().replacingOccurrences(of: "-", with: "_")
        let kind = word == "awaiting_review" ? "review" : word == "question" ? "question" : s("kind", max: 20).lowercased()
        let fixed = label(state, kind: kind)
        let text = s("line", max: 200).isEmpty ? (s("title", max: 200).isEmpty ? (hook != nil ? fixed : "") : s("title", max: 200)) : s("line", max: 200)
        guard !text.isEmpty else { return nil }
        let task = [s("task", max: 120), s("id", max: 120), s("session", max: 120)].first { !$0.isEmpty } ?? text
        let request = s("request", max: 120)
        let detail: String = switch state {
        case .needsYou: kind == "question" ? "Asks a question" : kind == "review" ? "Awaiting your review" : kind == "approval" ? "Waiting for approval" : "Waiting for you"
        case .replied where word == "interrupted" || word == "cancelled": "Stopped early"
        default: AgentStatus.defaultDetail(state)
        }
        let id = hook.map { "\($0.0.rawValue):\(task)" } ?? "drop:\(agent.lowercased()):\(task)"
        var out = AgentStatus(id: id, source: hook?.0 ?? .drop, thread: task, agent: agent, project: s("project", max: 60),
                              branch: s("branch", max: 80), line: text, state: state, detail: detail, ts: ts,
                              link: AgentLinks.link(obj["url"] as? String), request: request.isEmpty ? nil : request)
        out.hooked = hook != nil && s("line", max: 200).isEmpty && s("title", max: 200).isEmpty
        return out
    }
}

/// Reading the end (or the start) of a file without loading all of it.
enum AgentFiles {
    static func tail(_ url: URL, bytes: Int) -> String { AgentTranscripts.tail(url, bytes: bytes) }

    /// The first `bytes`, up to the last whole line.
    static func head(_ url: URL, bytes: Int) -> String {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? handle.close() }
        var text = String(decoding: (try? handle.read(upToCount: bytes)) ?? Data(), as: UTF8.self)
        if text.utf8.count >= bytes, let nl = text.lastIndex(of: "\n") { text = String(text[..<nl]) }
        return text
    }
}

/// Log lines as people read them.
enum AgentLogLines {
    /// One line, whitespace collapsed, at most `max` code points.
    static func one(_ s: String, max: Int = 160) -> String {
        let flat = s.split(whereSeparator: { $0.isNewline || $0 == "\t" }).map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }.joined(separator: " ")
        return AgentQuestion.clip(flat, max)
    }

    /// "Ran swift test", "Edited AgentsTab.swift", "Read README.md" from a tool's name and input.
    static func tool(_ name: String, _ input: [String: Any]) -> String {
        let file = (input["file_path"] as? String ?? input["path"] as? String).map { ($0 as NSString).lastPathComponent }
        switch name {
        case "Bash", "shell", "exec_command", "local_shell": return "Ran " + one(input["command"] as? String ?? (input["cmd"] as? String) ?? "a command", max: 100)
        case "Edit", "MultiEdit", "apply_patch": return "Edited " + (file ?? "files")
        case "Write": return "Wrote " + (file ?? "a file")
        case "Read": return "Read " + (file ?? "a file")
        case "Grep", "Glob": return "Searched for " + one(input["pattern"] as? String ?? "files", max: 60)
        case "Agent", "Task": return "Started a helper: " + one(input["description"] as? String ?? "", max: 80)
        case "WebFetch", "WebSearch": return "Looked something up online"
        default: return "Used " + name
        }
    }
}

// MARK: - Git, shipped today

/// Today's commits from a repository's reflogs (`.git/logs/HEAD` and each worktree's). Reflogs record commits made on
/// this Mac, which is what "shipped today" means here; nothing runs `git` and nothing is fetched.
public enum GitShipped {
    public static func read(repo: URL, since midnight: Date) -> ShippedRepo? {
        guard let gitDir = gitDirectory(repo) else { return nil }
        var logs = [gitDir.appending(path: "logs/HEAD")]
        if let worktrees = try? FileManager.default.contentsOfDirectory(at: gitDir.appending(path: "worktrees"), includingPropertiesForKeys: nil) {
            logs += worktrees.map { $0.appending(path: "logs/HEAD") }
        }
        var seen: [String: (Date, String)] = [:]
        for log in logs {
            guard let text = try? String(contentsOf: log, encoding: .utf8) else { continue }
            for e in entries(text) where e.ts >= midnight { seen[e.sha] = (e.ts, e.subject) }
        }
        guard let latest = seen.values.max(by: { $0.0 < $1.0 }) else { return nil }
        return ShippedRepo(repo: repo.lastPathComponent, count: seen.count, last: String(latest.1.prefix(120)), ts: latest.0)
    }

    /// `.git` as a folder. A worktree's `.git` file points elsewhere; that path is outside what the user granted, so
    /// it is used only when readable.
    static func gitDirectory(_ repo: URL) -> URL? {
        let dot = repo.appending(path: ".git")
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: dot.path, isDirectory: &isDir) else { return nil }
        if isDir.boolValue { return dot }
        guard let text = try? String(contentsOf: dot, encoding: .utf8), text.hasPrefix("gitdir:") else { return nil }
        let path = text.dropFirst(7).trimmingCharacters(in: .whitespacesAndNewlines)
        let url = path.hasPrefix("/") ? URL(fileURLWithPath: path) : repo.appending(path: path)
        return FileManager.default.isReadableFile(atPath: url.appending(path: "logs/HEAD").path) ? url : nil
    }

    struct Entry: Hashable { var sha: String; var ts: Date; var subject: String }

    /// Reflog lines `<old> <new> <name> <email> <unix> <tz>\t<message>`; only new commits count (not merges,
    /// checkouts, resets or T3 checkpoints).
    static func entries(_ text: String) -> [Entry] {
        text.split(whereSeparator: \.isNewline).compactMap { line in
            guard let tab = line.firstIndex(of: "\t") else { return nil }
            let head = line[..<tab].split(separator: " ")
            let message = String(line[line.index(after: tab)...])
            guard head.count >= 4, let unix = Double(head[head.count - 2]) else { return nil }
            let kinds = ["commit: ", "commit (initial): ", "commit (amend): "]
            guard let kind = kinds.first(where: { message.hasPrefix($0) }) else { return nil }
            let subject = String(message.dropFirst(kind.count))
            if subject.lowercased().contains("t3 checkpoint") { return nil }
            return Entry(sha: String(head[1]), ts: Date(timeIntervalSince1970: unix), subject: subject)
        }
    }
}

extension AgentStatus {
    /// Noise cancellation for a coding agent's status: needs you and stopped runs reach the Brief; running and
    /// answered turns stay quiet in the Agents tab; done is shown there as Done. The reason is for hover.
    public var noise: NoiseVerdict {
        switch state {
        case .needsYou:
            let approval = (detail + " " + line).lowercased().contains("approv")
            return NoiseVerdict(.needsYou, approval ? "Needs you: asks for approval" : "Needs you: waiting on your answer", basis: .fields)
        case .stopped: return NoiseVerdict(.alert, "Alert: run failed", basis: .fields)
        case .done: return NoiseVerdict(.done, "Done", basis: .fields)
        case .running: return NoiseVerdict(.held, "Quiet: still working", basis: .fields)
        case .replied: return NoiseVerdict(.held, "Quiet: finished", basis: .fields)
        case .unavailable: return NoiseVerdict(.held, "Quiet: status unavailable", basis: .fields)
        }
    }
}
