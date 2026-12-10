// Unit tests for CLI Runner Slice 2 (Agents tab UI wiring for live headless CLI runs).
// Uses a deterministic FakeAgentCLIRunner (zero real subprocesses, zero XPC, zero real personal data).

import AppKit
import Foundation
import SwiftUI
import Testing
import CounterphaseCore
import CounterphaseRunnerKit
@testable import CounterphaseUI

private let t0 = Date(timeIntervalSince1970: 1_796_817_600) // 9 Dec 2026, 12:00 UTC
private let fakeHome = "/Users/ada"
private let approvedProject = "/Users/ada/Developer/recipe-site"
private let secondProject = "/Users/ada/Developer/garden-planner"

private var utcCalendar: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}

/// Deterministic in-memory fake runner for `AgentCLIRunning` tests (zero subprocesses, zero XPC).
private final class FakeAgentCLIRunner: AgentCLIRunning, @unchecked Sendable {
    struct StartCall: Equatable {
        var id: UUID
        var agent: AgentCLIAgent
        var folder: String
        var mode: RunMode
        var prompt: String
        var model: String?
        var minutes: Int?
    }

    struct FollowUpCall: Equatable {
        var id: UUID
        var previous: UUID
        var mode: RunMode
        var prompt: String
    }

    private let lock = NSLock()
    private var handler: (@Sendable (RunEventEnvelope) -> Void)?
    private var seq = 0

    var installed: [AgentCLIAgent: String] = [
        .claudeCode: "/usr/local/bin/claude",
        .codex: "/opt/homebrew/bin/codex",
        .antigravity: "/usr/local/bin/agy",
    ]
    var startReply: RunReply = .ok
    var followUpReply: RunReply = .ok
    var stopReply: RunReply = .ok
    var terminalReply: RunReply = .ok

    private(set) var availabilityCalls = 0
    private(set) var starts: [StartCall] = []
    private(set) var followUps: [FollowUpCall] = []
    private(set) var stops: [UUID] = []
    private(set) var terminalOpens: [UUID] = []
    private(set) var invalidated = false

    func setEventHandler(_ handler: @escaping @Sendable (RunEventEnvelope) -> Void) {
        lock.withLock { self.handler = handler }
    }

    func availability() async -> [AgentCLIAgent: String] {
        lock.withLock {
            availabilityCalls += 1
            return installed
        }
    }

    func start(id: UUID, agent: AgentCLIAgent, folder: String, mode: RunMode, prompt: String,
               model: String?, minutes: Int?) async -> RunReply {
        lock.withLock {
            starts.append(StartCall(id: id, agent: agent, folder: folder, mode: mode, prompt: prompt, model: model, minutes: minutes))
            return startReply
        }
    }

    func followUp(id: UUID, previous: UUID, mode: RunMode, prompt: String,
                  model: String?, minutes: Int?) async -> RunReply {
        lock.withLock {
            followUps.append(FollowUpCall(id: id, previous: previous, mode: mode, prompt: prompt))
            return followUpReply
        }
    }

    func stop(runID: UUID) async -> RunReply {
        lock.withLock {
            stops.append(runID)
            return stopReply
        }
    }

    func openInTerminal(runID: UUID) async -> RunReply {
        lock.withLock {
            terminalOpens.append(runID)
            return terminalReply
        }
    }

    func invalidate() {
        lock.withLock { invalidated = true }
    }

    /// Emits a `RunEvent` directly as if streamed over XPC.
    func emit(runID: UUID, event: RunEvent) {
        let (envelope, current) = lock.withLock { () -> (RunEventEnvelope, (@Sendable (RunEventEnvelope) -> Void)?) in
            seq += 1
            return (RunEventEnvelope(run: runID, sequence: seq, event: event), handler)
        }
        current?(envelope)
    }
}

@MainActor @Suite struct AgentCLIRunnerTests {
    private func makeHarness(fake: FakeAgentCLIRunner = FakeAgentCLIRunner()) -> (AgentsModel, AgentCLIRunnerClient, FakeAgentCLIRunner) {
        let client = AgentCLIRunnerClient(
            service: fake,
            now: { t0 },
            homeDirectory: { fakeHome },
            eventCoalesceInterval: .zero
        )
        let model = AgentsModel(snapshot: AgentSnapshot(configured: true), now: { t0 }, calendar: utcCalendar)
        model.page.connections = [
            AgentConnection(key: KnownAgent.claudeCode.key, name: "Claude Code", known: .claudeCode),
            AgentConnection(key: KnownAgent.codex.key, name: "Codex", known: .codex),
            AgentConnection(key: KnownAgent.antigravity.key, name: "Antigravity CLI", known: .antigravity),
        ]
        model.cliRunner = client
        return (model, client, fake)
    }

