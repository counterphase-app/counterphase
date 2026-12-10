// R4 Personal agents: the counterphase.post/1 contract (schema, sanitiser, canonical HMAC and the Python helper's
// round trip), folder ingest (idempotence, conflicts, signatures, revocation, holding rows, editions, expiry, budgets),
// receipts and feedback, Brief admission per kind, the mail cross-reference, series health, counterphase.toml and
// pairing in Settings. Every agent, person, address and message here is invented.

import Testing
import Foundation
import GRDB
import CounterphaseCore
import CounterphaseConfig
import CounterphaseStore
@testable import CounterphaseUI

private let utc: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}()

/// 2 December 2026, 10:00 UTC.
private let now = Date(timeIntervalSince1970: 1_796_205_600)
private let key = String(repeating: "ab", count: 32)

private func iso(_ minutesFromNow: Double) -> String { AgentPostDates.iso(now.addingTimeInterval(minutesFromNow * 60)) }

private func tempDir(_ name: String) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "pa-\(name)-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

/// The repository root, from this file's path.
private let repoRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent()
private let skillDir = repoRoot.appending(path: "skills/counterphase", directoryHint: .isDirectory)

private func post(_ id: String, kind: String = "brief", agent: String = "hermes", title: String = "Two messages need a reply", ts: String = iso(-60),
                  extra: [String: Any] = [:]) -> [String: Any] {
    ["schema": "counterphase.post/1", "agent": agent, "id": id, "kind": kind, "title": title, "ts": ts].merging(extra) { _, b in b }
}

private func bytes(_ obj: [String: Any]) -> Data { try! JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) }

