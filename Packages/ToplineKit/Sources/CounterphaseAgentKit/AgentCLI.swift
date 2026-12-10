// counterphase-agent: the small command-line helper bundled in Counterphase.app (Contents/Helpers). Agents call it
// when they have something to say; it writes one signed envelope into ~/.counterphase/inbox and exits. It never
// listens and never prints its token. From a hook, `ask` reads only the end of the agent's transcript, to pass on the
// question its last message asks the owner (owner, 3 December 2026).
//
//   counterphase-agent post --agent <id> --title "…" [--body "…" | --body -] [--link <url>]
//                           [--kind update|question|needs-input|done] [--priority high|normal|low]
//                           [--option <id>=<label>]… [--handover <id>] [--quiet]
//   counterphase-agent status working|waiting|done|idle --agent <id> [--line "…"] [--session <id>] [--project <name>]
//                           [--link <url>] [--from-hook] [--quiet]
//   counterphase-agent ask "<question>" --agent <id> [--session <id>] [--project <name>] [--link <url>]
//                           [--option <id>=<label>]… [--from-hook] [--if-question] [--quiet]
//   counterphase-agent install claude-code|codex|antigravity|hermes|<id> [--name "…"] [--print]
//   counterphase-agent doctor [--agent <id>]
//
// `COUNTERPHASE_AGENT` stands in for `--agent`; `COUNTERPHASE_HOME` moves the home folder (tests).

import Foundation

public enum AgentCommand: Sendable, Hashable {
    case post(Post)
    case status(Status)
    case ask(Ask)
    case install(Install)
    case doctor(agent: String?)
    case help
    case version

    public struct Post: Sendable, Hashable {
        public var agent: String?
        public var title: String?
        public var body: String?
        /// `--body -`: the body comes from standard input.
        public var bodyFromStdin = false
        public var link: String?
        public var kind: AgentPushKind = .update
        public var priority: AgentPushPriority?
        public var options: [AgentPushOption] = []
        public var handover: String?
        public var quiet = false
        public init() {}
    }

    public struct Status: Sendable, Hashable {
        public var agent: String?
        public var state: AgentPushState
        public var line: String?
        public var session: String?
        public var project: String?
        public var link: String?
        /// Standard input is the agent's hook payload: session id, folder and event are read from it, nothing else.
        public var fromHook = false
        public var quiet = false
        public init(state: AgentPushState) { self.state = state }
    }

    /// A question for the owner: a needs-input post on the session's row, the agent's own words.
    public struct Ask: Sendable, Hashable {
        public var agent: String?
        public var question: String?
        public var session: String?
        public var project: String?
        public var link: String?
        public var options: [AgentPushOption] = []
        /// The hook's payload (standard input, or a JSON argument as Codex's `notify` passes it) supplies the session,
        /// folder and, when no question is given, the notification's message or the last assistant message.
        public var fromHook = false
        /// Send only when the text really asks something; otherwise report the turn as ended (`status idle`).
        public var ifQuestion = false
        /// A JSON argument (Codex `notify`).
        public var payload: String?
        public var quiet = false
        public init() {}
    }

    public struct Install: Sendable, Hashable {
        public var agent: String
        public var name: String?
        public var printOnly = false
        public init(agent: String) { self.agent = agent }
    }
}

public struct AgentCLIError: Error, Sendable, Hashable, CustomStringConvertible {
    public var message: String
    public init(_ message: String) { self.message = message }
    public var description: String { message }
}

public struct AgentCLI {
    public static let name = "counterphase-agent"
    public static let version = "1.0"

    public var env: [String: String]
    public var stdin: () -> Data
    public var out: (String) -> Void
    public var err: (String) -> Void
    public var now: () -> Date
    /// The running helper, for the stable link in ~/.counterphase/bin.
    public var executable: String?