    /// Flushes the `Task { @MainActor in ... }` hops created by `FakeAgentCLIRunner.emit`.
    private func drainMainActor() async {
        for _ in 0..<5 { await Task.yield() }
    }

    // MARK: - Live Streaming & Sidebar Working Count

    @Test func claudeCodeRunStreamsStatusTextAndUpdatesSidebarWorkingCount() async throws {
        let (model, client, fake) = makeHarness()
        _ = try client.addFolder(approvedProject).get()

        let started = try await client.startRun(agent: .claudeCode, folder: approvedProject, mode: .lookOnly,
                                                prompt: "Tidy the print stylesheet").get()
        #expect(fake.starts.count == 1)
        #expect(fake.starts[0].agent == .claudeCode)
        #expect(fake.starts[0].mode == .readOnly)
        #expect(client.visibleRuns(for: KnownAgent.claudeCode.key).map(\.id) == [started.id])

        // Sidebar reflects live working state + "1 working" count in Coding section.
        let activeRows = model.agentRows
        let claudeRow = try #require(activeRows.first { $0.key == KnownAgent.claudeCode.key })
        #expect(claudeRow.state == .working)
        let codingSection = try #require(AgentsModel.sections(activeRows).first { $0.family == .coding })
        #expect(codingSection.count == "1 working")

        // Stream started, thinking, tool steps (including consecutive reads that fold), text deltas, and finished.
        let session = "0199a213-81c0-7800-8aa1-bbab2a035a53"
        fake.emit(runID: started.id, event: .started(session: session, model: "claude-opus-5-5"))
        fake.emit(runID: started.id, event: .thinking)
        fake.emit(runID: started.id, event: .step(kind: .read, what: "print.css", raw: "styles/print.css"))
        fake.emit(runID: started.id, event: .step(kind: .read, what: "layout.css", raw: "styles/layout.css"))
        fake.emit(runID: started.id, event: .step(kind: .edit, what: "print.css", raw: "styles/print.css"))
        fake.emit(runID: started.id, event: .said("Found three conflicting print rules."))
        fake.emit(runID: started.id, event: .said("Cleaned up the media query cascade."))
        await drainMainActor()

        let midRun = try #require(client.run(id: started.id))
        #expect(midRun.isActive)
        #expect(midRun.sessionID == session)
        #expect(midRun.modelName == "claude-opus-5-5")
        #expect(midRun.steps.count == 2)
        #expect(midRun.steps[0].displayLine == "Read 2 files")
        #expect(midRun.steps[1].displayLine == "Edited print.css")
        #expect(midRun.output.contains("Found three conflicting print rules."))
        #expect(midRun.output.contains("Cleaned up the media query cascade."))

        fake.emit(runID: started.id, event: .finished(outcome: .done, seconds: 42, cost: 0.04, changed: 1))
        await drainMainActor()

        let doneRun = try #require(client.run(id: started.id))
        #expect(doneRun.status == .finished)
        #expect(!doneRun.isActive)
        #expect(doneRun.unread)
        #expect(doneRun.durationSeconds == 42)
        #expect(doneRun.changedFiles == 1)

        // Working count clears and newAnswer dot lights up.
        let finishedRows = model.agentRows
        let claudeAfter = try #require(finishedRows.first { $0.key == KnownAgent.claudeCode.key })
        #expect(claudeAfter.state == .ready)
        #expect(claudeAfter.newAnswer)
        let codingAfter = try #require(AgentsModel.sections(finishedRows).first { $0.family == .coding })
        #expect(codingAfter.count == nil)
    }

    @Test func codexAndAntigravityRunsAppearInThreadAndTrackWorkingCount() async throws {
        let (model, client, fake) = makeHarness()
        _ = try client.addFolder(approvedProject).get()
        _ = try client.addFolder(secondProject).get()

        let codexRun = try await client.startRun(agent: .codex, folder: approvedProject, mode: .canEdit,
                                                 prompt: "Add unit test for header").get()
        let agyRun = try await client.startRun(agent: .antigravity, folder: secondProject, mode: .lookOnly,
                                               prompt: "Summarise layout tokens").get()

        #expect(client.activeRunCount == 2)
        let codingBusy = try #require(AgentsModel.sections(model.agentRows).first { $0.family == .coding })
        #expect(codingBusy.count == "2 working")

        fake.emit(runID: codexRun.id, event: .started(session: "11111111-2222-3333-4444-555555555555", model: "gpt-6.2"))
        fake.emit(runID: codexRun.id, event: .step(kind: .run, what: "swift test", raw: "swift test"))
        fake.emit(runID: codexRun.id, event: .said("All 4 header tests pass."))
        fake.emit(runID: codexRun.id, event: .finished(outcome: .done, seconds: 19, cost: nil, changed: 1))

        fake.emit(runID: agyRun.id, event: .started(session: "22222222-3333-4444-5555-666666666666", model: "gemini-pro"))
        fake.emit(runID: agyRun.id, event: .said("Layout tokens define spacing, radii and palette."))
        fake.emit(runID: agyRun.id, event: .finished(outcome: .done, seconds: 8, cost: nil, changed: 0))
        await drainMainActor()

        #expect(client.visibleRuns(for: KnownAgent.codex.key).first?.output == "All 4 header tests pass.")
        #expect(client.visibleRuns(for: KnownAgent.antigravity.key).first?.output == "Layout tokens define spacing, radii and palette.")
        #expect(client.activeRunCount == 0)
        #expect(AgentsModel.sections(model.agentRows).first { $0.family == .coding }?.count == nil)
    }

