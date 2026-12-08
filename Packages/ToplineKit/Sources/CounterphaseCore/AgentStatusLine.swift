// Agents' status lines (owner, 3 December 2026: "should not show random code like this. Use AI to summarise where the
// workflow is"). Each running chat gets one plain line of at most 12 words saying where the work stands. A model writes
// it from the chat's title, the end of its log, its helpers' counts and what it waits for (`AgentStatusPrompt`, versioned;
// everything from the agent sits between UNTRUSTED markers). Without a model, or after a failure, `AgentActivityText`
// writes it by rule: tool and command names become verbs ("Running tests", "Editing BriefTests.swift", "Building the
// app"), and raw shell, heredocs, code and long paths never show.

import Foundation

// MARK: - Input

/// What the status model reads about one chat. The UI fills it; the engine turns it into a prompt.
public struct AgentStatusInput: Sendable, Hashable {
    public enum Phase: String, Sendable, Hashable {
        case working, waiting, stopped, answered

        /// How the prompt names it.
        public var words: String {
            switch self {
            case .working: "working now"
            case .waiting: "waiting for its owner"
            case .stopped: "stopped after an error"
            case .answered: "answered; waiting for the owner's next message"
            }
        }
    }

    public var agent: String
    public var title: String
    public var phase: Phase
    /// The agent's own question, or what it waits for ("Waiting for approval").
    public var waitingFor: String?
    public var helpersWorking: Int
    public var helpersWaiting: Int
    public var helpersDone: Int
    /// The end of its log, oldest first ("Ran swift test", "Edited AgentsTab.swift", its last messages).
    public var lines: [String]

    public init(agent: String, title: String, phase: Phase, waitingFor: String? = nil, helpersWorking: Int = 0,
                helpersWaiting: Int = 0, helpersDone: Int = 0, lines: [String]) {
        self.agent = agent; self.title = title; self.phase = phase; self.waitingFor = waitingFor
        self.helpersWorking = helpersWorking; self.helpersWaiting = helpersWaiting; self.helpersDone = helpersDone; self.lines = lines
    }

    /// "1 working, 119 done"; nil without helpers.
    public var helpersText: String? {
        let parts = [helpersWorking > 0 ? "\(helpersWorking) working" : nil, helpersWaiting > 0 ? "\(helpersWaiting) waiting on the owner" : nil,
                     helpersDone > 0 ? "\(helpersDone) done" : nil].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    /// Changes only when the activity changes meaningfully: the phase, what it waits for, how many helpers are busy,
    /// and the last few log lines as the rules read them (so a new raw spelling of the same step is no change). The
    /// prompt's version is part of it, so a new prompt writes every line again.
    public var digest: String {
        let recent = AgentActivityText.collapsed(lines.suffix(12).compactMap(AgentActivityText.clean)).suffix(6)
        let parts = [AgentStatusPrompt.version, phase.rawValue, waitingFor ?? "", "\(helpersWorking)/\(helpersWaiting)"] + recent
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for b in parts.joined(separator: "\u{1F}").utf8 { h = (h ^ UInt64(b)) &* 0x100_0000_01b3 }
        return String(h, radix: 16)
    }
}

// MARK: - Prompt

/// The agent's own text goes to the model only inside a per-request nonce fence (`UntrustedFence`).
public enum AgentFence {
    public static let name = "AGENT ACTIVITY"

    public static func make() -> UntrustedFence { UntrustedFence(name: name) }

