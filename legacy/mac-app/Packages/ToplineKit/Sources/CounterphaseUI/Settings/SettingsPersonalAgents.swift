// R4 Settings → Agents → Personal agents: pair an agent (a name gives an id and a key, the key shown once and kept in
// the Keychain), tick the kinds it may post, choose the posts folder (read-only) and counterphase-out (read-write), set
// "expected daily by" per series, revoke. Folders under posts/ with no paired agent wait in a holding row until allowed.

import Foundation
import AppKit
import CounterphaseCore
import CounterphaseConfig
import CounterphaseStore

public struct PersonalSettingsState: Sendable, Hashable {
    public var agents: [PersonalAgent] = []
    public var folders = PersonalAgentFolders()
    public var series: [AgentSeriesSetting] = []
    /// Series names seen in each agent's posts.
    public var seriesNames: [String: [String]] = [:]
    public var pending: [PendingPersonalAgent] = []
    public var newName = ""
    /// The key just created, shown once. Cleared when the pane is left or "Done" is clicked.
    public var revealed: RevealedKey?
    /// `[[personal_agents]]` in counterphase.toml, by agent id.
    public var fromFile: [String: PersonalAgentSpec] = [:]
    public init() {}

    public struct RevealedKey: Sendable, Hashable {
        public var id: String
        public var name: String
        public var key: String
    }
}

extension SettingsModel {
    nonisolated public static let skillFolderName = "CounterphaseSkill"

    func reloadPersonal() {
        let store = services.store
        var s = personal
        s.agents = (try? store.personalAgents()) ?? []
        s.folders = PersonalAgentFolders.load(from: store)
        s.series = (try? store.agentSeries()) ?? []
        var names: [String: Set<String>] = [:]
        for p in (try? store.agentPosts(limit: 500)) ?? [] { if let n = p.post?.series { names[p.agent, default: []].insert(n) } }
        for x in s.series { names[x.agent, default: []].insert(x.series) }
        s.seriesNames = names.mapValues { $0.sorted() }
        s.fromFile = Dictionary(services.config().personalAgents.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        s.pending = Self.pendingAgents(s.folders.posts, paired: Set(s.agents.map(\.id)))
        personal = s
    }

    /// Folders under posts/ with post files and no paired agent (revoked ones are not offered again).
    nonisolated static func pendingAgents(_ folder: GrantedPath?, paired: Set<String>) -> [PendingPersonalAgent] {
        guard let folder else { return [] }
        return folder.withAccess { root in
            let fm = FileManager.default
            let dirs = (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles])) ?? []
            return dirs.compactMap { d in
                let id = d.lastPathComponent
                guard !paired.contains(id), id.range(of: AgentPostLimits.agentPattern, options: .regularExpression) != nil,
                      (try? d.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true else { return nil }
                let n = PersonalAgentIngest.postFiles(d).count
                return n > 0 ? PendingPersonalAgent(id: id, files: n) : nil
            }
            .sorted { $0.id < $1.id }
        }
    }

    private func personalChanged(_ text: String, adding name: String? = nil) {
        reloadPersonal()
        services.sourcesChanged(.personalAgents(adding: name))
        notice = text
    }

    // MARK: Pairing

    /// A name gives an id (made unique) and a new key. The key goes to the Keychain and is shown once.
    public func addPersonalAgent() {
        let name = personal.newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { notice = "Give the agent a name first, such as Hermes."; return }
        let taken = Set(personal.agents.map(\.id))
        var id = PersonalAgent.slug(name), n = 2
        while taken.contains(id) { id = PersonalAgent.slug(name) + "-\(n)"; n += 1 }
        pair(id: id, name: String(name.prefix(40)))
        personal.newName = ""
    }

    /// "New agent wants to post · Allow": pairs the waiting folder's id. Its files are read from the next scan on.
    public func allowPendingAgent(_ id: String) {
        guard personal.pending.contains(where: { $0.id == id }) else { return }
        pair(id: id, name: PersonalSeriesHealth.name(id))
    }

    private func pair(id: String, name: String) {
        let key = AgentPostSignature.newKey()
        do {
            try services.secrets.set(key, for: PersonalAgent.keyAccount(id))
            try services.store.savePersonalAgent(PersonalAgent(id: id, name: name, created: services.now()))
        } catch {
            notice = "The agent could not be paired: the key could not be saved to the Keychain."
            return
        }
        personalChanged("Paired \(name). Copy its key now; Counterphase will not show it again.", adding: name)
        personal.revealed = .init(id: id, name: name, key: key)
    }

    public func dismissRevealedKey() { personal.revealed = nil }

    /// The one-line setup for the agent's shell, with the key (only while it is shown). The folders are placeholders:
    /// the agent may run on another computer, where this Mac's paths mean nothing.
    public func envLine(_ r: PersonalSettingsState.RevealedKey) -> String {
        "export " + ["COUNTERPHASE_AGENT=\(r.id)", "COUNTERPHASE_AGENT_KEY=\(r.key)",
                     "COUNTERPHASE_POSTS=\"<posts folder>\"", "COUNTERPHASE_OUT=\"<receipts folder>\""].joined(separator: " ")
    }

