// The bundled helper (counterphase-agent) and its envelope: encode and decode, the canonical bytes and the HMAC
// signature, argument parsing, the pairing hand-off through grants/, and `install` — always against a temporary home
// folder (COUNTERPHASE_HOME), never a real agent's settings. Every agent and line here is invented.

import Testing
import Foundation
@testable import CounterphaseAgentKit

private let now = Date(timeIntervalSince1970: 1_796_205_600)      // 2 December 2026, 10:00 UTC
private let token = String(repeating: "cd", count: 32)

private func tempHome(_ name: String = "home") throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "agentkit-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

/// A CLI over a temporary home, collecting what it prints.
private final class Harness {
    let home: URL
    var stdin = Data()
    var out: [String] = []
    var err: [String] = []
    init(_ home: URL) { self.home = home }

    var cli: AgentCLI {
        AgentCLI(env: ["COUNTERPHASE_HOME": home.path, "COUNTERPHASE_HOST": ""], stdin: { [unowned self] in stdin }, out: { [unowned self] in out.append($0) },
                 err: { [unowned self] in err.append($0) }, now: { now }, executable: "/bin/echo")
    }

    @discardableResult func run(_ args: String...) -> Int32 { cli.run(args) }

    var agentHome: AgentHome { AgentHome(home: home) }

    func inbox() throws -> [AgentEnvelope] {
        let names = try FileManager.default.contentsOfDirectory(atPath: agentHome.inbox.path).filter { $0.hasSuffix(".json") }.sorted()
        return try names.map { name in
            let data = try Data(contentsOf: agentHome.inbox.appending(path: name))
            guard case .success(let e) = AgentEnvelopeCheck.decode(data) else { throw AgentCLIError("bad envelope \(name)") }
            return e
        }
    }

    func inboxData() throws -> [Data] {
        try FileManager.default.contentsOfDirectory(atPath: agentHome.inbox.path).filter { $0.hasSuffix(".json") }.sorted()
            .map { try Data(contentsOf: agentHome.inbox.appending(path: $0)) }
    }
}

@Suite struct AgentEnvelopeTests {
    func sample() -> AgentEnvelope {
        AgentEnvelope(agent: "garden-bot", name: "Garden bot", event: .post, id: "e1", ts: "2026-12-02T10:00:00Z",
                      post: AgentEnvelopePost(kind: .done, title: "Frost dates added", body: "**Done.** See [the page](https://example.org/frost).",
                                              link: "https://example.org/frost", priority: .normal))
    }

    @Test func encodesAndDecodesTheSameEnvelope() throws {
        let e = sample()
        let data = try e.encoded()
        guard case .success(let back) = AgentEnvelopeCheck.decode(data) else { Issue.record("did not decode"); return }
        #expect(back == e)
        let text = String(decoding: data, as: UTF8.self)
        #expect(text.contains(#""schema":"counterphase.envelope/1""#) && text.contains("https://example.org/frost"), "slashes unescaped")
    }

    @Test func refusesWhatAReaderCouldNotTrust() throws {
        func reason(_ e: AgentEnvelope) -> String? { AgentEnvelopeCheck.problem(e)?.reason }
        var e = sample()
        e.agent = "Garden Bot"
        #expect(reason(e)?.contains("agent") == true)
        e = sample(); e.ts = "yesterday"
        #expect(reason(e)?.contains("ts") == true)
        e = sample(); e.post?.link = "http://example.org"
        #expect(reason(e)?.contains("link") == true, "plain http is never accepted")
        e = sample(); e.post?.link = "https://user:pw@example.org"
        #expect(reason(e) != nil)
        e = sample(); e.post?.title = String(repeating: "x", count: 121)
        #expect(reason(e)?.contains("title") == true)
        e = sample(); e.status = AgentEnvelopeStatus(state: .working)
        #expect(reason(e) != nil, "a post carries no status")
        e = sample(); e.post?.options = [AgentPushOption(id: "a", label: "A"), AgentPushOption(id: "a", label: "Again")]
        #expect(reason(e)?.contains("unique") == true)
        // Unknown fields and fractions are refused on the raw bytes.
        var obj = try JSONSerialization.jsonObject(with: sample().encoded()) as! [String: Any]
        obj["surprise"] = 1
        guard case .failure(let f) = AgentEnvelopeCheck.decode(try JSONSerialization.data(withJSONObject: obj)) else { Issue.record("accepted"); return }
        #expect(f.reason.contains("surprise"))
        obj.removeValue(forKey: "surprise"); obj["id"] = 1.5
        guard case .failure = AgentEnvelopeCheck.decode(try JSONSerialization.data(withJSONObject: obj)) else { Issue.record("accepted"); return }
    }

