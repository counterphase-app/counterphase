// Attention first (owner, 3 December 2026: "raise … messages when a decision or action is required by the user").
// Shared by the helper and the app:
//   AgentQuestion    the passage of an agent's last message that asks the owner something, verbatim and trimmed;
//   AgentWorkspace   a working folder as people name it: the repository and branch, never a worktree's hash name;
//   AgentTranscripts the last assistant text at the end of a Claude Code transcript or a Codex rollout (bounded tail);
//   ProcessAncestry  the app that owns a process (Terminal, Ghostty, T3 Code…), for Open.
// Foundation and Darwin only, so the bundled helper stays small.

import Foundation
#if canImport(Darwin)
import Darwin
#endif

// MARK: - Questions

public enum AgentQuestion {
    /// Longest question kept, in code points.
    public static let maxLength = 400
    /// How far back from the end the closing block reaches, in code points and paragraphs.
    public static let closingBudget = 900, closingParagraphs = 4

    /// Phrases that ask the owner to act even without a question mark. Matched on the passage lower-cased, with quoted
    /// text ("…", “…”, `…`) removed, so "tell me more" quoted from someone else does not count.
    static let asking = [
        "let me know", "should i ", "shall i ", "shall we", "should we", "do you want", "would you like", "want me to",
        "please confirm", "please choose", "please decide", "please let me", "please tell me", "tell me whether", "tell me if",
        "tell me which", "tell me what", "tell me how", "tell me when", "also tell me", "just tell me",
        "your call", "your decision", "your approval", "your go-ahead", "your go ahead", "your ok", "your okay", "say the word",
        "which would you", "which do you", "which one do you", "which one would you", "which one should",
        "can you confirm", "could you confirm", "to confirm whether", "confirm which", "confirm whether", "confirm that you",
        "is it ok to", "is it okay to", "ok to proceed", "okay to proceed", "ok to go ahead", "okay to go ahead", "go ahead?",
        "before i proceed", "before i go ahead", "before i continue", "before i start", "before i merge", "before i push",
        "before i delete", "before i apply", "before i make", "before i run",
        "once you approve", "once you confirm", "once you decide", "once you say", "once you reply", "once you tell me",
        "once you let me know", "once you've decided", "waiting for your", "need your", "needs your", "approve", "permission"]

    /// Phrases that look like asking but are the agent promising something ("I'll let you know when it's done").
    static let notAsking = ["i'll let you know", "i will let you know", "i'll tell you", "i will tell you", "will let you know"]

    /// The part of `text` that asks the owner something, or nil when the message ends without asking.
    ///
    /// Only the closing block counts: the last few paragraphs (at most `closingParagraphs`, about `closingBudget`
    /// characters, stopping at a heading, table or rule). The asking paragraph may be followed only by its options (a
    /// list) and one short sign-off; a question in the middle of a finished report is not a request. The passage keeps
    /// the asking paragraphs, the options between them and a list just before a short question.
    public static func extract(_ text: String) -> String? {
        let all = Self.paragraphs(text)
        guard !all.isEmpty else { return nil }
        // The closing block, newest last.
        var block: [String] = []
        var used = 0
        for p in all.reversed() {
            if isBreak(p) || block.count == closingParagraphs { break }
            let n = p.unicodeScalars.count
            if !block.isEmpty, used + n > closingBudget { break }
            block.insert(p, at: 0)
            used += n
        }
        guard !block.isEmpty else { return nil }
        // The anchor: the last asking paragraph, followed by at most an options list and one short sign-off.
        var end = block.count - 1
        var trailing: [String] = []
        while end >= 0, !asks(block[end]) {
            trailing.insert(block[end], at: 0)
            end -= 1
        }
        guard end >= 0, allowedAfterQuestion(trailing) else { return nil }
        // Back up over earlier asking paragraphs and their option lists.
        var start = end
        while start > 0, asks(block[start - 1]) || (isList(block[start - 1]) && start - 1 > 0 && asks(block[start - 2])) {
            start -= 1
        }
        // "Which do you prefer?" after a list of choices: keep the choices.
        if start > 0, block[start].unicodeScalars.count < 120, isList(block[start - 1]) { start -= 1 }
        let options = trailing.first.flatMap { isList($0) ? [$0] : nil } ?? []
        return clip((Array(block[start...end]) + options).joined(separator: "\n"))
    }