    /// One line: unified scalar sanitiser (`UntrustedText.line`).
    public static func clean(_ s: String, _ max: Int) -> String { UntrustedText.line(s, max: max) }
}

/// Secret-free activity categories for hosted status summaries (2026-12-06 prompt-injection plan, Slice E).
/// Maps raw agent log lines into coarse activity verbs so no user text, command arguments, or paths leave the Mac.
public enum AgentActivityCategory {
    public static func classify(_ line: String) -> String {
        let lower = line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.isEmpty { return "working" }
        if lower.hasPrefix("you:") { return "received user message" }
        if lower.hasPrefix("asked you a question") { return "asked a question" }
        if lower.hasPrefix("asked for approval") { return "asked for approval" }
        if lower.hasPrefix("started a helper") { return "started helper" }
        if lower.hasPrefix("searched the web") || lower.hasPrefix("looked something up online") { return "searched web" }
        if lower.hasPrefix("searched for") { return "searched codebase" }
        if lower.hasPrefix("edited ") || lower.hasPrefix("changed ") { return "edited files" }
        if lower.hasPrefix("wrote ") { return "wrote files" }
        if lower.hasPrefix("read ") { return "read files" }
        if lower.hasPrefix("ran ") {
            if lower.contains("test") || lower.contains("pytest") || lower.contains("jest") || lower.contains("xctest") {
                return "ran tests"
            }
            if lower.contains("build") || lower.contains("xcodebuild") || lower.contains("make ") || lower.contains("cargo ") {
                return "ran build"
            }
            if lower.contains("git ") { return "ran git command" }
            return "ran command"
        }
        if lower.hasPrefix("used ") { return "used tool" }
        return "updated status"
    }

    /// Classifies log lines into categories, folds consecutive duplicates, and caps to the last 12.
    public static func categories(from lines: [String]) -> [String] {
        var folded: [String] = []
        for raw in lines {
            let cat = classify(raw)
            if folded.last != cat { folded.append(cat) }
        }
        return Array(folded.suffix(12))
    }
}

public enum AgentStatusPrompt {
    /// Part of every cached line's digest: a new version writes them again.
    public static let version = "agent-status-v2"
    public static let maxWords = 12

    public static func system(fence: UntrustedFence) -> String {
        """
        You write one status line about a coding agent's work, for its owner glancing at a list of running chats.
        Say where the work stands: what it is doing now, what comes next, or what it waits for.
        At most \(maxWords) words, present tense, plain English. No code, commands, flags, file paths, quotes or full stop; \
        a file name is fine when it helps.
        Examples: "Fixing the Brief's reminder rule; tests running", "Waiting for your answer on the onboarding questions", \
        "Merging two branches, then building".
        \(fence.rule)
        Reply with the line only.

        \(PlainStyle.rules)
        """
    }

    public static var system: String { system(fence: AgentFence.make()) }

    /// The facts Counterphase knows (state, helpers) outside the fence; the agent name and activity inside it.
    /// When `categoriesOnly` is true (always for hosted models), only coarse activity categories are sent — never raw
    /// commands, chat titles, user text, or waiting-for details.
    public static func user(_ i: AgentStatusInput, categoriesOnly: Bool = false, fence: UntrustedFence? = nil) -> String {
        var out = ["State: \(i.phase.words)"]
        if let h = i.helpersText { out.append("Helpers: \(h)") }
        var body: [String] = []
        body.append("Agent: " + AgentFence.clean(i.agent, 40))
        if categoriesOnly {
            body.append("Recent activity categories, oldest first:")
            let cats = AgentActivityCategory.categories(from: i.lines)
            if cats.isEmpty {
                body.append("- \(i.phase.words)")
            } else {
                body += cats.map { "- \($0)" }
            }
        } else {
            body.append("Chat title: " + AgentFence.clean(i.title, 160))
            if let w = i.waitingFor, !w.isEmpty { body.append("Waiting for: " + AgentFence.clean(w, 400)) }
            body.append("Latest activity, oldest first:")
            body += i.lines.suffix(25).map { "- " + AgentFence.clean($0, 300) }
        }
        let f = fence ?? AgentFence.make()
        out.append(f.wrap(body.joined(separator: "\n")))
        return out.joined(separator: "\n")
    }
}

// MARK: - Rules

/// The rule-written status line, and the raw line for hover. Pure; no model.
public enum AgentActivityText {
    /// The newest log line that reads as a plain status, else nil.
    public static func status(tail: [String]) -> String? {
        for line in tail.reversed() { if let c = clean(line) { return c } }
        return nil
    }