    @Test func theSignatureCoversEveryFieldAndIgnoresLayout() throws {
        let signed = try sample().signed(token: token)
        let data = try signed.encoded()
        #expect(AgentToken.verify(data, token: token))
        #expect(!AgentToken.verify(data, token: String(repeating: "ab", count: 32)), "another agent's token does not verify")
        // The same envelope pretty-printed with its keys in another order still verifies.
        let obj = try JSONSerialization.jsonObject(with: data)
        #expect(AgentToken.verify(try JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted]), token: token))
        // Any change to the content breaks it.
        var tampered = signed
        tampered.post?.title = "Frost dates removed"
        #expect(!AgentToken.verify(try tampered.encoded(), token: token))
        // Unsigned: nothing to verify.
        #expect(!AgentToken.verify(try sample().encoded(), token: token))
    }

    @Test func canonicalBytesMatchPythonsSortedCompactForm() throws {
        let data = Data(#"{"b":"é\n","a":[1,true,null],"sig":"x"}"#.utf8)
        #expect(String(decoding: try AgentCanonical.bytes(data), as: UTF8.self) == #"{"a":[1,true,null],"b":"é\n"}"#)
        #expect(AgentToken.mint().count == 64 && AgentToken.bytes(AgentToken.mint()) != nil)
    }

    @Test func fileNamesSortOldestFirstAndWritesAreAtomic() throws {
        let home = AgentHome(home: try tempHome())
        let a = try AgentFiles.deliver(sample(), home: home, now: now)
        var later = sample(); later.id = "e2"
        let b = try AgentFiles.deliver(later, home: home, now: now.addingTimeInterval(1))
        #expect(a.lastPathComponent < b.lastPathComponent)
        let all = try FileManager.default.contentsOfDirectory(atPath: home.inbox.path)
        #expect(all.allSatisfy { !$0.hasPrefix(".tmp") }, "no temporary file is left behind")
        let perms = try FileManager.default.attributesOfItem(atPath: a.path)[.posixPermissions] as? Int
        #expect(perms == 0o600)
    }
}

@Suite struct AgentCLIParsingTests {
    @Test func postReadsEveryFlag() throws {
        let c = try AgentCLI.parse(["post", "--agent", "hermes", "--title", "Parcel moved", "--body=-", "--link", "https://example.org/p",
                                    "--kind", "needs-input", "--priority", "high", "--option", "yes=Yes please", "--option", "no",
                                    "--handover", "h-1", "--quiet"])
        guard case .post(let p) = c else { Issue.record("not a post"); return }
        #expect(p.agent == "hermes" && p.title == "Parcel moved" && p.bodyFromStdin && p.link == "https://example.org/p")
        #expect(p.kind == .needsInput && p.priority == .high && p.handover == "h-1" && p.quiet)
        #expect(p.options == [AgentPushOption(id: "yes", label: "Yes please"), AgentPushOption(id: "no", label: "no")])
    }

    @Test func statusInstallAndDoctor() throws {
        guard case .status(let s) = try AgentCLI.parse(["status", "waiting", "--agent", "codex", "--session", "t-9", "--from-hook"]) else {
            Issue.record("not a status"); return
        }
        #expect(s.state == .waiting && s.agent == "codex" && s.session == "t-9" && s.fromHook && !s.quiet)
        #expect(try AgentCLI.parse(["install", "claude-code", "--print"]) == .install({ var i = AgentCommand.Install(agent: "claude-code"); i.printOnly = true; return i }()))
        #expect(try AgentCLI.parse(["doctor", "--agent", "hermes"]) == .doctor(agent: "hermes"))
        #expect(try AgentCLI.parse([]) == .help)
        #expect(try AgentCLI.parse(["--version"]) == .version)
    }

    @Test func mistakesSayWhatIsWrong() {
        func message(_ args: [String]) -> String? {
            do { _ = try AgentCLI.parse(args); return nil } catch { return "\(error)" }
        }
        #expect(message(["post", "--kind", "chatter"])?.contains("update, question, needs-input, done") == true)
        #expect(message(["status"])?.contains("needs a state") == true)
        #expect(message(["status", "sleeping"])?.contains("not sleeping") == true)
        #expect(message(["post", "--title"])?.contains("needs a value") == true)
        #expect(message(["post", "--colour", "red"])?.contains("--colour") == true)
        #expect(message(["install"])?.contains("needs an agent") == true)
        #expect(message(["launch"])?.contains("unknown command") == true)
    }

