// One live run (invariant 11): writes the prompt to stdin, parses stdout line by line, drains stderr (keeping only a
// bounded tail in memory, read solely to pick a fixed `RunFailure` when a run fails; never sent),
// waits for exit, enforces the time limit and carries out Stop. Stop escalates SIGINT → 5 s → SIGTERM → 2 s → SIGKILL,
// always to the whole process group (-pgid). An XPC transaction is held while the run is live so launchd does not
// reclaim the service mid-run. Exactly one `finished` event is sent, last.

import Darwin
import Foundation
import XPC

public struct StopTimings: Sendable {
    public var interruptToTerminate: TimeInterval
    public var terminateToKill: TimeInterval
    public static let standard = StopTimings(interruptToTerminate: 5, terminateToKill: 2)

    public init(interruptToTerminate: TimeInterval, terminateToKill: TimeInterval) {
        self.interruptToTerminate = interruptToTerminate
        self.terminateToKill = terminateToKill
    }
}

public final class RunSupervisor: @unchecked Sendable {
    /// Events after this many are dropped (apart from the final `finished`).
    public static let maxEvents = 1000

    public let run: UUID
    public let pid: pid_t
    private let queue: DispatchQueue
    private let timings: StopTimings
    private let started = Date()
    private let emit: @Sendable (RunEvent) -> Void
    private let onSession: @Sendable (String) -> Void
    private let onFinish: @Sendable (RunOutcome) -> Void
    private let holdsTransaction: Bool

    // State below is touched only on `queue`.
    private var parser: RunEventParser
    private var pending = Data()
    private var skippingLongLine = false
    private var sent = 0
    private var cliFinished: RunEvent?
    private var stopReason: RunOutcome?
    private var exitStatus: Int32?
    private var stdoutClosed = false
    private var reaped = false
    private var done = false
    private var timeoutTimer: DispatchSourceTimer?
    /// The last few KB of stderr, only to classify a failure; never emitted.
    private var stderrTail = Data()
    private var stderrClosed = false
    private var stderrGraceOver = false
    static let stderrTailBytes = 8 * 1024

