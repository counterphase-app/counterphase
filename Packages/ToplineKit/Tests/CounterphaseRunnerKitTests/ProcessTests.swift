// posix_spawn and run supervision (invariant 11), and the coordinator end to end with fake CLIs: grants and the
// dialog, follow-ups resuming only ledger sessions, two-run limit, connection loss, Open in terminal.

import Darwin
import Foundation
import Testing
@testable import CounterphaseRunnerKit

private let fast = StopTimings(interruptToTerminate: 0.3, terminateToKill: 0.3)

@Suite struct SpawnerTests {
    @Test func spawnsInTheFolderWithOnlyTheGivenEnvironmentAndItsOwnGroup() throws {
        let home = try makeHome()
        try makeDirectory(home + "/Developer/sample-site")
        let folder = try FolderPolicy.verify(home + "/Developer/sample-site", home: home).get()
        let fd = try FolderPolicy.openVerified(folder).get()
        defer { close(fd) }
        // A descriptor the runner did not mark close-on-exec must still not reach the child.
        let leaked = open("/dev/null", O_RDONLY)
        #expect(dup2(leaked, 57) == 57)
        defer { close(leaked); close(57) }

        let env = ["HOME": home, "PATH": "/usr/bin:/bin", "MARKER": "ok"]
        let script = "pwd -P; /usr/bin/env | /usr/bin/sort; echo pgid=$(/bin/ps -o pgid= -p $$ | tr -d ' ') pid=$$; ls /dev/fd | tr '\\n' ' '"
        let process = try Spawner.spawn(executable: "/bin/sh", arguments: ["sh", "-c", script], environment: env, directoryFD: fd)
        close(process.stdin)
        var output = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = read(process.stdout, &buffer, buffer.count)
            if count <= 0 { break }
            output.append(contentsOf: buffer[0..<count])
        }
        close(process.stdout)
        Spawner.drain(process.stderr)
        var status: Int32 = 0
        waitpid(process.pid, &status, 0)

        let lines = String(decoding: output, as: UTF8.self).split(separator: "\n").map(String.init)
        #expect(lines.first == folder.path)
        let envLines = lines.filter { $0.contains("=") && !$0.hasPrefix("pgid=") }
        #expect(Set(envLines.map { String($0.split(separator: "=")[0]) }).isSubset(of: ["HOME", "PATH", "MARKER", "PWD", "SHLVL", "_", "OLDPWD"]))
        #expect(envLines.contains("MARKER=ok"))
        let ids = try #require(lines.first { $0.hasPrefix("pgid=") })
        #expect(ids == "pgid=\(process.pid) pid=\(process.pid)")
        let fds = try #require(lines.last).split(separator: " ").compactMap { Int($0) }
        #expect(!fds.contains(57))
        // 0-2 are the pipes; 3 and 4 are the shell's own pipeline to `ls` and `ls`'s directory handle.
        #expect(fds.allSatisfy { $0 <= 4 })
    }

    @Test func refusesBadInput() {
        #expect(throws: RunProblem.spawnFailed) { try Spawner.spawn(executable: "sh", arguments: ["sh"], environment: [:], directoryFD: nil) }
        #expect(throws: RunProblem.spawnFailed) { try Spawner.spawn(executable: "/bin/sh", arguments: [], environment: [:], directoryFD: nil) }
        #expect(throws: RunProblem.spawnFailed) { try Spawner.spawn(executable: "/bin/sh", arguments: ["sh"], environment: ["A=B": "x"], directoryFD: nil) }
        #expect(throws: RunProblem.spawnFailed) { try Spawner.spawn(executable: "/nonexistent/cli", arguments: ["cli"], environment: [:], directoryFD: nil) }
    }
}

