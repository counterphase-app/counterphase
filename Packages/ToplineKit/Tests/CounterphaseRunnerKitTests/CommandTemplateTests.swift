// Golden argv vectors (invariants 4 and 10) and the request wire format (invariant 3).

import Foundation
import Testing
@testable import CounterphaseRunnerKit

private let run = UUID(uuidString: "3F2C1A9E-0000-4000-8000-000000000001")!
private let resumed = "0199a213-81c0-7800-8aa1-bbab2a035a53"

@Suite struct CommandTemplateTests {
    // MARK: Golden vectors

    @Test func claudeLookOnly() throws {
        for mode in [RunMode.readOnly, .proposeOnly] {
            #expect(try CommandTemplate.arguments(agent: .claudeCode, mode: mode, model: nil, launch: .new(run)) == [
                "-p", "--restricted", "--strict-mcp-config", "--output-format", "stream-json", "--verbose",
                "--session-id", "3f2c1a9e-0000-4000-8000-000000000001",
                "--permission-mode", "plan", "--permission-prompts", "none",
            ])
        }
    }

    @Test func claudeCanEditWithModel() throws {
        #expect(try CommandTemplate.arguments(agent: .claudeCode, mode: .full, model: "claude-opus-5-5", launch: .new(run)) == [
            "-p", "--restricted", "--strict-mcp-config", "--output-format", "stream-json", "--verbose",
            "--session-id", "3f2c1a9e-0000-4000-8000-000000000001",
            "--permission-mode", "acceptEdits", "--permission-prompts", "none",
            "--model=claude-opus-5-5",
        ])
    }

    @Test func claudeResume() throws {
        #expect(try CommandTemplate.arguments(agent: .claudeCode, mode: .readOnly, model: nil, launch: .resume(resumed.uppercased())) == [
            "-p", "--restricted", "--strict-mcp-config", "--output-format", "stream-json", "--verbose",
            "--resume", resumed,
            "--permission-mode", "plan", "--permission-prompts", "none",
        ])
        #expect(try CommandTemplate.arguments(agent: .claudeCode, mode: .full, model: "sonnet", launch: .resume(resumed)) == [
            "-p", "--restricted", "--strict-mcp-config", "--output-format", "stream-json", "--verbose",
            "--resume", resumed,
            "--permission-mode", "acceptEdits", "--permission-prompts", "none",
            "--model=sonnet",
        ])
    }

    @Test func codexLookOnly() throws {
        for mode in [RunMode.readOnly, .proposeOnly] {
            #expect(try CommandTemplate.arguments(agent: .codex, mode: mode, model: nil, launch: .new(run)) == ["exec", "--json", "--sandbox", "read-only", "-"])
        }
    }

    @Test func codexCanEditWithModel() throws {
        #expect(try CommandTemplate.arguments(agent: .codex, mode: .full, model: "gpt-6.2", launch: .new(run))
            == ["exec", "--json", "--sandbox", "workspace-write", "--model=gpt-6.2", "-"])
    }

    @Test func codexResume() throws {
        #expect(try CommandTemplate.arguments(agent: .codex, mode: .readOnly, model: nil, launch: .resume(resumed))
            == ["exec", "--json", "--sandbox", "read-only", "resume", resumed, "-"])
        #expect(try CommandTemplate.arguments(agent: .codex, mode: .full, model: "o9", launch: .resume(resumed))
            == ["exec", "--json", "--sandbox", "workspace-write", "--model=o9", "resume", resumed, "-"])
    }

    @Test func antigravityVectors() throws {
        #expect(try CommandTemplate.arguments(agent: .antigravity, mode: .readOnly, model: nil, launch: .new(run))
            == ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", "plan"])
        #expect(try CommandTemplate.arguments(agent: .antigravity, mode: .proposeOnly, model: "gemini-4-neon-medium", launch: .new(run))
            == ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", "plan", "--model", "gemini-4-neon-medium"])
        #expect(try CommandTemplate.arguments(agent: .antigravity, mode: .full, model: "gemini-4-neon-high", launch: .resume(resumed))
            == ["--input-format", "stream-json", "--output-format", "stream-json", "--mode", "accept-edits", "--model", "gemini-4-neon-high", "--resume", resumed])
        let stdin = CommandTemplate.stdinData(agent: .antigravity, prompt: "Hello\nworld")
        #expect(stdin.last == 0x0A)
        let obj = try JSONSerialization.jsonObject(with: stdin) as? [String: Any]
        #expect(obj?["event"] as? String == "user")
        #expect((obj?["message"] as? [String: Any])?["content"] as? String == "Hello\nworld")
    }

    @Test func codexNeverNamesTheFolder() throws {
        for mode in RunMode.allCases {
            let argv = try CommandTemplate.arguments(agent: .codex, mode: mode, model: nil, launch: .new(run))
            #expect(!argv.contains("-C") && !argv.contains("--cd") && !argv.contains { $0.hasPrefix("/") })
        }
    }

    // MARK: Never a bypass

    @Test func noCombinationProducesABypassFlag() throws {
        let models: [String?] = [nil, "opus", "gpt-6.2", "a", "Z9._:-x", String(repeating: "m", count: 64)]
        let launches: [SessionLaunch] = [.new(run), .new(UUID()), .resume(resumed)]
        for agent in RunAgent.allCases {
            for mode in RunMode.allCases {
                for model in models {
                    for launch in launches {
                        let argv = try CommandTemplate.arguments(agent: agent, mode: mode, model: model, launch: launch)
                        for token in CommandTemplate.forbiddenTokens {
                            #expect(!argv.contains { $0.contains(token) }, "\(agent) \(mode) \(String(describing: model)) produced \(token)")
                        }
                        #expect(!argv.contains("--dangerously-skip-permissions"))
                        #expect(!argv.contains("bypassPermissions"))
                        #expect(!argv.contains("--dangerously-bypass-approvals-and-sandbox"))
                        #expect(!argv.contains("danger-full-access"))
                        #expect(!argv.contains("--trust"))
                        #expect(!argv.contains("--bare"))
                    }
                }
            }
        }
    }

    @Test func modelThatLooksLikeAFlagIsRefused() {
        for model in ["-x", "--dangerously-skip-permissions", "--trust", "-", ".hidden", "_x", ":x", "a b", "a=b", "a/b", "a;b", "", String(repeating: "m", count: 65), "é"] {
            #expect(!RunWire.isValidModel(model), "\(model)")
            #expect(throws: RunProblem.badModel) { try CommandTemplate.arguments(agent: .claudeCode, mode: .readOnly, model: model, launch: .new(run)) }
            #expect(throws: RunProblem.badModel) { try CommandTemplate.arguments(agent: .codex, mode: .readOnly, model: model, launch: .new(run)) }
        }
        for model in ["opus", "claude-opus-5-5", "gpt-6.2", "o9", "x:1", "A_b.c-d"] { #expect(RunWire.isValidModel(model)) }
    }

    @Test func aValidModelContainingAForbiddenTokenIsStillRefused() {
        // `a--trust` matches the model pattern, but the argv check refuses rather than pass it on.
        #expect(throws: RunProblem.forbiddenFlag) { try CommandTemplate.arguments(agent: .codex, mode: .readOnly, model: "a--trust", launch: .new(run)) }
        #expect(throws: RunProblem.forbiddenFlag) { try CommandTemplate.arguments(agent: .claudeCode, mode: .readOnly, model: "xbypassPermissions", launch: .new(run)) }
    }

    @Test func resumeIdMustBeUUIDShaped() {
        for session in ["abc", "--dangerously-skip-permissions", "0199a213-81c0-7800-8aa1-bbab2a035a5", "0199a213-81c0-7800-8aa1-bbab2a035a53; rm -rf ~", "../../x", ""] {
            #expect(throws: RunProblem.badSession) { try CommandTemplate.arguments(agent: .claudeCode, mode: .readOnly, model: nil, launch: .resume(session)) }
            #expect(throws: RunProblem.badSession) { try CommandTemplate.arguments(agent: .codex, mode: .readOnly, model: nil, launch: .resume(session)) }
        }
    }
}