    @Test func hooksNeverFailLoudly() throws {
        let h = Harness(try tempHome())
        #expect(h.run("status", "sleeping", "--quiet") == 0)
        #expect(h.err.isEmpty && h.out.isEmpty)
        #expect(h.run("post", "--title", "x") == 1, "no agent named: an error, said once")
        #expect(h.err.first?.contains("--agent") == true)
    }
}

@Suite struct AgentPairingTests {
    @Test func theFirstPostAsksToBeAllowedThenSignsOnceTheGrantArrives() throws {
        let h = Harness(try tempHome())
        #expect(h.run("post", "--agent", "garden-bot", "--title", "Frost dates added", "--kind", "done") == 0)
        var inbox = try h.inbox()
        #expect(inbox.map(\.event.rawValue).sorted() == ["hello", "post"], "a hello and the post, both unsigned")
        let request = try #require(inbox.first?.request)
        #expect(inbox.allSatisfy { $0.sig == nil && $0.request == request })
        #expect(h.out.last?.contains("allow") == true)

        // Counterphase allows it: the token waits in grants/ for the helper.
        try AgentGrant(agent: "garden-bot", token: token).write(to: h.agentHome.grant(request))
        for f in try FileManager.default.contentsOfDirectory(at: h.agentHome.inbox, includingPropertiesForKeys: nil) { try FileManager.default.removeItem(at: f) }
        #expect(h.run("status", "working", "--agent", "garden-bot", "--session", "s1") == 0)
        inbox = try h.inbox()
        #expect(inbox.count == 1 && inbox[0].sig != nil && inbox[0].request == request)
        #expect(AgentToken.verify(try h.inboxData()[0], token: token))
        #expect(!FileManager.default.fileExists(atPath: h.agentHome.grant(request).path), "the grant is collected and deleted")
        let config = try #require(AgentConfig.load(AgentInstaller(home: h.agentHome).configURL(agent: "garden-bot")))
        #expect(config.token == token)
        let perms = try FileManager.default.attributesOfItem(atPath: AgentInstaller(home: h.agentHome).configURL(agent: "garden-bot").path)[.posixPermissions] as? Int
        #expect(perms == 0o600)
        #expect(!h.out.joined().contains(token), "the token is never printed")
    }

    @Test func aGrantForAnotherAgentIsNotTaken() throws {
        let h = Harness(try tempHome())
        h.run("status", "working", "--agent", "garden-bot")
        let request = try #require(try h.inbox().first?.request)
        try AgentGrant(agent: "someone-else", token: token).write(to: h.agentHome.grant(request))
        h.run("status", "idle", "--agent", "garden-bot")
        #expect(try h.inbox().allSatisfy { $0.sig == nil })
    }

    @Test func aHookPayloadGivesOnlyTheSessionAndFolderName() throws {
        let h = Harness(try tempHome())
        h.stdin = Data(#"{"session_id":"abc-1","cwd":"/Users/example/garden-planner","hook_event_name":"Notification","notification_type":"idle_prompt","message":"Claude is waiting for your input"}"#.utf8)
        #expect(h.run("status", "waiting", "--agent", "claude-code", "--from-hook", "--quiet") == 0)
        let e = try #require(try h.inbox().first { $0.event == .status })
        #expect(e.status == AgentEnvelopeStatus(state: .idle, session: "abc-1", project: "garden-planner", folder: "garden-planner"),
                "waiting for the next prompt is a finished turn; the message text is not carried")
        #expect(h.out.isEmpty)
    }