    public init(env: [String: String] = ProcessInfo.processInfo.environment, stdin: @escaping () -> Data = { FileHandle.standardInput.readDataToEndOfFile() },
                out: @escaping (String) -> Void = { print($0) },
                err: @escaping (String) -> Void = { FileHandle.standardError.write(Data(($0 + "\n").utf8)) },
                now: @escaping () -> Date = { Date() }, executable: String? = Bundle.main.executableURL?.resolvingSymlinksInPath().path) {
        self.env = env; self.stdin = stdin; self.out = out; self.err = err; self.now = now; self.executable = executable
    }

    public var home: AgentHome { AgentHome.from(env) }

    // MARK: Parsing

    public static func parse(_ args: [String]) throws -> AgentCommand {
        guard let verb = args.first else { return .help }
        var rest = Array(args.dropFirst())
        // "--flag=value" reads as "--flag value".
        rest = rest.flatMap { a -> [String] in
            guard a.hasPrefix("--"), let eq = a.firstIndex(of: "=") else { return [a] }
            return [String(a[..<eq]), String(a[a.index(after: eq)...])]
        }
        var i = 0
        func value(_ flag: String) throws -> String {
            i += 1
            guard i < rest.count else { throw AgentCLIError("\(flag) needs a value") }
            return rest[i]
        }
        func positional() -> [String] { rest.filter { !$0.hasPrefix("--") } }

        switch verb {
        case "help", "-h", "--help": return .help
        case "version", "--version": return .version
        case "post":
            var p = AgentCommand.Post()
            while i < rest.count {
                let flag = rest[i]
                switch flag {
                case "--agent": p.agent = try value(flag)
                case "--title": p.title = try value(flag)
                case "--body":
                    let v = try value(flag)
                    if v == "-" { p.bodyFromStdin = true } else { p.body = v }
                case "--stdin": p.bodyFromStdin = true
                case "--link", "--url": p.link = try value(flag)
                case "--kind":
                    let v = try value(flag)
                    guard let k = AgentPushKind(rawValue: v) else {
                        throw AgentCLIError("--kind is one of " + AgentPushKind.allCases.map(\.rawValue).joined(separator: ", "))
                    }
                    p.kind = k
                case "--priority":
                    let v = try value(flag)
                    guard let pr = AgentPushPriority(rawValue: v) else { throw AgentCLIError("--priority is high, normal or low") }
                    p.priority = pr
                case "--option":
                    let v = try value(flag)
                    let parts = v.split(separator: "=", maxSplits: 1).map(String.init)
                    guard let id = parts.first, !id.isEmpty else { throw AgentCLIError("--option is <id>=<label>") }
                    p.options.append(AgentPushOption(id: id, label: parts.count > 1 ? parts[1] : id))
                case "--handover": p.handover = try value(flag)
                case "--quiet", "-q": p.quiet = true
                default: throw AgentCLIError("post does not know \(flag)")
                }
                i += 1
            }
            return .post(p)
        case "status":
            guard let word = rest.first, !word.hasPrefix("--") else { throw AgentCLIError("status needs a state: working, waiting, done or idle") }
            guard let state = AgentPushState(rawValue: word) else { throw AgentCLIError("status is working, waiting, done or idle, not \(word)") }
            var s = AgentCommand.Status(state: state)
            i = 1
            while i < rest.count {
                let flag = rest[i]
                switch flag {
                case "--agent": s.agent = try value(flag)
                case "--line": s.line = try value(flag)
                case "--session": s.session = try value(flag)
                case "--project": s.project = try value(flag)
                case "--link", "--url": s.link = try value(flag)
                case "--from-hook": s.fromHook = true
                case "--quiet", "-q": s.quiet = true
                default: throw AgentCLIError("status does not know \(flag)")
                }
                i += 1
            }
            return .status(s)
        case "ask":
            var a = AgentCommand.Ask()
            var words: [String] = []
            while i < rest.count {
                let flag = rest[i]
                switch flag {
                case "--agent": a.agent = try value(flag)
                case "--question", "--title": words.append(try value(flag))
                case "--session": a.session = try value(flag)
                case "--project": a.project = try value(flag)
                case "--link", "--url": a.link = try value(flag)
                case "--option":
                    let v = try value(flag)
                    let parts = v.split(separator: "=", maxSplits: 1).map(String.init)
                    guard let id = parts.first, !id.isEmpty else { throw AgentCLIError("--option is <id>=<label>") }
                    a.options.append(AgentPushOption(id: id, label: parts.count > 1 ? parts[1] : id))
                case "--from-hook": a.fromHook = true
                case "--if-question": a.ifQuestion = true
                case "--quiet", "-q": a.quiet = true
                default:
                    if flag.hasPrefix("--") { throw AgentCLIError("ask does not know \(flag)") }
                    if flag.hasPrefix("{") { a.payload = flag } else { words.append(flag) }
                }
                i += 1
            }
            let q = words.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
            a.question = q.isEmpty ? nil : q
            return .ask(a)
        case "install":
            guard let agent = positional().first else { throw AgentCLIError("install needs an agent: claude-code, codex, antigravity, hermes or your agent's id") }
            var inst = AgentCommand.Install(agent: agent)
            while i < rest.count {
                let flag = rest[i]
                switch flag {
                case agent: break
                case "--name": inst.name = try value(flag)
                case "--print": inst.printOnly = true
                default: throw AgentCLIError("install does not know \(flag)")
                }
                i += 1
            }
            return .install(inst)
        case "doctor":
            var agent: String?
            while i < rest.count {
                let flag = rest[i]
                switch flag {
                case "--agent": agent = try value(flag)
                default:
                    if !flag.hasPrefix("--"), agent == nil { agent = flag } else { throw AgentCLIError("doctor does not know \(flag)") }
                }
                i += 1
            }
            return .doctor(agent: agent)
        default:
            throw AgentCLIError("unknown command \(verb); try \(name) help")
        }
    }

