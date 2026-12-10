// Headless CLI runner client bridge (Slice 2, 9 December 2026;
// docs/proposals/2026-12-09-agents-pane-redesign-fable.md §3.2-3.5).
//
// Talks to the embedded unsandboxed `CounterphaseRunner.xpc` over `NSXPCConnection` using only the typed JSON wire
// contract from `CounterphaseRunnerKit` (`CounterphaseRunnerProtocol` / `CounterphaseRunnerClientProtocol`).
// Preserves all 13 security invariants:
// - Lazy XPC connection: zero XPC spin-up at launch; connects only when checking availability or starting/controlling a run.
// - Never sends flags, executable paths, environment variables, or CLI session IDs over XPC.
// - Respects `FolderPolicy` on the app side for UX and leaves authoritative grant persistence and `CFUserNotificationDisplayAlert`
//   prompts exclusively in the runner.
// - Coalesces rapid streamed `RunEvent` updates so SwiftUI stays comfortably under 16 ms per frame.

import AppKit
import Foundation
import Observation
import CounterphaseCore
import CounterphaseRunnerKit

// MARK: - XPC Service Identity

public enum AgentCLIRunnerXPC {
    /// Bundle identifier of `CounterphaseRunner.xpc` embedded in `Contents/XPCServices/`.
    public static let serviceName = "dev.mpuricelli.counterphase.runner"
}

// MARK: - CLI Agent & Mode Types

/// Local coding CLIs surfaced in the Agents tab's headless runner UI.
public enum AgentCLIAgent: String, Codable, Sendable, CaseIterable, Hashable, Identifiable {
    case claudeCode = "claude-code"
    case codex = "codex"
    case antigravity = "antigravity"

    public var id: String { rawValue }

    public var knownAgent: KnownAgent {
        switch self {
        case .claudeCode: .claudeCode
        case .codex: .codex
        case .antigravity: .antigravity
        }
    }

    /// The row key in `AgentsModel` (`AgentConnections.key(title)`).
    public var agentKey: String { knownAgent.key }

    public var displayName: String { knownAgent.title }

    public var executableName: String {
        switch self {
        case .claudeCode: "claude"
        case .codex: "codex"
        case .antigravity: "agy"
        }
    }

    /// Corresponding `CounterphaseRunnerKit.RunAgent`, supported by `CounterphaseRunner.xpc`.
    public var runAgent: RunAgent? {
        switch self {
        case .claudeCode: .claudeCode
        case .codex: .codex
        case .antigravity: .antigravity
        }
    }

    public init?(agentKey: String) {
        guard let match = Self.allCases.first(where: { $0.agentKey == agentKey }) else { return nil }
        self = match
    }

    public init(_ runAgent: RunAgent) {
        switch runAgent {
        case .claudeCode: self = .claudeCode
        case .codex: self = .codex
        case .antigravity: self = .antigravity
        }
    }
}

/// Permission mode for a headless CLI run. Defaults to Look only (proposal §8 decision 3).
public enum AgentCLIMode: String, Codable, Sendable, CaseIterable, Hashable, Identifiable {
    case lookOnly
    case canEdit

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .lookOnly: "Look only"
        case .canEdit: "Can edit"
        }
    }

    public var symbol: String {
        switch self {
        case .lookOnly: "eye"
        case .canEdit: "pencil"
        }
    }

    public var help: String {
        switch self {
        case .lookOnly: "Read and search only. Edits and unapproved commands are denied."
        case .canEdit: "Allows edits inside the chosen folder (requires Can edit approval in the runner's prompt)."
        }
    }

    /// What the mode means for one CLI, in plain words: Look only runs Claude Code and Antigravity in plan mode, so a
    /// casual prompt can get a plan-mode reply; Codex runs in its read-only sandbox.
    public func help(for agent: AgentCLIAgent) -> String {
        switch (self, agent) {
        case (.lookOnly, .claudeCode), (.lookOnly, .antigravity):
            "Look only: \(agent.displayName) runs in plan mode. It reads, searches and proposes, and changes nothing. Choose Can edit to let it make changes."
        case (.lookOnly, .codex):
            "Look only: Codex runs in its read-only sandbox. It reads and searches, and changes nothing. Choose Can edit to let it make changes."
        case (.canEdit, .codex):
            "Can edit: Codex may edit files inside the chosen folder (workspace-write sandbox). Your first Can edit run asks for approval."
        case (.canEdit, _):
            "Can edit: \(agent.displayName) may edit files inside the chosen folder. Your first Can edit run asks for approval."
        }
    }

    public var runMode: RunMode {
        switch self {
        case .lookOnly: .readOnly
        case .canEdit: .full
        }
    }
}

/// Whether the coding agent's composer runs headlessly here or hands off to the agent's app/terminal link.
public enum AgentCLISendChannel: String, Codable, Sendable, CaseIterable, Hashable {
    case cli
    case handoff

    public var title: String {
        switch self {
        case .cli: "Run here"
        case .handoff: "Open app"
        }
    }
}

// MARK: - Approved Project Folders (App-side Picker List)

/// A project folder the user chose in Counterphase (validated against `FolderPolicy`).
/// Note: The authoritative grant store (`approved-folders.json`) and system grant dialog remain exclusively owned
/// by `CounterphaseRunner.xpc` (invariants 8 and 9).
public struct AgentCLIFolder: Codable, Sendable, Hashable, Identifiable {
    public var path: String
    public var id: String { path }

    public init(path: String) { self.path = path }

    public var name: String {
        let component = (path as NSString).lastPathComponent
        return component.isEmpty ? path : component
    }