    /// The raw last activity for hover: one line, cut to `max`.
    public static func raw(_ line: String, max: Int = 160) -> String {
        let one = line.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return one.count <= max ? one : String(one.prefix(max - 1)) + "…"
    }

    /// Consecutive repeats folded ("Reading files", "Reading files" → one).
    static func collapsed(_ lines: [String]) -> [String] {
        lines.reduce(into: []) { out, l in if out.last != l { out.append(l) } }
    }

    /// One log line as a plain status, or nil when nothing plain can be said about it.
    public static func clean(_ rawLine: String) -> String? {
        let line = rawLine.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !line.isEmpty else { return nil }
        func after(_ prefix: String) -> String? { line.hasPrefix(prefix) ? String(line.dropFirst(prefix.count)) : nil }
        if let cmd = after("Ran ") { return command(cmd) }
        for (prefix, verb) in [("Edited ", "Editing"), ("Changed ", "Editing"), ("Wrote ", "Writing"), ("Read ", "Reading")] {
            if let rest = after(prefix) { return verb + " " + object(rest) }
        }
        if line.hasPrefix("Searched for ") { return "Searching the code" }
        if let tool = after("Used ") { return toolVerb(tool) }
        if let rest = after("Started a helper") {
            let what = rest.hasPrefix(":") ? prose(String(rest.dropFirst()), words: 8) : nil
            return what.map { "Started a helper: " + lowerFirst($0) } ?? "Started a helper"
        }
        if line.hasPrefix("You: ") { return "Reading your message" }
        if ["Searched the web", "Looked something up online", "Asked you a question", "Asked for approval"].contains(line) { return line }
        return prose(line)
    }

    /// A model's answer tidied the same way: no code, file names only, at most 12 words.
    public static func tidy(_ text: String?) -> String? {
        guard let text else { return nil }
        return prose(text, words: AgentStatusPrompt.maxWords, firstSentence: false)
    }

    // MARK: Commands

    /// A shell command as a verb: the most telling step of a chain ("cd x && swift build && swift test" → "Running tests").
    public static func command(_ cmd: String) -> String {
        let best = segments(cmd).compactMap(verb).enumerated().max { a, b in
            a.element.rank != b.element.rank ? a.element.rank < b.element.rank : a.offset < b.offset
        }
        return best?.element.text ?? "Running a command"
    }

    struct Verb { var text: String; var rank: Int }

    /// The chain's steps, split on unquoted `&&`, `||`, `;` and `|`; a heredoc's body (after `<<`) is dropped.
    static func segments(_ cmd: String) -> [[String]] {
        var out: [[String]] = [], tokens: [String] = [], word = "", quote: Character?, quotedWord = false
        let chars = Array(cmd)
        var i = 0
        func endWord() { if !word.isEmpty || quotedWord { tokens.append(word) }; word = ""; quotedWord = false }
        func endSegment() { endWord(); if !tokens.isEmpty { out.append(tokens) }; tokens = [] }
        while i < chars.count {
            let c = chars[i], next: Character? = i + 1 < chars.count ? chars[i + 1] : nil
            if let q = quote {
                if c == q { quote = nil } else { word.append(c) }
            } else if c == "'" || c == "\"" {
                quote = c; quotedWord = true
            } else if c == "<" && next == "<" {
                endSegment()
                // The heredoc body never shows: skip to the end of this line of input (it is flattened, so: the end).
                return out
            } else if (c == "&" && next == "&") || (c == "|" && next == "|") {
                endSegment(); i += 1
            } else if c == ";" || c == "|" || c == "\n" {
                endSegment()
            } else if c.isWhitespace {
                endWord()
            } else {
                word.append(c)
            }
            i += 1
        }
        endSegment()
        return out
    }

    static let wrappers: Set<String> = ["sudo", "time", "env", "nohup", "exec", "command", "nice", "caffeinate", "arch"]
    static let shells: Set<String> = ["sh", "bash", "zsh", "fish", "dash"]
    static let interpreters: Set<String> = ["python", "python3", "node", "ruby", "perl", "deno", "php", "lua", "osascript", "tsx", "ts-node"]

