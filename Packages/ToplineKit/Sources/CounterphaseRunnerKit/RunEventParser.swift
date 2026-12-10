// The stream parser (invariant 12). Claude Code's `stream-json` and Codex's `--json` lines become one small, bounded
// vocabulary. Tool output (file contents, command output, tool results) and reasoning text are dropped here, in the
// runner; only a step line, a short target for hover and the assistant's own text cross back to the app. Unknown
// event types are ignored, so a CLI update degrades to fewer steps rather than a failure. stderr never reaches this
// parser: the runner drains it. Why a run failed crosses only as a `RunFailure`, a fixed word chosen here from the
// CLI's error text (or the supervisor's bounded stderr tail); the text itself is never sent (10 December 2026).

import Foundation

public enum StepKind: String, Codable, Sendable, CaseIterable {
    case read, search, edit, run, web, tool
}

public enum RunOutcome: String, Codable, Sendable, CaseIterable {
    case done, stopped, failed, timedOut
}

/// Why a CLI stopped, as one of a few fixed reasons. Never carries the CLI's own words.
public enum RunFailure: String, Codable, Sendable, CaseIterable {
    case usageLimit, rateLimited, signedOut, modelUnavailable, contextTooLong, overloaded, offline

    /// The owner's words; `agent` is the display name ("Codex").
    public func sentence(agent: String) -> String {
        switch self {
        case .usageLimit: "\(agent) is out of usage for now. It stopped before finishing; try again when the limit resets."
        case .rateLimited: "\(agent) was rate-limited. Wait a minute, then try again."
        case .signedOut: "\(agent) isn't signed in or its key was refused. Sign in in Terminal, then try again."
        case .modelUnavailable: "\(agent) couldn't use that model. Pick another in the model menu."
        case .contextTooLong: "The conversation got too long for \(agent). Start a new run."
        case .overloaded: "\(agent)'s service is overloaded. Try again shortly."
        case .offline: "\(agent) couldn't reach its service. Check the connection and try again."
        }
    }

    /// The reason a piece of error text names, if any. Only the classification leaves the runner. Pure.
    public static func classify(_ text: String) -> RunFailure? {
        let t = text.prefix(8_192).lowercased()
        func has(_ words: String...) -> Bool { words.contains { t.contains($0) } }
        if has("usage limit", "usage_limit", "quota", "insufficient_quota", "credit balance", "out of credits", "billing",
               "purchase more credits", "hit your limit", "plan limit") { return .usageLimit }
        if has("rate limit", "rate_limit", "ratelimit", "too many requests", " 429", "429 ") { return .rateLimited }
        if has("not logged in", "please run /login", "log in", "login required", "unauthorized", "unauthorised",
               "invalid api key", "invalid_api_key", "authentication", "401", "403 forbidden", "token expired",
               "refresh token", "sign in") { return .signedOut }
        if has("model_not_found", "model not found", "does not exist or you do not have access", "unknown model",
               "unsupported model", "invalid model", "model is not supported") { return .modelUnavailable }
        if has("context length", "context window", "context_length", "prompt is too long", "too many tokens",
               "maximum context") { return .contextTooLong }
        if has("overloaded", " 529", "529 ", " 503", "service unavailable", "server_error", "internal server error")
            { return .overloaded }
        if has("network", "could not resolve", "connection refused", "connection reset", "timed out connecting",
               "stream disconnected", "offline", "enotfound", "econnrefused") { return .offline }
        return nil
    }
}

public enum RunEvent: Codable, Sendable, Equatable {
    case started(session: String?, model: String?)
    /// Why the run is failing, from a fixed vocabulary; sent at most once, before `finished`.
    case failure(RunFailure)
    case thinking
    case step(kind: StepKind, what: String, raw: String?)
    case denied(what: String)
    case said(String)
    case finished(outcome: RunOutcome, seconds: Int?, cost: Double?, changed: Int?)
}

/// What the runner sends the app for each event.
public struct RunEventEnvelope: Codable, Sendable, Equatable {
    public var run: UUID
    public var sequence: Int
    public var event: RunEvent