    public func displayPath(home: String) -> String {
        let prefix = home.hasSuffix("/") ? home : home + "/"
        if path.hasPrefix(prefix) { return "~/" + path.dropFirst(prefix.count) }
        return path
    }
}

// MARK: - Live Run Model

/// One calm step in a headless run's progress list (consecutive reads/searches fold cleanly).
public struct AgentCLIStep: Sendable, Hashable, Identifiable {
    public var id: UUID
    public var kind: StepKind
    /// Plain description ("BriefTests.swift", "@media print", "swift test").
    public var what: String
    /// Short bounded hover target from the runner (never tool output).
    public var raw: String?
    /// Number of consecutive steps merged into this line.
    public var count: Int
    public var timestamp: Date
    public var denied: Bool

    public init(id: UUID = UUID(), kind: StepKind, what: String, raw: String? = nil, count: Int = 1,
                timestamp: Date = Date(), denied: Bool = false) {
        self.id = id
        self.kind = kind
        self.what = what
        self.raw = raw
        self.count = count
        self.timestamp = timestamp
        self.denied = denied
    }

    /// Plain-English line shown in the progress card and status pill.
    public var displayLine: String {
        if denied { return "Not allowed: \(what)" }
        switch kind {
        case .read:
            return count > 1 ? "Read \(count) files" : "Read \(what)"
        case .search:
            return count > 1 ? "Searched \(count) times" : "Searched for \(what)"
        case .edit:
            return count > 1 ? "Edited \(count) files" : "Edited \(what)"
        case .run:
            return "Ran \(what)"
        case .web:
            return "Checked \(what)"
        case .tool:
            return what
        }
    }

    /// Present-participle phrasing for the live status pill while active.
    public var activeLine: String {
        if denied { return "Step denied" }
        switch kind {
        case .read: return count > 1 ? "Reading files (\(count))" : "Reading \(what)"
        case .search: return "Searching \(what)"
        case .edit: return "Editing \(what)"
        case .run: return "Running \(what)"
        case .web: return "Checking \(what)"
        case .tool: return what
        }
    }
}

public enum AgentCLIRunStatus: Sendable, Hashable {
    case starting
    case thinking
    case working(String)
    case finished
    case failed(String)
    case cancelled
    case timedOut

    public var isActive: Bool {
        switch self {
        case .starting, .thinking, .working: true
        case .finished, .failed, .cancelled, .timedOut: false
        }
    }

    public var isTerminal: Bool { !isActive }
}

/// Observable value representing one headless CLI run in an agent's timeline.
public struct AgentCLIRun: Sendable, Hashable, Identifiable {
    public static let maxSteps = 200

    public var id: UUID
    public var agent: AgentCLIAgent
    public var folder: String
    public var mode: AgentCLIMode
    public var prompt: String
    public var attachmentNames: [String]
    public var status: AgentCLIRunStatus
    public var sessionID: String?
    public var modelName: String?
    public var steps: [AgentCLIStep]
    public var deniedSteps: [String]
    /// Streamed assistant text (rendered as Markdown in the run card).
    public var output: String
    public var startedAt: Date
    public var finishedAt: Date?
    public var durationSeconds: Int?
    public var costUSD: Double?
    public var changedFiles: Int?
    public var unread: Bool
    public var archived: Bool
    /// Why it failed, when the runner could tell (a fixed reason, never the CLI's own words).
    public var failure: RunFailure?

    public init(id: UUID = UUID(), agent: AgentCLIAgent, folder: String, mode: AgentCLIMode = .lookOnly,
                prompt: String, attachmentNames: [String] = [], status: AgentCLIRunStatus = .starting,
                sessionID: String? = nil, modelName: String? = nil, steps: [AgentCLIStep] = [],
                deniedSteps: [String] = [], output: String = "", startedAt: Date = Date(),
                finishedAt: Date? = nil, durationSeconds: Int? = nil, costUSD: Double? = nil,
                changedFiles: Int? = nil, unread: Bool = false, archived: Bool = false) {
        self.id = id
        self.agent = agent
        self.folder = folder
        self.mode = mode
        self.prompt = prompt
        self.attachmentNames = attachmentNames
        self.status = status
        self.sessionID = sessionID
        self.modelName = modelName
        self.steps = steps
        self.deniedSteps = deniedSteps
        self.output = output
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.durationSeconds = durationSeconds
        self.costUSD = costUSD
        self.changedFiles = changedFiles
        self.unread = unread
        self.archived = archived
    }

    public var agentKey: String { agent.agentKey }
    public var isActive: Bool { status.isActive }
    public var folderName: String { AgentCLIFolder(path: folder).name }

    /// Whether "Continue in Terminal" can resume this run via the runner's safe `resume.command`.
    public var canResumeInTerminal: Bool { sessionID != nil }

    public var errorMessage: String? {
        switch status {
        case .failed(let message): message
        case .timedOut: "\(agent.displayName) reached the time limit and stopped."
        default: nil
        }
    }

    /// Short live status line for the pill and sidebar row.
    public var statusSummary: String {
        switch status {
        case .starting: "Starting…"
        case .thinking: "Thinking"
        case .working(let step): step
        case .finished: "Done"
        case .failed: "Couldn't finish"
        case .cancelled: "Stopped"
        case .timedOut: "Timed out"
        }
    }

    /// One-line preview for the sidebar row when finished or unread.
    public var previewLine: String {
        if isActive { return "\(statusSummary) · \(folderName)" }
        if let first = AgentExchange.replyFirstLine(output) { return first }
        if case .failed(let msg) = status { return msg }
        if status == .cancelled { return "Stopped · \(AgentExchange.questionTitle(prompt))" }
        if status == .timedOut { return "Timed out · \(AgentExchange.questionTitle(prompt))" }
        return AgentExchange.questionTitle(prompt)
    }

