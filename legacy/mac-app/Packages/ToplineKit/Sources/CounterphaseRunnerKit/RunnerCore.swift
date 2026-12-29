// The runner's coordinator: validates, checks grants (asking the user through the runner's own dialog when needed),
// spawns, supervises and records. At most two live runs. Starts and follow-ups go through one serial intake queue
// (a grant dialog can block it); Stop and connection loss go through the state queue and are never held up by a
// dialog. Every store is touched only on the state queue.

import Darwin
import Foundation

public final class RunnerCore: @unchecked Sendable {
    public struct Dependencies: Sendable {
        public var account: UserAccount
        public var store: RunnerStore
        public var prompter: any GrantPrompter
        /// The login-shell PATH (read once, lazily).
        public var searchPath: @Sendable () -> [String]
        /// The runner's own environment; only locale variables are read from it.
        public var inherited: [String: String]
        public var timings: StopTimings
        public var rateLimiter: GrantRateLimiter
        public var maxConcurrentRuns: Int
        public var holdTransactions: Bool
        /// Open a file with its default handler (resume.command → Terminal).
        public var open: @Sendable (String) -> Bool
        public var now: @Sendable () -> Date

        public init(account: UserAccount, store: RunnerStore, prompter: any GrantPrompter, searchPath: @escaping @Sendable () -> [String],
                    inherited: [String: String] = ProcessInfo.processInfo.environment, timings: StopTimings = .standard, rateLimiter: GrantRateLimiter = GrantRateLimiter(), maxConcurrentRuns: Int = 2,
                    holdTransactions: Bool = true, open: @escaping @Sendable (String) -> Bool = RunnerCore.openWithDefaultHandler,
                    now: @escaping @Sendable () -> Date = { Date() }) {
            self.account = account
            self.store = store
            self.prompter = prompter
            self.searchPath = searchPath
            self.inherited = inherited
            self.timings = timings
            self.rateLimiter = rateLimiter
            self.maxConcurrentRuns = maxConcurrentRuns
            self.holdTransactions = holdTransactions
            self.open = open
            self.now = now
        }
    }

    private struct Slot {
        var connection: Int
        var supervisor: RunSupervisor?
    }

    private let deps: Dependencies
    private let state = DispatchQueue(label: "dev.mpuricelli.counterphase.runner.state")
    private let intake = DispatchQueue(label: "dev.mpuricelli.counterphase.runner.intake")
    private let approved: ApprovedFolders
    private let ledger: RunLedger
    private var limiter: GrantRateLimiter
    private var slots: [UUID: Slot] = [:]
    private var closedConnections = Set<Int>()
    private var cachedSearchPath: [String]?

    public init(_ deps: Dependencies) throws(RunProblem) {
        self.deps = deps
        self.limiter = deps.rateLimiter
        self.approved = try ApprovedFolders(store: deps.store)
        self.ledger = try RunLedger(store: deps.store)
    }

    // MARK: Calls

    public func start(_ data: Data, connection: Int, sink: @escaping @Sendable (Data) -> Void, reply: @escaping @Sendable (RunReply) -> Void) {
        intake.async { [self] in
            do throws(RunProblem) {
                let request = try RunWire.decodeRequest(data)
                let folder = try FolderPolicy.verify(request.folder, home: deps.account.home).get()
                try launch(run: request.id, agent: request.agent, folder: folder, mode: request.mode, prompt: request.prompt, model: request.model,
                           minutes: request.minutes, session: .new(request.id), connection: connection, sink: sink)
                reply(.ok)
            } catch {
                reply(.refused(error))
            }
        }
    }

    public func followUp(_ data: Data, connection: Int, sink: @escaping @Sendable (Data) -> Void, reply: @escaping @Sendable (RunReply) -> Void) {
        intake.async { [self] in
            do throws(RunProblem) {
                let command = try RunWire.decodeCommand(data)
                let target = try state.sync { ledger.resumeTarget(previous: command.previous) }.get()
                // The folder must still be the very directory the earlier run used.
                let folder = try FolderPolicy.verify(target.folder.path, home: deps.account.home).get()
                guard folder == target.folder else { throw RunProblem.folderChanged }
                try launch(run: command.id, agent: target.agent, folder: folder, mode: command.mode, prompt: command.prompt, model: command.model,
                           minutes: command.minutes, session: .resume(target.session), connection: connection, sink: sink)
                reply(.ok)
            } catch {
                reply(.refused(error))
            }
        }
    }

