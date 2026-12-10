// `counterphase-agent install <agent>`: the agent's own setup, written into its own folder. Claude Code and Codex get
// hooks that call the helper at the moments that matter (a turn starts, it waits for the owner, a turn ends), never
// on every tool step, so Counterphase hears from a busy agent a few times a turn and reads nothing of its own. Hermes
// gets a short skill telling it when to post. Antigravity CLI (`agy`) gets a named "counterphase" entry in
// ~/.gemini/config/hooks.json, its config beside its own state in ~/.gemini/antigravity-cli. Anything else gets its config and the command to run.
//
// Settings files are merged, not replaced: other keys and hooks stay, earlier Counterphase hooks are swapped for the
// new ones, and the first change keeps a copy of the file as it was (`<file>.before-counterphase`).

import Foundation

/// The agents `install` knows how to set up.
public enum AgentProfile: String, Sendable, CaseIterable, Hashable {
    case claudeCode = "claude-code", codex, hermes, antigravity

    public var name: String {
        switch self {
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .hermes: "Hermes"
        case .antigravity: "Antigravity CLI"
        }
    }

    /// Claude Code, Codex and Antigravity CLI are coding agents; Hermes is a personal agent.
    public var kind: AgentKind {
        switch self {
        case .claudeCode, .codex, .antigravity: .coding
        case .hermes: .personal
        }
    }

    /// Its folder under the home folder.
    public var folder: String {
        switch self {
        case .claudeCode: ".claude"
        case .codex: ".codex"
        case .hermes: ".hermes"
        case .antigravity: ".gemini"
        }
    }

    /// The settings file the hooks go into, inside its folder; nil for an agent set up by a skill.
    public var hooksFile: String? {
        switch self {
        case .claudeCode: "settings.json"
        case .codex: "hooks.json"
        case .hermes: nil
        case .antigravity: "config/hooks.json"
        }
    }

    /// Where its counterphase-agent.json sits inside its folder: beside Antigravity CLI's own state, so the shared
    /// ~/.gemini folder (Gemini CLI uses it too) gets nothing loose at its top.
    public var configSubfolder: String? {
        switch self {
        case .antigravity: "antigravity-cli"
        default: nil
        }
    }

    /// Antigravity CLI's hooks.json names each set of hooks at its top level; ours is this one key, and the owner's
    /// other entries are never touched. The others keep events under "hooks".
    public var namedHooksEntry: String? {
        self == .antigravity ? "counterphase" : nil
    }

    /// Hook event → what it sends. A turn starting is a status; a wait or a finished turn is an `ask`, which passes on
    /// the agent's own question (a permission prompt's message, or a last message that asks something) and otherwise
    /// reports the turn as ended.
    public var hooks: [(event: String, action: AgentHookAction)] {
        switch self {
        case .claudeCode: [("UserPromptSubmit", .status(.working)), ("Notification", .ask(ifQuestion: false)), ("Stop", .ask(ifQuestion: true))]
        case .codex: [("UserPromptSubmit", .status(.working)), ("PermissionRequest", .ask(ifQuestion: false)), ("Stop", .ask(ifQuestion: true))]
        // A session opening is a quiet idle, each prompt starts a turn, and a turn's end passes on a real question.
        case .antigravity: [("SessionStart", .status(.idle)), ("PreInvocation", .status(.working)), ("Stop", .ask(ifQuestion: true))]
        case .hermes: []
        }
    }

    public init?(agent: String) { self.init(rawValue: agent) }
}

public enum AgentHookAction: Sendable, Hashable {
    case status(AgentPushState)
    /// `ask --from-hook`, with `--if-question` when only a real question should be sent.
    case ask(ifQuestion: Bool)
}

public struct AgentInstaller: Sendable {
    public var home: AgentHome
    /// The helper path hooks call (the stable link in ~/.counterphase/bin).
    public var helper: String
    /// The agent's own folder; defaults to its usual place under the home folder. "Set up for me" passes the folder
    /// the owner granted.
    public var agentFolder: URL?