    /// After the question: nothing, its options, a short sign-off, or options then a short sign-off.
    static func allowedAfterQuestion(_ rest: [String]) -> Bool {
        func short(_ p: String) -> Bool { p.unicodeScalars.count <= 80 && !p.contains("\n") }
        switch rest.count {
        case 0: return true
        case 1: return isList(rest[0]) || short(rest[0])
        case 2: return isList(rest[0]) && short(rest[1])
        default: return false
        }
    }

    /// A heading, a table or a rule ends the closing block: what comes before it is the report.
    static func isBreak(_ p: String) -> Bool {
        let first = p.split(whereSeparator: \.isNewline).first.map(String.init) ?? p
        return first.hasPrefix("#") || first.hasPrefix("|") || first == "---" || first == "***" || first == "___"
    }

    /// Whether a short passage asks something: a line ending in "?" (outside links and quotes) or an asking phrase.
    public static func asks(_ passage: String) -> Bool {
        var plain = passage.replacingOccurrences(of: #"https?://\S+"#, with: "", options: .regularExpression)
        plain = plain.replacingOccurrences(of: #""[^"\n]*"|“[^”\n]*”|`[^`\n]*`"#, with: "\"\"", options: .regularExpression)
        let lines = plain.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " *_`)")) }
        if lines.contains(where: { $0.hasSuffix("?") }) { return true }
        var lower = plain.lowercased().replacingOccurrences(of: "’", with: "'")
        for n in notAsking { lower = lower.replacingOccurrences(of: n, with: " ") }
        return asking.contains { lower.contains($0) }
    }

    /// Paragraphs without fenced code, trimmed, empty ones dropped.
    public static func paragraphs(_ text: String) -> [String] {
        var out: [String] = []
        var current: [String] = []
        var inCode = false
        for raw in text.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") { inCode.toggle(); continue }
            if inCode { continue }
            if line.isEmpty {
                if !current.isEmpty { out.append(current.joined(separator: "\n")); current = [] }
            } else {
                current.append(line)
            }
        }
        if !current.isEmpty { out.append(current.joined(separator: "\n")) }
        return out
    }

    static func isList(_ p: String) -> Bool {
        let lines = p.split(whereSeparator: \.isNewline)
        let items = lines.filter { l in
            l.hasPrefix("- ") || l.hasPrefix("* ") || l.hasPrefix("• ") || l.range(of: #"^\d+[.)] "#, options: .regularExpression) != nil
        }
        return items.count >= 2 && items.count * 2 >= lines.count
    }

    /// Trimmed to `maxLength` code points with an ellipsis.
    public static func clip(_ s: String, _ n: Int = maxLength) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.unicodeScalars.count > n else { return t }
        return String(String.UnicodeScalarView(t.unicodeScalars.prefix(n - 1))).trimmingCharacters(in: .whitespaces) + "…"
    }
}

// MARK: - Workspaces

/// A working folder as people name it.
public struct AgentWorkspace: Sendable, Hashable, Codable {
    /// The repository's folder name ("topline-app"), or the folder's own name outside Git.
    public var project: String
    public var root: String? = nil
    /// The checked-out branch; nil when detached, unknown or a machine name.
    public var branch: String?
    /// The folder's own name: a worktree's "t3-0219a7e7-…" (never shown; used to match a T3 Code thread).
    public var folder: String

    public init(project: String, branch: String? = nil, folder: String, root: String? = nil) { self.root = root; self.project = project; self.branch = branch; self.folder = folder }

