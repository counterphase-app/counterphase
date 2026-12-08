import Foundation
import CryptoKit
import CounterphaseAgentKit

struct HistoryProject: Identifiable {
    typealias Row = (agent: String, line: EarlierLine)
    var id: String
    var folder: String
    var rows: [Row]
    var titles: [String]
    var signature: String

    static func groups(_ rows: [Row]) -> [Self] {
        let ordered = rows.sorted { ($0.line.ts, $0.line.id) > ($1.line.ts, $1.line.id) }
        func name(_ row: Row) -> String {
            let project = row.line.projectRoot ?? row.line.project
            if project.hasPrefix("/") { return AgentWorkspace.projectFromLayout(URL(fileURLWithPath: project)) }
            return AgentWorkspace.isMachineName(project) ? "" : project
        }
        // Legacy entries and inaccessible worktrees carry only a name. Associate them with a
        // known root only when that name is unambiguous.
        var roots: [String: Set<String>] = [:]
        for row in ordered {
            if let root = row.line.projectRoot { roots[name(row), default: []].insert(root) }
        }
        let grouped = Dictionary(grouping: ordered) { row in
            let folder = name(row)
            if folder.isEmpty { return "one-offs" }
            let root = row.line.projectRoot ?? (roots[folder]?.count == 1 ? roots[folder]?.first : nil)
            return root ?? "folder:" + folder
        }
        return grouped.map { id, rows in
            var seen = Set<String>()
            var chats: [String] = []
            var titles: [String] = []
            for row in rows {
                guard case .status(let chat) = row.line.target, seen.insert(chat).inserted else { continue }
                let title = row.line.chatTitle ?? row.line.line
                chats.append(chat + "\u{0}" + title)
                titles.append(String(title.prefix(120)))
            }
            let digest = SHA256.hash(data: Data(chats.sorted().joined(separator: "\u{1}").utf8))
            return Self(id: id, folder: id == "one-offs" ? "One-off requests" : name(rows[0]),
                        rows: rows, titles: titles, signature: Data(digest).base64EncodedString())
        }.sorted { ($0.rows[0].line.ts, $0.id) > ($1.rows[0].line.ts, $1.id) }
    }
}

struct ProjectLabels: Codable {
    struct Entry: Codable { var signature: String, label: String, topic: String }
    var generated: [String: Entry] = [:]
    var names: [String: String] = [:]
    var collapsed: Set<String> = []

    func entry(_ group: HistoryProject) -> Entry? {
        generated[group.id].flatMap { $0.signature == group.signature ? $0 : nil }
    }

    func name(_ group: HistoryProject) -> String { names[group.id] ?? entry(group)?.label ?? group.folder }
}

extension AgentsModel {
    func updateLabels(_ groups: [HistoryProject]) async {
        guard let labelProject else { return }
        for group in groups {
            guard !Task.isCancelled else { return }
            guard group.id != "one-offs", !group.titles.isEmpty, projectLabels.entry(group) == nil,
                  labelAttempts[group.id] != group.signature else { continue }
            labelAttempts[group.id] = group.signature
            let result = await Task.detached { await labelProject(group.folder, group.titles) }.value
            guard labelAttempts[group.id] == group.signature, let result else { continue }
            let lines = result.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
            guard lines.count == 2, !lines[0].isEmpty, !lines[1].isEmpty else { continue }
            projectLabels.generated[group.id] = .init(signature: group.signature, label: String(lines[0].prefix(60)),
                                                        topic: String(lines[1].prefix(140)))
            persistLabels?(projectLabels)
        }
    }
}