    public func stop(_ run: UUID, reply: @escaping @Sendable (RunReply) -> Void) {
        state.async { [self] in
            guard let slot = slots[run], let supervisor = slot.supervisor else { return reply(.refused(.unknownRun)) }
            supervisor.stop()
            reply(.ok)
        }
    }

    public func openInTerminal(_ run: UUID, reply: @escaping @Sendable (RunReply) -> Void) {
        intake.async { [self] in
            do throws(RunProblem) {
                guard let entry = state.sync(execute: { ledger.entry(run) }) else { throw .unknownRun }
                guard let session = entry.session else { throw .noSession }
                // Resolved afresh: Claude Code's real path is a versioned file its updater replaces.
                let binary = try BinaryResolver.resolve(entry.agent.executableName, searchPath: searchPath(), account: deps.account).get()
                let directory = try deps.store.privateSubdirectory(["runs", run.uuidString.lowercased()])
                let script = try ResumeScript.write(agent: entry.agent, binary: binary.path, folder: entry.folder.path, session: session, into: directory)
                guard deps.open(script) else { throw .spawnFailed }
                reply(.ok)
            } catch {
                reply(.refused(error))
            }
        }
    }

    /// Agent raw value → resolved real path, for each CLI found.
    public func availability() -> [String: String] {
        intake.sync {
            var found: [String: String] = [:]
            for agent in RunAgent.allCases {
                if case .success(let binary) = BinaryResolver.resolve(agent.executableName, searchPath: searchPath(), account: deps.account) {
                    found[agent.rawValue] = binary.path
                }
            }
            return found
        }
    }

    /// The app's connection went away: stop everything it started, and refuse to spawn for it later.
    public func connectionClosed(_ connection: Int) {
        state.async { [self] in
            closedConnections.insert(connection)
            for slot in slots.values where slot.connection == connection { slot.supervisor?.stop() }
        }
    }

    /// Live and reserved runs (for tests and diagnostics).
    public var liveRuns: Int { state.sync { slots.count } }

    public func ledgerEntry(_ run: UUID) -> LedgerEntry? { state.sync { ledger.entry(run) } }

    public func grantLevel(agent: RunAgent, folder: VerifiedFolder) -> GrantLevel? { state.sync { approved.level(agent: agent, folder: folder) } }

    // MARK: Launch

    /// Runs on `intake`.
    private func launch(run: UUID, agent: RunAgent, folder: VerifiedFolder, mode: RunMode, prompt: String, model: String?, minutes: Int?,
                        session: SessionLaunch, connection: Int, sink: @escaping @Sendable (Data) -> Void) throws(RunProblem) {
        let limit = try RunWire.minutes(minutes)
        let arguments = try CommandTemplate.arguments(agent: agent, mode: mode, model: model, launch: session)
        try reserve(run, connection: connection)
        var launched = false
        defer { if !launched { release(run) } }

        let binary = try BinaryResolver.resolve(agent.executableName, searchPath: searchPath(), account: deps.account).get()
        try ensureGrant(agent: agent, folder: folder, mode: mode, binary: binary)
        guard !state.sync(execute: { closedConnections.contains(connection) }) else { throw .unknownRun }

        let fd = try FolderPolicy.openVerified(folder).get()
        defer { close(fd) }
        let environment = ChildEnvironment.build(account: deps.account, path: searchPath(), inherited: deps.inherited,
                                                 temporaryDirectory: PathTools.userTemporaryDirectory())
        let knownSession: String? = switch session {
        case .new(let id): agent == .claudeCode ? id.uuidString.lowercased() : nil
        case .resume(let id): id.lowercased()
        }
        let entry = LedgerEntry(run: run, agent: agent, folder: folder, mode: mode, binary: binary.path, session: knownSession, started: deps.now())
        try onState { () throws(RunProblem) in try ledger.record(entry) }

        let process: SpawnedProcess
        do {
            process = try Spawner.spawn(executable: binary.path, arguments: [agent.executableName] + arguments, environment: environment, directoryFD: fd)
        } catch {
            state.sync { try? ledger.finish(run, outcome: .failed, at: deps.now()) }
            throw error
        }
        launched = true

        let sequence = SequenceCounter()
        let supervisor = RunSupervisor(
            run: run, agent: agent, process: process, prompt: prompt, minutes: limit, timings: deps.timings, holdTransaction: deps.holdTransactions,
            emit: { event in
                if let data = try? JSONEncoder().encode(RunEventEnvelope(run: run, sequence: sequence.next(), event: event)) { sink(data) }
            },
            onSession: { [weak self] reported in
                guard let self else { return }
                state.async {
                    if self.ledger.entry(run)?.session == nil { try? self.ledger.setSession(run, reported) }
                }
            },
            onFinish: { [weak self] outcome in
                guard let self else { return }
                state.async {
                    try? self.ledger.finish(run, outcome: outcome, at: self.deps.now())
                    self.slots[run] = nil
                }
            })
        state.sync {
            slots[run]?.supervisor = supervisor
            // The connection may have gone while spawning.
            if closedConnections.contains(connection) { supervisor.stop() }
        }
    }