    /// Elapsed or final duration label ("18 s", "2 min", "1 h 4 min").
    public func elapsedLabel(now: Date) -> String {
        let total = durationSeconds ?? max(0, Int((finishedAt ?? now).timeIntervalSince(startedAt)))
        if total < 60 { return "\(total) s" }
        let minutes = total / 60
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        let rem = minutes % 60
        return rem == 0 ? "\(hours) h" : "\(hours) h \(rem) min"
    }

    /// Summary footer line for a completed run ("Done in 2 min · 6 steps · changed 2 files").
    public func footerSummary(now: Date) -> String {
        var parts: [String] = []
        switch status {
        case .finished: parts.append("Done in \(elapsedLabel(now: now))")
        case .cancelled: parts.append("Stopped after \(elapsedLabel(now: now))")
        case .timedOut: parts.append("Timed out after \(elapsedLabel(now: now))")
        case .failed: parts.append("Couldn't finish after \(elapsedLabel(now: now))")
        default: parts.append(elapsedLabel(now: now))
        }
        let stepTotal = steps.reduce(0) { $0 + $1.count }
        if stepTotal > 0 { parts.append(stepTotal == 1 ? "1 step" : "\(stepTotal) steps") }
        if let changed = changedFiles, changed > 0 {
            parts.append(changed == 1 ? "changed 1 file" : "changed \(changed) files")
        }
        return parts.joined(separator: " · ")
    }

    /// Applies one `RunEvent` from the runner.
    mutating func apply(_ event: RunEvent, at time: Date) {
        switch event {
        case .started(let session, let model):
            if let session, !session.isEmpty { sessionID = session }
            if let model, !model.isEmpty { modelName = model }
            if status == .starting { status = .thinking }
        case .failure(let reason):
            if failure == nil { failure = reason }
        case .thinking:
            guard isActive else { return }
            status = .thinking
        case .step(let kind, let what, let raw):
            guard isActive else { return }
            if (kind == .read || kind == .search), let last = steps.last, !last.denied, last.kind == kind {
                var merged = last
                merged.count += 1
                merged.what = what
                merged.raw = raw ?? merged.raw
                merged.timestamp = time
                steps[steps.count - 1] = merged
                status = .working(merged.activeLine)
            } else {
                let step = AgentCLIStep(kind: kind, what: what, raw: raw, timestamp: time)
                if steps.count < Self.maxSteps { steps.append(step) }
                status = .working(step.activeLine)
            }
        case .denied(let what):
            deniedSteps.append(what)
            let step = AgentCLIStep(kind: .tool, what: what, timestamp: time, denied: true)
            if steps.count < Self.maxSteps { steps.append(step) }
        case .said(let text):
            let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleaned.isEmpty else { return }
            if output.isEmpty {
                output = text
            } else if text.hasPrefix(output) {
                output = text
            } else {
                // Support both streaming deltas and discrete assistant text blocks.
                let needsBreak = !output.hasSuffix("\n") && !output.hasSuffix(" ") && !text.hasPrefix(" ") && !text.hasPrefix("\n")
                    && (output.hasSuffix(".") || output.hasSuffix("!") || output.hasSuffix("?") || output.hasSuffix(":"))
                output += (needsBreak ? "\n\n" : "") + text
            }
        case .finished(let outcome, let seconds, let cost, let changed):
            // Never overwrite an explicit user cancellation with a trailing failure.
            if status != .cancelled {
                switch outcome {
                case .done: status = .finished
                case .stopped: status = .cancelled
                case .failed: status = .failed(failure?.sentence(agent: agent.displayName) ?? "\(agent.displayName) stopped without finishing.")
                case .timedOut: status = .timedOut
                }
            }
            finishedAt = time
            if let seconds { durationSeconds = seconds }
            if let cost { costUSD = cost }
            if let changed { changedFiles = changed }
            if status == .finished || errorMessage != nil { unread = true }
        }
    }
}

// MARK: - Transport Protocol (XPC & Fake for Tests)

/// Abstraction over `CounterphaseRunner.xpc` so unit tests run deterministically with zero subprocesses or XPC.
public protocol AgentCLIRunning: AnyObject, Sendable {
    func setEventHandler(_ handler: @escaping @Sendable (RunEventEnvelope) -> Void)
    func availability() async -> [AgentCLIAgent: String]
    func start(id: UUID, agent: AgentCLIAgent, folder: String, mode: RunMode, prompt: String,
               model: String?, minutes: Int?) async -> RunReply
    func followUp(id: UUID, previous: UUID, mode: RunMode, prompt: String,
                  model: String?, minutes: Int?) async -> RunReply
    func stop(runID: UUID) async -> RunReply
    func openInTerminal(runID: UUID) async -> RunReply
    func revokeFolder(_ path: String) async -> RunReply
    func invalidate()
}

public extension AgentCLIRunning {
    func revokeFolder(_ path: String) async -> RunReply { .ok }
}

// MARK: - Live Lazy XPC Transport

/// Live XPC client for `CounterphaseRunner.xpc`. Lazily establishes `NSXPCConnection` on first call (zero XPC spin-up
/// at app launch). Reconnects cleanly after interruption or invalidation.
public final class XPCAgentCLIRunner: AgentCLIRunning, @unchecked Sendable {
    private let serviceName: String
    private let lock = NSLock()
    private var connection: NSXPCConnection?
    private var eventHandler: (@Sendable (RunEventEnvelope) -> Void)?
    private var exportProxy: XPCClientExport?

    public init(serviceName: String = AgentCLIRunnerXPC.serviceName) {
        self.serviceName = serviceName
    }

    deinit {
        invalidate()
    }

