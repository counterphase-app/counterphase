import Foundation
import CounterphaseStore

/// Only folder and chat metadata crosses from T3's database into the picker.
public enum AgentDestination: Sendable, Hashable, Identifiable {
    case project(name: String, path: String, repository: String? = nil)
    case chat(title: String, link: URL)

    public var id: String {
        switch self {
        case .project(_, let path, _): "folder:" + path
        case .chat(_, let link): link.absoluteString
        }
    }

    /// The repository T3 Code's link can name, when T3 Code would accept it.
    var t3Repository: String? {
        if case .project(_, _, let repository?) = self { return HandoverLinks.t3Repository(repository) }
        return nil
    }

    var title: String {
        switch self {
        case .project(let name, _, _): name
        case .chat(let title, _): title
        }
    }

    func label(for target: SendTarget) -> String {
        switch self {
        case .chat: "Continue " + title
        case .project:
            // T3 Code lands in the project only through a GitHub repository; otherwise its chat starts with no project.
            target == .coding(.t3Code) && t3Repository != nil ? "New chat in " + title : title
        }
    }

    static func read(path: String) throws -> [Self] {
        let db = try ReadOnlySQLite.open(path)
        let p = T3StateReader.projects, t = T3StateReader.threads
        let columns = db.columns(p)
        let active = ["deleted_at", "archived_at"].filter(columns.contains).map { "p." + $0 + " IS NULL" }.joined(separator: " AND ")
        let filter = active.isEmpty ? "1" : active
        let date = columns.contains("updated_at") ? "p.updated_at" : "''"
        let projects = try db.rows("""
            SELECT p.title,p.workspace_root FROM \(p) p
            LEFT JOIN \(t) t ON t.project_id=p.project_id AND t.deleted_at IS NULL
            WHERE \(filter) GROUP BY p.project_id
            ORDER BY coalesce(max(t.updated_at), \(date)) DESC, p.project_id
            """, [])
        var seen = Set<String>()
        var result = projects.compactMap { row -> Self? in
            guard let path = row[1] as? String, path.hasPrefix("/"), seen.insert(path).inserted else { return nil }
            return .project(name: (row[0] as? String) ?? URL(fileURLWithPath: path).lastPathComponent, path: path)
        }
        guard let env = T3StateReader.environment(beside: path) else { return result }
        let parent = db.columns(t).contains("payload_json") ? "AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL" : ""
        let chats = try db.rows("""
            SELECT t.title,t.thread_id FROM \(t) t JOIN \(p) p ON p.project_id=t.project_id
            WHERE t.archived_at IS NULL AND t.deleted_at IS NULL AND \(filter) \(parent)
            ORDER BY t.updated_at DESC,t.thread_id LIMIT 8
            """, [])
        for row in chats {
            if let id = row[1] as? String, let link = AgentLinks.t3Thread(environment: env, thread: id) {
                result.append(.chat(title: (row[0] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Untitled chat", link: link))
            }
        }
        return result
    }

    static func load(_ settings: AgentSourceSettings) -> [Self] {
        var options: [Self] = settings.t3?.withAccess { url in
            let file = url.hasDirectoryPath || (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
                ? url.appending(path: "statev2.sqlite") : url
            return (try? read(path: file.path)) ?? []
        } ?? []
        // T3's new-chat URL accepts a GitHub owner/repository, but no local project id.
        // Only inspect a root's own Git config. Ignore credentials, includes and unknown formats.
        options = options.map { option in
            guard case .project(let name, let path, _) = option else { return option }
            let root = URL(fileURLWithPath: path)
            let identity = settings.repos.first { $0.path == path }?.withAccess { githubOrigin($0) } ?? githubOrigin(root)
            return .project(name: name, path: path, repository: identity)
        }
        // A repo link identifies the remote, so it cannot distinguish two local clones.
        let counts = Dictionary(grouping: options.compactMap { option -> String? in
            if case .project(_, _, let repository) = option { return repository?.lowercased() }
            return nil
        }, by: { $0 })
        return options.map { option in
            if case .project(let name, let path, let repository?) = option, counts[repository.lowercased(), default: []].count > 1 {
                return .project(name: name, path: path)
            }
            return option
        }
    }

    static func githubOrigin(_ root: URL) -> String? {
        guard let file = try? FileHandle(forReadingFrom: root.appending(path: ".git/config")) else { return nil }
        defer { try? file.close() }
        guard let bytes = try? file.read(upToCount: 65536), let config = String(data: bytes, encoding: .utf8) else { return nil }
        var origin = false
        for raw in config.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("[") { origin = line.lowercased() == #"[remote "origin"]"#; continue }
            guard origin, let equals = line.firstIndex(of: "="),
                  line[..<equals].trimmingCharacters(in: .whitespaces).lowercased() == "url" else { continue }
            let value = line[line.index(after: equals)...].trimmingCharacters(in: .whitespaces)
            return HandoverLinks.githubRepository(remote: value)
        }
        return nil
    }

    static func preferred(in options: [Self], subject: KnowledgeSubject?, remembered: String?) -> Self? {
        if let remembered, let match = options.first(where: { $0.id == remembered }) { return match }
        let detail = subject?.details.first { $0.label.lowercased() == "project" }?.value
        let folders = options.filter { if case .project = $0 { true } else { false } }
        return folders.first { option in
            guard case .project(let name, let path, _) = option else { return false }
            return detail == path || detail?.caseInsensitiveCompare(name) == .orderedSame
        } ?? folders.first { option in
            !option.title.isEmpty && subject?.title.localizedCaseInsensitiveContains(option.title) == true
        } ?? folders.first
    }
}

extension AgentSendModel {
    func whereOptions(for target: SendTarget) -> [AgentDestination] {
        switch target {
        case .coding(.t3Code): return destinations
        case .coding(.claudeCode), .coding(.codex):
            var folders = destinations.filter { if case .project = $0 { true } else { false } }
            for folder in repoFolders where !folders.contains(where: { $0.id == folder.id }) { folders.append(folder) }
            if let path = customFolder[target.id] {
                let folder = AgentDestination.project(name: URL(fileURLWithPath: path).lastPathComponent, path: path)
                if !folders.contains(where: { $0.id == folder.id }) { folders.append(folder) }
            }
            return folders
        default: return []
        }
    }

    func destination(for target: SendTarget, subject: KnowledgeSubject?) -> AgentDestination? {
        AgentDestination.preferred(in: whereOptions(for: target), subject: subject, remembered: rememberedWhere[target.id])
    }

    func chooseFolder(_ url: URL, for target: SendTarget) {
        customFolder[target.id] = url.path
        try? store.setSetting("agents.dispatch.folders", json: customFolder)
        choose(.project(name: url.lastPathComponent, path: url.path), for: target)
    }

    func choose(_ option: AgentDestination, for target: SendTarget) {
        rememberedWhere[target.id] = option.id
        try? store.setSetting("agents.dispatch.where", json: rememberedWhere)
    }

    func loadDestinations() async {
        loadingDestinations = true
        let settings = AgentSourceSettings.load(from: store)
        let loaded = await Task.detached { AgentDestination.load(settings) }.value
        if !Task.isCancelled {
            loadingDestinations = false
            destinations = loaded
            repoFolders = settings.repos.map { .project(name: $0.name, path: $0.path) }
        }
    }
}