    @Test func aBodyFromStandardInputGivesTheTitleWhenThereIsNone() throws {
        let h = Harness(try tempHome())
        h.stdin = Data("## Weekly backup check\n\nAll three disks are fine.\n".utf8)
        #expect(h.run("post", "--agent", "home", "--body", "-") == 0)
        let post = try #require(try h.inbox().first { $0.event == .post }?.post)
        #expect(post.title == "Weekly backup check" && post.body?.hasSuffix("All three disks are fine.") == true && post.kind == .update)
    }
}

@Suite struct AgentInstallTests {
    @Test func claudeCodeHooksMergeIntoTheSettingsAndKeepTheRest() throws {
        let home = try tempHome()
        let claude = home.appending(path: ".claude", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: claude, withIntermediateDirectories: true)
        let mine: [String: Any] = ["model": "example-model", "hooks": ["Stop": [["hooks": [["type": "command", "command": "say done"]]]]]]
        try JSONSerialization.data(withJSONObject: mine).write(to: claude.appending(path: "settings.json"))
        let h = Harness(home)
        #expect(h.run("install", "claude-code") == 0)
        let data = try Data(contentsOf: claude.appending(path: "settings.json"))
        let obj = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(obj["model"] as? String == "example-model", "other settings stay")
        let hooks = try #require(obj["hooks"] as? [String: [[String: Any]]])
        #expect(Set(hooks.keys) == ["Stop", "Notification", "UserPromptSubmit"])
        let stop = hooks["Stop"]!.flatMap { ($0["hooks"] as? [[String: Any]]) ?? [] }.compactMap { $0["command"] as? String }
        #expect(stop.contains("say done") && stop.contains { $0.contains("ask --agent claude-code --from-hook --if-question --quiet") })
        #expect(!String(decoding: data, as: UTF8.self).contains("PostToolUse"), "never on every tool step")
        #expect(FileManager.default.fileExists(atPath: claude.appending(path: "settings.json.before-counterphase").path))
        #expect(try h.inbox().map(\.event) == [.hello])

        // Again: the same hooks, once.
        #expect(h.run("install", "claude-code") == 0)
        let again = try JSONSerialization.jsonObject(with: Data(contentsOf: claude.appending(path: "settings.json"))) as! [String: Any]
        let stops = ((again["hooks"] as! [String: [[String: Any]]])["Stop"]!).flatMap { ($0["hooks"] as? [[String: Any]]) ?? [] }
        #expect(stops.filter { (($0["command"] as? String) ?? "").contains(AgentCLI.name) }.count == 1)
        #expect(AgentInstaller(home: AgentHome(home: home)).hooksInstalled(.claudeCode))
    }

    @Test func codexHermesAndOthers() throws {
        let home = try tempHome()
        let h = Harness(home)
        #expect(h.run("install", "codex") == 0)
        let codex = try String(contentsOf: home.appending(path: ".codex/hooks.json"), encoding: .utf8)
        #expect(codex.contains("PermissionRequest") && codex.contains("ask --agent codex --from-hook --quiet"))
        #expect(h.run("install", "hermes") == 0)
        let skill = try String(contentsOf: home.appending(path: ".hermes/skills/counterphase-push/SKILL.md"), encoding: .utf8)
        #expect(skill.contains("post --agent hermes --kind done"))
        #expect(h.run("install", "garden-bot", "--name", "Garden bot") == 0)
        #expect(AgentConfig.load(home.appending(path: ".config/counterphase-agent/garden-bot.json"))?.name == "Garden bot")
        #expect(try h.inbox().filter { $0.event == .hello }.map(\.agent).sorted() == ["codex", "garden-bot", "hermes"])
        // The stable link hooks call points at the helper that installed it.
        #expect(try FileManager.default.destinationOfSymbolicLink(atPath: AgentHome(home: home).helperLink.path) == "/bin/echo")
    }