    public static let usage = """
        \(name) \(version): tell Counterphase something when you are ready. Nothing listens; one file per event.

          \(name) post --agent <id> --title "…" [--body "…" | --body -] [--link <https link>]
                    [--kind update|question|needs-input|done] [--priority high|normal|low]
                    [--option <id>=<label>]… [--handover <id>] [--quiet]
          \(name) status working|waiting|done|idle --agent <id> [--line "…"] [--session <id>]
                    [--project <name>] [--link <url>] [--from-hook] [--quiet]
          \(name) ask "<question>" --agent <id> [--session <id>] [--project <name>] [--link <url>]
                    [--option <id>=<label>]… [--from-hook] [--if-question] [--quiet]
          \(name) install claude-code|codex|antigravity|hermes|<id> [--name "…"] [--print]
          \(name) doctor [--agent <id>]

        COUNTERPHASE_AGENT can stand in for --agent. The first post asks the owner to allow the agent in Counterphase;
        after that every envelope is signed with a token kept in the agent's own folder. Never print that token.
        """

    // MARK: Running

    /// Exit code. Hooks pass --quiet: then nothing is printed and the exit code is always 0.
    public func run(_ args: [String]) -> Int32 {
        let command: AgentCommand
        do { command = try Self.parse(args) } catch {
            let quiet = args.contains("--quiet") || args.contains("-q")
            if !quiet { err("\(Self.name): \(error)") }
            return quiet ? 0 : 2
        }
        do {
            switch command {
            case .help: out(Self.usage); return 0
            case .version: out("\(Self.name) \(Self.version)"); return 0
            case .post(let p):
                do { try post(p) } catch { if p.quiet { return 0 }; throw error }
            case .status(let s):
                do { try status(s) } catch { if s.quiet { return 0 }; throw error }
            case .ask(let a):
                do { try ask(a) } catch { if a.quiet { return 0 }; throw error }
            case .install(let i): try install(i)
            case .doctor(let agent): return doctor(agent)
            }
            return 0
        } catch {
            err("\(Self.name): \(error)")
            return 1
        }
    }

    func agentID(_ flag: String?) throws -> String {
        guard let id = flag ?? env["COUNTERPHASE_AGENT"], !id.isEmpty else {
            throw AgentCLIError("say which agent this is: --agent claude-code (or set COUNTERPHASE_AGENT)")
        }
        guard AgentEnvelopeCheck.isAgentID(id) else { throw AgentCLIError("\(id) is not a valid agent id: lower-case letters, digits and dashes") }
        return id
    }