    /// True once an XPC connection has been established and not invalidated (used by tests to verify lazy startup).
    public var hasConnection: Bool {
        lock.lock()
        defer { lock.unlock() }
        return connection != nil
    }

    public func setEventHandler(_ handler: @escaping @Sendable (RunEventEnvelope) -> Void) {
        lock.lock()
        eventHandler = handler
        exportProxy?.update(handler: handler)
        lock.unlock()
    }

    public func availability() async -> [AgentCLIAgent: String] {
        let data: Data? = await withCheckedContinuation { continuation in
            let once = OnceContinuation(continuation)
            let conn = ensureConnection()
            guard let proxy = conn.remoteObjectProxyWithErrorHandler({ _ in once.resume(returning: nil) }) as? CounterphaseRunnerProtocol else {
                once.resume(returning: nil)
                return
            }
            proxy.availability { data in once.resume(returning: data) }
        }
        guard let data, let raw = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        var out: [AgentCLIAgent: String] = [:]
        for (key, path) in raw {
            if let runAgent = RunAgent(rawValue: key) {
                out[AgentCLIAgent(runAgent)] = path
            }
        }
        return out
    }

    public func start(id: UUID, agent: AgentCLIAgent, folder: String, mode: RunMode, prompt: String,
                      model: String?, minutes: Int?) async -> RunReply {
        guard let runAgent = agent.runAgent else { return .refused(.cliMissing) }
        let request = RunRequest(id: id, agent: runAgent, folder: folder, mode: mode, prompt: prompt, model: model, minutes: minutes)
        guard let payload = try? JSONEncoder().encode(request) else { return .refused(.malformed) }
        return await callReply { proxy, done in proxy.start(payload, reply: done) }
    }

    public func followUp(id: UUID, previous: UUID, mode: RunMode, prompt: String,
                         model: String?, minutes: Int?) async -> RunReply {
        let command = RunCommand(id: id, previous: previous, mode: mode, prompt: prompt, model: model, minutes: minutes)
        guard let payload = try? JSONEncoder().encode(command) else { return .refused(.malformed) }
        return await callReply { proxy, done in proxy.followUp(payload, reply: done) }
    }

    public func stop(runID: UUID) async -> RunReply {
        await callReply { proxy, done in proxy.stop(runID, reply: done) }
    }

    public func openInTerminal(runID: UUID) async -> RunReply {
        await callReply { proxy, done in proxy.openInTerminal(runID, reply: done) }
    }

    public func revokeFolder(_ path: String) async -> RunReply {
        await callReply { proxy, done in proxy.revokeFolder(path, reply: done) }
    }

    public func invalidate() {
        lock.lock()
        let old = connection
        connection = nil
        exportProxy = nil
        lock.unlock()
        old?.invalidate()
    }

    private func ensureConnection() -> NSXPCConnection {
        lock.lock()
        defer { lock.unlock() }
        if let existing = connection { return existing }

        let conn = NSXPCConnection(serviceName: serviceName)
        conn.remoteObjectInterface = .counterphaseRunner()
        conn.exportedInterface = .counterphaseRunnerClient()
        let export = XPCClientExport(handler: eventHandler)
        conn.exportedObject = export
        conn.invalidationHandler = { [weak self] in self?.clearConnection(conn) }
        conn.interruptionHandler = { [weak self] in self?.clearConnection(conn) }
        conn.resume()
        connection = conn
        exportProxy = export
        return conn
    }

    private func clearConnection(_ dead: NSXPCConnection) {
        lock.lock()
        if connection === dead {
            connection = nil
            exportProxy = nil
        }
        lock.unlock()
    }

    private func callReply(_ invoke: (CounterphaseRunnerProtocol, @escaping @Sendable (Data) -> Void) -> Void) async -> RunReply {
        let data: Data? = await withCheckedContinuation { continuation in
            let once = OnceContinuation(continuation)
            let conn = ensureConnection()
            guard let proxy = conn.remoteObjectProxyWithErrorHandler({ _ in once.resume(returning: nil) }) as? CounterphaseRunnerProtocol else {
                once.resume(returning: nil)
                return
            }
            invoke(proxy) { data in once.resume(returning: data) }
        }
        guard let data, let reply = try? JSONDecoder().decode(RunReply.self, from: data) else {
            return .refused(.spawnFailed)
        }
        return reply
    }
}

/// Exported XPC object implementing `CounterphaseRunnerClientProtocol`.
private final class XPCClientExport: NSObject, CounterphaseRunnerClientProtocol, @unchecked Sendable {
    private let lock = NSLock()
    private var handler: (@Sendable (RunEventEnvelope) -> Void)?

    init(handler: (@Sendable (RunEventEnvelope) -> Void)?) {
        self.handler = handler
    }

    func update(handler: (@Sendable (RunEventEnvelope) -> Void)?) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    func runEvent(_ envelope: Data) {
        guard let decoded = try? JSONDecoder().decode(RunEventEnvelope.self, from: envelope) else { return }
        lock.lock()
        let current = handler
        lock.unlock()
        current?(decoded)
    }
}

/// Guarantees a `CheckedContinuation` resumes at most once across XPC reply & error callbacks.
private final class OnceContinuation<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T, Never>?

    init(_ continuation: CheckedContinuation<T, Never>) {
        self.continuation = continuation
    }

    func resume(returning value: T) {
        lock.lock()
        let cont = continuation
        continuation = nil
        lock.unlock()
        cont?.resume(returning: value)
    }
}

// MARK: - Observable Main-Actor Client

/// Coordinates headless CLI runs for the Agents tab: cached CLI availability, approved project folders (respecting
/// `FolderPolicy`), live streaming `AgentCLIRun` state with coalesced updates, cancellation, and Terminal hand-off.
@MainActor @Observable
public final class AgentCLIRunnerClient {
    public static let foldersKey = "agents.cli.folders"