    // MARK: - Cancellation

    @Test func cancellingActiveRunTransitionsToCancelledAndClearsWorking() async throws {
        let (model, client, fake) = makeHarness()
        _ = try client.addFolder(approvedProject).get()

        let run = try await client.startRun(agent: .claudeCode, folder: approvedProject, prompt: "Audit CSS rules").get()
        #expect(client.hasActiveRun(for: KnownAgent.claudeCode.key))
        #expect(model.agentRows.first { $0.key == KnownAgent.claudeCode.key }?.state == .working)

        let reply = await client.cancel(runID: run.id)
        #expect(reply.accepted)
        #expect(fake.stops == [run.id])

        let stopped = try #require(client.run(id: run.id))
        #expect(stopped.status == .cancelled)
        #expect(!stopped.isActive)
        #expect(!client.hasActiveRun(for: KnownAgent.claudeCode.key))
        #expect(model.agentRows.first { $0.key == KnownAgent.claudeCode.key }?.state == .ready)
        #expect(AgentsModel.sections(model.agentRows).first { $0.family == .coding }?.count == nil)
    }

    // MARK: - Folder Approval & FolderPolicy

    @Test func unapprovedFolderIsRefusedCleanlyAndApprovedFolderProceeds() async throws {
        let (_, client, fake) = makeHarness()
        var saved: [[String]] = []
        client.saveFolders = { saved.append($0) }

        // Unapproved folder refuses cleanly without calling the runner.
        let unapproved = await client.startRun(agent: .claudeCode, folder: approvedProject, prompt: "Inspect README")
        #expect(unapproved == .failure(.notGranted))
        #expect(fake.starts.isEmpty)
        #expect(client.runs.isEmpty)

        // FolderPolicy refuses dangerous locations (/, home, ~/Library, dot-folders, app-writable roots, outside home).
        for forbidden in ["/", fakeHome, "\(fakeHome)/Library/Preferences", "\(fakeHome)/.ssh",
                          "\(fakeHome)/.counterphase", "\(fakeHome)/Documents/Counterphase", "/tmp/project"] {
            #expect(client.addFolder(forbidden) == .failure(.folderRefused), "Expected refusal for \(forbidden)")
        }
        #expect(client.folders.isEmpty)

        // Approving a valid project folder succeeds, persists, and allows the run to proceed.
        let added = try client.addFolder(approvedProject).get()
        #expect(added.name == "recipe-site")
        #expect(saved.last == [approvedProject])

        let started = try await client.startRun(agent: .claudeCode, folder: approvedProject, prompt: "Inspect README").get()
        #expect(started.folder == approvedProject)
        #expect(fake.starts.count == 1)

        // Runner-side grant denial ("Don't allow" in the runner's system dialog) refuses cleanly.
        fake.startReply = .refused(.notGranted)
        let runnerDenied = await client.startRun(agent: .claudeCode, folder: approvedProject, mode: .canEdit, prompt: "Edit files")
        #expect(runnerDenied == .failure(.notGranted))
        #expect(client.runs.count == 1)
    }

    // MARK: - Error & Non-Zero Exit Handling

    @Test func errorAndNonZeroExitStatesRenderPlainErrorsWithoutCrashing() async throws {
        let (model, client, fake) = makeHarness()
        _ = try client.addFolder(approvedProject).get()

        // Non-zero exit / failed run event.
        let run = try await client.startRun(agent: .codex, folder: approvedProject, prompt: "Run checks").get()
        fake.emit(runID: run.id, event: .denied(what: "swift test"))
        fake.emit(runID: run.id, event: .finished(outcome: .failed, seconds: 5, cost: nil, changed: 0))
        await drainMainActor()

        let failedRun = try #require(client.run(id: run.id))
        #expect(!failedRun.isActive)
        #expect(failedRun.errorMessage != nil)
        #expect(failedRun.deniedSteps == ["swift test"])
        #expect(model.agentRows.first { $0.key == KnownAgent.codex.key }?.state == .ready)

        // Timed out run.
        let timed = try await client.startRun(agent: .claudeCode, folder: approvedProject, prompt: "Deep scan").get()
        fake.emit(runID: timed.id, event: .finished(outcome: .timedOut, seconds: 1200, cost: nil, changed: 0))
        await drainMainActor()
        let timedRun = try #require(client.run(id: timed.id))
        #expect(timedRun.status == .timedOut)
        #expect(timedRun.errorMessage?.contains("time limit") == true)

        // Runner refusal (busy / cliMissing).
        fake.startReply = .refused(.busy)
        let busy = await client.startRun(agent: .claudeCode, folder: approvedProject, prompt: "Another task")
        #expect(busy == .failure(.busy))
        #expect(client.lastError?.contains("Two CLI runs") == true)
    }