/// Writes a post, signed with `signKey` unless nil.
@discardableResult
private func drop(_ obj: [String: Any], in root: URL, signKey: String? = key, file: String? = nil) throws -> URL {
    var o = obj
    if let signKey { o["sig"] = try AgentPostSignature.sign(bytes(obj), keyHex: signKey) }
    let dir = root.appending(path: obj["agent"] as! String, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appending(path: file ?? (obj["id"] as! String) + ".json")
    try JSONSerialization.data(withJSONObject: o, options: [.prettyPrinted]).write(to: url)
    return url
}

private func pairedStore(_ agents: [PersonalAgent] = [PersonalAgent(id: "hermes", name: "Hermes", created: now)]) throws -> CounterphaseStore {
    let store = try CounterphaseStore.inMemory()
    for a in agents { try store.savePersonalAgent(a) }
    return store
}

private func scan(_ root: URL, _ store: CounterphaseStore, at t: Date = now) -> PersonalScanReport {
    PersonalAgentIngest.scan(root: root, store: store, key: { _ in key }, now: t, calendar: utc)
}

private func status(_ store: CounterphaseStore, _ id: String, agent: String = "hermes") -> AgentPostStatus? {
    try? store.agentPost(agent: agent, id: id)?.status
}

private func validate(_ obj: [String: Any]) -> String? {
    if case .failure(let r) = AgentPostValidator.validate(bytes(obj)) { return r.reason }
    return nil
}

// MARK: - Contract

@Suite struct AgentPostContractTests {
    @Test func theExamplesAndAMinimalPostAreValid() throws {
        for name in ["morning-messages", "parcel-alert", "research-result"] {
            let data = try Data(contentsOf: skillDir.appending(path: "examples/\(name).json"))
            guard case .success(let p) = AgentPostValidator.validate(data) else { Issue.record("\(name) did not validate"); continue }
            #expect(p.agent == "hermes")
        }
        #expect(validate(post("p1")) == nil)
    }

    @Test func requiredFieldsKindsAndLimitsAreEnforced() {
        var missing = post("p1"); missing.removeValue(forKey: "title")
        #expect(validate(missing) == "missing title")
        #expect(validate(post("p1", kind: "memo"))?.hasPrefix("kind is not one of") == true)
        #expect(validate(post("p1", title: String(repeating: "x", count: 121)))?.contains("longer than 120") == true)
        #expect(validate(post("p1", title: String(repeating: "x", count: 120))) == nil)
        #expect(validate(post("p1", extra: ["body": String(repeating: "y", count: 4001)]))?.contains("4000") == true)
        let items = (0..<21).map { ["key": "k\($0)", "title": "Item \($0)"] }
        #expect(validate(post("p1", extra: ["items": items]))?.contains("more than 20") == true)
        #expect(validate(post("p1", extra: ["extra": true])) == "unknown field extra")
        #expect(validate(post("p1", extra: ["items": [["key": "a", "title": "A", "ref": ["url": "http://example.com/x"]]]]))?.contains("https") == true)
        #expect(validate(post("p1", extra: ["items": [["key": "a", "title": "A"], ["key": "a", "title": "B"]]]))?.contains("repeats") == true)
        #expect(validate(post("q", kind: "question"))?.contains("two options") == true)
        #expect(validate(post("p1", extra: ["count": 1.5]))?.contains("integers") == true)
        #expect(validate(post("p1", ts: "2026-12-02"))?.hasPrefix("ts") == true, "ts needs a time and a zone")
        #expect(validate(post("p1", ts: "2026-12-02T10:00:00"))?.hasPrefix("ts") == true)
        #expect(validate(post("p1", extra: ["items": [["key": "a", "title": "A", "due": "2026-12-04"]]])) == nil, "due may be a bare date")
        #expect(validate(post("p1", extra: ["replaces": "series-day"]))?.contains("needs a series") == true)
        var big = post("p1"); big["body"] = String(repeating: "z", count: 70_000)
        #expect(validate(big) == "larger than 64 KB")
    }

    @Test func theSchemaFileStatesTheSameLimits() throws {
        let data = try Data(contentsOf: skillDir.appending(path: "post.schema.json"))
        let schema = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let props = try #require(schema["properties"] as? [String: Any])
        func prop(_ path: [String]) -> [String: Any] {
            var cur: Any = props
            for (n, p) in path.enumerated() {
                let d = cur as! [String: Any]
                cur = n == 0 ? d[p]! : ((d["properties"] as? [String: Any])?[p] ?? (d["items"] as! [String: Any])["properties"].map { ($0 as! [String: Any])[p]! }!)
            }
            return cur as! [String: Any]
        }
        let L = AgentPostLimits.self
        #expect(Set(schema["required"] as! [String]) == Set(L.required))
        #expect(Set(props.keys) == L.topKeys)
        #expect(prop(["title"])["maxLength"] as? Int == L.title)
        #expect(prop(["body"])["maxLength"] as? Int == L.body)
        #expect(prop(["agent"])["pattern"] as? String == L.agentPattern)
        #expect(prop(["id"])["pattern"] as? String == L.idPattern)
        #expect(prop(["ts"])["pattern"] as? String == L.dateTimePattern)
        #expect(prop(["kind"])["enum"] as? [String] == AgentPostKind.allCases.map(\.rawValue))
        let items = prop(["items"])
        #expect(items["maxItems"] as? Int == L.maxItems)
        let item = (items["items"] as! [String: Any])["properties"] as! [String: Any]
        #expect(Set(item.keys) == L.itemKeys)
        #expect((item["title"] as! [String: Any])["maxLength"] as? Int == L.itemTitle)
        #expect((item["gist"] as! [String: Any])["maxLength"] as? Int == L.gist)
        #expect((item["why"] as! [String: Any])["maxLength"] as? Int == L.why)
        #expect((item["from"] as! [String: Any])["maxLength"] as? Int == L.from)
        #expect((item["source"] as! [String: Any])["pattern"] as? String == L.sourcePattern)
        #expect((item["due"] as! [String: Any])["pattern"] as? String == L.duePattern)
        #expect((item["hint"] as! [String: Any])["enum"] as? [String] == L.hints)
        #expect((item["suggest"] as! [String: Any])["enum"] as? [String] == L.suggestions)
        let options = prop(["options"])
        #expect(options["maxItems"] as? Int == L.maxOptions)
        #expect((((options["items"] as! [String: Any])["properties"] as! [String: Any])["label"] as! [String: Any])["maxLength"] as? Int == L.optionLabel)
    }

    @Test func theBundledSkillMatchesTheRepositoryCopy() throws {
        let bundled = try #require(SettingsModel.skillURL)
        for name in ["SKILL.md", "counterphase-post", "antiphase-post", "post.schema.json", "examples/morning-messages.json", "examples/parcel-alert.json",
                     "examples/research-result.json"] {
            let inApp = try Data(contentsOf: bundled.appending(path: name)), inRepo = try Data(contentsOf: skillDir.appending(path: name))
            #expect(inApp == inRepo, "\(name) drifted")
        }
        let skill = try String(contentsOf: skillDir.appending(path: "SKILL.md"), encoding: .utf8)
        #expect(skill.hasPrefix("---\nname: counterphase\ndescription: "))
        for section in ["## When to use", "## Setup check", "## Choosing a kind", "## Writing well", "## Posting", "## Delivery",
                        "## Learning", "## Scheduling recipes", "## Rules"] {
            #expect(skill.contains(section), "SKILL.md lacks \(section)")
        }
    }
}

@Suite struct AgentPostSanitiserTests {
    @Test func hiddenCharactersHTMLAndLineBreaksGo() throws {
        let raw = post("p1", title: "Pay\u{200B} now\u{202E}\u{2066} <b>urgent</b><!-- hidden -->\nplease", extra: [
            "body": "Line one\u{FEFF}\n\n<script>alert(1)</script>Two < three",
            "items": [["key": "a", "title": "A\u{00AD}B", "gist": "<img src=x>gist\u{0007}", "why": "because\u{200F}"]],
        ])
        guard case .success(let p) = AgentPostValidator.validate(bytes(raw)) else { Issue.record("rejected"); return }
        #expect(p.title == "Pay now urgent please")
        #expect(p.body == "Line one\n\nalert(1)Two < three")
        #expect(p.items?.first?.title == "AB")
        #expect(p.items?.first?.gist == "gist")
        #expect(p.items?.first?.why == "because")
    }

    @Test func onlyHTTPSAndAppLinksSurviveWithTheirDomainShown() {
        let blocks = AgentPostBody.parse("""
            See **the table** at [notes](https://www.notes.example.co.uk/a) and [old](http://plain.example.com).
            - [bad](javascript:alert)
            - ![photo](https://img.example.com/x.png)
            1. [open](obsidian://open?vault=x)
            """)
        guard case .paragraph(let runs) = blocks.first else { Issue.record("no paragraph"); return }
        #expect(runs.contains(.bold("the table")))
        #expect(runs.contains(.link(text: "notes", url: URL(string: "https://www.notes.example.co.uk/a")!, domain: "example.co.uk")))
        #expect(runs.contains(.text("old")), "http keeps its text only")
        guard case .bullets(let bullets) = blocks[1] else { Issue.record("no list"); return }
        #expect(bullets[0] == [.text("bad")])
        #expect(bullets[1] == [.text("photo")], "images keep their alt text only")
        guard case .numbered(let numbered) = blocks[2] else { Issue.record("no numbered list"); return }
        if case .link(_, _, let d) = numbered[0].first { #expect(d == "obsidian") } else { Issue.record("app link dropped") }
        #expect(AgentPostLinks.allowed("https://user:pw@example.com/") == nil)
        #expect(AgentPostLinks.allowed("https://exa\u{200B}mple.com/") == nil)
        #expect(AgentPostLinks.domain(URL(string: "https://track.royalmail.example.com/p")!) == "example.com")
    }
}

@Suite struct AgentPostSignatureTests {
    @Test func canonicalBytesSortKeysDropSigAndEscapeLikePython() throws {
        let data = Data(#"{"title":"Café \"one\"\n/two\u0001","b":[true,null,3],"sig":"x","a":{"z":1,"é":2,"Z":0}}"#.utf8)
        let c = String(decoding: try AgentPostCanonical.bytes(data), as: UTF8.self)
        #expect(c == #"{"a":{"Z":0,"z":1,"é":2},"b":[true,null,3],"title":"Café \"one\"\n/two\u0001"}"#)
    }

    @Test func signaturesVerifyAndTamperingFails() throws {
        let obj = post("p1", title: "Ünïcode ✓ title")
        let sig = try AgentPostSignature.sign(bytes(obj), keyHex: key)
        var signed = obj; signed["sig"] = sig
        let file = try JSONSerialization.data(withJSONObject: signed, options: [.prettyPrinted])   // whitespace and order differ
        #expect(AgentPostSignature.verify(file, sig: sig, keyHex: key))
        #expect(!AgentPostSignature.verify(file, sig: sig, keyHex: String(repeating: "cd", count: 32)))
        var tampered = signed; tampered["title"] = "Ünïcode ✓ title!"
        #expect(!AgentPostSignature.verify(bytes(tampered), sig: sig, keyHex: key))
        #expect(AgentPostSignature.keyBytes(AgentPostSignature.newKey())?.count == 32)
        #expect(AgentPostSignature.keyBytes("xyz") == nil)
    }

    /// Both sides agree on canonicalisation: the Python helper signs, the app verifies and imports.
    @Test func thePythonHelperSignsWhatTheAppAccepts() throws {
        let python = ["/usr/bin/python3", "/opt/homebrew/bin/python3", "/usr/local/bin/python3"].first { FileManager.default.isExecutableFile(atPath: $0) }
        guard let python else { return }
        let posts = try tempDir("py")
        func run(_ args: [String], stdin: Data? = nil) throws -> (Int32, [String: Any]) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: python)
            p.arguments = [skillDir.appending(path: "counterphase-post").path] + args
            p.environment = ["COUNTERPHASE_AGENT": "hermes", "COUNTERPHASE_AGENT_KEY": key, "COUNTERPHASE_POSTS": posts.path, "PATH": "/usr/bin:/bin"]
            let out = Pipe(), input = Pipe()
            p.standardOutput = out
            p.standardInput = input
            try p.run()
            if let stdin { input.fileHandleForWriting.write(stdin) }
            try input.fileHandleForWriting.close()
            let data = out.fileHandleForReading.readDataToEndOfFile()
            p.waitUntilExit()
            return (p.terminationStatus, (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:])
        }
        for name in ["morning-messages", "parcel-alert", "research-result"] {
            let (code, out) = try run(["submit", "--file", skillDir.appending(path: "examples/\(name).json").path])
            #expect(code == 0 && out["ok"] as? Bool == true, "\(name): \(out)")
        }
        // Unicode, escapes and a derived id from standard input.
        let (code, out) = try run(["submit"], stdin: Data(#"{"kind":"note","title":"Ça va? \"quotes\" / slash \\ tab\tend ✓","ts":"2026-12-02T09:00:00Z"}"#.utf8))
        #expect(code == 0, "\(out)")
        let noteID = try #require(out["id"] as? String)
        let (again, second) = try run(["submit"], stdin: Data(#"{"kind":"note","title":"Ça va? \"quotes\" / slash \\ tab\tend ✓","ts":"2026-12-02T09:00:00Z"}"#.utf8))
        #expect(again == 0 && second["id"] as? String == noteID, "a retry derives the same id and writes nothing")
        let (bad, errors) = try run(["submit"], stdin: Data(#"{"kind":"question","title":"x"}"#.utf8))
        #expect(bad == 1 && (errors["errors"] as? [String])?.contains("$: missing options") == true)

        let store = try pairedStore()
        let report = PersonalAgentIngest.scan(root: posts, store: store, key: { _ in key }, now: Date(timeIntervalSince1970: 1_796_220_000), calendar: utc)
        let reasons = try store.agentPosts().compactMap(\.reason)
        #expect(report.rejected == 0, "\(reasons)")
        #expect(report.accepted == 4)
        #expect(status(store, noteID) == .accepted)
        #expect(status(store, "research-heat-pumps-1") == .accepted)
    }
}

// MARK: - Ingest

@Suite struct PersonalIngestTests {
    @Test func importIsIdempotentAndAReusedIDIsRejected() throws {
        let root = try tempDir("idem"), store = try pairedStore()
        try drop(post("p1"), in: root)
        #expect(scan(root, store).accepted == 1)
        #expect(scan(root, store).accepted == 0, "the same post again is a no-op")
        try drop(post("p1"), in: root, file: "p1-retry.json")     // same content, another file name: still one post
        #expect(scan(root, store).accepted == 0)
        try drop(post("p1", title: "Something else"), in: root, file: "p1-other.json")
        let r = scan(root, store)
        #expect(r.rejected == 1)
        let rows = try store.agentPosts(agent: "hermes")
        #expect(rows.filter { $0.postID == "p1" }.first?.status == .accepted, "the original stays")
        #expect(rows.contains { $0.postID.hasPrefix("p1#") && $0.status == .rejected && ($0.reason ?? "").contains("already used") })
        #expect(scan(root, store).rejected == 0, "a rejection is recorded once")
    }

    @Test func signaturesKindsAndFoldersAreChecked() throws {
        let root = try tempDir("sig")
        let store = try pairedStore([PersonalAgent(id: "hermes", name: "Hermes", kinds: [.brief, .alert], created: now),
                                     PersonalAgent(id: "local", name: "Local", unsignedAllowed: true, created: now)])
        try drop(post("unsigned"), in: root, signKey: nil)
        try drop(post("wrongkey"), in: root, signKey: String(repeating: "cd", count: 32))
        try drop(post("question", kind: "question", extra: ["options": [["id": "a", "label": "A"], ["id": "b", "label": "B"]]]), in: root)
        // A post naming another agent, put in hermes's folder.
        let misfiled = try drop(post("misfiled", agent: "local"), in: root)
        try FileManager.default.moveItem(at: misfiled, to: root.appending(path: "hermes/misfiled.json"))
        try drop(post("local-unsigned", agent: "local"), in: root, signKey: nil)
        _ = scan(root, store)
        #expect(try store.agentPost(agent: "hermes", id: "unsigned")?.reason == "signature missing")
        #expect(try store.agentPost(agent: "hermes", id: "wrongkey")?.reason == "signature does not match")
        #expect(try store.agentPost(agent: "hermes", id: "question")?.reason?.contains("not allowed") == true)
        #expect(status(store, "local-unsigned", agent: "local") == .accepted, "unsigned allowed for a local folder")
        #expect(try store.agentPost(agent: "hermes", id: "misfiled")?.reason?.contains("does not match the folder") == true)
        // A corrected file under a rejected id is looked at afresh.
        try drop(post("unsigned"), in: root)
        _ = scan(root, store)
        #expect(status(store, "unsigned") == .accepted)
    }

    @Test func unpairedFoldersWaitAndRevokedAgentsAreNotRead() throws {
        let root = try tempDir("pending")
        let store = try pairedStore([PersonalAgent(id: "hermes", name: "Hermes", created: now, revoked: now.addingTimeInterval(-60))])
        try drop(post("m1", agent: "muse"), in: root)
        try drop(post("m2", agent: "muse"), in: root)
        try drop(post("h1"), in: root)
        let r = scan(root, store)
        #expect(r.ok)
        #expect(r.pending == [PendingPersonalAgent(id: "muse", files: 2)])
        #expect(try store.agentPosts().isEmpty, "nothing from an unpaired or revoked agent is imported")
        #expect(SettingsModel.pendingAgents(GrantedPath(path: root.path), paired: ["hermes"]).map(\.id) == ["muse"])
    }

    @Test func aMissingFolderIsAProblemNotAnEmptyScan() throws {
        let r = scan(URL(fileURLWithPath: "/nonexistent-\(UUID().uuidString)"), try pairedStore())
        #expect(!r.ok && r.problem != nil)
    }

    @Test func theNewestEditionReplacesTheSeriesCardInAnyArrivalOrder() throws {
        let root = try tempDir("editions"), store = try pairedStore()
        func edition(_ id: String, _ minutes: Double, items: [[String: Any]]) -> [String: Any] {
            post(id, ts: iso(minutes), extra: ["series": "morning-messages", "replaces": "series-day", "items": items])
        }
        let anna: [String: Any] = ["key": "anna", "title": "Anna asks about lunch", "suggest": "reply"]
        try drop(edition("e2", -30, items: [anna.merging(["gist": "Now 13:00"]) { _, b in b }, ["key": "ben", "title": "Photos"]]), in: root)
        _ = scan(root, store)
        try drop(edition("e1", -90, items: [anna]), in: root)      // the older edition arrives later
        _ = scan(root, store)
        let posts = try store.agentPosts(agent: "hermes")
        #expect(posts.first { $0.postID == "e2" }?.superseded == false)
        #expect(posts.first { $0.postID == "e1" }?.superseded == true)
        // Dismissals stay with the item key across editions; a changed item is "updated".
        try store.setAgentItemState(agent: "hermes", series: "morning-messages", key: "ben", state: "dismissed")
        try drop(edition("e3", -10, items: [anna, ["key": "ben", "title": "Photos"], ["key": "carl", "title": "New"]]), in: root)
        _ = scan(root, store)
        let items = Dictionary(try store.agentItems().map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        #expect(items["ben"]?.state == "dismissed")
        #expect(items["anna"]?.changed == true, "anna's gist changed from e2 to e3")
        #expect(items["carl"]?.changed == false)
        let brief = PersonalAdmission.compute(agents: try store.personalAgents(), posts: try store.agentPosts(), items: try store.agentItems(),
                                              series: [], mail: [:], now: now, calendar: utc)
        #expect(brief.digests.count == 1)
        #expect(brief.digests.first?.postID == "e3")
        #expect(brief.digests.first?.entries.map { $0.item?.key } == ["anna", "carl"])
    }

    @Test func expiredPostsAreMarkedAndSuppressed() throws {
        let root = try tempDir("expiry"), store = try pairedStore()
        try drop(post("old", kind: "alert", extra: ["expires": iso(-5)]), in: root)
        try drop(post("soon", kind: "alert", extra: ["expires": iso(30), "items": [["key": "x", "title": "Parcel", "due": iso(120)]]]), in: root)
        let r = scan(root, store)
        #expect(r.expired == 1 && status(store, "old") == .expired)
        let later = now.addingTimeInterval(3600)
        let brief = PersonalAdmission.compute(agents: try store.personalAgents(), posts: try store.agentPosts(), items: [], series: [], mail: [:],
                                              now: later, calendar: utc)
        #expect(brief.today.isEmpty && brief.toProcess.isEmpty, "expired after import: no longer shown")
    }

    @MainActor @Test func overTheDailyLimitIsHeldAndCounted() throws {
        let root = try tempDir("budget"), store = try pairedStore()
        for n in 0..<8 { try drop(post("n\(n)", kind: "note", ts: iso(Double(-100 + n))), in: root) }
        let r = scan(root, store)
        #expect(r.accepted == 6 && r.held == 2)
        #expect(status(store, "n6") == .held && status(store, "n0") == .accepted, "the oldest are accepted first")
        #expect(try store.agentPost(agent: "hermes", id: "n7")?.reason == "daily limit of 6 posts reached")
        let model = PersonalAgentsModel(engine: PersonalAgentsEngine(store: store, key: { _ in key }, calendar: utc), now: { now }, calendar: utc)
        model.show(PersonalAgentsEngine(store: store, key: { _ in key }, calendar: utc).read(now: now))
        #expect(model.heldToday("hermes") == 2)
    }
}

// MARK: - Receipts and feedback

@MainActor @Suite struct PersonalReceiptTests {
    @Test func statusAndFeedbackAreWrittenAtomicallyWithoutContent() async throws {
        let posts = try tempDir("posts"), out = try tempDir("out"), store = try pairedStore()
        try PersonalAgentFolders(posts: GrantedPath(path: posts.path), out: GrantedPath(path: out.path)).save(to: store)
        try drop(post("q1", kind: "question", title: "Book Friday?", extra: ["series": "dinner",
                                                                             "options": [["id": "1900", "label": "19:00"], ["id": "skip", "label": "Skip"]]]), in: posts)
        try drop(post("b1", extra: ["series": "morning", "items": [["key": "anna", "title": "Anna asks about lunch with a secret detail"]]]), in: posts)
        try drop(post("bad", kind: "memo"), in: posts)
        let engine = PersonalAgentsEngine(store: store, key: { _ in key }, appVersion: "9.9", calendar: utc)
        let model = PersonalAgentsModel(engine: engine, now: { now }, calendar: utc)
        await model.refresh()
        let statusURL = out.appending(path: "hermes/status.json")
        let status = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: statusURL)) as? [String: Any])
        #expect(status["schema"] as? String == "counterphase.status/1" && status["app_version"] as? String == "9.9")
        let budget = try #require(status["budget"] as? [String: Any])
        #expect(budget["remaining_today"] as? Int == 4 && budget["daily"] as? Int == 6)
        let list = try #require(status["posts"] as? [[String: Any]])
        #expect(list.contains { $0["id"] as? String == "q1" && $0["status"] as? String == "accepted" })
        #expect(list.contains { ($0["id"] as? String ?? "").hasPrefix("file:") && $0["status"] as? String == "rejected" })
        let text = String(decoding: try Data(contentsOf: statusURL), as: UTF8.self)
        #expect(!text.contains("secret detail") && !text.contains("Book Friday"), "no post content in receipts")

        // Unchanged receipts are not rewritten.
        let before = try FileManager.default.attributesOfItem(atPath: statusURL.path)[.modificationDate] as? Date
        try await Task.sleep(for: .milliseconds(20))
        await model.refresh()
        #expect(try FileManager.default.attributesOfItem(atPath: statusURL.path)[.modificationDate] as? Date == before)

        let q = try #require(model.brief.questions.first)
        model.answer(q, option: q.options[0])
        let entry = try #require(model.brief.digests.first?.entries.first)
        model.rate(entry, useful: false)
        model.muteSeries(agent: "hermes", series: "morning")
        let lines = String(decoding: try Data(contentsOf: out.appending(path: "hermes/feedback.jsonl")), as: UTF8.self)
            .split(separator: "\n").map { try! JSONSerialization.jsonObject(with: Data($0.utf8)) as! [String: Any] }
        #expect(lines.map { $0["event"] as? String } == ["answered", "not_useful", "muted"])
        #expect(lines[0]["option"] as? String == "1900" && lines[0]["post"] as? String == "q1")
        #expect(lines[1]["item"] as? String == "anna" && lines[1]["series"] as? String == "morning")
        #expect(!lines.contains { $0.values.contains { "\($0)".contains("lunch") } }, "opaque ids only")
        #expect(model.brief.questions.isEmpty, "answered")
        #expect(model.brief.digests.isEmpty, "muted series")
        let leftovers = try FileManager.default.contentsOfDirectory(atPath: out.appending(path: "hermes").path)
        #expect(Set(leftovers) == ["status.json", "feedback.jsonl"], "atomic writes leave no temporary files")
    }
}

// MARK: - Brief admission

@Suite struct PersonalAdmissionTests {
    let hermes = PersonalAgent(id: "hermes", name: "Hermes", created: now)

    func stored(_ obj: [String: Any], at minutes: Double = -30) -> StoredAgentPost {
        guard case .success(let p) = AgentPostValidator.validate(bytes(obj)) else { fatalError("invalid fixture") }
        return StoredAgentPost(agent: p.agent, postID: p.id, digest: p.id, status: .accepted, ts: now.addingTimeInterval(minutes * 60),
                               expires: p.expiresDate, imported: now, file: p.id + ".json", post: p)
    }

    struct Resolver: HandoverResolving {
        func originatingItem(handoverID: String) -> String? { handoverID == "ho-1" ? "mail:42" : nil }
    }

    func compute(_ posts: [StoredAgentPost], items: [StoredAgentItem] = [], series: [AgentSeriesSetting] = [], mail: [String: Int64] = [:],
                 filters: PersonalFilters = PersonalFilters()) -> PersonalBrief {
        PersonalAdmission.compute(agents: [hermes], posts: posts, items: items, series: series, mail: mail, filters: filters,
                                  handovers: Resolver(), now: now, calendar: utc)
    }

    @Test func eachKindGoesWhereTheBriefSays() {
        let question = stored(post("q", kind: "question", extra: ["options": [["id": "a", "label": "Yes"], ["id": "b", "label": "No"]]]))
        let alert = stored(post("a", kind: "alert", extra: ["items": [
            ["key": "today", "title": "Parcel today", "due": iso(120)],
            ["key": "later", "title": "Fee due Friday", "due": "2026-12-04"],
            ["key": "none", "title": "No deadline", "hint": "high"],
        ]]))
        let brief = stored(post("b", extra: ["series": "morning-messages", "items": [
            ["key": "x", "title": "Anna", "suggest": "reply"], ["key": "y", "title": "Ben", "suggest": "reply"], ["key": "z", "title": "Club"],
        ]]))
        let result = stored(post("r", kind: "result", extra: ["handover_id": "ho-1"]))
        let lost = stored(post("r2", kind: "result", extra: ["handover_id": "ho-unknown"]))
        let note = stored(post("n", kind: "note"))
        let b = compute([question, alert, brief, result, lost, note])
        #expect(b.questions.map(\.postID) == ["q"])
        #expect(b.today.map { $0.item?.key } == ["today"])
        #expect(b.toProcess.map { $0.item?.key } == ["later"], "no deadline, no Brief, whatever the hint")
        #expect(b.digests.first?.line == "Morning messages · 3 · 2 need a reply")
        #expect(b.resultChips["mail:42"]?.postID == "r")
        #expect(b.resultChips.count == 1, "an unknown handover is not a chip")
        #expect(b.done.map(\.postID) == ["r2"], "work handed over and finished shows as Done (noise cancellation)")
        #expect(b.today.first?.why == "Reported by Hermes")
    }

    @Test func briefsShowOnlyWhenSomethingSurvives() {
        let brief = stored(post("b", extra: ["series": "morning", "items": [["key": "x", "title": "Giveaway inside"], ["key": "y", "title": "Ben"]]]))
        let dismissed = StoredAgentItem(agent: "hermes", series: "morning", key: "y", postID: "b", digest: "d", firstSeen: now, lastSeen: now,
                                        changed: false, state: "dismissed", verdict: nil)
        #expect(compute([brief], items: [dismissed], filters: PersonalFilters(keywords: ["giveaway"])).digests.isEmpty)
        #expect(compute([brief], items: [dismissed]).digests.first?.entries.count == 1)
        #expect(compute([brief], series: [AgentSeriesSetting(agent: "hermes", series: "morning", muted: true)]).isEmpty)
        var answered = stored(post("q", kind: "question", extra: ["options": [["id": "a", "label": "A"], ["id": "b", "label": "B"]]]))
        answered.answer = "a"
        #expect(compute([answered]).questions.isEmpty)
        var revoked = hermes; revoked.revoked = now
        #expect(PersonalAdmission.compute(agents: [revoked], posts: [brief], items: [], series: [], mail: [:], now: now, calendar: utc).isEmpty)
    }

    @Test func anItemNamingHeldMailMergesIntoIt() {
        let brief = stored(post("b", extra: ["series": "morning", "items": [
            ["key": "fees", "title": "Club fees", "ref": ["message_id": "<Fees-1@Swim.example.org>"]], ["key": "anna", "title": "Anna"],
        ]]))
        let b = compute([brief], mail: ["fees-1@swim.example.org": 7])
        #expect(b.mailReports[7] == "Reported by Hermes")
        #expect(b.digests.first?.entries.map { $0.item?.key } == ["anna"], "not shown twice")
    }

    @Test func theEngineFindsMailByMessageID() throws {
        let store = try pairedStore()
        try store.db.write { try $0.execute(sql: "INSERT INTO message(id, mid, account, ts) VALUES (7, '<fees-1@swim.example.org>', 'icloud', 0)") }
        let p = stored(post("b", extra: ["items": [["key": "fees", "title": "Fees", "ref": ["message_id": "FEES-1@swim.example.org"]]]]))
        try store.insertAgentPost(p)
        let snap = PersonalAgentsEngine(store: store, key: { _ in nil }, calendar: utc).read(now: now)
        #expect(snap.mail == ["fees-1@swim.example.org": 7])
    }

    @Test func emailAgentReplyShowsRepliedAndAnswerInsteadOfNeedsYou() {
        let dots = PersonalAgent(id: "chatgpt-dots", name: "ChatGPT dots", created: now)
        let replyPost = AgentPost(
            agent: "chatgpt-dots",
            id: "mid-123",
            kind: .result,
            title: "hi dots can you read me",
            ts: "2026-12-09T13:00:00Z",
            body: "Yes, I can read you. Your Counterphase message came through, and I'm replying in the same thread."
        )
        let row = StoredAgentPost(agent: "chatgpt-dots", postID: "mid-123", digest: "d",
                                  status: .accepted, ts: now, imported: now, file: "push:mid-123", post: replyPost)
        let brief = PersonalAdmission.compute(
            agents: [dots],
            posts: [row],
            items: [],
            series: [],
            mail: [:],
            repliedKeys: ["chatgpt-dots:mid-123"],
            now: now,
            calendar: utc
        )
        #expect(brief.done.count == 1)
        let entry = brief.done[0]
        #expect(entry.replied)
        #expect(entry.title == "Yes, I can read you. Your Counterphase message came through, and I'm replying in the same thread.",
                "the answer is the headline; the agent and Replied chips already say who and what")
        #expect(entry.gist == nil)
        #expect(entry.why == "Re: hi dots can you read me")
        #expect(!entry.title.contains("ChatGPT dots"))
        #expect(entry.signal?.hasPrefix("Replied") == true)
        #expect(entry.ts == now)
    }

    @Test func briefShowsOnlyNewestDoneReplyPerAgentWithin24Hours() {
        let dots = PersonalAgent(id: "chatgpt-dots", name: "ChatGPT dots", created: now)
        let muse = PersonalAgent(id: "muse", name: "Muse", created: now)
        let newer = StoredAgentPost(agent: "chatgpt-dots", postID: "new", digest: "d1", status: .accepted,
                                    ts: now.addingTimeInterval(-3600), imported: now, file: "push:new",
                                    post: AgentPost(agent: "chatgpt-dots", id: "new", kind: .result, title: "Latest prompt", ts: iso(-60), body: "Latest answer"))
        let olderSameAgent = StoredAgentPost(agent: "chatgpt-dots", postID: "old", digest: "d2", status: .accepted,
                                             ts: now.addingTimeInterval(-7200), imported: now, file: "push:old",
                                             post: AgentPost(agent: "chatgpt-dots", id: "old", kind: .result, title: "Older prompt", ts: iso(-120), body: "Older answer"))
        let staleOtherAgent = StoredAgentPost(agent: "muse", postID: "stale", digest: "d3", status: .accepted,
                                              ts: now.addingTimeInterval(-90_000), imported: now, file: "push:stale",
                                              post: AgentPost(agent: "muse", id: "stale", kind: .result, title: "Stale prompt", ts: iso(-1500), body: "Stale answer"))
        let brief = PersonalAdmission.compute(
            agents: [dots, muse],
            posts: [olderSameAgent, newer, staleOtherAgent],
            items: [],
            series: [],
            mail: [:],
            repliedKeys: ["chatgpt-dots:new", "chatgpt-dots:old", "muse:stale"],
            now: now,
            calendar: utc
        )
        #expect(brief.done.map(\.postID) == ["new"])
    }

    @Test func dismissingTheNewestReplyNeverBringsBackAnOlderOne() {
        let dots = PersonalAgent(id: "chatgpt-dots", name: "ChatGPT dots", created: now)
        let muse = PersonalAgent(id: "muse", name: "Muse", created: now)
        func result(_ agent: String, _ id: String, ago: TimeInterval, dismissed: Bool = false) -> StoredAgentPost {
            var p = StoredAgentPost(agent: agent, postID: id, digest: id, status: .accepted, ts: now.addingTimeInterval(-ago), imported: now,
                                    file: "push:" + id,
                                    post: AgentPost(agent: agent, id: id, kind: .result, title: "Prompt " + id, ts: iso(-ago / 60),
                                                    body: "Answer " + id))
            p.dismissed = dismissed
            return p
        }
        let posts = [result("chatgpt-dots", "new", ago: 3600, dismissed: true), result("chatgpt-dots", "old", ago: 7200),
                     result("muse", "m-old", ago: 5400, dismissed: true), result("muse", "m-new", ago: 1800)]
        let brief = PersonalAdmission.compute(agents: [dots, muse], posts: posts, items: [], series: [], mail: [:],
                                              repliedKeys: Set(posts.map { $0.agent + ":" + $0.postID }), now: now, calendar: utc)
        #expect(brief.done.map(\.postID) == ["m-new"],
                "ChatGPT dots' newest reply was dismissed, so its older one stays off; Muse's dismissed reply was the older one")
    }
}

// MARK: - Series health

@Suite struct PersonalHealthTests {
    func report(ok: Bool, at t: Date) -> PersonalScanReport { var r = PersonalScanReport(at: t); r.ok = ok; return r }

    @Test func lateOnlyAfterASuccessfulScanPastTheExpectedTime() {
        let nine = now.addingTimeInterval(-3600)             // 09:00 UTC
        let late = { (expected: String?, last: Date?, scan: PersonalScanReport?, t: Date) in
            PersonalSeriesHealth.late(series: "Morning messages", expected: expected, lastEdition: last, lastScan: scan, now: t, calendar: utc)
        }
        #expect(late("08:00", nil, report(ok: true, at: now), now) == "Morning messages hasn't arrived today")
        #expect(late("08:00", nil, report(ok: false, at: now), now) == nil, "folder unreadable: no health claim")
        #expect(late("08:00", nil, nil, now) == nil, "no scan yet")
        #expect(late("08:00", nil, report(ok: true, at: now.addingTimeInterval(-7200)), now) == nil, "the last scan was before the deadline")
        #expect(late("08:00", nine, report(ok: true, at: now), now) == nil, "arrived today")
        #expect(late("09:45", nil, report(ok: true, at: now), now) == nil, "within the grace")
        #expect(late(nil, nil, report(ok: true, at: now), now) == nil)
        #expect(PersonalSeriesHealth.next(expected: "08:00", lastEdition: nine, now: now, calendar: utc) == "Next by 08:00 tomorrow")
        #expect(PersonalSeriesHealth.name("morning-messages") == "Morning messages")
    }
}

// MARK: - counterphase.toml and Settings

@Suite struct PersonalConfigTests {
    @Test func personalAgentsTableParsesAndRejectsKeys() {
        let ok = ConfigValidator.evaluate("""
            schema = 1
            [[personal_agents]]
            id = "hermes"
            name = "Hermes"
            kinds = ["brief", "question"]
            daily_limit = 4
            expected = { morning-messages = "08:00" }
            """)
        #expect(ok.errors.isEmpty, "\(ok.errors)")
        let spec = ok.snapshot?.values.personalAgents.first
        #expect(spec?.kinds == [.brief, .question] && spec?.dailyLimit == 4 && spec?.expected == ["morning-messages": "08:00"])
        let bad = ConfigValidator.evaluate("""
            [[personal_agents]]
            id = "hermes"
            key = "abab"
            kinds = ["memo"]
            expected = { morning = "8am" }
            """)
        #expect(bad.errors.count == 3, "\(bad.errors)")
        #expect(bad.errors.contains { $0.message.contains("never go in this file") })
        let merged = PersonalAgentOverrides.apply([PersonalAgent(id: "hermes", name: "Old", created: now)], [spec!])
        #expect(merged.first?.name == "Hermes" && merged.first?.dailyBudget == 4 && merged.first?.kinds == [.brief, .question])
        #expect(PersonalAgentOverrides.apply([], [spec!]).first?.expected == "08:00")
        #expect(ConfigGenerator.schemaJSON().contains("personal_agents"))
    }
}

@MainActor @Suite struct PersonalSettingsTests {
    @Test func pairingShowsTheKeyOnceAndRevokingDeletesIt() throws {
        let h = try SettingsHarness()
        let m = h.model
        m.reload()
        m.personal.newName = "Hermes"
        m.addPersonalAgent()
        let revealed = try #require(m.personal.revealed)
        #expect(revealed.id == "hermes" && AgentPostSignature.keyBytes(revealed.key) != nil)
        #expect(h.secrets.all[PersonalAgent.keyAccount("hermes")] == revealed.key)
        #expect(try h.store.personalAgents().map(\.id) == ["hermes"])
        #expect(m.envLine(revealed).hasPrefix("export COUNTERPHASE_AGENT=hermes COUNTERPHASE_AGENT_KEY="))
        m.personal.newName = "Hermes"
        m.addPersonalAgent()
        #expect(m.personal.revealed?.id == "hermes-2", "ids stay unique")
        m.setPersonalKind("hermes", .note, allowed: false)
        #expect(try h.store.personalAgents().first { $0.id == "hermes" }?.kinds.contains(.note) == false)
        m.setExpected("hermes", series: "morning-messages", "08:00")
        #expect(try h.store.agentSeries("hermes").first?.expected == "08:00")
        m.setExpected("hermes", series: "morning-messages", "8am")
        #expect(m.notice == "Use a time such as 08:00.")
        m.revokePersonalAgent("hermes")
        #expect(h.secrets.all[PersonalAgent.keyAccount("hermes")] == nil)
        #expect(try h.store.personalAgents().first { $0.id == "hermes" }?.active == false)
        m.removePersonalAgent("hermes")
        #expect(try h.store.personalAgents().map(\.id) == ["hermes-2"])
    }

    @Test func aWaitingFolderCanBeAllowed() throws {
        let root = try tempDir("allow")
        try drop(post("m1", agent: "muse"), in: root)
        let h = try SettingsHarness()
        try PersonalAgentFolders(posts: GrantedPath(path: root.path)).save(to: h.store)
        let m = h.model
        m.reload()
        #expect(m.personal.pending.map(\.id) == ["muse"])
        m.allowPendingAgent("muse")
        #expect(m.personal.pending.isEmpty && m.personal.revealed?.id == "muse")
        #expect(try h.store.personalAgents().first?.name == "Muse")
    }
}