@Suite struct RunWireTests {
    private func json(_ object: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: object) }

    private var base: [String: Any] {
        ["id": run.uuidString, "agent": "claude-code", "folder": "/Users/example/Developer/sample-site", "mode": "readOnly", "prompt": "Tidy the print stylesheet."]
    }

    @Test func decodesAWellFormedRequest() throws {
        let request = try RunWire.decodeRequest(try json(base.merging(["model": "opus", "minutes": 30]) { $1 }))
        #expect(request == RunRequest(id: run, agent: .claudeCode, folder: "/Users/example/Developer/sample-site", mode: .readOnly,
                                      prompt: "Tidy the print stylesheet.", model: "opus", minutes: 30))
        #expect(try RunWire.minutes(nil) == 20)
    }

    @Test func refusesFieldsForPathsFlagsEnvironmentOrSessions() throws {
        for key in ["executable", "path", "flags", "arguments", "argv", "env", "environment", "resume", "session", "sessionId", "cwd"] {
            #expect(throws: RunProblem.malformed) { try RunWire.decodeRequest(try json(base.merging([key: "x"]) { $1 })) }
        }
        let command: [String: Any] = ["id": UUID().uuidString, "previous": run.uuidString, "mode": "readOnly", "prompt": "And the footer?"]
        #expect(try RunWire.decodeCommand(try json(command)).previous == run)
        for key in ["session", "resume", "folder", "agent", "executable"] {
            #expect(throws: RunProblem.malformed) { try RunWire.decodeCommand(try json(command.merging([key: "x"]) { $1 })) }
        }
    }

    @Test func refusesUnknownAgentsAndModes() throws {
        #expect(try RunWire.decodeRequest(try json(base.merging(["agent": "antigravity"]) { $1 })).agent == .antigravity)
        #expect(throws: RunProblem.malformed) { try RunWire.decodeRequest(try json(base.merging(["agent": "unknown-agent"]) { $1 })) }
        #expect(throws: RunProblem.malformed) { try RunWire.decodeRequest(try json(base.merging(["mode": "bypassPermissions"]) { $1 })) }
        #expect(throws: RunProblem.malformed) { try RunWire.decodeRequest(Data("not json".utf8)) }
        #expect(throws: RunProblem.malformed) { try RunWire.decodeRequest(Data("[]".utf8)) }
    }

    @Test func capsSizes() throws {
        let atCap = String(repeating: "a", count: RunWire.maxPromptBytes)
        #expect(try RunWire.decodeRequest(try json(base.merging(["prompt": atCap]) { $1 })).prompt.utf8.count == RunWire.maxPromptBytes)
        #expect(throws: RunProblem.tooLarge) { try RunWire.decodeRequest(try json(base.merging(["prompt": atCap + "a"]) { $1 })) }
        #expect(throws: RunProblem.tooLarge) { try RunWire.decodeRequest(Data(repeating: 0x20, count: RunWire.maxRequestBytes + 1)) }
        #expect(throws: RunProblem.emptyPrompt) { try RunWire.decodeRequest(try json(base.merging(["prompt": " \n "]) { $1 })) }
    }

    @Test func validatesModelLimitAndFolderText() throws {
        #expect(throws: RunProblem.badModel) { try RunWire.decodeRequest(try json(base.merging(["model": "--trust"]) { $1 })) }
        #expect(throws: RunProblem.badModel) { try RunWire.decodeRequest(try json(base.merging(["model": "-m"]) { $1 })) }
        #expect(throws: RunProblem.badLimit) { try RunWire.decodeRequest(try json(base.merging(["minutes": 121]) { $1 })) }
        #expect(throws: RunProblem.badLimit) { try RunWire.decodeRequest(try json(base.merging(["minutes": 0]) { $1 })) }
        #expect(throws: RunProblem.badFolder) { try RunWire.decodeRequest(try json(base.merging(["folder": "relative/path"]) { $1 })) }
        #expect(throws: RunProblem.badFolder) { try RunWire.decodeRequest(try json(base.merging(["folder": "/Users/example/a\nb"]) { $1 })) }
    }
}