    public init(home: AgentHome, helper: String? = nil, agentFolder: URL? = nil) {
        self.home = home; self.helper = helper ?? home.helperLink.path; self.agentFolder = agentFolder
    }

    /// Where an agent's config lives: in its own folder for the known ones, else ~/.config/counterphase-agent.
    public func configURL(agent: String) -> URL {
        if let p = AgentProfile(agent: agent) {
            let base = p.configSubfolder.map { folder(p).appending(path: $0, directoryHint: .isDirectory) } ?? folder(p)
            return base.appending(path: AgentConfig.fileName)
        }
        return home.home.appending(path: ".config/counterphase-agent/\(agent).json")
    }

    public func folder(_ p: AgentProfile) -> URL {
        agentFolder ?? home.home.appending(path: p.folder, directoryHint: .isDirectory)
    }

    static func quote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: #"'\''"#) + "'" }

    /// The command one hook runs. `|| true`: a hook never blocks or changes the agent; `--quiet` prints nothing.
    public func hookCommand(_ p: AgentProfile, state: AgentPushState) -> String {
        "\(Self.quote(helper)) status \(state.rawValue) --agent \(p.rawValue) --from-hook --quiet || true"
    }

    public func hookCommand(_ p: AgentProfile, _ action: AgentHookAction) -> String {
        switch action {
        case .status(let state): hookCommand(p, state: state)
        case .ask(let ifQuestion):
            "\(Self.quote(helper)) ask --agent \(p.rawValue) --from-hook\(ifQuestion ? " --if-question" : "") --quiet || true"
        }
    }

    /// Codex's `notify` (config.toml): Codex passes the turn's JSON as the last argument.
    public func codexNotify() -> String {
        "notify = [\"\(helper)\", \"ask\", \"--agent\", \"codex\", \"--from-hook\", \"--if-question\", \"--quiet\"]"
    }

    /// Marks our own hooks, so a re-install replaces them and leaves the owner's alone.
    static func isOurs(_ command: String) -> Bool { command.contains(AgentCLI.name) }

    /// The settings object with our hooks merged in.
    public func merged(_ settings: [String: Any], _ p: AgentProfile) -> [String: Any] {
        if let entry = p.namedHooksEntry {
            // One named entry, replaced whole: other top-level entries (the owner's own hooks) stay as they are.
            var out = settings
            var events: [String: Any] = [:]
            for (event, action) in p.hooks {
                events[event] = [["hooks": [["type": "command", "command": hookCommand(p, action)]]]]
            }
            out[entry] = events
            return out
        }
        var out = settings
        var hooks = (settings["hooks"] as? [String: Any]) ?? [:]
        // Drop earlier Counterphase entries everywhere, then add the current ones.
        for (event, value) in hooks {
            guard let groups = value as? [[String: Any]] else { continue }
            let kept: [[String: Any]] = groups.compactMap { group in
                guard let list = group["hooks"] as? [[String: Any]] else { return group }
                let inner = list.filter { !Self.isOurs(($0["command"] as? String) ?? "") }
                if inner.isEmpty { return nil }
                var g = group
                g["hooks"] = inner
                return g
            }
            hooks[event] = kept.isEmpty ? nil : kept
        }
        for (event, action) in p.hooks {
            var groups = (hooks[event] as? [[String: Any]]) ?? []
            groups.append(["hooks": [["type": "command", "command": hookCommand(p, action)]]])
            hooks[event] = groups
        }
        out["hooks"] = hooks
        return out
    }

    /// The Hermes skill: when to post, and the exact commands.
    public func hermesSkill() -> String {
        let h = Self.quote(helper)
        return """
            ---
            name: counterphase-push
            description: "Tell the user's Counterphase Mac app when something is ready, instead of chat."
            version: 1.0.0
            author: Counterphase
            license: MIT
            platforms: [macos]
            ---

            # Counterphase

            Counterphase is the user's calm inbox on their Mac. Push to it only when you have something worth their \
            attention; it decides what reaches their Brief. Never post progress pings or "nothing happened".

            - Finished work they asked for: `\(h) post --agent hermes --kind done --title "<one line>" [--link <https link>]`
            - Something they may want to know: `\(h) post --agent hermes --kind update --title "<one line>" --body -` \
            (the body, a short Markdown note, on standard input)
            - A decision with a few clear choices: `\(h) post --agent hermes --kind question --title "<question>" --option yes=Yes --option no=No`
            - Blocked until they act: `\(h) post --agent hermes --kind needs-input --title "<what you need>"`

            Add `--priority high` only for something time-bound. If a command fails, run `\(h) doctor --agent hermes` \
            and tell the user in one sentence what it says. Never print or share the contents of counterphase-agent.json.

            """
    }