@Suite struct RunSupervisorTests {
    private func supervise(_ script: String, prompt: String, agent: RunAgent = .claudeCode) throws -> (RunSupervisor, Collector<RunEvent>, Collector<RunOutcome>) {
        let process = try Spawner.spawn(executable: "/bin/sh", arguments: ["sh", "-c", script], environment: ["PATH": "/usr/bin:/bin"], directoryFD: nil)
        let events = Collector<RunEvent>(), outcomes = Collector<RunOutcome>()
        let supervisor = RunSupervisor(run: UUID(), agent: agent, process: process, prompt: prompt, minutes: 1, timings: fast, holdTransaction: false,
                                       emit: { events.append($0) }, onSession: { _ in }, onFinish: { outcomes.append($0) })
        return (supervisor, events, outcomes)
    }

    @Test func promptGoesOnStdinAndOneFinishedComesLast() async throws {
        // The fake CLI echoes its stdin; the "prompt" is the fixture stream, so the events prove stdin delivery.
        let (_, events, outcomes) = try supervise("cat; echo 'stderr noise SECRET_TOOL_OUTPUT' >&2", prompt: try Fixture.text("claude-stream"))
        #expect(await waitUntil { outcomes.all.count == 1 })
        let all = events.all
        #expect(all.first == .started(session: "3f2c1a9e-0000-4000-8000-000000000001", model: "claude-example-model"))
        #expect(all.last == .finished(outcome: .done, seconds: 242, cost: 0.42, changed: 1))
        #expect(all.filter { if case .finished = $0 { true } else { false } }.count == 1)
        #expect(!String(decoding: try JSONEncoder().encode(all), as: UTF8.self).contains("SECRET"))
    }

    @Test func exitStatusDecidesWhenTheCLISaysNothing() async throws {
        let (_, events, outcomes) = try supervise("cat >/dev/null; exit 3", prompt: "hello", agent: .codex)
        #expect(await waitUntil { outcomes.all.count == 1 })
        if case .finished(let outcome, _, _, _)? = events.all.last { #expect(outcome == .failed) } else { Issue.record("no finish") }
    }

    @Test func stopEscalatesToTheWholeGroup() async throws {
        // Ignores SIGINT and SIGTERM, with a grandchild in the same group: only SIGKILL to -pgid ends it.
        let (supervisor, events, outcomes) = try supervise("trap '' INT TERM; cat >/dev/null; /bin/sleep 60 & wait", prompt: "hello")
        let started = Date()
        try await Task.sleep(for: .milliseconds(200))
        supervisor.stop()
        #expect(await waitUntil(5) { outcomes.all.count == 1 })
        #expect(Date().timeIntervalSince(started) >= 0.6)
        #expect(outcomes.all == [.stopped])
        if case .finished(let outcome, _, _, _)? = events.all.last { #expect(outcome == .stopped) } else { Issue.record("no finish") }
        #expect(kill(-supervisor.pid, 0) != 0)
    }

    @Test func interruptIsEnoughForAWellBehavedCLI() async throws {
        let (supervisor, _, outcomes) = try supervise("cat >/dev/null; /bin/sleep 60", prompt: "hello")
        try await Task.sleep(for: .milliseconds(200))
        let stoppedAt = Date()
        supervisor.stop()
        #expect(await waitUntil(5) { outcomes.all.count == 1 })
        #expect(Date().timeIntervalSince(stoppedAt) < 0.3)
    }

    @Test func timeLimitStopsTheRun() async throws {
        let (supervisor, _, outcomes) = try supervise("cat >/dev/null; /bin/sleep 60", prompt: "hello")
        supervisor.expireNow()
        #expect(await waitUntil(5) { outcomes.all.count == 1 })
        #expect(outcomes.all == [.timedOut])
    }
}

/// A dialog stub: answers from a script and counts calls.
final class StubPrompter: GrantPrompter, @unchecked Sendable {
    private let lock = NSLock()
    private var answers: [GrantAnswer]
    private(set) var asked: [(RunAgent, String, String)] = []

    init(_ answers: [GrantAnswer]) { self.answers = answers }

    func ask(agent: RunAgent, folder: VerifiedFolder, binary: ResolvedBinary) -> GrantAnswer {
        lock.lock()
        defer { lock.unlock() }
        asked.append((agent, folder.path, binary.path))
        return answers.isEmpty ? .deny : answers.removeFirst()
    }

    var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return asked.count
    }
}

@Suite struct RunnerCoreTests {
    struct Rig {
        var home: String
        var bin: String
        var folder: String
        var core: RunnerCore
        var prompter: StubPrompter
        var opened: Collector<String>
        var store: RunnerStore
    }