    /// Names a tool made up, not a person: "t3-0219a7e7-534039f360ab4330", a bare hash or a UUID; the Mac's own user or
    /// host name, alone or numbered ("marcpuricelli-74", a terminal's tab default); "user@host: ~/dir". 7 December 2026.
    /// - Parameter owner: the Mac's user and host names, lower-cased (tests pass their own).
    public static func isMachineName(_ s: String, owner: Set<String> = AgentWorkspace.ownerNames) -> Bool {
        let l = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if l.range(of: #"^t3-(?:[0-9a-f]{6,}(?:-[0-9a-f]{6,})?|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$"#, options: .regularExpression) != nil
            || l.range(of: #"^[0-9a-f]{12,}$"#, options: .regularExpression) != nil
            || l.range(of: #"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"#, options: .regularExpression) != nil { return true }
        // "user@host", "user@host: ~/dir", "user@host:~$"
        if l.range(of: #"^[a-z0-9._-]+@[a-z0-9._-]+(?::.*)?$"#, options: .regularExpression) != nil { return true }
        // The owner's user or host name, alone or with a number: "marcpuricelli-74", "marcs-macbook-pro (2)".
        let stem = l.replacingOccurrences(of: #"(?:[-_ .]*\(?\d{1,4}\)?)$"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: ".local", with: "")
        return !stem.isEmpty && owner.contains(stem)
    }

    /// A title a shell or terminal gives a tab before anything names it: "zsh", "~/Developer/app", "Ghostty",
    /// "✳ Claude Code". Titles only: a repository may well be called "shell".
    public static func isDefaultTabTitle(_ s: String) -> Bool {
        let bare = s.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "✳*•·⠂⠐-–").union(.whitespacesAndNewlines))
        return terminalDefaults.contains(bare) || bare.hasPrefix("~/") || bare == "~" || (bare.hasPrefix("/") && !bare.contains(" "))
    }

    /// What a terminal tab or a session is called before anyone names it.
    static let terminalDefaults: Set<String> = ["zsh", "bash", "fish", "sh", "login", "shell", "terminal", "ghostty", "iterm", "iterm2", "warp",
                                                "tmux", "screen", "claude", "claude code", "codex", "node", "python", "python3"]

    /// The Mac's user name, full name without spaces and host name (without ".local"), lower-cased. Read once.
    public static let ownerNames: Set<String> = {
        var names: Set<String> = [NSUserName(), NSFullUserName().replacingOccurrences(of: " ", with: "")]
        var buf = [CChar](repeating: 0, count: 256)
        if gethostname(&buf, buf.count) == 0 {
            let host = String(cString: buf)
            names.insert(host)
            names.insert(host.replacingOccurrences(of: ".local", with: ""))
        }
        return Set(names.map { $0.lowercased() }.filter { $0.count >= 3 })
    }()

    /// The repository and branch of `path`, from its `.git` (a folder, or a worktree's `gitdir:` file), looking up to
    /// six folders up. Without access to it, T3 Code's `~/.t3/worktrees/<repo>/<name>` layout still names the repository.
    public static func describe(_ path: String, fileManager fm: FileManager = .default) -> AgentWorkspace {
        let url = URL(fileURLWithPath: path).standardizedFileURL
        let folder = url.lastPathComponent
        var dir = url
        for _ in 0..<6 {
            let dot = dir.appending(path: ".git")
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: dot.path, isDirectory: &isDir) {
                if isDir.boolValue {
                    return AgentWorkspace(project: dir.lastPathComponent, branch: branch(head: dot.appending(path: "HEAD")), folder: folder, root: dir.path)
                }
                if let text = try? String(contentsOf: dot, encoding: .utf8), text.hasPrefix("gitdir:") {
                    let g = text.dropFirst(7).trimmingCharacters(in: .whitespacesAndNewlines)
                    let gitDir = g.hasPrefix("/") ? URL(fileURLWithPath: g) : dir.appending(path: g).standardizedFileURL
                    // <repo>/.git/worktrees/<name>
                    let parts = gitDir.pathComponents
                    let repo = parts.lastIndex(of: ".git").flatMap { $0 > 0 ? parts[$0 - 1] : nil } ?? dir.lastPathComponent
                    let root = parts.lastIndex(of: ".git").map { NSString.path(withComponents: Array(parts[..<$0])) }
                    return AgentWorkspace(project: repo, branch: branch(head: gitDir.appending(path: "HEAD")), folder: folder, root: root)
                }
                break
            }
            let up = dir.deletingLastPathComponent()
            if up.path == dir.path { break }
            dir = up
        }
        let name = projectFromLayout(url)
        return AgentWorkspace(project: name, branch: nil, folder: folder, root: name == folder ? url.path : nil)
    }

    /// "…/.t3/worktrees/<repo>/<name>[/…]" → repo; a machine-named folder → its parent's name; else the folder.
    public static func projectFromLayout(_ url: URL) -> String {
        let parts = url.pathComponents
        if let i = parts.firstIndex(of: "worktrees"), i > 0, parts[i - 1] == ".t3", i + 1 < parts.count { return parts[i + 1] }
        if isMachineName(url.lastPathComponent), parts.count >= 2 { return parts[parts.count - 2] }
        return url.lastPathComponent
    }

    static func branch(head: URL) -> String? {
        guard let text = try? String(contentsOf: head, encoding: .utf8) else { return nil }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.hasPrefix("ref: refs/heads/") else { return nil }
        let b = String(t.dropFirst("ref: refs/heads/".count))
        return b.isEmpty || isMachineName(b) ? nil : b
    }
}

// MARK: - Transcripts

public enum AgentTranscripts {
    /// How much of a transcript is read: only its end.
    public static let tailBytes = 64 * 1024

    /// The last `bytes` of a file, starting at a whole line. Fails closed on seek errors and strictly caps the read.
    public static func tail(_ url: URL, bytes: Int = tailBytes) -> String {
        guard bytes > 0, let handle = try? FileHandle(forReadingFrom: url) else { return "" }
        defer { try? handle.close() }
        guard let size = try? handle.seekToEnd() else { return "" }
        let start = size > UInt64(bytes) ? size - UInt64(bytes) : 0
        guard (try? handle.seek(toOffset: start)) != nil else { return "" }
        let data = (try? handle.read(upToCount: bytes)) ?? Data()
        var text = String(decoding: data, as: UTF8.self)
        if start > 0, let nl = text.firstIndex(of: "\n") { text = String(text[text.index(after: nl)...]) }
        return text
    }

    /// The text of the last assistant message in a Claude Code transcript's tail (sidechains skipped), or the last
    /// `last_agent_message` / assistant message in a Codex rollout's tail.
    public static func lastAssistantText(_ tail: String) -> String? {
        for raw in tail.split(whereSeparator: \.isNewline).reversed() {
            guard raw.contains("assistant") || raw.contains("last_agent_message"),
                  let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] else { continue }
            // Claude Code
            if obj["type"] as? String == "assistant", (obj["isSidechain"] as? Bool) != true, let m = obj["message"] as? [String: Any] {
                if let text = text(m["content"]), !text.isEmpty { return text }
                continue
            }
            // Codex rollout
            if let p = obj["payload"] as? [String: Any] {
                if let last = p["last_agent_message"] as? String, !last.isEmpty { return last }
                if p["type"] as? String == "message", p["role"] as? String == "assistant", let text = text(p["content"]), !text.isEmpty { return text }
            }
        }
        return nil
    }

    /// The model the newest assistant line used: a Claude Code transcript's `message.model`, a Codex rollout's
    /// `turn_context` model. Nil when the tail names none ("<synthetic>" lines are skipped).
    public static func lastModel(_ tail: String) -> String? {
        for raw in tail.split(whereSeparator: \.isNewline).reversed() {
            guard raw.contains("\"model\""),
                  let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] else { continue }
            if obj["type"] as? String == "assistant", let m = obj["message"] as? [String: Any], let model = m["model"] as? String,
               !model.isEmpty, !model.hasPrefix("<") { return model }
            if let p = obj["payload"] as? [String: Any], obj["type"] as? String == "turn_context" || p["type"] as? String == "turn_context",
               let model = p["model"] as? String, !model.isEmpty { return model }
        }
        return nil
    }