    var installer: AgentInstaller { AgentInstaller(home: home) }

    /// The agent's config, made (with a hello) the first time it is seen; a token waiting in grants/ is collected
    /// into it and the grant deleted.
    func session(_ agent: String) throws -> AgentConfig {
        let url = installer.configURL(agent: agent)
        var config: AgentConfig
        if let c = AgentConfig.load(url) {
            config = c
        } else {
            config = AgentConfig(agent: agent, name: AgentProfile(agent: agent)?.name ?? agent, request: AgentConfig.newRequest())
            try config.save(to: url)
            let hello = AgentEnvelope(agent: agent, name: config.name, event: .hello, ts: AgentEnvelopeDates.iso(now()), request: config.request,
                                      kind: AgentProfile(agent: agent)?.kind)
            try AgentFiles.deliver(hello, home: home, now: now())
        }
        // A grant for this request: the first Allow, or Allow again after Counterphase forgot the agent.
        let g = home.grant(config.request)
        if let grant = AgentGrant.read(g), grant.agent == agent {
            config.token = grant.token
            try config.save(to: url)
            try? FileManager.default.removeItem(at: g)
        }
        return config
    }

    /// Signs when allowed. The request goes either way: unsigned envelopes are matched by it.
    func send(_ e: AgentEnvelope, config: AgentConfig) throws {
        var e = e
        e.name = config.name
        e.request = config.request
        if let token = config.token { e = try e.signed(token: token) }
        if let p = AgentEnvelopeCheck.problem(e) { throw AgentCLIError(p.reason) }
        try AgentFiles.deliver(e, home: home, now: now())
    }

    static func cap(_ s: String, _ n: Int) -> String {
        s.unicodeScalars.count <= n ? s : String(String.UnicodeScalarView(s.unicodeScalars.prefix(n - 1))) + "…"
    }

    func post(_ p: AgentCommand.Post) throws {
        let agent = try agentID(p.agent)
        var body = p.body
        if p.bodyFromStdin { body = String(decoding: stdin(), as: UTF8.self) }
        body = body?.trimmingCharacters(in: .whitespacesAndNewlines)
        if body?.isEmpty == true { body = nil }
        var title = p.title?.trimmingCharacters(in: .whitespacesAndNewlines)
        if title?.isEmpty ?? true {
            title = body?.split(whereSeparator: \.isNewline).first.map { String($0).trimmingCharacters(in: CharacterSet(charactersIn: "#*> -").union(.whitespaces)) }
        }
        guard let t = title, !t.isEmpty else { throw AgentCLIError("post needs --title or a body") }
        if let l = p.link, AgentEnvelopeCheck.link(l) == nil { throw AgentCLIError("--link must be an https link (or an app link such as vscode://)") }
        let config = try session(agent)
        let post = AgentEnvelopePost(kind: p.kind, title: Self.cap(t.split(whereSeparator: \.isNewline).joined(separator: " "), AgentEnvelopeLimits.title),
                                     body: body.map { Self.cap($0, AgentEnvelopeLimits.body) }, link: p.link, priority: p.priority,
                                     options: p.options.isEmpty ? nil : p.options, handover: p.handover)
        try send(AgentEnvelope(agent: agent, event: .post, ts: AgentEnvelopeDates.iso(now()), post: post), config: config)
        if !p.quiet { out(sentLine(config)) }
    }

    func sentLine(_ c: AgentConfig) -> String {
        c.token != nil ? "Sent to Counterphase." : "Sent. Counterphase asks the owner to allow \(c.name) first; it shows once they do."
    }

