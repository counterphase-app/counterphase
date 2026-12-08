// R3-A hooks: the snippets Settings → Agents copies for "Connect Claude Code" and "Connect Codex". Each hook appends
// one fixed-label JSON line (source, session id, state, time, folder name; never prompts or message text) to a file
// in the drop folder. Counterphase never edits the agents' settings; the user pastes the snippet themselves.
// Format: docs/briefs/counterphase-agents-dropfolder.md.

import Foundation

public enum AgentHooks {
    public enum Agent: String, Sendable, CaseIterable {
        case claudeCode = "claude-code", codex

        public var title: String { self == .claudeCode ? "Claude Code" : "Codex" }
        /// Where the snippet goes.
        public var settingsFile: String { self == .claudeCode ? "~/.claude/settings.json" : "~/.codex/hooks.json" }
        public var logFile: String { rawValue + ".jsonl" }
    }

    /// A hook's event and the line it writes. `state` and `kind` are jq expressions.
    struct Event { var name: String; var state: String; var kind: String? = nil; var request = false }

    static func events(_ agent: Agent) -> [Event] {
        switch agent {
        case .claudeCode:
            [Event(name: "UserPromptSubmit", state: #""running""#),
             Event(name: "PostToolUse", state: #""running""#),
             Event(name: "Notification", state: #"(if .notification_type == "idle_prompt" then "idle" else "needs_you" end)"#,
                   kind: #"(if .notification_type == "elicitation_dialog" then "question" else "approval" end)"#, request: true),
             Event(name: "Stop", state: #""idle""#),
             Event(name: "SessionEnd", state: #""ended""#)]
        case .codex:
            [Event(name: "UserPromptSubmit", state: #""running""#),
             Event(name: "PostToolUse", state: #""running""#),
             Event(name: "PermissionRequest", state: #""needs_you""#, kind: #""approval""#, request: true),
             Event(name: "Stop", state: #""idle""#)]
        }
    }

    /// Single-quoted for the shell.
    static func shellQuote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: #"'\''"#) + "'" }

    /// The command one event runs: jq reads the hook's JSON from stdin and appends one line. Failures are swallowed
    /// (`|| true`) so a hook can never block or change the agent; nothing is printed, so no decision is returned.
    static func command(_ agent: Agent, _ e: Event, folder: String) -> String {
        var fields = [
            #"source:"\#(agent.rawValue)""#,
            #"session:(.session_id // .thread_id // "unknown")"#,
            "state:\(e.state)",
            "ts:(now|floor)",
            #"project:((.cwd // "") | split("/") | last)"#,
        ]
        if let kind = e.kind { fields.append("kind:\(kind)") }
        if e.request { fields.append(#"request:((.session_id // .thread_id // "") + "-" + (now|floor|tostring))"#) }
        let program = "{" + fields.joined(separator: ", ") + "}"
        let file = (folder as NSString).appendingPathComponent(agent.logFile)
        return "jq -c \(shellQuote(program)) >> \(shellQuote(file)) 2>/dev/null || true"
    }

    /// The JSON to merge into the agent's settings file: `{"hooks": {Event: [{"hooks": [{"type": "command", …}]}]}}`.
    public static func snippet(_ agent: Agent, folder: String) -> String {
        var hooks: [String: Any] = [:]
        for e in events(agent) {
            hooks[e.name] = [["hooks": [["type": "command", "command": command(agent, e, folder: folder)]]]]
        }
        let data = (try? JSONSerialization.data(withJSONObject: ["hooks": hooks],
                                                options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    /// The folder the snippet writes to: the granted drop folder, or a suggestion until one is chosen.
    public static func folder(_ drop: GrantedPath?) -> String {
        drop?.path ?? FileManager.default.homeDirectoryForCurrentUser.appending(path: "Agents/status").path
    }
}