    @ObservationIgnored public let service: any AgentCLIRunning
    /// Agent → resolved real binary path (cached; never queried synchronously during view render).
    public private(set) var availability: [AgentCLIAgent: String] = [:]
    public private(set) var availabilityChecked = false
    public private(set) var checkingAvailability = false
    /// Approved project folders the user has chosen (all vetted against `FolderPolicy`).
    public private(set) var folders: [AgentCLIFolder] = []
    /// Selected project folder path per agent key.
    public var selectedFolderByAgent: [String: String] = [:]
    /// Selected mode per agent key (defaults to Look only).
    public var modeByAgent: [String: AgentCLIMode] = [:]
    /// Selected model override per agent key (nil = CLI's own default).
    public var modelByAgent: [String: String] = [:]
    /// Send channel per agent key (defaults to `.cli` when installed, else `.handoff`).
    public var channelByAgent: [String: AgentCLISendChannel] = [:]
    /// Active CLI follow-up target per agent key (when user clicks "Follow up" on a CLI run card).
    public var followUpRunByAgent: [String: UUID] = [:]
    /// All runs in chronological order.
    public private(set) var runs: [AgentCLIRun] = []
    /// Plain-text notice/error from the most recent action.
    public var lastError: String?
    /// True while the runner's system folder-grant dialog may be open waiting for the user.
    public private(set) var awaitingGrant = false

    @ObservationIgnored public var now: () -> Date
    @ObservationIgnored public var homeDirectory: @Sendable () -> String
    @ObservationIgnored public var saveFolders: (@MainActor ([String]) -> Void)?
    @ObservationIgnored public var attachmentStaging: AgentAttachmentStaging = .live
    /// Coalescing window for rapid mid-run stream events so SwiftUI stays under 16 ms/frame. Set to `.zero` in tests.
    @ObservationIgnored public var eventCoalesceInterval: Duration = .milliseconds(50)
    /// Opens the macOS folder picker (replaced in tests).
    @ObservationIgnored public var pickFolderPanel: @MainActor () -> URL? = {
        let panel = NSOpenPanel()
        panel.title = "Choose a project folder"
        panel.prompt = "Choose"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false
        return panel.runModal() == .OK ? panel.url : nil
    }

    @ObservationIgnored private var pendingEnvelopes: [RunEventEnvelope] = []
    @ObservationIgnored private var earlyEnvelopes: [UUID: [RunEventEnvelope]] = [:]
    @ObservationIgnored private var flushTask: Task<Void, Never>?

    public init(service: any AgentCLIRunning = XPCAgentCLIRunner(),
                now: @escaping () -> Date = { Date() },
                homeDirectory: @escaping @Sendable () -> String = { UserAccount.current()?.home ?? DefaultFolders.realHome().path },
                eventCoalesceInterval: Duration = .milliseconds(50)) {
        self.service = service
        self.now = now
        self.homeDirectory = homeDirectory
        self.eventCoalesceInterval = eventCoalesceInterval
        service.setEventHandler { [weak self] envelope in
            Task { @MainActor [weak self] in
                self?.receive(envelope)
            }
        }
    }

    /// Standard live instance backed by a lazy `XPCAgentCLIRunner`.
    public static func live(now: @escaping () -> Date = { Date() }) -> AgentCLIRunnerClient {
        AgentCLIRunnerClient(service: XPCAgentCLIRunner(), now: now)
    }

    // MARK: Availability

    /// Checks installed CLIs asynchronously and caches the result. Never blocks the main actor.
    public func checkAvailability(force: Bool = false) async {
        if availabilityChecked && !force { return }
        if checkingAvailability { return }
        checkingAvailability = true
        let found = await service.availability()
        availability = found
        availabilityChecked = true
        checkingAvailability = false
    }

    public func isAvailable(_ agent: AgentCLIAgent) -> Bool {
        availability[agent] != nil
    }

    public func binaryPath(for agent: AgentCLIAgent) -> String? {
        availability[agent]
    }

    /// Default channel: `.cli` when the CLI is installed (or has no hand-off link), else `.handoff`.
    public func channel(for agent: AgentCLIAgent) -> AgentCLISendChannel {
        if let explicit = channelByAgent[agent.agentKey] { return explicit }
        if isAvailable(agent) { return .cli }
        return agent.knownAgent.handoff != nil ? .handoff : .cli
    }

    public func setChannel(_ channel: AgentCLISendChannel, for agent: AgentCLIAgent) {
        channelByAgent[agent.agentKey] = channel
    }

    public func mode(for agentKey: String) -> AgentCLIMode {
        modeByAgent[agentKey] ?? .canEdit
    }

    public func setMode(_ mode: AgentCLIMode, for agentKey: String) {
        modeByAgent[agentKey] = mode
    }

    public func selectedModel(for agentKey: String) -> String? {
        let m = modelByAgent[agentKey]?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (m?.isEmpty == false) ? m : nil
    }

    public func setModel(_ model: String?, for agentKey: String) {
        if let model, !model.isEmpty {
            modelByAgent[agentKey] = model
        } else {
            modelByAgent[agentKey] = nil
        }
    }