    /// One step's verb, or nil for set-up steps (cd, export, echo…) and unknown programs.
    static func verb(_ tokensIn: [String]) -> Verb? {
        var t = tokensIn
        while let f = t.first, f.range(of: #"^[A-Za-z_][A-Za-z0-9_]*=.*"#, options: .regularExpression) != nil || wrappers.contains(f) { t.removeFirst() }
        if t.first == "timeout" || t.first == "gtimeout" { t.removeFirst(); if let n = t.first, Double(n.trimmingCharacters(in: .letters)) != nil { t.removeFirst() } }
        if t.first == "xcrun", t.count > 1 { t.removeFirst() }
        guard let first = t.first else { return nil }
        let prog = (first as NSString).lastPathComponent.lowercased()
        let args = Array(t.dropFirst())
        let words = args.filter { !$0.hasPrefix("-") }
        let sub = words.first?.lowercased() ?? ""
        func v(_ text: String, _ rank: Int) -> Verb { Verb(text: text, rank: rank) }
        let tests = v("Running tests", 6), build = v("Building the app", 5)

        switch prog {
        case "cd", "pushd", "popd", "export", "set", "unset", "source", ".", "true", "false", "echo", "printf", "touch", "clear", "read":
            return nil
        case _ where shells.contains(prog):
            if let i = args.firstIndex(where: { $0.hasPrefix("-") && $0.contains("c") }), i + 1 < args.count {
                let inner = segments(args[i + 1]).compactMap(verb)
                return inner.max { $0.rank < $1.rank } ?? v("Running a script", 2)
            }
            return script(words.first, rank: 2)
        case "perl" where args.contains { $0.hasPrefix("-pi") || $0.hasPrefix("-i") }: return v("Editing files", 2)
        case _ where interpreters.contains(prog):
            if args.contains(where: { ["-c", "-e", "-"].contains($0) }) || words.isEmpty { return v("Running a script", 2) }
            if prog.hasPrefix("python"), args.first == "-m", let mod = args.dropFirst().first {
                return ["pytest", "unittest"].contains(mod) ? tests : (mod == "pip" ? v("Installing dependencies", 3) : v("Running a script", 2))
            }
            return script(words.first, rank: 2)
        case "swift":
            switch sub {
            case "test": return tests
            case "build": return build
            case "run": return v("Running the app", 4)
            case "package": return v("Updating packages", 3)
            default: return v("Running a script", 2)
            }
        case "xcodebuild": return args.contains("test") || args.contains("test-without-building") ? tests : build
        case "make", "gmake", "ninja", "cmake":
            return ["test", "tests", "check"].contains(sub) ? tests : (["clean"].contains(sub) ? v("Cleaning the build", 3) : build)
        case "npm", "pnpm", "yarn", "bun":
            let task = sub == "run" ? (words.dropFirst().first?.lowercased() ?? "") : sub
            if task.hasPrefix("test") || task == "t" { return tests }
            if task.hasPrefix("build") { return build }
            if ["install", "i", "add", "ci", "remove", "update", "upgrade"].contains(task) { return v("Installing dependencies", 3) }
            if task.hasPrefix("lint") || task.hasPrefix("format") { return v("Checking code style", 3) }
            if ["dev", "start", "serve", "preview"].contains(task) { return v("Starting the app", 4) }
            if ["typecheck", "tsc", "check"].contains(task) { return v("Checking types", 4) }
            return v("Running a script", 2)
        case "npx", "bunx", "pnpx", "uvx", "pipx":
            return verb(Array(args.drop(while: { $0.hasPrefix("-") }))) ?? v("Running a tool", 2)
        case "uv", "poetry", "pipenv":
            if sub == "run" { return verb(Array(words.dropFirst())) ?? v("Running a script", 2) }
            return v("Installing dependencies", 3)
        case "cargo":
            return sub == "test" ? tests : (["build", "check", "clippy"].contains(sub) ? build : v("Running the app", 4))
        case "go":
            return sub == "test" ? tests : (sub == "build" || sub == "vet" ? build : v("Running a script", 2))
        case "pytest", "jest", "vitest", "rspec", "phpunit", "ctest", "mocha", "playwright":
            return tests
        case "tsc": return v("Checking types", 4)
        case "git": return git(args)
        case "gh": return github(words)
        case "grep", "egrep", "rg", "ag", "ack", "find", "fd", "mdfind", "locate":
            return v("Searching the code", 1)
        case "cat", "head", "tail", "less", "more", "bat", "nl", "wc", "strings", "file", "xxd", "hexdump", "plutil":
            let files = words.filter { !$0.allSatisfy(\.isNumber) }
            return files.count == 1 ? v("Reading " + fileName(files[0]), 1) : v("Reading files", 1)
        case "sed":
            return args.contains { $0.hasPrefix("-i") } ? v("Editing files", 2) : v("Reading files", 1)
        case "awk", "jq", "yq", "sort", "uniq", "cut", "tr", "xargs", "diff", "cmp", "column", "tee", "base64", "shasum", "md5":
            return v("Sorting through the output", 1)
        case "ls", "tree", "stat", "du", "df", "pwd", "realpath", "readlink", "basename", "dirname":
            return v("Looking through the files", 1)
        case "pip", "pip3", "brew", "pod", "gem", "bundle", "apt", "apt-get", "carthage", "mint":
            return v("Installing dependencies", 3)
        case "curl", "wget", "http", "https", "xh":
            return v("Fetching a web page", 2)
        case "cp", "mv", "rsync", "ditto", "ln", "install": return v("Moving files", 1)
        case "rm", "rmdir", "trash": return v("Removing files", 1)
        case "mkdir", "mktemp": return v("Making a folder", 1)
        case "chmod", "chown", "tar", "zip", "unzip", "gzip", "gunzip", "hdiutil": return v("Handling files", 1)
        case "sleep", "wait": return v("Waiting", 1)
        case "open": return v("Opening something", 1)
        case "swiftlint", "eslint", "prettier", "swift-format", "swiftformat", "ruff", "black", "rubocop", "shellcheck", "biome":
            return v("Checking code style", 3)
        case "docker", "podman", "kubectl", "docker-compose": return v("Working with containers", 3)
        case "ssh", "scp", "sftp", "mosh": return v("Working on a server", 3)
        case "kill", "pkill", "killall": return v("Stopping a process", 2)
        case "ps", "lsof", "top", "pgrep", "log": return v("Checking what is running", 1)
        case "simctl", "devicectl": return v("Working with the simulator", 3)
        case "codesign", "notarytool", "stapler", "spctl", "productbuild", "pkgbuild": return v("Signing the app", 4)
        case "claude", "codex", "gemini", "aider": return v("Asking another agent", 3)
        case "date", "which", "whoami", "printenv", "uname", "hostname", "sw_vers", "defaults", "type", "id":
            return v("Checking the set-up", 0)
        default:
            if prog.hasSuffix(".sh") || prog.hasSuffix(".py") { return script(first, rank: 2) }
            return nil
        }
    }

    /// "Running release.sh" for a short script name, else "Running a script".
    static func script(_ path: String?, rank: Int) -> Verb {
        guard let path, !path.isEmpty else { return Verb(text: "Running a script", rank: rank) }
        let name = fileName(path)
        let ok = name.count <= 32 && name.contains(".") && name.allSatisfy { $0.isLetter || $0.isNumber || "._-".contains($0) }
        return Verb(text: ok ? "Running " + name : "Running a script", rank: rank)
    }

    static func git(_ argsIn: [String]) -> Verb {
        var args = argsIn
        // `git -C path …`, `git -c key=value …`
        while let f = args.first, f.hasPrefix("-") { args.removeFirst(); if ["-C", "-c"].contains(f), !args.isEmpty { args.removeFirst() } }
        let sub = args.first ?? ""
        func v(_ text: String, _ rank: Int) -> Verb { Verb(text: text, rank: rank) }
        switch sub {
        case "commit": return v("Committing changes", 5)
        case "push": return v("Pushing changes", 5)
        case "merge": return v("Merging branches", 5)
        case "rebase": return v("Rebasing the branch", 5)
        case "cherry-pick": return v("Copying a commit across", 5)
        case "pull", "fetch": return v("Fetching updates", 3)
        case "checkout", "switch": return v("Switching branches", 3)
        case "stash": return v("Setting changes aside", 3)
        case "worktree": return v("Setting up a worktree", 3)
        case "reset", "restore", "revert": return v("Undoing changes", 3)
        case "tag": return v("Tagging a release", 4)
        case "clone": return v("Copying a repository", 3)
        case "add", "rm", "mv": return v("Staging changes", 2)
        case "grep": return v("Searching the code", 1)
        case "branch": return v("Checking branches", 1)
        case "status", "diff", "log", "show", "blame", "rev-parse", "ls-files", "remote", "config", "describe", "shortlog", "reflog":
            return v("Checking changes", 1)
        default: return v("Working with Git", 2)
        }
    }

    static func github(_ words: [String]) -> Verb {
        let area = words.first ?? "", action = words.dropFirst().first ?? ""
        func v(_ text: String, _ rank: Int) -> Verb { Verb(text: text, rank: rank) }
        switch (area, action) {
        case ("pr", "create"): return v("Opening a pull request", 5)
        case ("pr", "merge"): return v("Merging the pull request", 5)
        case ("pr", "comment"), ("pr", "review"): return v("Commenting on the pull request", 4)
        case ("pr", _): return v("Checking the pull request", 2)
        case ("run", _), ("workflow", _): return v("Checking CI", 2)
        case ("issue", _): return v("Checking issues", 2)
        case ("release", _): return v("Publishing a release", 4)
        default: return v("Working on GitHub", 2)
        }
    }

    // MARK: Tools

    /// "Used TodoWrite" → "Updating its plan"; an MCP tool by its own short name.
    static func toolVerb(_ rawName: String) -> String {
        var name = rawName.trimmingCharacters(in: .whitespaces)
        if name.hasPrefix("mcp__"), let last = name.components(separatedBy: "__").last, !last.isEmpty { name = last }
        switch name {
        case "TodoWrite", "TodoRead", "update_plan", "TaskCreate", "TaskUpdate": return "Updating its plan"
        case "WebFetch", "WebSearch", "web_search", "web-fetch": return "Looking something up online"
        case "ToolSearch": return "Looking for a tool"
        case "Skill": return "Using a skill"
        case "Agent", "Task", "delegate_task", "spawn_agent": return "Handing work to a helper"
        case "AskUserQuestion", "request_user_input": return "Asking you a question"
        case "NotebookEdit": return "Editing a notebook"
        case "ExitPlanMode", "EnterPlanMode": return "Planning the work"
        case "Monitor", "t3_background_wait", "task_status", "t3_thread_wait": return "Waiting for a background job"
        default: break
        }
        let words = name.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
            .split(separator: " ").map(String.init)
        guard !words.isEmpty, words.count <= 3, name.count <= 30, name.allSatisfy({ $0.isLetter || $0.isNumber || "_-".contains($0) })
        else { return "Using a tool" }
        return "Using " + words.joined(separator: " ").lowercased()
    }

    // MARK: Prose

    /// "Changed Sources/App/BriefTests.swift" → "BriefTests.swift"; a phrase stays a phrase.
    static func object(_ rest: String) -> String {
        let t = rest.trimmingCharacters(in: .whitespaces)
        if !t.contains(" ") || t.hasPrefix("/") || t.hasPrefix("~/") { return fileName(t) }
        return prose(t, words: 6) ?? "files"
    }

    /// The last path component, without quotes, cut to 40 characters.
    public static func fileName(_ token: String) -> String {
        var t = token.trimmingCharacters(in: CharacterSet(charactersIn: "\"'`()[]{}<>,:;"))
        if t.hasPrefix("http://") || t.hasPrefix("https://") { return URL(string: t)?.host ?? "a web page" }
        while t.hasSuffix("/") { t.removeLast() }
        if t.contains("/") { t = (t as NSString).lastPathComponent }
        return t.count <= 40 ? t : String(t.prefix(39)) + "…"
    }

    /// Characters that mark a line as code rather than words.
    static let codeMarks: Set<Character> = ["{", "}", "(", ")", ";", "=", "<", ">", "$", "\\", "[", "]", "|", "&", "`"]

    /// Whether a line reads as code or shell rather than a sentence.
    public static func looksLikeCode(_ s: String) -> Bool {
        if s.contains("<<") || s.contains("=>") || s.contains("->") || s.contains("&&") || s.contains("()") || s.contains("::") { return true }
        let marks = s.filter { codeMarks.contains($0) }.count
        if marks >= 3 && Double(marks) / Double(max(s.count, 1)) > 0.04 { return true }
        let starts = ["import ", "let ", "var ", "func ", "def ", "class ", "return ", "const ", "if (", "for (", "#include", "#!/", "sudo ", "$ "]
        return starts.contains { s.hasPrefix($0) }
    }

    /// An agent's message as a short plain status: its first sentence, code spans and fences out, paths as file names,
    /// at most `words` words. Nil when it reads as code or nothing is left.
    static func prose(_ text: String, words limit: Int = AgentStatusPrompt.maxWords, firstSentence: Bool = true) -> String? {
        var t = text
        if let fence = t.range(of: "```") { t = String(t[..<fence.lowerBound]) }
        t = t.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        // Inline code: a file or short word stays (as a file name), anything else goes.
        t = replaceCodeSpans(t)
        t = t.trimmingCharacters(in: CharacterSet(charactersIn: "#*-•> \"'“”‘’"))
        if firstSentence { t = firstSentenceOf(t) }
        guard !t.isEmpty, !looksLikeCode(t) else { return nil }
        var out: [String] = []
        for raw in t.split(separator: " ").map(String.init) {
            var w = raw.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "")
            if w.contains("/") && w.count > 1 {
                let trail = w.last.map { ",.;:".contains($0) } == true ? String(w.removeLast()) : ""
                w = fileName(w) + trail
            }
            if w.count > 40 { continue }       // hashes, ids, long tokens
            if !w.isEmpty { out.append(w) }
        }
        guard !out.isEmpty else { return nil }
        var line = out.prefix(limit).joined(separator: " ")
        if out.count > limit { line = line.trimmingCharacters(in: CharacterSet(charactersIn: ",;:—–- ")) + "…" }
        while let last = line.last, ".:;,".contains(last), !line.hasSuffix("...") { line.removeLast() }
        return line.isEmpty ? nil : line
    }

    static func replaceCodeSpans(_ s: String) -> String {
        let parts = s.components(separatedBy: "`")
        guard parts.count >= 3 else { return s.replacingOccurrences(of: "`", with: "") }
        var out = ""
        for (i, part) in parts.enumerated() {
            if i % 2 == 0 || i == parts.count - 1 && parts.count % 2 == 0 { out += part; continue }
            let fileLike = !part.contains(" ") && part.count <= 60 && part.allSatisfy { $0.isLetter || $0.isNumber || "._-/~@".contains($0) }
            let words = part.count <= 30 && part.allSatisfy { $0.isLetter || $0.isNumber || " ._-".contains($0) }
            out += fileLike ? fileName(part) : (words ? part : " ")
        }
        return out.split(separator: " ").joined(separator: " ")
    }

    static func firstSentenceOf(_ s: String) -> String {
        for mark in [". ", "! ", "? ", "\n"] {
            if let r = s.range(of: mark) { return String(s[..<r.lowerBound]) }
        }
        return s
    }

    static func lowerFirst(_ s: String) -> String {
        guard let f = s.first, f.isUppercase, !(s.dropFirst().first?.isUppercase ?? false) else { return s }
        return f.lowercased() + s.dropFirst()
    }
}