    public init(run: UUID, sequence: Int, event: RunEvent) {
        self.run = run
        self.sequence = sequence
        self.event = event
    }
}

public struct RunEventParser: Sendable {
    /// Longer lines are dropped whole.
    public static let maxLineBytes = 1024 * 1024
    public static let maxStepCharacters = 120
    public static let maxSaidCharacters = 16_000
    public static let maxModelCharacters = 64

    public let agent: RunAgent
    /// Distinct files an edit step touched (for `finished.changed`).
    public private(set) var changedFiles = Set<String>()
    private var saidAnything = false
    /// The reason already reported, so it is sent at most once.
    public private(set) var failure: RunFailure?
    private var agyBuffer = ""

    public init(agent: RunAgent) { self.agent = agent }

    /// Parse one line of the CLI's stdout (without its newline).
    public mutating func parse(line: Data) -> [RunEvent] {
        guard !line.isEmpty, line.count <= Self.maxLineBytes,
              let object = try? JSONSerialization.jsonObject(with: line), let json = object as? [String: Any],
              let type = (json["type"] as? String) ?? (json["event"] as? String)
        else { return [] }
        switch agent {
        case .claudeCode: return claude(type, json)
        case .codex: return codex(type, json)
        case .antigravity: return antigravity(type, json)
        }
    }

    // MARK: Claude Code (stream-json)

    private mutating func claude(_ type: String, _ json: [String: Any]) -> [RunEvent] {
        switch type {
        case "system":
            guard json["subtype"] as? String == "init" else { return [] }
            return [.started(session: (json["session_id"] as? String).flatMap(Self.session), model: (json["model"] as? String).map { Self.clip($0, Self.maxModelCharacters) })]
        case "assistant":
            guard let message = json["message"] as? [String: Any], let content = message["content"] as? [[String: Any]] else { return [] }
            var events: [RunEvent] = []
            for block in content {
                switch block["type"] as? String {
                case "thinking", "redacted_thinking": events.append(.thinking)
                case "text":
                    if let text = block["text"] as? String, let said = Self.saidText(text) {
                        saidAnything = true
                        events.append(.said(said))
                    }
                case "tool_use":
                    events.append(claudeStep(name: block["name"] as? String ?? "", input: block["input"] as? [String: Any] ?? [:]))
                default: break
                }
            }
            return events
        case "result":
            var events: [RunEvent] = []
            for denial in json["permission_denials"] as? [[String: Any]] ?? [] {
                events.append(.denied(what: Self.describe(tool: denial["tool_name"] as? String ?? "", input: denial["tool_input"] as? [String: Any] ?? [:])))
            }
            if !saidAnything, let text = json["result"] as? String, let said = Self.saidText(text) { events.append(.said(said)) }
            let ok = json["subtype"] as? String == "success" && (json["is_error"] as? Bool ?? false) == false
            if !ok {
                let text = [json["result"] as? String, json["error"] as? String, (json["api_error_status"] as? NSNumber).map { " \($0) " }]
                    .compactMap { $0 }.joined(separator: " ")
                if let reason = report(text) { events.append(.failure(reason)) }
            }
            let seconds = (json["duration_ms"] as? NSNumber).map { Int(($0.doubleValue / 1000).rounded()) }
            let cost = (json["total_cost_usd"] as? NSNumber)?.doubleValue
            events.append(.finished(outcome: ok ? .done : .failed, seconds: seconds, cost: cost, changed: changedFiles.count))
            return events
        default:
            // "user" carries tool results (output): dropped. "stream_event" and anything new: ignored.
            return []
        }
    }