    /// Fake `claude` prints its argv and working folder as an assistant message, then echoes stdin (the prompt);
    /// fake `codex` reports a thread id and then sleeps until stopped.
    private func rig(_ answers: [GrantAnswer]) throws -> Rig {
        let home = try makeHome()
        let folder = home + "/Developer/sample-site"
        try makeDirectory(folder)
        try makeDirectory(home + "/Library/Application Support")
        let bin = try makeBinDirectory()
        try writeScript(bin, "claude", """
        printf '{"type":"assistant","message":{"content":[{"type":"text","text":"ARGS %s CWD %s HOME %s"}]}}\\n' "$*" "$(pwd -P)" "$HOME"
        cat
        """)
        try writeScript(bin, "codex", """
        cat >/dev/null
        printf '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}\\n'
        /bin/sleep 60
        """)
        let store = try RunnerStore.prepare(at: RunnerStore.defaultDirectory(account: account(home: home), debug: true))
        let prompter = StubPrompter(answers)
        let opened = Collector<String>()
        var limiter = GrantRateLimiter()
        limiter.minimumGap = 0
        let core = try RunnerCore(.init(account: account(home: home), store: store, prompter: prompter, searchPath: { [bin] }, inherited: ["DYLD_INSERT_LIBRARIES": "/tmp/x"],
                                        timings: fast, rateLimiter: limiter, holdTransactions: false, open: { opened.append($0); return true }))
        return Rig(home: home, bin: bin, folder: folder, core: core, prompter: prompter, opened: opened, store: store)
    }

    private func request(_ rig: Rig, id: UUID = UUID(), agent: String = "claude-code", mode: String = "readOnly", extra: [String: Any] = [:]) throws -> Data {
        let base: [String: Any] = ["id": id.uuidString, "agent": agent, "folder": rig.folder, "mode": mode, "prompt": "Tidy the print stylesheet."]
        return try JSONSerialization.data(withJSONObject: base.merging(extra) { $1 })
    }

    private func start(_ rig: Rig, _ data: Data, connection: Int = 1, sink: Collector<Data> = Collector()) async -> RunReply {
        await awaitReply { reply in rig.core.start(data, connection: connection, sink: { sink.append($0) }, reply: reply) }
    }

    private func said(_ sink: Collector<Data>) -> [String] {
        sink.all.compactMap { try? JSONDecoder().decode(RunEventEnvelope.self, from: $0) }.compactMap { if case .said(let text) = $0.event { text } else { nil } }
    }

    private func finished(_ sink: Collector<Data>) -> Bool {
        sink.all.compactMap { try? JSONDecoder().decode(RunEventEnvelope.self, from: $0) }.contains { if case .finished = $0.event { true } else { false } }
    }

    @Test func deniedGrantRefusesAndIsNotAskedAgainAtOnce() async throws {
        let rig = try rig([.deny])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        #expect(await start(rig, try request(rig)) == .refused(.notGranted))
        #expect(rig.prompter.count == 1)
        let asked = try #require(rig.prompter.asked.first)
        #expect(asked.1 == rig.folder && asked.2 == PathTools.realPath(rig.bin + "/claude"))
        #expect(await start(rig, try request(rig)) == .refused(.promptLimited))
        #expect(rig.prompter.count == 1)
        #expect(rig.core.liveRuns == 0)
    }

