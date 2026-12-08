// R2-D Settings: Agents (a T3 Code state file, a drop folder, repositories) and Out there (feeds by address, each new
// host disclosed and agreed before its first fetch). Sources are granted with open panels; nothing is read until
// granted, and nothing is ever written to them.

import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
import AppKit
import Contacts

/// The hook snippets the Agents settings copy (the same ones `counterphase-agent install` merges).
public enum AttentionHooks {
    static var installer: AgentInstaller { AgentInstaller(home: AgentHome(home: DefaultFolders.realHome())) }

    public static func snippet(_ profile: AgentProfile) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: installer.merged([:], profile),
                                                options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    public static var codexNotify: String { installer.codexNotify() }
}

extension SettingsModel {
    func reloadOutThere() {
        agentSources = AgentSourceSettings.load(from: store)
        feeds = (try? FeedStore(store.db).feeds()) ?? []
        allowedHosts = FeedStore.allowedHosts(store)
        reloadR3B()
        reloadPersonal()
        reloadAgents()
    }

    // MARK: Agents

    func saveSources(_ change: (inout AgentSourceSettings) -> Void, notice text: String, adding name: String? = nil) {
        var s = agentSources
        change(&s)
        do {
            try s.save(to: store)
            agentSources = s
            services.sourcesChanged(.agents(adding: name))
            notice = text
        } catch {
            notice = "That could not be saved."
        }
    }

    public func grantT3(_ path: GrantedPath) { saveSources({ $0.t3 = path }, notice: "Agents reads \(path.name), read-only.", adding: "T3 Code") }
    public func grantDropFolder(_ path: GrantedPath) {
        saveSources({ $0.dropFolder = path }, notice: "Agents reads status lines from \(path.name).", adding: path.name)
    }
    public func addRepo(_ path: GrantedPath) {
        guard !agentSources.repos.contains(where: { $0.path == path.path }) else { return }
        guard Self.isGitRepository(path.path) else {
            notice = "\(path.name) is not a Git repository, so it has no commits to show. Pick a project folder that contains .git."
            return
        }
        saveSources({ $0.repos.append(path) }, notice: "Shipped today reads \(path.name).", adding: path.name)
    }
    /// A folder with a .git directory or file (worktrees use a file). Checked while the open panel's grant is live.
    nonisolated static func isGitRepository(_ path: String) -> Bool {
        FileManager.default.fileExists(atPath: (path as NSString).appendingPathComponent(".git"))
    }
    public func grantCodex(_ path: GrantedPath) {
        saveSources({ $0.codex = path }, notice: "Agents reads Codex's thread list from \(path.name), read-only.", adding: "Codex")
    }
    public func grantClaude(_ path: GrantedPath) {
        saveSources({ $0.claude = path }, notice: "Agents reads Claude Code's session status from \(path.name), read-only.", adding: "Claude Code")
    }
    public func removeCodex() { saveSources({ $0.codex = nil }, notice: "Codex is no longer read.") }
    public func removeClaude() { saveSources({ $0.claude = nil }, notice: "Claude Code is no longer read.") }

    /// Copies a hook snippet that writes to the drop folder. Counterphase never edits the agent's own settings.
    public func copyHook(_ agent: AgentHooks.Agent) {
        services.copy(AgentHooks.snippet(agent, folder: AgentHooks.folder(agentSources.dropFolder)))
        notice = "Copied. Paste it into \(agent.settingsFile) yourself; Counterphase does not change it."
    }
    /// Attention hooks (docs/agents-attention.md): the JSON that makes Claude Code or Codex ask through
    /// counterphase-agent when it waits on a decision. Copied, never written: `install` or Set up writes it for you.
    public func copyAttentionHooks(_ profile: AgentProfile) {
        services.copy(AttentionHooks.snippet(profile))
        notice = "Copied. Merge it into ~/\(profile.folder)/\(profile.hooksFile ?? "settings.json"); Counterphase does not change it."
    }

    /// Codex's `notify` line for ~/.codex/config.toml.
    public func copyCodexNotify() {
        services.copy(AttentionHooks.codexNotify)
        notice = "Copied. Add it to ~/.codex/config.toml (top level)."
    }

    public func removeT3() { saveSources({ $0.t3 = nil }, notice: "T3 Code is no longer read.") }
    public func removeDropFolder() { saveSources({ $0.dropFolder = nil }, notice: "The drop folder is no longer read.") }
    public func removeRepo(_ path: String) { saveSources({ $0.repos.removeAll { $0.path == path } }, notice: "Removed.") }

    // MARK: Out there

