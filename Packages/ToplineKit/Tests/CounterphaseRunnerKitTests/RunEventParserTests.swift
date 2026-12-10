// The stream parser (invariant 12) on synthetic Claude Code stream-json and Codex --json fixtures. The fixtures plant
// SECRET_TOOL_OUTPUT in tool results and command output and SECRET_REASONING in thinking and reasoning text; neither
// may ever appear in an event.

import Foundation
import Testing
@testable import CounterphaseRunnerKit

private func parse(_ agent: RunAgent, _ lines: [Data]) -> [RunEvent] {
    var parser = RunEventParser(agent: agent)
    return lines.flatMap { parser.parse(line: $0) }
}

private func encoded(_ events: [RunEvent]) throws -> String {
    String(decoding: try JSONEncoder().encode(events), as: UTF8.self)
}

@Suite struct RunEventParserTests {
    @Test func claudeStreamBecomesTheSmallVocabulary() throws {
        let events = parse(.claudeCode, try Fixture.lines("claude-stream"))
        #expect(events == [
            .started(session: "3f2c1a9e-0000-4000-8000-000000000001", model: "claude-example-model"),
            .thinking,
            .step(kind: .read, what: "print.css", raw: "/Users/example/Developer/sample-site/styles/print.css"),
            .step(kind: .search, what: "@media print", raw: nil),
            .step(kind: .edit, what: "print.css", raw: "/Users/example/Developer/sample-site/styles/print.css"),
            .step(kind: .tool, what: "notes: search", raw: nil),
            .said("The print stylesheet had three rules fighting each other.[31m Fixed.\nDone."),
            .denied(what: "swift test"),
            .finished(outcome: .done, seconds: 242, cost: 0.42, changed: 1),
        ])
    }

    @Test func codexStreamBecomesTheSmallVocabulary() throws {
        let events = parse(.codex, try Fixture.lines("codex-stream"))
        #expect(events == [
            .started(session: "0199a213-81c0-7800-8aa1-bbab2a035a53", model: nil),
            .thinking,
            .step(kind: .run, what: "rg -n \"@media print\" styles", raw: "rg -n \"@media print\" styles"),
            .step(kind: .run, what: "swift test", raw: "swift test"),
            .denied(what: "swift test"),
            .step(kind: .edit, what: "print.css", raw: "/Users/example/Developer/sample-site/styles/print.css"),
            .step(kind: .tool, what: "notes: search", raw: nil),
            .step(kind: .web, what: "css print media query", raw: nil),
            .said("I merged the duplicate print rules into one block."),
            .finished(outcome: .done, seconds: nil, cost: nil, changed: 1),
        ])
    }

    @Test func dropsToolOutputAndReasoning() throws {
        for (agent, name) in [(RunAgent.claudeCode, "claude-stream"), (.codex, "codex-stream")] {
            let text = try encoded(parse(agent, try Fixture.lines(name)))
            #expect(!text.contains("SECRET_TOOL_OUTPUT"), "\(name)")
            #expect(!text.contains("SECRET_REASONING"), "\(name)")
        }
    }

    @Test func capsLengths() throws {
        let longCommand = String(repeating: "x", count: 5000)
        let longText = String(repeating: "word ", count: 10_000)
        let claude: [String: Any] = ["type": "assistant", "message": ["content": [
            ["type": "tool_use", "name": "Bash", "input": ["command": longCommand]],
            ["type": "tool_use", "name": "Read", "input": ["file_path": "/Users/example/" + String(repeating: "d/", count: 200) + "f.txt"]],
            ["type": "tool_use", "name": "mcp__" + String(repeating: "s", count: 300) + "__tool", "input": [:]],
            ["type": "text", "text": longText],
        ]]]
        let events = parse(.claudeCode, [try JSONSerialization.data(withJSONObject: claude)])
        #expect(events.count == 4)
        for event in events {
            switch event {
            case .step(_, let what, let raw):
                #expect(what.count <= RunEventParser.maxStepCharacters)
                #expect((raw?.count ?? 0) <= RunEventParser.maxStepCharacters)
            case .said(let text):
                #expect(text.count == RunEventParser.maxSaidCharacters)
                #expect(text.hasSuffix("…"))
            default:
                Issue.record("unexpected \(event)")
            }
        }
        let denial: [String: Any] = ["type": "result", "subtype": "error_during_execution", "is_error": true,
                                     "permission_denials": [["tool_name": "Bash", "tool_input": ["command": longCommand]]]]
        let result = parse(.claudeCode, [try JSONSerialization.data(withJSONObject: denial)])
        if case .denied(let what) = result.first { #expect(what.count <= RunEventParser.maxStepCharacters) } else { Issue.record("no denial") }
        if case .finished(let outcome, _, _, _) = result.last { #expect(outcome == .failed) } else { Issue.record("no finish") }
    }

    @Test func ignoresOversizedMalformedAndUnknownLines() throws {
        var parser = RunEventParser(agent: .codex)
        let huge = Data(("{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"" + String(repeating: "a", count: RunEventParser.maxLineBytes) + "\"}}").utf8)
        #expect(parser.parse(line: huge).isEmpty)
        #expect(parser.parse(line: Data("{".utf8)).isEmpty)
        #expect(parser.parse(line: Data("{\"type\":\"brand.new.event\"}".utf8)).isEmpty)
        #expect(parser.parse(line: Data("{\"no\":\"type\"}".utf8)).isEmpty)
        #expect(parser.parse(line: Data()).isEmpty)
        // A non-UUID session is not passed on.
        #expect(parser.parse(line: Data("{\"type\":\"thread.started\",\"thread_id\":\"../../etc\"}".utf8)) == [.started(session: nil, model: nil)])
        // A failed turn does not forward its message.
        let failed = parser.parse(line: Data("{\"type\":\"turn.failed\",\"error\":{\"message\":\"SECRET_TOOL_OUTPUT\"}}".utf8))
        #expect(failed == [.finished(outcome: .failed, seconds: nil, cost: nil, changed: 0)])
    }

    @Test func clipRemovesControlCharacters() {
        #expect(RunEventParser.clip("a\u{1B}[2J\nb\tc\u{202E}d", 120) == "a [2J b c d")
        #expect(RunEventParser.clip(String(repeating: "x", count: 200), 10).count == 10)
    }

    @Test func antigravityStreamJsonEvents() throws {
        let lines = [
            #"{"event":"init","conversation_id":"31551f7f-9627-4741-bb83-eb64cf1d0c8d","init":{"model":"gemini-4-neon-medium"}}"#,
            #"{"event":"step_update","step_update":{"step_index":0,"state":"DONE","step_type":"user_input"}}"#,
            #"{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"thinking"}}"#,
            #"{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool_call","tool_name":"view_file","path":"/tmp/a/App.swift"}}"#,
            #"{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hello "}}"#,
            #"{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"world.\n"}}"#,
            #"{"event":"result","result":{"conversation_id":"31551f7f-9627-4741-bb83-eb64cf1d0c8d","status":"SUCCESS","response":"Hello world.\n","duration_seconds":2.49}}"#,
        ].map { Data($0.utf8) }
        let events = parse(.antigravity, lines)
        #expect(events == [
            .started(session: "31551f7f-9627-4741-bb83-eb64cf1d0c8d", model: "gemini-4-neon-medium"),
            .thinking,
            .step(kind: .read, what: "App.swift", raw: "/tmp/a/App.swift"),
            .said("Hello world."),
            .finished(outcome: .done, seconds: 2, cost: nil, changed: 0),
        ])
    }
}