    private mutating func claudeStep(name: String, input: [String: Any]) -> RunEvent {
        let file = (input["file_path"] as? String) ?? (input["notebook_path"] as? String) ?? (input["path"] as? String)
        switch name {
        case "Read", "NotebookRead", "LS":
            return .step(kind: .read, what: Self.clip(Self.fileName(file) ?? name, Self.maxStepCharacters), raw: file.map { Self.clip($0, Self.maxStepCharacters) })
        case "Grep", "Glob":
            let pattern = (input["pattern"] as? String) ?? ""
            return .step(kind: .search, what: Self.clip(pattern.isEmpty ? name : pattern, Self.maxStepCharacters), raw: nil)
        case "Edit", "MultiEdit", "Write", "NotebookEdit":
            if let file { changedFiles.insert(file) }
            return .step(kind: .edit, what: Self.clip(Self.fileName(file) ?? name, Self.maxStepCharacters), raw: file.map { Self.clip($0, Self.maxStepCharacters) })
        case "Bash", "PowerShell":
            let command = Self.clip((input["command"] as? String) ?? "", Self.maxStepCharacters)
            return .step(kind: .run, what: command.isEmpty ? name : command, raw: command.isEmpty ? nil : command)
        case "WebFetch", "WebSearch":
            let target = (input["url"] as? String).flatMap { URL(string: $0)?.host } ?? (input["query"] as? String) ?? name
            return .step(kind: .web, what: Self.clip(target, Self.maxStepCharacters), raw: nil)
        default:
            return .step(kind: .tool, what: Self.clip(Self.toolName(name), Self.maxStepCharacters), raw: nil)
        }
    }

    static func describe(tool: String, input: [String: Any]) -> String {
        if let command = input["command"] as? String { return clip(command, maxStepCharacters) }
        if let file = (input["file_path"] as? String) ?? (input["notebook_path"] as? String), let name = fileName(file) { return clip("\(toolName(tool)) \(name)", maxStepCharacters) }
        if let url = input["url"] as? String, let host = URL(string: url)?.host { return clip("\(toolName(tool)) \(host)", maxStepCharacters) }
        return clip(toolName(tool).isEmpty ? "a step" : toolName(tool), maxStepCharacters)
    }

    // MARK: Antigravity (agy --output-format stream-json)

    private mutating func antigravity(_ event: String, _ json: [String: Any]) -> [RunEvent] {
        switch event {
        case "init":
            let initObj = json["init"] as? [String: Any]
            let session = (json["conversation_id"] as? String).flatMap(Self.session)
            let model = (initObj?["model"] as? String).map { Self.clip($0, Self.maxModelCharacters) }
            return [.started(session: session, model: model)]
        case "step_update":
            guard let step = json["step_update"] as? [String: Any],
                  let stepType = step["step_type"] as? String
            else { return [] }
            let state = (step["state"] as? String ?? "").uppercased()
            switch stepType {
            case "agent_response":
                if let delta = step["text_delta"] as? String, !delta.isEmpty {
                    if agyBuffer.count < Self.maxSaidCharacters {
                        agyBuffer += delta
                    }
                }
                if state == "DONE" {
                    let text = agyBuffer
                    agyBuffer = ""
                    if let said = Self.saidText(text) {
                        saidAnything = true
                        return [.said(said)]
                    }
                }
                return []
            case "thinking", "thought":
                return state == "ACTIVE" ? [.thinking] : []
            case "user_input":
                return []
            default:
                // Tool / command steps: emit once when ACTIVE (or DONE if no ACTIVE saw it).
                guard state == "ACTIVE" || state == "RUNNING" else { return [] }
                let tool = (step["tool_name"] as? String) ?? stepType
                let target = (step["path"] as? String) ?? (step["file_path"] as? String) ?? (step["command"] as? String)
                return [agyStep(name: tool, target: target)]
            }
        case "result":
            guard let res = json["result"] as? [String: Any] else { return [] }
            var events: [RunEvent] = []
            if !agyBuffer.isEmpty {
                let buffered = agyBuffer
                agyBuffer = ""
                if let said = Self.saidText(buffered) {
                    saidAnything = true
                    events.append(.said(said))
                }
            }
            if !saidAnything, let response = res["response"] as? String, let said = Self.saidText(response) {
                saidAnything = true
                events.append(.said(said))
            }
            let status = (res["status"] as? String ?? "").uppercased()
            let ok = status == "SUCCESS"
            if !ok, let reason = report([res["error"] as? String, res["response"] as? String, status].compactMap { $0 }.joined(separator: " ")) {
                events.append(.failure(reason))
            }
            let seconds = (res["duration_seconds"] as? NSNumber).map { Int($0.doubleValue.rounded()) }
            events.append(.finished(outcome: ok ? .done : .failed, seconds: seconds, cost: nil, changed: changedFiles.count))
            return events
        default:
            return []
        }
    }