    /// The tool the newest assistant message asked to use, with its input: a Claude Code transcript's `tool_use` block
    /// (sidechains skipped) or a Codex rollout's function call.
    public static func lastToolUse(_ tail: String) -> (name: String, input: [String: Any])? {
        for raw in tail.split(whereSeparator: \.isNewline).reversed() {
            guard raw.contains("tool_use") || raw.contains("_call"),
                  let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] else { continue }
            if obj["type"] as? String == "assistant", (obj["isSidechain"] as? Bool) != true,
               let m = obj["message"] as? [String: Any], let blocks = m["content"] as? [[String: Any]],
               let b = blocks.last(where: { $0["type"] as? String == "tool_use" }), let name = b["name"] as? String {
                return (name, (b["input"] as? [String: Any]) ?? [:])
            }
            if let p = obj["payload"] as? [String: Any], let type = p["type"] as? String,
               ["function_call", "custom_tool_call", "local_shell_call"].contains(type) {
                var input: [String: Any] = [:]
                if let args = p["arguments"] as? String ?? p["input"] as? String {
                    input = ((try? JSONSerialization.jsonObject(with: Data(args.utf8))) as? [String: Any]) ?? ["command": args]
                }
                if let action = p["action"] as? [String: Any], let cmd = action["command"] { input["command"] = cmd }
                return (p["name"] as? String ?? "shell", input)
            }
        }
        return nil
    }

    /// Text blocks of a message's content (a string, or blocks of type text / output_text).
    static func text(_ content: Any?) -> String? {
        if let s = content as? String { return s }
        guard let blocks = content as? [[String: Any]] else { return nil }
        let texts = blocks.compactMap { b -> String? in
            guard let t = b["type"] as? String, t == "text" || t == "output_text" else { return nil }
            return b["text"] as? String
        }
        return texts.isEmpty ? nil : texts.joined(separator: "\n\n")
    }
}