    /// Under the setup line: replace the placeholders with the paths as the agent sees them; this Mac's own for reference.
    public var envNote: String {
        var lines = ["Use the paths as your agent sees them."]
        if let posts = personal.folders.posts?.path { lines.append("On this Mac, posts: \(posts)") }
        if let out = personal.folders.out?.path { lines.append("Receipts: \(out)") }
        return lines.joined(separator: " ")
    }

    nonisolated static func shellQuote(_ s: String) -> String {
        s.allSatisfy { $0.isLetter || $0.isNumber || "/._-~".contains($0) } ? s : "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    public func copyToPasteboard(_ text: String, notice text2: String) {
        services.copy(text)
        notice = text2
    }

    // MARK: Per agent

    private func update(_ id: String, _ change: (inout PersonalAgent) -> Void, notice text: String) {
        guard var a = personal.agents.first(where: { $0.id == id }) else { return }
        change(&a)
        do { try services.store.savePersonalAgent(a) } catch { notice = "That could not be saved."; return }
        personalChanged(text)
    }

    public func setPersonalKind(_ id: String, _ kind: AgentPostKind, allowed: Bool) {
        update(id, { a in
            if allowed { if !a.kinds.contains(kind) { a.kinds.append(kind) } } else { a.kinds.removeAll { $0 == kind } }
            a.kinds.sort { AgentPostKind.allCases.firstIndex(of: $0)! < AgentPostKind.allCases.firstIndex(of: $1)! }
        }, notice: allowed ? "\(kind.title) allowed." : "\(kind.title) are now rejected.")
    }

    public func setPersonalUnsigned(_ id: String, _ on: Bool) {
        update(id, { $0.unsignedAllowed = on },
               notice: on ? "Unsigned posts are accepted from this agent's folder. Only use this for a folder on this Mac." : "Posts must be signed again.")
    }

    /// Revoke: its files are no longer read (including ones waiting) and its posts leave the Brief. The key is deleted.
    public func revokePersonalAgent(_ id: String) {
        try? services.secrets.delete(PersonalAgent.keyAccount(id))
        if personal.revealed?.id == id { personal.revealed = nil }
        update(id, { $0.revoked = services.now() }, notice: "Revoked. Its posts are ignored from now on, including any already waiting.")
    }

    /// Forgets a revoked agent and everything it posted.
    public func removePersonalAgent(_ id: String) {
        guard personal.agents.first(where: { $0.id == id })?.revoked != nil else { return }
        try? services.store.deletePersonalAgent(id)
        personalChanged("Removed, with its posts.")
    }

    /// "HH:MM" or empty to clear.
    public func setExpected(_ agent: String, series: String, _ text: String) {
        let t = text.trimmingCharacters(in: .whitespaces)
        guard t.isEmpty || PersonalSeriesHealth.minutes(t) != nil, t.isEmpty || t.count == 5 else {
            notice = "Use a time such as 08:00."
            return
        }
        var s = personal.series.first { $0.agent == agent && $0.series == series } ?? AgentSeriesSetting(agent: agent, series: series)
        s.expected = t.isEmpty ? nil : t
        do { try services.store.saveAgentSeries(s) } catch { notice = "That could not be saved."; return }
        personalChanged(t.isEmpty ? "No expected time for \(PersonalSeriesHealth.name(series))." : "\(PersonalSeriesHealth.name(series)) is expected daily by \(t).")
    }

    public func expected(_ agent: String, series: String) -> String {
        personal.fromFile[agent]?.expected?[series] ?? personal.series.first { $0.agent == agent && $0.series == series }?.expected ?? ""
    }

    // MARK: Folders

    public func choosePostsFolder(_ path: GrantedPath) {
        if let out = personal.folders.out?.path, PersonalAgentFolders.overlap(path.path, out) {
            notice = "Choose a posts folder apart from counterphase-out: posts are read-only, receipts are written."
            return
        }
        var f = personal.folders
        f.posts = path
        do { try f.save(to: services.store) } catch { notice = "That could not be saved."; return }
        personalChanged("Counterphase reads posts from \(path.name), read-only.")
    }

    public func chooseOutFolder(_ path: GrantedPath) {
        if let posts = personal.folders.posts?.path, PersonalAgentFolders.overlap(path.path, posts) {
            notice = "Choose a folder outside the posts folder: Counterphase never writes where agents post."
            return
        }
        var f = personal.folders
        f.out = path
        do { try f.save(to: services.store) } catch { notice = "That could not be saved."; return }
        personalChanged("Receipts and feedback go to \(path.name).")
    }

    public func removePersonalFolder(out: Bool) {
        var f = personal.folders
        if out { f.out = nil } else { f.posts = nil }
        try? f.save(to: services.store)
        personalChanged(out ? "No receipts are written now." : "No posts are read now.")
    }

    // MARK: Skill

    /// The skill folder inside the app.
    nonisolated public static var skillURL: URL? { Bundle.module.url(forResource: skillFolderName, withExtension: nil) }

    public func revealSkill() {
        guard let url = Self.skillURL else { notice = "The skill is missing from this copy of Counterphase."; return }
        NSWorkspace.shared.activateFileViewerSelecting([url.appending(path: "SKILL.md")])
        notice = "Copy the folder into your agent's skills (Hermes: ~/.hermes/skills/productivity/counterphase, Claude: ~/.claude/skills/counterphase, Codex: ~/.codex/skills/counterphase)."
    }
}