    @Test func lookOnlyGrantRunsLookOnlyButAsksAgainForEdits() async throws {
        let rig = try rig([.grant(.lookOnly), .deny])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        let id = UUID()
        let sink = Collector<Data>()
        #expect(await start(rig, try request(rig, id: id), sink: sink) == .ok)
        #expect(await waitUntil { finished(sink) })
        let text = try #require(said(sink).first)
        #expect(text.contains("ARGS -p --restricted --strict-mcp-config --output-format stream-json --verbose --session-id \(id.uuidString.lowercased()) --permission-mode plan --permission-prompts none"))
        #expect(text.contains("CWD \(rig.folder)"))
        #expect(text.contains("HOME \(rig.home)"))
        #expect(rig.core.ledgerEntry(id)?.session == id.uuidString.lowercased())
        // Second Look-only run: no dialog.
        let sink2 = Collector<Data>()
        #expect(await start(rig, try request(rig), sink: sink2) == .ok)
        #expect(rig.prompter.count == 1)
        #expect(await waitUntil { finished(sink2) })
        // Can edit needs an upgrade; the user says no.
        #expect(await start(rig, try request(rig, mode: "full")) == .refused(.notGranted))
        #expect(rig.prompter.count == 2)
        let folder = try FolderPolicy.verify(rig.folder, home: rig.home).get()
        #expect(rig.core.grantLevel(agent: .claudeCode, folder: folder) == .lookOnly)
        // Grants live in the runner's directory, not under ~/.counterphase.
        #expect(FileManager.default.fileExists(atPath: rig.store.path(ApprovedFolders.fileName)))
        #expect(!FileManager.default.fileExists(atPath: rig.home + "/.counterphase"))
    }

    @Test func refusesSmuggledFieldsBadFoldersAndDuplicates() async throws {
        let rig = try rig([.grant(.canEdit)])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        #expect(await start(rig, try request(rig, extra: ["executable": "/bin/sh"])) == .refused(.malformed))
        #expect(await start(rig, try request(rig, extra: ["folder": rig.home])) == .refused(.folderRefused))
        try makeDirectory(rig.home + "/.ssh")
        #expect(await start(rig, try request(rig, extra: ["folder": rig.home + "/.ssh"])) == .refused(.folderRefused))
        #expect(await start(rig, try request(rig, extra: ["model": "--dangerously-skip-permissions"])) == .refused(.badModel))
        #expect(rig.prompter.count == 0)
        let id = UUID()
        let sink = Collector<Data>()
        #expect(await start(rig, try request(rig, id: id), sink: sink) == .ok)
        #expect(await start(rig, try request(rig, id: id)) == .refused(.duplicateRun))
        #expect(await waitUntil { finished(sink) })
    }

    @Test func followUpResumesOnlyTheLedgerSession() async throws {
        let rig = try rig([.grant(.canEdit)])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        let first = UUID()
        let sink = Collector<Data>()
        #expect(await start(rig, try request(rig, id: first), sink: sink) == .ok)
        #expect(await waitUntil { finished(sink) })

        let next = UUID()
        let command = try JSONSerialization.data(withJSONObject: ["id": next.uuidString, "previous": first.uuidString, "mode": "full", "prompt": "And the footer?"])
        let sink2 = Collector<Data>()
        let reply = await awaitReply { reply in rig.core.followUp(command, connection: 1, sink: { sink2.append($0) }, reply: reply) }
        #expect(reply == .ok)
        #expect(await waitUntil { finished(sink2) })
        let text = try #require(said(sink2).first)
        #expect(text.contains("--resume \(first.uuidString.lowercased()) --permission-mode acceptEdits"))
        #expect(!text.contains("--session-id"))

        let unknown = try JSONSerialization.data(withJSONObject: ["id": UUID().uuidString, "previous": UUID().uuidString, "mode": "readOnly", "prompt": "Hi"])
        #expect(await awaitReply { reply in rig.core.followUp(unknown, connection: 1, sink: { _ in }, reply: reply) } == .refused(.unknownRun))
        let smuggled = try JSONSerialization.data(withJSONObject: ["id": UUID().uuidString, "previous": first.uuidString, "mode": "readOnly", "prompt": "Hi",
                                                                    "session": "0199a213-81c0-7800-8aa1-bbab2a035a53"])
        #expect(await awaitReply { reply in rig.core.followUp(smuggled, connection: 1, sink: { _ in }, reply: reply) } == .refused(.malformed))

        // The folder was replaced since: the follow-up is refused.
        try FileManager.default.moveItem(atPath: rig.folder, toPath: rig.folder + "-old")
        try makeDirectory(rig.folder)
        let again = try JSONSerialization.data(withJSONObject: ["id": UUID().uuidString, "previous": first.uuidString, "mode": "readOnly", "prompt": "Hi"])
        #expect(await awaitReply { reply in rig.core.followUp(again, connection: 1, sink: { _ in }, reply: reply) } == .refused(.folderChanged))
    }