    private func reserve(_ run: UUID, connection: Int) throws(RunProblem) {
        try onState { () throws(RunProblem) in
            guard slots[run] == nil, ledger.entry(run) == nil else { throw .duplicateRun }
            guard slots.count < deps.maxConcurrentRuns else { throw .busy }
            slots[run] = Slot(connection: connection, supervisor: nil)
        }
    }

    private func release(_ run: UUID) {
        state.sync { if slots[run]?.supervisor == nil { slots[run] = nil } }
    }

    /// Revokes all persisted grants for `path` (canonicalising symlinks so e.g. `/tmp` revokes `/private/tmp`).
    public func revokeFolder(_ path: String, reply: @escaping @Sendable (RunReply) -> Void) {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 4096 else {
            reply(.refused(.badFolder))
            return
        }
        let canonical = URL(fileURLWithPath: trimmed).standardizedFileURL.resolvingSymlinksInPath().path
        state.async {
            do {
                try self.approved.removeAll(path: canonical)
                if canonical != trimmed {
                    try self.approved.removeAll(path: trimmed)
                }
                reply(.ok)
            } catch let problem as RunProblem {
                reply(.refused(problem))
            } catch {
                reply(.refused(.storeFailed))
            }
        }
    }

    /// Runs on `intake`; may block on the dialog.
    private func ensureGrant(agent: RunAgent, folder: VerifiedFolder, mode: RunMode, binary: ResolvedBinary) throws(RunProblem) {
        if state.sync(execute: { approved.authorises(agent: agent, folder: folder, mode: mode) }) { return }
        let now = deps.now()
        guard state.sync(execute: { limiter.begin(agent: agent, folder: folder, now: now) }) else { throw .promptLimited }
        let answer = deps.prompter.ask(agent: agent, folder: folder, binary: binary)
        try onState { () throws(RunProblem) in
            limiter.end(agent: agent, folder: folder, answer: answer, now: deps.now())
            if case .grant(let level) = answer {
                // Never downgrade an existing Can-edit grant because the user picked Look only this time.
                let existing = approved.level(agent: agent, folder: folder)
                try approved.grant(agent: agent, folder: folder, level: existing == .canEdit ? .canEdit : level, now: deps.now())
            }
        }
        guard state.sync(execute: { approved.authorises(agent: agent, folder: folder, mode: mode) }) else { throw .notGranted }
    }

    /// `state.sync` keeping the typed error.
    private func onState<T>(_ body: () throws(RunProblem) -> T) throws(RunProblem) -> T {
        let result: Result<T, RunProblem> = state.sync { Result { () throws(RunProblem) in try body() } }
        return try result.get()
    }

    private func searchPath() -> [String] {
        if let cachedSearchPath { return cachedSearchPath }
        let path = deps.searchPath()
        cachedSearchPath = path
        return path
    }

    /// `/usr/bin/open <path>` with a minimal environment.
    public static let openWithDefaultHandler: @Sendable (String) -> Bool = { path in
        guard path.hasPrefix("/"), let account = UserAccount.current() else { return false }
        let env = ["HOME": account.home, "USER": account.name, "LOGNAME": account.name, "PATH": "/usr/bin:/bin"]
        return (try? Spawner.capture(executable: "/usr/bin/open", arguments: ["open", path], environment: env, directory: nil, timeout: 10, limit: 0)) != nil
    }
}

private final class SequenceCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func next() -> Int {
        lock.lock()
        defer { lock.unlock() }
        value += 1
        return value
    }
}