    @Test func antigravityGetsANamedEntryAndKeepsTheOwnersHooks() throws {
        let home = try tempHome()
        let config = home.appending(path: ".gemini/config", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: config, withIntermediateDirectories: true)
        let mine: [String: Any] = [
            "my-linter": ["PostToolUse": [["hooks": [["type": "command", "command": "lint --quiet"]]]]],
            "counterphase": ["Stop": [["hooks": [["type": "command", "command": "old counterphase-agent call"]]]],
                             "PostToolUse": [["hooks": [["type": "command", "command": "counterphase-agent stale"]]]]]
        ]
        try JSONSerialization.data(withJSONObject: mine).write(to: config.appending(path: "hooks.json"))
        let h = Harness(home)
        #expect(h.run("install", "antigravity") == 0)

        let data = try Data(contentsOf: config.appending(path: "hooks.json"))
        let obj = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let linter = try #require(obj["my-linter"] as? [String: [[String: Any]]], "the owner's entry stays")
        #expect(((linter["PostToolUse"]?.first?["hooks"] as? [[String: Any]])?.first?["command"] as? String) == "lint --quiet")
        let ours = try #require(obj["counterphase"] as? [String: [[String: Any]]])
        #expect(Set(ours.keys) == ["SessionStart", "PreInvocation", "Stop"], "never on every tool step")
        func commands(_ event: String) -> [String] {
            (ours[event] ?? []).flatMap { ($0["hooks"] as? [[String: Any]]) ?? [] }.compactMap { $0["command"] as? String }
        }
        #expect(commands("PreInvocation") == [AgentInstaller(home: AgentHome(home: home)).hookCommand(.antigravity, .status(.working))])
        #expect(commands("SessionStart").first?.contains("status idle --agent antigravity --from-hook --quiet") == true)
        #expect(commands("Stop").count == 1 && commands("Stop")[0].contains("ask --agent antigravity --from-hook --if-question --quiet"))
        #expect(commands("Stop").allSatisfy { $0.hasSuffix("|| true") })
        #expect(FileManager.default.fileExists(atPath: config.appending(path: "hooks.json.before-counterphase").path))

        // Its config sits beside Antigravity CLI's own state, not loose in ~/.gemini.
        let cfg = home.appending(path: ".gemini/antigravity-cli/\(AgentConfig.fileName)")
        #expect(AgentConfig.load(cfg)?.name == "Antigravity CLI")
        #expect(!FileManager.default.fileExists(atPath: home.appending(path: ".gemini/\(AgentConfig.fileName)").path))
        let hello = try #require(try h.inbox().first)
        #expect(hello.event == .hello && hello.agent == "antigravity" && hello.kind == .coding)

        // Again: one entry, the owner's untouched.
        #expect(h.run("install", "antigravity") == 0)
        let again = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: config.appending(path: "hooks.json"))) as? [String: Any])
        #expect(Set(again.keys) == ["my-linter", "counterphase"])
        #expect(String(decoding: try Data(contentsOf: config.appending(path: "hooks.json")), as: UTF8.self).components(separatedBy: "ask --agent antigravity").count == 2)
        #expect(AgentInstaller(home: AgentHome(home: home)).hooksInstalled(.antigravity))
    }

    @Test func antigravityInstallsIntoAnEmptyHomeAndRefusesABrokenFile() throws {
        let home = try tempHome()
        let h = Harness(home)
        #expect(h.run("install", "antigravity", "--print") == 0)
        #expect(h.out.first?.contains(".gemini/config/hooks.json") == true && h.out.first?.contains("\"counterphase\"") == true)
        #expect(!FileManager.default.fileExists(atPath: home.appending(path: ".gemini").path))
        #expect(h.run("install", "antigravity") == 0)
        #expect(FileManager.default.fileExists(atPath: home.appending(path: ".gemini/config/hooks.json").path))

        let broken = try tempHome("broken")
        let config = broken.appending(path: ".gemini/config", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: config, withIntermediateDirectories: true)
        try Data("[1, 2]".utf8).write(to: config.appending(path: "hooks.json"))
        let b = Harness(broken)
        #expect(b.run("install", "antigravity") != 0)
        #expect(try String(contentsOf: config.appending(path: "hooks.json"), encoding: .utf8) == "[1, 2]", "never clobbered")
    }

    @Test func doctorChecksAntigravityHooks() throws {
        let home = try tempHome()
        let h = Harness(home)
        #expect(h.run("doctor", "--agent", "antigravity") == 1)
        #expect(h.out.contains { $0.contains("not set up yet: run counterphase-agent install antigravity") })
        h.run("install", "antigravity")
        h.out = []
        #expect(h.run("doctor", "--agent", "antigravity") == 1, "still waiting for the owner")
        #expect(h.out.contains { $0.contains("Antigravity CLI hooks are in place") })
        // Hooks removed by hand: doctor says so.
        try Data("{}".utf8).write(to: home.appending(path: ".gemini/config/hooks.json"))
        h.out = []
        h.run("doctor", "--agent", "antigravity")
        #expect(h.out.contains { $0.contains("Antigravity CLI hooks are missing") })
        #expect(AgentKind.of(agent: "antigravity") == .coding)
    }

    @Test func printChangesNothing() throws {
        let home = try tempHome()
        let h = Harness(home)
        #expect(h.run("install", "claude-code", "--print") == 0)
        #expect(h.out.first?.contains("UserPromptSubmit") == true)
        #expect(!FileManager.default.fileExists(atPath: home.appending(path: ".claude").path))
        #expect(!FileManager.default.fileExists(atPath: AgentHome(home: home).root.path))
    }

    @Test func doctorSaysWhatIsMissing() throws {
        let home = try tempHome()
        let h = Harness(home)
        #expect(h.run("doctor", "--agent", "codex") == 1)
        #expect(h.out.contains { $0.contains("not set up yet") })
        h.out = []
        h.run("install", "codex")
        h.out = []
        #expect(h.run("doctor", "--agent", "codex") == 1)
        #expect(h.out.contains { $0.contains("waiting for the owner") } && h.out.contains { $0.contains("hooks are in place") })
    }
}