    private mutating func agyStep(name: String, target: String?) -> RunEvent {
        let lower = name.lowercased()
        if lower.contains("read") || lower.contains("view_file") || lower.contains("list_dir") {
            return .step(kind: .read, what: Self.clip(Self.fileName(target) ?? Self.toolName(name), Self.maxStepCharacters),
                         raw: target.map { Self.clip($0, Self.maxStepCharacters) })
        }
        if lower.contains("grep") || lower.contains("find") || lower.contains("search") {
            return .step(kind: .search, what: Self.clip(target ?? Self.toolName(name), Self.maxStepCharacters), raw: nil)
        }
        if lower.contains("edit") || lower.contains("write") || lower.contains("replace") {
            if let target { changedFiles.insert(target) }
            return .step(kind: .edit, what: Self.clip(Self.fileName(target) ?? Self.toolName(name), Self.maxStepCharacters),
                         raw: target.map { Self.clip($0, Self.maxStepCharacters) })
        }
        if lower.contains("command") || lower.contains("bash") || lower.contains("exec") {
            return .step(kind: .run, what: Self.clip(target ?? Self.toolName(name), Self.maxStepCharacters),
                         raw: target.map { Self.clip($0, Self.maxStepCharacters) })
        }
        if lower.contains("web") || lower.contains("url") || lower.contains("browser") {
            return .step(kind: .web, what: Self.clip(target ?? Self.toolName(name), Self.maxStepCharacters), raw: nil)
        }
        return .step(kind: .tool, what: Self.clip(Self.toolName(name), Self.maxStepCharacters), raw: nil)
    }

    // MARK: Codex (--json)

    private mutating func codex(_ type: String, _ json: [String: Any]) -> [RunEvent] {
        switch type {
        case "thread.started":
            return [.started(session: (json["thread_id"] as? String).flatMap(Self.session), model: nil)]
        case "item.started", "item.completed":
            guard let item = json["item"] as? [String: Any], let kind = item["type"] as? String else { return [] }
            return codexItem(kind, item, completed: type == "item.completed")
        case "turn.completed":
            return [.finished(outcome: .done, seconds: nil, cost: nil, changed: changedFiles.count)]
        case "turn.failed":
            // The error message is not forwarded (it can quote tool output): only its fixed reason, if it names one.
            let reason = report(Self.errorText(json["error"]))
            return (reason.map { [RunEvent.failure($0)] } ?? []) + [.finished(outcome: .failed, seconds: nil, cost: nil, changed: changedFiles.count)]
        case "error":
            // A stream-level error (usage limit, auth, disconnect) before `turn.failed`: its reason only.
            return report(Self.errorText(json["message"] ?? json["error"])).map { [.failure($0)] } ?? []
        default:
            return []
        }
    }

    private mutating func codexItem(_ kind: String, _ item: [String: Any], completed: Bool) -> [RunEvent] {
        switch kind {
        case "reasoning":
            return completed ? [.thinking] : []
        case "agent_message":
            guard completed, let text = item["text"] as? String, let said = Self.saidText(text) else { return [] }
            saidAnything = true
            return [.said(said)]
        case "command_execution":
            let command = Self.clip(Self.codexCommand(item["command"]), Self.maxStepCharacters)
            if completed {
                // aggregated_output is never read. A declined command is said, not hidden.
                return item["status"] as? String == "declined" ? [.denied(what: command.isEmpty ? "a command" : command)] : []
            }
            return [.step(kind: .run, what: command.isEmpty ? "a command" : command, raw: command.isEmpty ? nil : command)]
        case "file_change":
            guard completed else { return [] }
            let paths = (item["changes"] as? [[String: Any]] ?? []).compactMap { $0["path"] as? String }
            paths.forEach { changedFiles.insert($0) }
            let what = paths.count == 1 ? (Self.fileName(paths[0]) ?? "a file") : "\(paths.count) files"
            if item["status"] as? String == "declined" { return [.denied(what: Self.clip("Edit \(what)", Self.maxStepCharacters))] }
            return [.step(kind: .edit, what: Self.clip(what, Self.maxStepCharacters), raw: paths.count == 1 ? Self.clip(paths[0], Self.maxStepCharacters) : nil)]
        case "mcp_tool_call":
            guard !completed else { return [] }
            let server = item["server"] as? String ?? "", tool = item["tool"] as? String ?? "tool"
            return [.step(kind: .tool, what: Self.clip(server.isEmpty ? tool : "\(server): \(tool)", Self.maxStepCharacters), raw: nil)]
        case "web_search":
            guard completed else { return [] }
            return [.step(kind: .web, what: Self.clip(item["query"] as? String ?? "the web", Self.maxStepCharacters), raw: nil)]
        default:
            return []
        }
    }