    public struct Result: Sendable, Hashable {
        /// Files written or changed.
        public var wrote: [String] = []
        public var config: AgentConfig
        /// The agent has no token yet: Counterphase will ask the owner to allow it.
        public var helloSent = false
    }

    /// Writes the agent's config (a new request unless one is already there), its hooks or skill, and sends a hello
    /// so Counterphase asks the owner at once.
    public func install(agent: String, name: String? = nil, now: Date = Date()) throws -> Result {
        let profile = AgentProfile(agent: agent)
        let url = configURL(agent: agent)
        var config = AgentConfig.load(url) ?? AgentConfig(agent: agent, name: name ?? profile?.name ?? agent, request: AgentConfig.newRequest())
        if let name { config.name = name }
        config.installed = AgentEnvelopeDates.iso(now)
        try config.save(to: url)
        var result = Result(wrote: [url.path], config: config)

        switch profile {
        case .claudeCode?, .codex?, .antigravity?:
            let p = profile!
            let file = folder(p).appending(path: p.hooksFile!)
            var settings: [String: Any] = [:]
            if let data = try? Data(contentsOf: file), !data.isEmpty {
                guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                    throw AgentEnvelopeError("\(file.path) is not a JSON object; fix it or add the hooks by hand (counterphase-agent install \(agent) --print)")
                }
                settings = obj
                let backup = URL(fileURLWithPath: file.path + ".before-counterphase")
                if !FileManager.default.fileExists(atPath: backup.path) { try? data.write(to: backup) }
            }
            let out = try JSONSerialization.data(withJSONObject: merged(settings, p), options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
            try AgentFiles.atomicWrite(out + Data("\n".utf8), to: file)
            result.wrote.append(file.path)
        case .hermes?:
            let file = folder(.hermes).appending(path: "skills/counterphase-push/SKILL.md")
            try AgentFiles.atomicWrite(Data(hermesSkill().utf8), to: file)
            result.wrote.append(file.path)
        case nil:
            break
        }

        // Always a hello: an allowed agent's is signed and changes nothing; Counterphase asks about any other.
        var hello = AgentEnvelope(agent: agent, name: config.name, event: .hello, ts: AgentEnvelopeDates.iso(now), request: config.request,
                                  kind: AgentProfile(agent: agent)?.kind)
        if let token = config.token { hello = try hello.signed(token: token) }
        try AgentFiles.deliver(hello, home: home, now: now)
        result.helloSent = config.token == nil
        return result
    }

    /// What `install --print` shows: the hooks or the skill, changing nothing.
    public func preview(agent: String) -> String {
        switch AgentProfile(agent: agent) {
        case let p? where p.hooksFile != nil:
            let obj = merged([:], p)
            let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])) ?? Data()
            return "Merge into \(folder(p).appending(path: p.hooksFile!).path):\n" + String(decoding: data, as: UTF8.self)
        case .hermes?:
            return "Write \(folder(.hermes).appending(path: "skills/counterphase-push/SKILL.md").path):\n" + hermesSkill()
        default:
            return "Run, when you have something for the owner:\n  \(Self.quote(helper)) post --agent \(agent) --kind update --title \"…\""
        }
    }

    /// Hooks of ours already in the agent's settings.
    public func hooksInstalled(_ p: AgentProfile) -> Bool {
        guard let name = p.hooksFile, let data = try? Data(contentsOf: folder(p).appending(path: name)) else { return false }
        return String(decoding: data, as: UTF8.self).contains(AgentCLI.name)
    }
}
