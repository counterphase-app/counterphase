// Why a run failed (10 December 2026): only a fixed `RunFailure` crosses to the app, chosen from the CLI's error event
// or the supervisor's bounded stderr tail. The CLI's own words (which can quote tool output) never do (invariant 12).

import Foundation
import Testing
@testable import CounterphaseRunnerKit

private let fast = StopTimings(interruptToTerminate: 0.3, terminateToKill: 0.3)

@Suite struct RunFailureTests {
    @Test func classifiesCommonCLIErrors() {
        #expect(RunFailure.classify("You've hit your usage limit. Upgrade to Pro or try again in 3 hours.") == .usageLimit)
        #expect(RunFailure.classify("Claude AI usage limit reached|1765400000") == .usageLimit)
        #expect(RunFailure.classify("Credit balance is too low") == .usageLimit)
        #expect(RunFailure.classify("unexpected status 429 Too Many Requests") == .rateLimited)
        #expect(RunFailure.classify("Invalid API key · Please run /login") == .signedOut)
        #expect(RunFailure.classify("The model `o99` does not exist or you do not have access to it.") == .modelUnavailable)
        #expect(RunFailure.classify("prompt is too long: 250000 tokens > 200000 maximum") == .contextTooLong)
        #expect(RunFailure.classify("Overloaded") == .overloaded)
        #expect(RunFailure.classify("stream disconnected before completion: error sending request") == .offline)
        #expect(RunFailure.classify("SECRET_TOOL_OUTPUT") == nil)
        #expect(RunFailure.classify("") == nil)
    }

    @Test func everyReasonReadsAsASentenceNamingTheAgent() {
        for reason in RunFailure.allCases {
            let line = reason.sentence(agent: "Codex")
            #expect(line.contains("Codex"))
            #expect(line.hasSuffix("."))
        }
    }

    @Test func codexTurnFailedSendsTheReasonButNeverTheText() throws {
        var parser = RunEventParser(agent: .codex)
        let line = #"{"type":"turn.failed","error":{"message":"You've hit your usage limit. SECRET_TOOL_OUTPUT"}}"#
        let events = parser.parse(line: Data(line.utf8))
        #expect(events == [.failure(.usageLimit), .finished(outcome: .failed, seconds: nil, cost: nil, changed: 0)])
        #expect(!String(decoding: try JSONEncoder().encode(events), as: UTF8.self).contains("SECRET"))
    }

    @Test func codexErrorEventReportsOnce() {
        var parser = RunEventParser(agent: .codex)
        #expect(parser.parse(line: Data(#"{"type":"error","message":"429 Too Many Requests"}"#.utf8)) == [.failure(.rateLimited)])
        // The reason is already known: turn.failed adds only the finish.
        #expect(parser.parse(line: Data(#"{"type":"turn.failed","error":{"message":"429 Too Many Requests"}}"#.utf8))
            == [.finished(outcome: .failed, seconds: nil, cost: nil, changed: 0)])
    }

    @Test func claudeErrorResultSendsTheReason() {
        var parser = RunEventParser(agent: .claudeCode)
        let line = #"{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login","duration_ms":900}"#
        let events = parser.parse(line: Data(line.utf8))
        #expect(events.contains(.failure(.signedOut)))
        if case .finished(let outcome, _, _, _)? = events.last { #expect(outcome == .failed) } else { Issue.record("no finish") }
    }

    @Test func supervisorClassifiesTheStderrTailWithoutForwardingIt() async throws {
        let script = "cat >/dev/null; echo 'ERROR: unexpected status 429 Too Many Requests SECRET_TOOL_OUTPUT' >&2; exit 1"
        let process = try Spawner.spawn(executable: "/bin/sh", arguments: ["sh", "-c", script], environment: ["PATH": "/usr/bin:/bin"], directoryFD: nil)
        let events = Collector<RunEvent>(), outcomes = Collector<RunOutcome>()
        _ = RunSupervisor(run: UUID(), agent: .codex, process: process, prompt: "hello", minutes: 1, timings: fast, holdTransaction: false,
                          emit: { events.append($0) }, onSession: { _ in }, onFinish: { outcomes.append($0) })
        #expect(await waitUntil { outcomes.all.count == 1 })
        let all = events.all
        #expect(all.suffix(2) == [.failure(.rateLimited), .finished(outcome: .failed, seconds: all.last.flatMap {
            if case .finished(_, let s, _, _) = $0 { s } else { nil } }, cost: nil, changed: 0)])
        #expect(!String(decoding: try JSONEncoder().encode(all), as: UTF8.self).contains("SECRET"))
    }

    @Test func cleanRunsIgnoreStderr() async throws {
        let script = "cat >/dev/null; echo 'rate limit warning' >&2; exit 0"
        let process = try Spawner.spawn(executable: "/bin/sh", arguments: ["sh", "-c", script], environment: ["PATH": "/usr/bin:/bin"], directoryFD: nil)
        let events = Collector<RunEvent>(), outcomes = Collector<RunOutcome>()
        _ = RunSupervisor(run: UUID(), agent: .codex, process: process, prompt: "hello", minutes: 1, timings: fast, holdTransaction: false,
                          emit: { events.append($0) }, onSession: { _ in }, onFinish: { outcomes.append($0) })
        #expect(await waitUntil { outcomes.all.count == 1 })
        #expect(!events.all.contains { if case .failure = $0 { true } else { false } })
    }
}