    /// Spawn has already happened; this takes over the descriptors.
    public init(run: UUID, agent: RunAgent, process: SpawnedProcess, prompt: String, minutes: Int, timings: StopTimings = .standard,
                holdTransaction: Bool = true,
                emit: @escaping @Sendable (RunEvent) -> Void, onSession: @escaping @Sendable (String) -> Void, onFinish: @escaping @Sendable (RunOutcome) -> Void) {
        self.run = run
        self.pid = process.pid
        self.queue = DispatchQueue(label: "dev.mpuricelli.counterphase.runner.run.\(run.uuidString)")
        self.timings = timings
        self.parser = RunEventParser(agent: agent)
        self.emit = emit
        self.onSession = onSession
        self.onFinish = onFinish
        self.holdsTransaction = holdTransaction
        if holdTransaction { xpc_transaction_begin() }

        let stdinFD = process.stdin, stdoutFD = process.stdout, stderrFD = process.stderr, pid = process.pid
        let promptBytes = Array(CommandTemplate.stdinData(agent: agent, prompt: prompt))
        DispatchQueue.global().async {
            promptBytes.withUnsafeBytes { buffer in
                var offset = 0
                while offset < buffer.count {
                    let count = write(stdinFD, buffer.baseAddress! + offset, buffer.count - offset)
                    if count < 0 && errno == EINTR { continue }
                    if count <= 0 { break }
                    offset += count
                }
            }
            close(stdinFD)
        }
        DispatchQueue.global().async { [self] in
            var buffer = [UInt8](repeating: 0, count: 16 * 1024)
            while true {
                let count = read(stderrFD, &buffer, buffer.count)
                if count < 0 && errno == EINTR { continue }
                if count <= 0 { break }
                let chunk = Data(buffer[0..<count])
                queue.async { self.keepStderr(chunk) }
            }
            close(stderrFD)
            queue.async { self.stderrClosed = true; self.finishIfReady() }
        }
        DispatchQueue.global().async { [self] in
            var buffer = [UInt8](repeating: 0, count: 64 * 1024)
            while true {
                let count = read(stdoutFD, &buffer, buffer.count)
                if count < 0 && errno == EINTR { continue }
                if count <= 0 { break }
                let chunk = Data(buffer[0..<count])
                queue.async { self.consume(chunk) }
            }
            close(stdoutFD)
            queue.async { self.stdoutEnded() }
        }
        DispatchQueue.global().async { [self] in
            var status: Int32 = 0
            while waitpid(pid, &status, 0) < 0 && errno == EINTR {}
            let final = status
            queue.async { self.exited(final) }
        }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .seconds(minutes * 60))
        timer.setEventHandler { [self] in stopOnQueue(.timedOut) }
        timer.resume()
        timeoutTimer = timer
    }

    /// Stop the run (the user's Stop, or the app going away).
    public func stop() { queue.async { self.stopOnQueue(.stopped) } }

    /// Test hook: the time-limit path without waiting minutes.
    func expireNow() { queue.async { self.stopOnQueue(.timedOut) } }

    private func stopOnQueue(_ reason: RunOutcome) {
        guard !done, stopReason == nil else { return }
        stopReason = reason
        signalGroup(SIGINT)
        queue.asyncAfter(deadline: .now() + timings.interruptToTerminate) { [self] in
            guard groupAlive() else { return }
            signalGroup(SIGTERM)
            queue.asyncAfter(deadline: .now() + timings.terminateToKill) { [self] in
                if groupAlive() { signalGroup(SIGKILL) }
            }
        }
    }

    private func signalGroup(_ signal: Int32) { _ = kill(-pid, signal) }

    /// True while the leader is unreaped or any member of its group remains.
    private func groupAlive() -> Bool {
        if !reaped { return true }
        return kill(-pid, 0) == 0
    }

    private func consume(_ chunk: Data) {
        pending.append(chunk)
        while let newline = pending.firstIndex(of: 0x0A) {
            let line = pending[pending.startIndex..<newline]
            pending = Data(pending[pending.index(after: newline)...])
            if skippingLongLine {
                skippingLongLine = false
                continue
            }
            handle(Data(line))
        }
        if pending.count > RunEventParser.maxLineBytes {
            pending = Data()
            skippingLongLine = true
        }
    }

    private func handle(_ line: Data) {
        for event in parser.parse(line: line) {
            switch event {
            case .finished:
                cliFinished = event
            case .started(let session, _):
                if let session { onSession(session) }
                send(event)
            default:
                send(event)
            }
        }
    }

    private func send(_ event: RunEvent) {
        guard !done, sent < Self.maxEvents else { return }
        sent += 1
        emit(event)
    }

    private func keepStderr(_ chunk: Data) {
        stderrTail.append(chunk)
        if stderrTail.count > Self.stderrTailBytes { stderrTail = Data(stderrTail.suffix(Self.stderrTailBytes)) }
    }

    private func stdoutEnded() {
        if !pending.isEmpty, !skippingLongLine { handle(pending) }
        pending = Data()
        stdoutClosed = true
        finishIfReady()
    }

    private func exited(_ status: Int32) {
        exitStatus = status
        reaped = true
        finishIfReady()
        // A leftover member of the group holding stdout open would keep the run "live" forever.
        if !done {
            queue.asyncAfter(deadline: .now() + 5) { [self] in
                if !done { signalGroup(SIGKILL) }
            }
        }
    }

    private func finishIfReady() {
        guard !done, stdoutClosed, let status = exitStatus else { return }
        // stderr usually closes with the process; give it a moment so a failure's reason is read, never longer.
        if !stderrClosed && !stderrGraceOver {
            queue.asyncAfter(deadline: .now() + 0.5) { [self] in stderrGraceOver = true; finishIfReady() }
            return
        }
        done = true
        timeoutTimer?.cancel()
        let elapsed = Int(Date().timeIntervalSince(started).rounded())
        var outcome: RunOutcome
        var seconds: Int? = elapsed, cost: Double?, changed: Int? = parser.changedFiles.count
        if case .finished(let cliOutcome, let cliSeconds, let cliCost, let cliChanged)? = cliFinished {
            outcome = cliOutcome
            seconds = cliSeconds ?? elapsed
            cost = cliCost
            changed = cliChanged
        } else {
            let exitedCleanly = (status & 0x7F) == 0 && ((status >> 8) & 0xFF) == 0
            outcome = exitedCleanly ? .done : .failed
        }
        if let stopReason { outcome = stopReason }
        if outcome == .failed, let reason = parser.reportFallback(String(decoding: stderrTail, as: UTF8.self)) {
            emit(.failure(reason))
        }
        stderrTail = Data()
        emit(.finished(outcome: outcome, seconds: seconds, cost: cost, changed: changed))
        onFinish(outcome)
        if holdsTransaction { xpc_transaction_end() }
    }
}
