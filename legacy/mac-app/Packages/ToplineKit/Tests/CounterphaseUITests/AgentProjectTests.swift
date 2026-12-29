import Foundation
import GRDB
import Testing
import CounterphaseAgentKit
import CounterphaseDispatch
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct AgentProjectTests {
    @Test func whereReadsOnlyAvailableProjectsAndRecentRootChats() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        try "test-env".write(to: dir.appending(path: "environment-id"), atomically: true, encoding: .utf8)
        let file = dir.appending(path: "statev2.sqlite")
        let db = try DatabaseQueue(path: file.path)
        try db.write { db in
            try db.execute(sql: """
                CREATE TABLE projection_projects(project_id,title,workspace_root,updated_at,deleted_at,archived_at);
                INSERT INTO projection_projects VALUES
                  ('a','Garden','/garden','01',NULL,NULL),('b','Maps','/maps','02',NULL,NULL),
                  ('c','Old','/old','09',NULL,'09');
                CREATE TABLE orchestration_v2_projection_threads(thread_id,project_id,title,updated_at,archived_at,deleted_at,payload_json);
                INSERT INTO orchestration_v2_projection_threads VALUES
                  ('helper','a','Helper','92',NULL,NULL,'{"lineage":{"parentThreadId":"a"}}'),
                  ('closed','a','Closed','91','91',NULL,'{}'),('gone','b','Gone','99',NULL,'99','{}'),
                  ('hidden','c','Hidden project','90',NULL,NULL,'{}');
                """)
            for i in 10...20 {
                try db.execute(sql: "INSERT INTO orchestration_v2_projection_threads VALUES (?, 'b', ?, ?, NULL,NULL,'{}')",
                               arguments: ["thread-\(i)", "Map \(i)", String(i)])
            }
        }
        let options = try AgentDestination.read(path: file.path)
        #expect(options.prefix(2).map(\.title) == ["Garden", "Maps"])
        #expect(options.dropFirst(2).map(\.title) == (13...20).reversed().map { "Map \($0)" })
        #expect(options[2].id == "t3code://threads/test-env/thread-20")
    }

    @Test func inferredAndRememberedSelectionsSurviveReopening() throws {
        let store = try CounterphaseStore.inMemory()
        func model() -> AgentSendModel {
            let make: DispatchEngine.ConnectorFactory = { _ in throw ConnectorError.insecureEndpoint }
            let model = AgentSendModel(store: store, engine: DispatchEngine(store: store, make: make), secrets: MemorySecrets(), make: make)
            model.destinations = [.project(name: "Maps", path: "/maps"), .project(name: "Garden", path: "/garden"),
                                  .chat(title: "Plan", link: URL(string: "t3code://threads/env/t")!)]
            return model
        }
        let m = model()
        let t3 = SendTarget.coding(.t3Code), codex = SendTarget.coding(.codex)
        #expect(m.destination(for: t3, subject: nil) == m.destinations[0])
        let subject = KnowledgeSubject(key: "example", kind: .agent, title: "Plan", date: .now, details: [HandoverField("Project", "Garden")])
        #expect(m.destination(for: t3, subject: subject) == m.destinations[1])
        // The composer reads the same choice.
        #expect(m.compose(HandoverItem(subject: subject), target: t3).destination == m.destinations[1])
        m.choose(m.destinations[2], for: t3)
        let next = model()
        #expect(next.destination(for: t3, subject: subject) == m.destinations[2])
        #expect(next.destination(for: codex, subject: nil) == next.destinations[0])
        next.chooseFolder(URL(fileURLWithPath: "/example/other"), for: codex)
        #expect(model().destination(for: codex, subject: nil)?.title == "other")
        next.destinations.removeLast()
        #expect(next.destination(for: t3, subject: nil) == next.destinations[0])
    }

    @Test func handoverPrefillsExactThreadAndCopiesOversizedPrompt() async throws {
        let center = KnowledgeCenter()
        center.platform = .inert
        var links: [URL] = []
        var copied: String?
        center.platform.open = { links.append($0); return true }
        center.platform.copy = { copied = $0 }
        let link = try #require(AgentLinks.t3Thread(environment: "demo", thread: "example"))
        let destination = AgentDestination.chat(title: "Garden", link: link)
        let receipt = await center.deliver(nil, includes: .init(), prompt: "One + two & three?", target: .t3Code, destination: destination)
        #expect(receipt.status == .opened)
        #expect(links.first?.absoluteString == link.absoluteString + "?prompt=One%20%2B%20two%20%26%20three%3F")
        #expect(copied == nil)
        let long = String(repeating: "x", count: 8001)
        let fallback = await center.deliver(nil, includes: .init(), prompt: long, target: .t3Code, destination: destination)
        #expect(fallback.status == .copied && links.last == link && copied == long)
    }

    @Test func projectAndFolderLinksCarryTheSelectedDestination() async throws {
        let center = KnowledgeCenter()
        center.platform = .inert
        var link: URL?
        center.platform.handler = { _ in URL(fileURLWithPath: "/Apps/Example") }
        center.platform.open = { link = $0; return true }
        let path = "/example/Garden & beds"
        let project = AgentDestination.project(name: "Garden", path: path, repository: "example/garden")
        for (agent, param, value) in [(HandoverTarget.t3Code, "repo", "example/garden"),
                                     (.claudeCode, "cwd", path), (.codex, "path", path)] {
            let receipt = await center.deliver(nil, includes: .init(), prompt: "Draft", target: agent, destination: project)
            let query = link.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems }
            #expect(receipt.status == .opened)
            #expect(query?.first { $0.name == param }?.value == value)
        }
    }

    @Test func onlyPlainGitHubOriginBecomesARepositoryHint() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let git = root.appending(path: ".git")
        try FileManager.default.createDirectory(at: git, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        for (url, expected) in [("git@github.com:example/garden.git", "example/garden" as String?),
                                ("https://example.invalid/project", nil), ("https://user@github.com/example/garden", nil)] {
            try ("[remote \"origin\"]\n url = " + url).write(to: git.appending(path: "config"), atomically: true, encoding: .utf8)
            #expect(AgentDestination.githubOrigin(root) == expected)
        }
    }

    @Test func worktreesFoldAndUnattachedRequestsStayTogether() throws {
        func row(_ id: String, _ path: String?) -> HistoryProject.Row {
            var line = EarlierLine(id: id, ts: .now, line: id, detail: "", target: path == nil ? .exchange(id) : .status(id))
            if let path {
                let workspace = AgentWorkspace.describe(path)
                line.project = workspace.project
                line.projectRoot = workspace.root
            }
            return ("Example agent", line)
        }
        let groups = HistoryProject.groups([row("Main", "/example/garden"), row("Helper", "/example/.t3/worktrees/garden/t3-abcdef"),
                                            row("Question", nil), row("Another", nil)])
        #expect(groups.count == 2)
        #expect(groups.first { $0.folder == "garden" }?.rows.count == 2)
        #expect(groups.first { $0.folder == "One-off requests" }?.rows.count == 2)
        #expect(HistoryProject.groups([row("A", "/a/maps"), row("B", "/b/maps")]).count == 2)
    }

    @Test func labelsFallbackCacheAndRefreshOnlyForChangedChats() async throws {
        var line = EarlierLine(id: "1", ts: .now, line: "Planting calendar", detail: "", target: .status("chat"))
        line.project = "garden"
        let group = try #require(HistoryProject.groups([("Agent", line)]).first)
        let model = AgentsModel()
        await model.updateLabels([group])
        #expect(model.projectLabels.name(group) == "garden")
        actor Writer {
            var calls = 0
            func label() -> String { calls += 1; return "Garden planner\nPlanting dates and frost warnings" }
        }
        let writer = Writer()
        model.labelProject = { _, _ in await writer.label() }
        await model.updateLabels([group, group])
        let saved = try JSONEncoder().encode(model.projectLabels)
        model.projectLabels = try JSONDecoder().decode(ProjectLabels.self, from: saved)
        model.labelAttempts = [:]
        await model.updateLabels([group])
        #expect(await writer.calls == 1)
        #expect(model.projectLabels.name(group) == "Garden planner")
        line.chatTitle = "Harvest dates"
        let changed = try #require(HistoryProject.groups([("Agent", line)]).first)
        #expect(model.projectLabels.entry(changed) == nil)
        model.projectLabels.names[changed.id] = "My garden"
        await model.updateLabels([changed])
        #expect(await writer.calls == 2 && model.projectLabels.name(changed) == "My garden")
    }
}