    /// Suggested on-the-fly model presets for each CLI agent (nil = CLI's own default).
    public static func modelPresets(for agent: AgentCLIAgent) -> [(label: String, id: String?)] {
        switch agent {
        case .claudeCode:
            [("Default", nil), ("Opus", "opus"), ("Sonnet", "sonnet"), ("Haiku", "haiku")]
        case .codex:
            [("Default", nil), ("GPT-6.2 Sol", "gpt-6.2-sol"), ("GPT-6.2 Astra", "gpt-6.2-astra"), ("GPT-6 Luna", "gpt-6-luna")]
        case .antigravity:
            [("Default", nil), ("Gemini 4 Neon (Medium)", "gemini-4-neon-medium"), ("Gemini 4 Neon (High)", "gemini-4-neon-high"),
             ("Gemini 4 Neon (Low)", "gemini-4-neon-low"), ("Gemini 4 Hydrogen (Medium)", "gemini-4-hydrogen-medium")]
        }
    }

    // MARK: Approved Project Folders

    /// Restores persisted folder paths, dropping any that no longer satisfy `FolderPolicy`.
    public func restoreFolders(_ paths: [String]) {
        var kept: [AgentCLIFolder] = []
        var seen = Set<String>()
        for path in paths {
            if case .success(let canonical) = validateFolder(path), seen.insert(canonical).inserted {
                kept.append(AgentCLIFolder(path: canonical))
            }
        }
        folders = kept
    }

    /// Validates a folder path against `FolderPolicy.refusal` (invariant 7: inside home, not home itself, not `/`,
    /// not `~/Library`, no top-level dot-folders, no app-writable roots).
    public func validateFolder(_ rawPath: String) -> Result<String, RunProblem> {
        guard rawPath.hasPrefix("/"), rawPath.utf8.count <= RunWire.maxFolderBytes,
              !Self.hasControlCharacters(rawPath)
        else { return .failure(.badFolder) }
        var isDir: ObjCBool = false
        let canonical: String
        if FileManager.default.fileExists(atPath: rawPath, isDirectory: &isDir) {
            guard isDir.boolValue else { return .failure(.badFolder) }
            canonical = PathTools.realPath(rawPath) ?? URL(fileURLWithPath: rawPath).standardized.path
        } else {
            canonical = URL(fileURLWithPath: rawPath).standardized.path
        }
        if let problem = FolderPolicy.refusal(canonical, home: homeDirectory()) {
            return .failure(problem)
        }
        return .success(canonical)
    }

    /// Adds a project folder after checking `FolderPolicy`.
    @discardableResult
    public func addFolder(_ rawPath: String) -> Result<AgentCLIFolder, RunProblem> {
        switch validateFolder(rawPath) {
        case .failure(let problem):
            lastError = Self.problemMessage(problem, agent: nil)
            return .failure(problem)
        case .success(let canonical):
            let folder = AgentCLIFolder(path: canonical)
            if !folders.contains(where: { $0.path == canonical }) {
                folders.append(folder)
                saveFolders?(folders.map(\.path))
            }
            lastError = nil
            return .success(folder)
        }
    }

    public func removeFolder(_ path: String) {
        folders.removeAll { $0.path == path }
        for (key, value) in selectedFolderByAgent where value == path {
            selectedFolderByAgent[key] = nil
        }
        saveFolders?(folders.map(\.path))
        let service = self.service
        Task { _ = await service.revokeFolder(path) }
    }

    public func isFolderApproved(_ rawPath: String) -> Bool {
        guard case .success(let canonical) = validateFolder(rawPath) else { return false }
        return folders.contains { $0.path == canonical }
    }

    public func selectedFolder(for agentKey: String) -> AgentCLIFolder? {
        if let path = selectedFolderByAgent[agentKey], let match = folders.first(where: { $0.path == path }) {
            return match
        }
        return folders.first
    }

    public func selectFolder(_ path: String, for agentKey: String) {
        if folders.contains(where: { $0.path == path }) {
            selectedFolderByAgent[agentKey] = path
        }
    }

    /// Opens the folder picker panel, validates against `FolderPolicy`, adds to `folders`, and selects it for `agentKey`.
    /// Returns `nil` if the user cancelled the panel.
    @discardableResult
    public func chooseFolder(for agentKey: String) -> Result<AgentCLIFolder, RunProblem>? {
        guard let url = pickFolderPanel() else { return nil }
        let result = addFolder(url.path)
        if case .success(let folder) = result {
            selectedFolderByAgent[agentKey] = folder.path
        }
        return result
    }

    // MARK: Starting, Following Up, Cancelling, Terminal Hand-off