    /// The feed the draft would add, or nil when it is not a usable address.
    /// A show's name or a podcast app's link is for the podcast finder instead.
    public var feedCandidate: (url: URL, kind: FeedURL.Kind)? {
        PodcastFinder.handles(feedDraft) ? nil : FeedURL.normalise(feedDraft)
    }

    /// The disclosure to tick for the draft's host, or nil when that host is already agreed (or the draft is empty).
    public var feedDisclosure: String? {
        guard let c = feedCandidate, let host = c.url.host(percentEncoded: false)?.lowercased(), !allowedHosts.contains(host) else { return nil }
        return FeedStore.disclosure(host: host)
    }

    public var feedMissing: String? {
        if feedDraft.trimmingCharacters(in: .whitespaces).isEmpty { return "Paste a feed or profile address." }
        if let retired = RetiredFeed.at(feedDraft) { return retired.localizedDescription }
        if PodcastFinder.handles(feedDraft) { return nil }     // the finder's results and line speak
        guard feedCandidate != nil else {
            return feedDraft.contains("youtube.com") ? "Use the channel's address (youtube.com/channel/…)." : "That does not look like a web address."
        }
        if feedDisclosure != nil && !feedConsentTicked { return "Tick the box to allow fetching from this site." }
        return nil
    }

    public func addFeed() {
        guard feedMissing == nil, let c = feedCandidate, let host = c.url.host(percentEncoded: false)?.lowercased() else { return }
        do {
            if !allowedHosts.contains(host) { try FeedStore.allow(host, in: store) }
            try FeedStore(store.db).add(c.url, kind: c.kind, now: services.now())
            feedDraft = ""
            reloadOutThere()
            services.sourcesChanged(.feeds(adding: host))
            notice = "Added. It is fetched now and then about every half hour."
        } catch {
            notice = "That feed could not be added."
        }
    }

    public func removeFeed(_ id: Int64) {
        guard feeds.first(where: { $0.id == id })?.origin != .file else {
            notice = "That feed is listed in counterphase.toml. Remove it there, or set enabled = false."
            return
        }
        try? FeedStore(store.db).remove(id)
        reloadOutThere()
        services.sourcesChanged(.feeds())
        notice = "Removed, with its items."
    }

    public func setFeedMuted(_ id: Int64, _ muted: Bool) {
        try? FeedStore(store.db).setMuted(id, muted)
        reloadOutThere()
        services.sourcesChanged(.feeds())
    }

    /// Privacy → What leaves this Mac: one line for the feeds, when there are any.
    var outThereLines: [PrivacyLine] {
        var out: [PrivacyLine] = []
        if !allowedHosts.isEmpty {
            out.append(PrivacyLine(title: "Feeds you follow",
                                   detail: "Counterphase asks \(allowedHosts.joined(separator: ", ")) for their feeds. Only the feed address is requested.",
                                   kind: .provider))
        }
        if allowedHosts.contains(BuiltInConnection.telegramChannel.host) {
            out.append(PrivacyLine(title: "Telegram channels · unofficial reader, personal use",
                                   detail: "Read from t.me/s. " + SourcePolicy.telegramNote, kind: .provider))
        }
        let grokSettings = GrokStateBox.settings(store)
        let grok = GrokEffective(grokSettings, file: services.config().grok)
        let favouritesOnX = grokSettings.favourites.enabled && !GrokFavouritesFeed.handles(store).isEmpty
        if grok.hasConsent && (!grok.topics.isEmpty || favouritesOnX) {
            var sent: [String] = []
            if !grok.topics.isEmpty { sent.append("\(grok.topics.count) research \(grok.topics.count == 1 ? "topic" : "topics") and the X accounts you named") }
            if favouritesOnX { sent.append("your favourite people's @handles") }
            out.append(PrivacyLine(title: "Grok research · xAI",
                                   detail: sent.joined(separator: ", ") + ", with a date range, go to api.x.ai with your key. " + SourcePolicy.grokNote,
                                   kind: .provider))
            out.append(PrivacyLine(title: "Show the post here · X",
                                   detail: PrivacyReport.xEmbedLine, kind: .provider))
        }
        // Hand to agent: off by default unless turned on; always stated accurately in Privacy & storage.
        if StoreKnowledgeServices.loadSettings(store).handoverEnabled {
            out.append(PrivacyReport.handoverLine)
        } else {
            out.append(PrivacyReport.handoverOffLine)
        }
        if CNContactStore.authorizationStatus(for: .contacts) == .authorized { out.append(PrivacyReport.contactsLine) }
        if !agentSources.isEmpty {
            out.append(PrivacyLine(title: "Agents", detail: "Read-only, on this Mac: the files and folders you granted in Settings → Agents.", kind: .stays))
        }
        return out
    }
}