    @Test func atMostTwoRunsAndConnectionLossStopsThem() async throws {
        let rig = try rig([.grant(.lookOnly)])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        let a = UUID(), b = UUID()
        let sinkA = Collector<Data>(), sinkB = Collector<Data>()
        #expect(await start(rig, try request(rig, id: a, agent: "codex"), connection: 7, sink: sinkA) == .ok)
        #expect(await start(rig, try request(rig, id: b, agent: "codex"), connection: 7, sink: sinkB) == .ok)
        #expect(await start(rig, try request(rig, agent: "codex"), connection: 7) == .refused(.busy))
        #expect(rig.core.liveRuns == 2)
        // Codex reported its own thread id; the ledger keeps it.
        #expect(await waitUntil { rig.core.ledgerEntry(a)?.session == "0199a213-81c0-7800-8aa1-bbab2a035a53" })

        let stopReply = await awaitReply { reply in rig.core.stop(a, reply: reply) }
        #expect(stopReply == .ok)
        #expect(await waitUntil { finished(sinkA) })
        rig.core.connectionClosed(7)
        #expect(await waitUntil { finished(sinkB) && rig.core.liveRuns == 0 })
        #expect(rig.core.ledgerEntry(a)?.outcome == .stopped)
        #expect(rig.core.ledgerEntry(b)?.outcome == .stopped)
        #expect(await awaitReply { reply in rig.core.stop(UUID(), reply: reply) } == .refused(.unknownRun))
        // A closed connection cannot start anything new.
        #expect(await start(rig, try request(rig, agent: "codex"), connection: 7) == .refused(.unknownRun))
    }

    @Test func openInTerminalWritesTheScriptInTheRunnerDirectory() async throws {
        let rig = try rig([.grant(.lookOnly)])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        let id = UUID()
        let sink = Collector<Data>()
        #expect(await start(rig, try request(rig, id: id), sink: sink) == .ok)
        #expect(await waitUntil { finished(sink) })
        #expect(await awaitReply { reply in rig.core.openInTerminal(id, reply: reply) } == .ok)
        let path = try #require(rig.opened.all.first)
        #expect(path == rig.store.directory + "/runs/\(id.uuidString.lowercased())/resume.command")
        let text = try String(contentsOfFile: path, encoding: .utf8)
        #expect(text == "#!/bin/sh\ncd -- '\(rig.folder)' || exit 1\nexec '\(PathTools.realPath(rig.bin + "/claude")!)' --resume '\(id.uuidString.lowercased())'\n")
        #expect(await awaitReply { reply in rig.core.openInTerminal(UUID(), reply: reply) } == .refused(.unknownRun))
    }

    @Test func availabilityListsResolvedCLIs() throws {
        let rig = try rig([])
        defer { try? FileManager.default.removeItem(atPath: rig.bin) }
        let found = rig.core.availability()
        #expect(found["claude-code"] == PathTools.realPath(rig.bin + "/claude"))
        #expect(found["codex"] == PathTools.realPath(rig.bin + "/codex"))
    }
}