    /// Starts a new headless CLI run for `agent` in an approved project `folder`.
    @discardableResult
    public func startRun(agent: AgentCLIAgent, folder rawFolder: String, mode: AgentCLIMode = .lookOnly,
                         prompt rawPrompt: String, attachments: [AgentAttachment] = [],
                         model: String? = nil, minutes: Int? = nil) async -> Result<AgentCLIRun, RunProblem> {
        let trimmedPrompt = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPrompt.isEmpty || !attachments.isEmpty else {
            lastError = Self.problemMessage(.emptyPrompt, agent: agent)
            return .failure(.emptyPrompt)
        }
        let folder: String
        switch validateFolder(rawFolder) {
        case .success(let canonical): folder = canonical
        case .failure(let problem):
            lastError = Self.problemMessage(problem, agent: agent)
            return .failure(problem)
        }
        guard folders.contains(where: { $0.path == folder }) else {
            lastError = Self.problemMessage(.notGranted, agent: agent)
            return .failure(.notGranted)
        }

        let batch = UUID()
        var effectivePrompt = trimmedPrompt
        if !attachments.isEmpty {
            do {
                let paths = try attachmentStaging.stage(attachments, batch: batch, now: now())
                effectivePrompt = AgentAttachmentStaging.prompt(
                    effectivePrompt,
                    with: AgentAttachmentStaging.promptNote(paths, list: attachments, fromItem: false)
                )
            } catch let problem as AgentAttachmentProblem {
                attachmentStaging.discard(batch: batch)
                lastError = problem.message
                return .failure(.malformed)
            } catch {
                attachmentStaging.discard(batch: batch)
                lastError = "Couldn't save the attached files for \(agent.displayName)."
                return .failure(.storeFailed)
            }
        }
        if effectivePrompt.utf8.count > RunWire.maxPromptBytes {
            if !attachments.isEmpty { attachmentStaging.discard(batch: batch) }
            lastError = Self.problemMessage(.tooLarge, agent: agent)
            return .failure(.tooLarge)
        }

        let runID = UUID()
        awaitingGrant = true
        let reply = await service.start(id: runID, agent: agent, folder: folder, mode: mode.runMode,
                                        prompt: effectivePrompt, model: model, minutes: minutes)
        awaitingGrant = false
        guard reply.accepted else {
            if !attachments.isEmpty { attachmentStaging.discard(batch: batch) }
            earlyEnvelopes[runID] = nil
            let problem = reply.problem ?? .spawnFailed
            lastError = Self.problemMessage(problem, agent: agent, mode: mode, afterDialog: true)
            return .failure(problem)
        }

        let initialSession: String? = agent == .claudeCode ? runID.uuidString.lowercased() : nil
        var run = AgentCLIRun(
            id: runID,
            agent: agent,
            folder: folder,
            mode: mode,
            prompt: trimmedPrompt.isEmpty ? AgentAttachmentList.includeLabel(attachments) : trimmedPrompt,
            attachmentNames: attachments.map(\.filename),
            status: .starting,
            sessionID: initialSession,
            startedAt: now()
        )
        if let buffered = earlyEnvelopes.removeValue(forKey: runID) {
            for envelope in buffered { run.apply(envelope.event, at: now()) }
        }
        runs.append(run)
        selectedFolderByAgent[agent.agentKey] = folder
        followUpRunByAgent[agent.agentKey] = nil
        lastError = nil
        return .success(run)
    }

    /// Continues an earlier headless run using the runner's ledger (never passes a CLI session ID from the app, invariant 4).
    @discardableResult
    public func followUp(runID previousID: UUID, prompt rawPrompt: String, mode overrideMode: AgentCLIMode? = nil,
                         attachments: [AgentAttachment] = [], model: String? = nil,
                         minutes: Int? = nil) async -> Result<AgentCLIRun, RunProblem> {
        guard let previous = runs.first(where: { $0.id == previousID }) else {
            lastError = Self.problemMessage(.unknownRun, agent: nil)
            return .failure(.unknownRun)
        }
        let trimmedPrompt = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPrompt.isEmpty || !attachments.isEmpty else {
            lastError = Self.problemMessage(.emptyPrompt, agent: previous.agent)
            return .failure(.emptyPrompt)
        }
        guard isFolderApproved(previous.folder) else {
            lastError = Self.problemMessage(.notGranted, agent: previous.agent)
            return .failure(.notGranted)
        }

        let batch = UUID()
        var effectivePrompt = trimmedPrompt
        if !attachments.isEmpty {
            do {
                let paths = try attachmentStaging.stage(attachments, batch: batch, now: now())
                effectivePrompt = AgentAttachmentStaging.prompt(
                    effectivePrompt,
                    with: AgentAttachmentStaging.promptNote(paths, list: attachments, fromItem: false)
                )
            } catch let problem as AgentAttachmentProblem {
                attachmentStaging.discard(batch: batch)
                lastError = problem.message
                return .failure(.malformed)
            } catch {
                attachmentStaging.discard(batch: batch)
                lastError = "Couldn't save the attached files for \(previous.agent.displayName)."
                return .failure(.storeFailed)
            }
        }

        let newMode = overrideMode ?? previous.mode
        let runID = UUID()
        awaitingGrant = true
        let reply = await service.followUp(id: runID, previous: previousID, mode: newMode.runMode,
                                           prompt: effectivePrompt, model: model, minutes: minutes)
        awaitingGrant = false
        guard reply.accepted else {
            if !attachments.isEmpty { attachmentStaging.discard(batch: batch) }
            earlyEnvelopes[runID] = nil
            let problem = reply.problem ?? .spawnFailed
            lastError = Self.problemMessage(problem, agent: previous.agent, mode: newMode, afterDialog: true)
            return .failure(problem)
        }

        var run = AgentCLIRun(
            id: runID,
            agent: previous.agent,
            folder: previous.folder,
            mode: newMode,
            prompt: trimmedPrompt.isEmpty ? AgentAttachmentList.includeLabel(attachments) : trimmedPrompt,
            attachmentNames: attachments.map(\.filename),
            status: .starting,
            sessionID: previous.sessionID,
            startedAt: now()
        )
        if let buffered = earlyEnvelopes.removeValue(forKey: runID) {
            for envelope in buffered { run.apply(envelope.event, at: now()) }
        }
        runs.append(run)
        followUpRunByAgent[previous.agentKey] = nil
        lastError = nil
        return .success(run)
    }

    /// Stops an active run and transitions its UI state cleanly to `.cancelled`.
    @discardableResult
    public func cancel(runID: UUID) async -> RunReply {
        let reply = await service.stop(runID: runID)
        flushPendingEvents()
        if let index = runs.firstIndex(where: { $0.id == runID }), runs[index].isActive {
            runs[index].status = .cancelled
            runs[index].finishedAt = now()
            runs[index].unread = false
        }
        return reply
    }

    /// Asks the runner to write `resume.command` in its 0700 directory and open it in Terminal (invariant 13).
    @discardableResult
    public func openInTerminal(runID: UUID) async -> Result<Void, RunProblem> {
        let reply = await service.openInTerminal(runID: runID)
        if reply.accepted {
            lastError = nil
            return .success(())
        }
        let problem = reply.problem ?? .spawnFailed
        let agent = runs.first(where: { $0.id == runID })?.agent
        lastError = Self.problemMessage(problem, agent: agent)
        return .failure(problem)
    }