    /// What a hook's payload says: the session, the working folder, which notification, its message, and where the
    /// last assistant message can be found. Claude Code hooks send JSON on standard input; Codex `notify` passes it as
    /// an argument with dashed keys.
    public struct HookPayload: Sendable, Hashable {
        public var session: String?
        public var cwd: String?
        /// A Claude Code `idle_prompt` notification: the turn ended and it waits for the next prompt.
        public var idle = false
        /// A notification's own message ("Claude needs your permission to use Bash").
        public var message: String?
        public var lastAssistant: String?
        public var transcript: String?
        /// A permission request's tool, when no message says what it is.
        public var tool: String?
        /// What that tool would do, from its `tool_input` ("command", "ssh m2 'pct list'").
        public var step: AgentEnvelopeApproval?
        /// A permission prompt (a `PermissionRequest` hook, or a `permission_prompt` notification): an approval.
        public var permission = false
    }

    /// A model id from a transcript, when it is one the envelope takes.
    static func modelID(_ m: String?) -> String? {
        guard let m, AgentEnvelopeCheck.model(m) == nil else { return nil }
        return m
    }

    public static func hookPayload(_ data: Data) -> HookPayload {
        var h = HookPayload()
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return h }
        func str(_ keys: String...) -> String? { keys.lazy.compactMap { obj[$0] as? String }.first { !$0.isEmpty } }
        h.session = str("session_id", "thread_id", "thread-id", "session").map { cap($0, AgentEnvelopeLimits.session) }
        h.cwd = str("cwd")
        h.idle = str("notification_type") == "idle_prompt"
        h.message = str("message")
        h.lastAssistant = str("last_assistant_message", "last-assistant-message")
        h.transcript = str("transcript_path")
        h.tool = str("tool_name")
        if let tool = h.tool {
            let step = AgentApprovalLine.step(tool: tool, input: (obj["tool_input"] as? [String: Any]) ?? [:])
            h.step = AgentEnvelopeApproval(kind: step.kind, what: cap(step.what, AgentEnvelopeLimits.body))
        }
        h.permission = str("notification_type") == "permission_prompt" || str("hook_event_name") == "PermissionRequest"
            || (h.message ?? "").lowercased().contains("permission")
        return h
    }

    /// Where the agent works: the repository, the branch and the folder's own name, worked out from the folder itself.
    static func place(_ cwd: String?) -> AgentWorkspace? {
        cwd.map { AgentWorkspace.describe($0) }
    }

    /// The app this helper was started under (the hook's agent's terminal or app), skipping Counterphase itself.
    func hostApp() -> String? {
        if let h = env["COUNTERPHASE_HOST"] { return h.isEmpty ? nil : h }
        return ProcessAncestry.hostBundle(getppid(), skipping: ["dev.mpuricelli.counterphase", "dev.mpuricelli.counterphase.agent"])
    }

    func status(_ s: AgentCommand.Status) throws {
        let agent = try agentID(s.agent)
        var state = s.state, sessionID = s.session, project = s.project
        var ws: AgentWorkspace?
        var model: String?
        if s.fromHook {
            let f = Self.hookPayload(stdin())
            sessionID = sessionID ?? f.session
            ws = Self.place(f.cwd)
            project = project ?? ws?.project
            if state == .waiting && f.idle { state = .idle }      // "waiting for your next prompt" is a finished turn
            // The model, from the transcript's last 16 KB (every assistant line names it).
            model = Self.modelID(f.transcript.flatMap { AgentTranscripts.lastModel(AgentTranscripts.tail(URL(fileURLWithPath: $0), bytes: 16 * 1024)) })
        }
        if let l = s.link, AgentEnvelopeCheck.link(l) == nil { throw AgentCLIError("--link must be an https link or an app link") }
        let config = try session(agent)
        let status = AgentEnvelopeStatus(state: state, line: s.line.map { Self.cap($0, AgentEnvelopeLimits.line) }, session: sessionID,
                                         project: project.map { Self.cap($0, AgentEnvelopeLimits.project) }, link: s.link,
                                         branch: ws?.branch.map { Self.cap($0, AgentEnvelopeLimits.branch) },
                                         folder: ws.map { Self.cap($0.folder, AgentEnvelopeLimits.folder) }, host: s.fromHook ? hostApp() : nil,
                                         model: model)
        try send(AgentEnvelope(agent: agent, event: .status, ts: AgentEnvelopeDates.iso(now()), status: status), config: config)
        if !s.quiet { out(sentLine(config)) }
    }

    /// The question: given, or from the hook. With `--if-question` (or after an idle notification) only a message that
    /// really asks is sent; otherwise the turn is reported as ended.
    func ask(_ a: AgentCommand.Ask) throws {
        let agent = try agentID(a.agent)
        var text = a.question
        var sessionID = a.session, project = a.project
        var ws: AgentWorkspace?
        var onlyIfAsking = a.ifQuestion
        var approval: AgentEnvelopeApproval?
        var model: String?
        if a.fromHook {
            let f = Self.hookPayload(a.payload.map { Data($0.utf8) } ?? stdin())
            sessionID = sessionID ?? f.session
            ws = Self.place(f.cwd)
            project = project ?? ws?.project
            // The transcript's end, read once: the model, the last message, the tool step it waits at.
            let tail = f.transcript.map { AgentTranscripts.tail(URL(fileURLWithPath: $0)) }
            model = Self.modelID(tail.flatMap(AgentTranscripts.lastModel))
            if text == nil {
                if f.idle || a.ifQuestion {
                    onlyIfAsking = true
                    text = f.lastAssistant ?? tail.flatMap(AgentTranscripts.lastAssistantText)
                } else if f.permission || f.step != nil || f.message == nil {
                    // A permission prompt: what it wants approved ("Wants to run: ssh m2 'pct list'"), from the hook's
                    // tool input, else the tool step the transcript ends on (7 December 2026).
                    var step = f.step
                    if step == nil, let t = tail.flatMap(AgentTranscripts.lastToolUse) {
                        let s = AgentApprovalLine.step(tool: t.name, input: t.input)
                        step = AgentEnvelopeApproval(kind: s.kind, what: Self.cap(s.what, AgentEnvelopeLimits.body))
                    }
                    approval = step ?? AgentEnvelopeApproval(kind: "tool", what: "")
                    text = step.map { AgentApprovalLine.line(kind: $0.kind, what: $0.what) } ?? f.message ?? AgentApprovalLine.unknown
                } else {
                    text = f.message
                }
            }
        }
        if let l = a.link, AgentEnvelopeCheck.link(l) == nil { throw AgentCLIError("--link must be an https link or an app link") }
        var question = text.map { AgentQuestion.clip($0, AgentEnvelopeLimits.body) }
        if onlyIfAsking { question = text.flatMap(AgentQuestion.extract) }
        let host = a.fromHook ? hostApp() : nil
        let config = try session(agent)
        guard let q = question, !q.isEmpty else {
            guard onlyIfAsking else { throw AgentCLIError("ask needs a question") }
            // Nothing asked: the turn ended.
            let status = AgentEnvelopeStatus(state: .idle, session: sessionID, project: project.map { Self.cap($0, AgentEnvelopeLimits.project) },
                                             branch: ws?.branch.map { Self.cap($0, AgentEnvelopeLimits.branch) },
                                             folder: ws.map { Self.cap($0.folder, AgentEnvelopeLimits.folder) }, host: host)
            try send(AgentEnvelope(agent: agent, event: .status, ts: AgentEnvelopeDates.iso(now()), status: status), config: config)
            if !a.quiet { out(sentLine(config)) }
            return
        }
        let oneLine = q.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
        let title = Self.cap(oneLine, AgentEnvelopeLimits.title)
        let post = AgentEnvelopePost(kind: a.options.count >= 2 ? .question : .needsInput, title: title,
                                     body: title == oneLine && !q.contains("\n") ? nil : Self.cap(q, AgentEnvelopeLimits.body), link: a.link,
                                     options: a.options.isEmpty ? nil : a.options, session: sessionID,
                                     project: project.map { Self.cap($0, AgentEnvelopeLimits.project) },
                                     branch: ws?.branch.map { Self.cap($0, AgentEnvelopeLimits.branch) },
                                     folder: ws.map { Self.cap($0.folder, AgentEnvelopeLimits.folder) }, host: host,
                                     guessed: onlyIfAsking && a.question == nil ? true : nil, approval: approval, model: model)
        try send(AgentEnvelope(agent: agent, event: .post, ts: AgentEnvelopeDates.iso(now()), post: post), config: config)
        if !a.quiet { out(sentLine(config)) }
    }

    /// The stable path hooks call: ~/.counterphase/bin/counterphase-agent → this helper. Counterphase refreshes it at
    /// launch; `install` makes it when the app has not yet.
    func ensureLink() {
        guard let exe = executable else { return }
        let link = home.helperLink
        let fm = FileManager.default
        if let dest = try? fm.destinationOfSymbolicLink(atPath: link.path), fm.isExecutableFile(atPath: dest) { return }
        try? fm.createDirectory(at: home.bin, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? fm.removeItem(at: link)
        try? fm.createSymbolicLink(atPath: link.path, withDestinationPath: exe)
    }

    func install(_ i: AgentCommand.Install) throws {
        let agent = try agentID(i.agent)
        if i.printOnly { out(installer.preview(agent: agent)); return }
        ensureLink()
        let r = try installer.install(agent: agent, name: i.name, now: now())
        let shown = r.wrote.map { $0.replacingOccurrences(of: home.home.path, with: "~") }
        out("Set up \(r.config.name): " + shown.joined(separator: ", ") + ".")
        out(r.helloSent ? "Counterphase now asks the owner to allow \(r.config.name). Nothing shows until they do."
                        : "\(r.config.name) was already allowed. If Counterphase has forgotten it, it asks the owner again.")
    }

    func doctor(_ flag: String?) -> Int32 {
        var bad = 0
        func ok(_ s: String) { out("✓ " + s) }
        func fail(_ s: String) { out("✗ " + s); bad += 1 }
        let fm = FileManager.default
        let h = home
        let inbox = h.inbox.path.replacingOccurrences(of: h.home.path, with: "~")
        if fm.isWritableFile(atPath: h.inbox.path) || (!fm.fileExists(atPath: h.inbox.path) && fm.isWritableFile(atPath: h.home.path)) {
            ok("Inbox: \(inbox)")
        } else {
            fail("Inbox \(inbox) is not writable")
        }
        if let dest = try? fm.destinationOfSymbolicLink(atPath: h.helperLink.path), fm.isExecutableFile(atPath: dest) {
            ok("Helper: \(h.helperLink.path.replacingOccurrences(of: h.home.path, with: "~"))")
        } else {
            fail("No helper link in ~/.counterphase/bin. Open Counterphase once, or run \(Self.name) install <agent>.")
        }
        let waiting = ((try? fm.contentsOfDirectory(atPath: h.inbox.path)) ?? []).filter { $0.hasSuffix(".json") && !$0.hasPrefix(".") }
        if waiting.count > 20 { fail("\(waiting.count) envelopes are waiting in the inbox. Is Counterphase running?") }
        if let id = flag ?? env["COUNTERPHASE_AGENT"] {
            guard AgentEnvelopeCheck.isAgentID(id) else { fail("\(id) is not a valid agent id"); return 1 }
            let url = installer.configURL(agent: id)
            if var c = AgentConfig.load(url) {
                if let g = AgentGrant.read(h.grant(c.request)), g.agent == id {
                    c.token = g.token
                    if (try? c.save(to: url)) != nil { try? fm.removeItem(at: h.grant(c.request)) }
                }
                if c.token != nil { ok("\(c.name) is allowed; envelopes are signed") }
                else { fail("\(c.name) is waiting for the owner to allow it in Counterphase (Settings → Agents)") }
            } else {
                fail("\(id) is not set up yet: run \(Self.name) install \(id)")
            }
            if let p = AgentProfile(agent: id), p.hooksFile != nil {
                if installer.hooksInstalled(p) { ok("\(p.name) hooks are in place") } else { fail("\(p.name) hooks are missing: run \(Self.name) install \(id)") }
            }
        }
        return bad == 0 ? 0 : 1
    }
}