// MARK: - The app that owns a process

public enum ProcessAncestry {
    /// The parent of `pid`, or nil.
    public static func parent(_ pid: Int32) -> Int32? {
        #if canImport(Darwin)
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
        let p = info.kp_eproc.e_ppid
        return p > 0 ? p : nil
        #else
        return nil
        #endif
    }

    /// The executable path of `pid`, or nil.
    public static func path(_ pid: Int32) -> String? {
        #if canImport(Darwin)
        var buf = [CChar](repeating: 0, count: 4096)
        guard proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 else { return nil }
        return String(cString: buf)
        #else
        return nil
        #endif
    }

    /// "/Applications/T3 Code (Beta).app/Contents/Frameworks/Helper.app/…" → the outermost app bundle.
    public static func outermostApp(_ path: String) -> String? {
        if let r = path.range(of: ".app/") { return String(path[..<path.index(before: r.upperBound)]) }
        return path.hasSuffix(".app") ? path : nil
    }

    /// The bundle id of the first app that owns `pid` or one of its parents (at most 40 steps), skipping `skipping`
    /// (Counterphase itself, whose helper runs this).
    public static func hostBundle(_ pid: Int32, skipping: Set<String> = [], parent: (Int32) -> Int32? = parent,
                                  path: (Int32) -> String? = path, bundleID: (String) -> String? = bundleID) -> String? {
        var current: Int32? = pid
        for _ in 0..<40 {
            guard let p = current, p > 1 else { return nil }
            if let exe = path(p), let app = outermostApp(exe), let id = bundleID(app), !skipping.contains(id) { return id }
            current = parent(p)
        }
        return nil
    }

    public static func bundleID(_ appPath: String) -> String? { Bundle(path: appPath)?.bundleIdentifier }
}

// MARK: - What an approval wants

/// What a waiting tool step would do, in a line: "Wants to run: ssh m2 'pct list'", "Wants to edit: CONTEXT.md".
/// 7 December 2026: the Brief says what it wants approved, not "Waiting for your approval".
public enum AgentApprovalLine {
    /// The fixed words when nothing says what it wants.
    public static let unknown = "Waiting for your approval"

    /// The kind and the verbatim object of a tool call: ("command", "ssh m2 'pct list'"), ("file-change", "/…/CONTEXT.md").
    public static func step(tool: String, input: [String: Any]) -> (kind: String, what: String) {
        let path = (input["file_path"] as? String) ?? (input["path"] as? String) ?? (input["notebook_path"] as? String)
        switch tool {
        case "Bash", "shell", "exec_command", "local_shell", "BashOutput":
            let cmd = (input["command"] as? String) ?? (input["command"] as? [String])?.joined(separator: " ") ?? (input["cmd"] as? String)
            return ("command", cmd ?? "a command")
        case "Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch": return ("file-change", path ?? "files")
        case "Read", "Glob", "Grep": return ("file-read", path ?? (input["pattern"] as? String) ?? "files")
        case "WebFetch", "WebSearch": return ("web", (input["url"] as? String) ?? (input["query"] as? String) ?? "the web")
        default:
            var name = tool
            if name.hasPrefix("mcp__"), let last = name.components(separatedBy: "__").last, !last.isEmpty { name = last }
            return ("tool", name)
        }
    }

    /// The line for a step, on one line (the card clips it; the whole of it is on hover).
    public static func line(kind: String, what: String) -> String {
        let w = what.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
        guard !w.isEmpty else { return unknown }
        let file = w.contains(" ") ? w : (w as NSString).lastPathComponent
        switch kind {
        case "command": return "Wants to run: " + w
        case "file-change": return "Wants to edit: " + file
        case "file-read": return "Wants to read: " + file
        case "web": return "Wants to open: " + (URL(string: w)?.host() ?? w)
        case "permission": return "Wants permission: " + w
        default: return "Wants to use: " + w
        }
    }
}