    /// Generates a safe, single-quoted shell resume command via `ResumeScript` (for copying to another terminal).
    public func resumeCommand(for run: AgentCLIRun) -> String? {
        guard let runAgent = run.agent.runAgent,
              let session = run.sessionID,
              let binary = availability[run.agent]
        else { return nil }
        return try? ResumeScript.contents(agent: runAgent, binary: binary, folder: run.folder, session: session)
    }

    public func markSeen(_ runID: UUID) {
        guard let index = runs.firstIndex(where: { $0.id == runID }), runs[index].unread else { return }
        runs[index].unread = false
    }

    public func archiveRun(_ runID: UUID) {
        guard let index = runs.firstIndex(where: { $0.id == runID }) else { return }
        runs[index].archived = true
        runs[index].unread = false
        if followUpRunByAgent[runs[index].agentKey] == runID {
            followUpRunByAgent[runs[index].agentKey] = nil
        }
    }

    public func unarchiveRun(_ runID: UUID) {
        guard let index = runs.firstIndex(where: { $0.id == runID }) else { return }
        runs[index].archived = false
    }

    public func invalidate() {
        flushTask?.cancel()
        flushTask = nil
        service.invalidate()
    }

    // MARK: Queries

    public func run(id: UUID) -> AgentCLIRun? {
        runs.first { $0.id == id }
    }

    public func visibleRuns(for agentKey: String) -> [AgentCLIRun] {
        runs.filter { $0.agentKey == agentKey && !$0.archived }
    }

    public func activeRuns(for agentKey: String) -> [AgentCLIRun] {
        runs.filter { $0.agentKey == agentKey && !$0.archived && $0.isActive }
    }

    public var activeRunCount: Int {
        runs.count { !$0.archived && $0.isActive }
    }

    public func hasActiveRun(for agentKey: String) -> Bool {
        runs.contains { $0.agentKey == agentKey && !$0.archived && $0.isActive }
    }

    public func hasUnreadRun(for agentKey: String) -> Bool {
        runs.contains { $0.agentKey == agentKey && !$0.archived && !$0.isActive && $0.unread }
    }

    // MARK: Event Ingestion (Coalesced for <16 ms Frame Budget)

    public func receive(_ envelope: RunEventEnvelope) {
        // Lifecycle boundaries (started / finished) or zero-interval test mode apply immediately.
        let immediate: Bool = switch envelope.event {
        case .started, .finished: true
        default: eventCoalesceInterval == .zero
        }
        if immediate {
            flushPendingEvents()
            applyNow(envelope)
            return
        }
        pendingEnvelopes.append(envelope)
        guard flushTask == nil else { return }
        let delay = eventCoalesceInterval
        flushTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.flushPendingEvents()
        }
    }

    /// Flushes any coalesced events immediately.
    public func flushPendingEvents() {
        flushTask?.cancel()
        flushTask = nil
        guard !pendingEnvelopes.isEmpty else { return }
        let batch = pendingEnvelopes
        pendingEnvelopes.removeAll(keepingCapacity: true)
        let stamp = now()
        for envelope in batch {
            applyNow(envelope, at: stamp)
        }
    }

    private func applyNow(_ envelope: RunEventEnvelope, at time: Date? = nil) {
        let stamp = time ?? now()
        if let index = runs.firstIndex(where: { $0.id == envelope.run }) {
            runs[index].apply(envelope.event, at: stamp)
        } else {
            // Buffer events that arrive before the XPC `start` reply finishes returning.
            var list = earlyEnvelopes[envelope.run] ?? []
            if list.count < 64 {
                list.append(envelope)
                earlyEnvelopes[envelope.run] = list
            }
        }
    }

    // MARK: Error Wording & Helpers

    private static func hasControlCharacters(_ text: String) -> Bool {
        text.unicodeScalars.contains { CharacterSet.controlCharacters.contains($0) || $0.value == 0x7F }
    }

    public static func problemMessage(_ problem: RunProblem, agent: AgentCLIAgent?, mode: AgentCLIMode? = nil, afterDialog: Bool = false) -> String {
        let name = agent?.displayName ?? "the CLI agent"
        switch problem {
        case .emptyPrompt: return "Write a task first."
        case .tooLarge: return "That prompt is too long for a single run."
        case .badFolder: return "That folder couldn't be opened. Choose an existing project folder."
        case .folderRefused: return "Counterphase can't run agents there. Choose a project folder inside your home folder (not home itself, ~/Library, or hidden folders)."
        case .folderChanged: return "That folder changed since it was approved. Choose it again."
        case .notGranted:
            if afterDialog && mode == .canEdit {
                return "You allowed Look only. Switch to Look only, or allow edits in the dialog."
            }
            return "Choose and approve a project folder before running \(name)."
        case .promptLimited: return "You chose Don't allow. Try again in 10 minutes or pick another folder."
        case .cliMissing: return "\(name) CLI wasn't found on this Mac."
        case .cliUnsafe: return "\(name) CLI couldn't be verified safely."
        case .busy: return "Two CLI runs are already active. Wait for one to finish or stop it first."
        case .noSession, .badSession: return "That run didn't report a resumable session."
        case .unknownRun: return "That run is no longer active."
        case .badModel: return "That model name isn't valid."
        case .badLimit: return "Run time limit must be between 1 and \(RunWire.maxMinutes) minutes."
        case .malformed, .duplicateRun, .forbiddenFlag, .spawnFailed, .storeFailed:
            return "Couldn't start \(name). Try again in a moment."
        }
    }
}