    @Test func failureReasonReplacesTheGenericLineAndThePillNeverSaysFinishedCleanly() async throws {
        let (_, client, fake) = makeHarness()
        _ = try client.addFolder(approvedProject).get()
        let run = try await client.startRun(agent: .codex, folder: approvedProject, prompt: "Run checks").get()
        fake.emit(runID: run.id, event: .failure(.usageLimit))
        fake.emit(runID: run.id, event: .finished(outcome: .failed, seconds: 3, cost: nil, changed: 0))
        await drainMainActor()
        let failed = try #require(client.run(id: run.id))
        #expect(failed.errorMessage == RunFailure.usageLimit.sentence(agent: "Codex"))
        #expect(AgentFeedDetailPane.activityPhrase(for: failed) == "Couldn't finish")
        #expect(AgentFeedDetailPane.activityTone(for: failed) == .failed)

        // Without a reason the generic line stays.
        let plain = try await client.startRun(agent: .codex, folder: approvedProject, prompt: "Again").get()
        fake.emit(runID: plain.id, event: .finished(outcome: .failed, seconds: 3, cost: nil, changed: 0))
        await drainMainActor()
        #expect(client.run(id: plain.id)?.errorMessage == "Codex stopped without finishing.")

        var timed = failed
        timed.status = .timedOut
        #expect(AgentFeedDetailPane.activityPhrase(for: timed) == "Timed out")
        var stopped = failed
        stopped.status = .cancelled
        #expect(AgentFeedDetailPane.activityPhrase(for: stopped) == "Stopped")
        #expect(AgentFeedDetailPane.activityTone(for: stopped) == .stopped)
        var done = failed
        done.status = .finished
        #expect(AgentFeedDetailPane.activityPhrase(for: done) == "Finished cleanly")
        #expect(AgentFeedDetailPane.activityTone(for: done) == .done)
    }

    // MARK: - Follow-up, Continue in Terminal, Archive & Lazy XPC

    @Test func followUpTerminalHandoffArchiveAndLazyAvailability() async throws {
        // Lazy XPC: constructing XPCAgentCLIRunner never creates an NSXPCConnection at launch.
        let liveTransport = XPCAgentCLIRunner()
        #expect(!liveTransport.hasConnection)

        let (_, client, fake) = makeHarness()
        _ = try client.addFolder(approvedProject).get()

        // Availability is cached across calls until forced.
        await client.checkAvailability()
        await client.checkAvailability()
        #expect(fake.availabilityCalls == 1)
        #expect(client.isAvailable(.claudeCode))
        #expect(client.channel(for: .claudeCode) == .cli)

        await client.checkAvailability(force: true)
        #expect(fake.availabilityCalls == 2)

        // Start a run, capture session ID, verify ResumeScript & openInTerminal & followUp.
        let first = try await client.startRun(agent: .claudeCode, folder: approvedProject, prompt: "Check print styles").get()
        let session = first.id.uuidString.lowercased()
        fake.emit(runID: first.id, event: .started(session: session, model: "claude-opus-5-5"))
        fake.emit(runID: first.id, event: .said("Looks good."))
        fake.emit(runID: first.id, event: .finished(outcome: .done, seconds: 10, cost: nil, changed: 0))
        await drainMainActor()

        let finished = try #require(client.run(id: first.id))
        #expect(finished.canResumeInTerminal)
        let script = try #require(client.resumeCommand(for: finished))
        #expect(script.hasPrefix("#!/bin/sh\n"))
        #expect(script.contains("--resume '\(session)'"))

        try await client.openInTerminal(runID: first.id).get()
        #expect(fake.terminalOpens == [first.id])

        let follow = try await client.followUp(runID: first.id, prompt: "Now check mobile styles").get()
        #expect(fake.followUps.count == 1)
        #expect(fake.followUps[0].previous == first.id)
        #expect(follow.folder == approvedProject)

        client.archiveRun(first.id)
        #expect(client.visibleRuns(for: KnownAgent.claudeCode.key).map(\.id) == [follow.id])
    }
}
