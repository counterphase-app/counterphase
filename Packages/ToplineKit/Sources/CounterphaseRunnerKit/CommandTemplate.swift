// The fixed command-line templates (invariants 4 and 10). The argv is built only here, from typed values the runner
// has already validated. Golden vectors in CommandTemplateTests pin every agent × mode × resume combination.

import Foundation

/// How the CLI's session starts.
public enum SessionLaunch: Sendable, Equatable {
    /// A new session. Claude Code is told the id up front (`--session-id`); Codex reports its own.
    case new(UUID)
    /// Continue a session id taken from the runner's own ledger (never from the app).
    case resume(String)
}

public enum CommandTemplate {
    /// Tokens no argv may contain, as a whole argument or inside one (`--permission-mode=bypassPermissions`).
    public static let forbiddenTokens: [String] = [
        "--dangerously-skip-permissions",
        "--allow-dangerously-skip-permissions",
        "bypassPermissions",
        "--dangerously-bypass-approvals-and-sandbox",
        "danger-full-access",
        "--dangerously-bypass-hook-trust",
        "--trust",
        "--bare",
    ]

    /// The arguments after argv[0].
    public static func arguments(agent: RunAgent, mode: RunMode, model: String?, launch: SessionLaunch) throws(RunProblem) -> [String] {
        if let model, !RunWire.isValidModel(model) { throw .badModel }
        var argv: [String]
        switch agent {
        case .claudeCode:
            argv = ["-p", "--restricted", "--strict-mcp-config", "--output-format", "stream-json", "--verbose"]
            switch launch {
            case .new(let id): argv += ["--session-id", id.uuidString.lowercased()]
            case .resume(let session):
                guard TextSafety.isUUIDShaped(session) else { throw .badSession }
                argv += ["--resume", session.lowercased()]
            }
            argv += ["--permission-mode", mode.needsEdits ? "acceptEdits" : "plan", "--permission-prompts", "none"]
            if let model { argv.append("--model=\(model)") }
        case .codex:
            // No `-C <folder>`: the runner fchdir()s the child into the verified folder descriptor instead.
            argv = ["exec", "--json", "--sandbox", mode.needsEdits ? "workspace-write" : "read-only"]
            if let model { argv.append("--model=\(model)") }
            switch launch {
            case .new: argv.append("-")
            case .resume(let session):
                guard TextSafety.isUUIDShaped(session) else { throw .badSession }
                argv += ["resume", session.lowercased(), "-"]
            }
        case .antigravity:
            // Prompt goes over stdin as NDJSON (`--input-format stream-json`), never in argv.
            argv = ["--input-format", "stream-json", "--output-format", "stream-json",
                    "--mode", mode.needsEdits ? "accept-edits" : "plan"]
            if let model { argv += ["--model", model] }
            if case .resume(let session) = launch {
                guard TextSafety.isUUIDShaped(session) else { throw .badSession }
                argv += ["--resume", session.lowercased()]
            }
        }
        try assertNoForbiddenTokens(argv)
        return argv
    }

    /// Encodes the prompt for the CLI's stdin. Antigravity's `--input-format stream-json` reads one NDJSON user event.
    public static func stdinData(agent: RunAgent, prompt: String) -> Data {
        switch agent {
        case .claudeCode, .codex:
            return Data(prompt.utf8)
        case .antigravity:
            let payload: [String: Any] = ["event": "user", "message": ["content": prompt]]
            var data = (try? JSONSerialization.data(withJSONObject: payload)) ?? Data()
            data.append(0x0A)
            return data
        }
    }

    /// Defence in depth: refuse rather than run if a template change ever lets a forbidden token through.
    public static func assertNoForbiddenTokens(_ argv: [String]) throws(RunProblem) {
        for argument in argv where forbiddenTokens.contains(where: { argument.contains($0) }) {
            throw .forbiddenFlag
        }
    }
}