    /// The reason in a piece of error text, once per run: nil when it names none or one was already reported.
    mutating func report(_ text: String) -> RunFailure? {
        guard failure == nil, let reason = RunFailure.classify(text) else { return nil }
        failure = reason
        return reason
    }

    /// Lets the supervisor fill in a reason from stderr when the stream named none.
    mutating func reportFallback(_ text: String) -> RunFailure? { report(text) }

    /// The text of an error value: a string, or an object's `message`.
    static func errorText(_ value: Any?) -> String {
        if let s = value as? String { return s }
        if let o = value as? [String: Any] {
            return [o["message"] as? String, o["type"] as? String, o["code"] as? String, (o["status"] as? NSNumber).map { " \($0) " }]
                .compactMap { $0 }.joined(separator: " ")
        }
        return ""
    }

    static func codexCommand(_ value: Any?) -> String {
        var command = (value as? String) ?? (value as? [String])?.joined(separator: " ") ?? ""
        for prefix in ["/bin/zsh -lc ", "/bin/bash -lc ", "bash -lc ", "zsh -lc ", "/bin/sh -c ", "sh -c "] where command.hasPrefix(prefix) {
            command = String(command.dropFirst(prefix.count))
            if command.count >= 2, let first = command.first, first == command.last, first == "'" || first == "\"" {
                command = String(command.dropFirst().dropLast())
            }
            break
        }
        return command
    }

    // MARK: Bounding and cleaning

    /// Control characters out, whitespace runs collapsed, at most `limit` characters (with an ellipsis).
    public static func clip(_ text: String, _ limit: Int) -> String {
        var cleaned = String(String.UnicodeScalarView(text.unicodeScalars.map { CharacterSet.controlCharacters.contains($0) || $0.value == 0x7F ? " " : $0 }))
        cleaned = cleaned.split(whereSeparator: { $0 == " " }).joined(separator: " ")
        guard cleaned.count > limit else { return cleaned }
        return String(cleaned.prefix(max(0, limit - 1))) + "…"
    }

    /// Assistant text keeps its newlines and tabs (it is rendered as Markdown) but loses other control characters.
    static func saidText(_ text: String) -> String? {
        let kept = String(String.UnicodeScalarView(text.unicodeScalars.filter {
            $0 == "\n" || $0 == "\t" || !(CharacterSet.controlCharacters.contains($0) || $0.value == 0x7F)
        }))
        let trimmed = kept.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        guard trimmed.count > maxSaidCharacters else { return trimmed }
        return String(trimmed.prefix(maxSaidCharacters - 1)) + "…"
    }

    static func session(_ id: String) -> String? { TextSafety.isUUIDShaped(id) ? id.lowercased() : nil }

    static func fileName(_ path: String?) -> String? {
        guard let path, !path.isEmpty else { return nil }
        let name = (path as NSString).lastPathComponent
        return name.isEmpty ? nil : name
    }

    /// `mcp__server__tool` reads as "server: tool".
    static func toolName(_ name: String) -> String {
        let parts = name.components(separatedBy: "__")
        if parts.count >= 3, parts[0] == "mcp" { return "\(parts[1]): \(parts[2...].joined(separator: "__"))" }
        return name
    }
}
