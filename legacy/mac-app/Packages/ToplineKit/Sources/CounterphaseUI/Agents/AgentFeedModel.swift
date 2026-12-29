// Unified coding-sessions feed model for the redesigned Agents pane:
// merges live/observed CLI sessions (`AgentStatus` from T3 Code, Claude Code, Codex, Antigravity)
// with headless runs (`AgentCLIRun` from `CounterphaseRunner.xpc`), ranks by priority then recency,
// auto-detects project topics, and folds stale sessions behind Calmness.

import Foundation
import CounterphaseCore
import CounterphaseRunnerKit

/// One card in the Agents coding feed — either an observed session or a headless CLI run.
public struct AgentFeedItem: Identifiable, Hashable, Sendable {
    public enum Priority: Int, Comparable, Sendable, Hashable {
        case needsYou = 0
        case working = 1
        case finished = 2
        case recent = 3

        public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
    }

    public enum Payload: Hashable, Sendable {
        case session(AgentStatus)
        /// One or more turns belonging to the same headless CLI session, oldest first.
        case cliRun([AgentCLIRun])
    }

    public var id: String
    public var appName: String
    public var appKey: String
    public var modelName: String?
    public var project: String
    public var branch: String?
    public var title: String
    public var gist: String
    public var priority: Priority
    public var timestamp: Date
    public var isStale: Bool
    public var isUnread: Bool
    public var isPinned: Bool = false
    public var payload: Payload

    /// Short status chip text for the card header.
    @MainActor public func statusLabel(now: Date, calendar: Calendar = .current) -> String {
        switch priority {
        case .needsYou:
            return "Needs you · \(AgeText.short(timestamp, now: now))"
        case .working:
            return "Working · now"
        case .finished:
            return "Done · \(AgeText.short(timestamp, now: now))"
        case .recent:
            return AgeText.short(timestamp, now: now)
        }
    }

    /// Lowercase searchable blob for instant local filtering.
    public var searchText: String {
        [appName, modelName ?? "", project, branch ?? "", title, gist]
            .joined(separator: " ")
            .lowercased()
    }
}

/// One agent-type filter option present in the coding feed (e.g. T3 Code, Claude Code, Codex, Antigravity).
public struct AgentFeedTypeOption: Equatable, Hashable, Identifiable, Sendable {
    public var id: String { key }
    public var key: String
    public var name: String
}

/// Snapshot of the coding feed after priority ranking, agent/topic filtering, search, and Calmness folding.
public struct AgentFeedSnapshot: Equatable, Sendable {
    public var active: [AgentFeedItem]
    public var history: [AgentFeedItem]
    public var staleHiddenCount: Int
    public var topics: [String]
    public var agentTypes: [AgentFeedTypeOption]
    public var needsYouCount: Int
    public var workingCount: Int

    public var allVisible: [AgentFeedItem] { active + history }
}

/// Playful, calm descriptions for active CLI work (hiding raw terminal/tool spam unless expanded).
public enum AgentWorkingQuips {
    private static let phrases = [
        "Sifting through files and connecting the dots…",
        "Untangling the diff quietly…",
        "Brewing a clean patch…",
        "Checking the edges before committing…",
        "Poring over the codebase…",
        "Keeping the terminal noise out of your way…",
        "Tidying up the moving pieces…",
        "Working through the steps in the background…"
    ]

    public static func phrase(seed: String, stepCount: Int = 0) -> String {
        let hash = seed.unicodeScalars.reduce(0) { ($0 &* 31) &+ Int($1.value) }
        let idx = abs(hash &+ stepCount) % phrases.count
        return phrases[idx]
    }
}

/// Pure builder for the coding sessions feed.
public enum AgentFeedBuilder {
    /// Sessions quiet for 12+ hours show a calm stale indicator with an Archive suggestion.
    public static let quietWarningThreshold: TimeInterval = 12 * 3_600
    /// Sessions older than 24 hours that aren't waiting or active fold behind Calmness.
    public static let staleThreshold: TimeInterval = 24 * 3_600
    /// Finished sessions within 4 hours stay highlighted as "Done" before fading into recent.
    public static let freshDoneThreshold: TimeInterval = 4 * 3_600

    @MainActor
    public static func build(
        model: AgentsModel,
        search: String,
        topic: String?,
        agentKey: String? = nil,
        showStale: Bool,
        pinnedIDs: Set<String> = []
    ) -> AgentFeedSnapshot {
        let now = model.now()
        var items: [AgentFeedItem] = []

        // 1. Headless CLI runs started inside Counterphase — group follow-up turns sharing a sessionID into one card.
        var headlessSessionIDs = Set<String>()
        var headlessSignatures: [(appKey: String, project: String, prompt: String, ts: Date)] = []
        var headlessItems: [AgentFeedItem] = []
        if let cli = model.cliRunner {
            let unarchived = cli.runs.filter { !$0.archived }
            var grouped: [[AgentCLIRun]] = []
            var indexBySession: [String: Int] = [:]
            for run in unarchived {
                if let sid = run.sessionID, !sid.isEmpty {
                    headlessSessionIDs.insert(sid.lowercased())
                }
                headlessSignatures.append((
                    appKey: run.agentKey,
                    project: run.folderName.lowercased(),
                    prompt: run.prompt.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
                    ts: run.startedAt
                ))
                if let sid = run.sessionID, let existingIdx = indexBySession[sid] {
                    grouped[existingIdx].append(run)
                } else {
                    if let sid = run.sessionID { indexBySession[sid] = grouped.count }
                    grouped.append([run])
                }
            }
            for turns in grouped {
                let ordered = turns.sorted { $0.startedAt < $1.startedAt }
                var item = makeItem(from: ordered, now: now)
                item.isPinned = pinnedIDs.contains(item.id)
                if item.isPinned { item.isStale = false }
                headlessItems.append(item)
            }
        }

        // 2. Observed coding sessions (T3 Code, Claude Code, Codex, Antigravity).
        // Deduplicate any observed session that is already represented by a headless CLI run card
        // (matching sessionID or same agent + project + prompt within 2 minutes), carrying over modelName if missing.
        let personalKeys = Set(model.agentRows.filter { $0.family == .personal }.map(\.key))
        var observedItems: [AgentFeedItem] = []
        for status in model.visible where status.parentID == nil {
            if model.isArchived(status) { continue }
            if status.state == .done && (status.detail == "Archived" || status.detail == "Settled") { continue }
            let key = AgentConnections.key(status.agent)
            if personalKeys.contains(key) { continue }
            let threadLower = status.thread.lowercased()
            let projLower = normalizedProject(status).lowercased()
            let titleLower = status.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let openingLower = (status.opening ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let isDuplicateOfHeadless = headlessSessionIDs.contains(threadLower) || headlessSignatures.contains { sig in
                sig.appKey == key && sig.project == projLower && abs(sig.ts.timeIntervalSince(status.ts)) < 120
                    && (!sig.prompt.isEmpty && (sig.prompt == titleLower || sig.prompt == openingLower))
            }
            if isDuplicateOfHeadless {
                // Enrich matching headless card with modelName from the disk reader if missing.
                if let modelName = status.modelName, !modelName.isEmpty,
                   let idx = headlessItems.firstIndex(where: { $0.appKey == key && $0.project.lowercased() == projLower && $0.modelName == nil }) {
                    headlessItems[idx].modelName = modelName
                }
                continue
            }
            var item = makeItem(from: status, model: model, now: now)
            item.isPinned = pinnedIDs.contains(item.id)
            if item.isPinned { item.isStale = false }
            observedItems.append(item)
        }
        items = headlessItems + observedItems

        // Sort: pinned first, then priority, then newest timestamp.
        items.sort { lhs, rhs in
            if lhs.isPinned != rhs.isPinned { return lhs.isPinned }
            if lhs.priority != rhs.priority { return lhs.priority < rhs.priority }
            if lhs.timestamp != rhs.timestamp { return lhs.timestamp > rhs.timestamp }
            return lhs.id < rhs.id
        }

        // Auto-detect project topics and agent types ordered by most recent session.
        var seenTopics = Set<String>()
        var topics: [String] = []
        var seenAgents = Set<String>()
        var agentTypes: [AgentFeedTypeOption] = []
        for item in items {
            if !item.project.isEmpty, seenTopics.insert(item.project).inserted {
                topics.append(item.project)
            }
            if !item.appKey.isEmpty, seenAgents.insert(item.appKey).inserted {
                agentTypes.append(AgentFeedTypeOption(key: item.appKey, name: item.appName))
            }
        }

        let query = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let isFiltering = !query.isEmpty || (topic != nil && topic != "All") || agentKey != nil

        let matched = items.filter { item in
            let topicOK = (topic == nil || topic == "All") || item.project == topic
            let agentOK = (agentKey == nil) || item.appKey == agentKey
            let queryOK = query.isEmpty || item.searchText.contains(query)
            return topicOK && agentOK && queryOK
        }

        let active = matched.filter { !$0.isStale }
        let stale = matched.filter { $0.isStale }
        let visibleHistory = (showStale || isFiltering) ? stale : []
        let hiddenCount = (showStale || isFiltering) ? 0 : stale.count

        return AgentFeedSnapshot(
            active: active,
            history: visibleHistory,
            staleHiddenCount: hiddenCount,
            topics: topics,
            agentTypes: agentTypes,
            needsYouCount: items.filter { $0.priority == .needsYou }.count,
            workingCount: items.filter { $0.priority == .working }.count
        )
    }

    @MainActor
    private static func makeItem(from turns: [AgentCLIRun], now: Date) -> AgentFeedItem {
        let first = turns.first!
        let latest = turns.last!
        let ts = latest.finishedAt ?? latest.startedAt
        let priority: AgentFeedItem.Priority
        switch latest.status {
        case .failed, .timedOut:
            priority = .needsYou
        case .starting, .thinking, .working:
            priority = .working
        case .finished:
            priority = (latest.unread || now.timeIntervalSince(ts) < freshDoneThreshold) ? .finished : .recent
        case .cancelled:
            priority = .recent
        }
        let isStale = priority == .recent && now.timeIntervalSince(ts) >= staleThreshold
        let rawTitle = intelligentTitle(prompt: latest.prompt, answer: latest.output, fallback: first.prompt, appName: latest.agent.displayName)
        let title = decorateWithEmoji(rawTitle, project: latest.folderName)
        let gist: String
        switch latest.status {
        case .starting, .thinking:
            gist = AgentWorkingQuips.phrase(seed: latest.id.uuidString, stepCount: latest.steps.count)
        case .working(let step):
            gist = step.isEmpty ? AgentWorkingQuips.phrase(seed: latest.id.uuidString, stepCount: latest.steps.count) : step
        case .finished:
            let trimmed = latest.output.trimmingCharacters(in: .whitespacesAndNewlines)
            gist = trimmed.isEmpty ? "Finished in \(latest.steps.count) steps." : cachedFirstSentence(runID: latest.id, text: trimmed)
        case .failed(let msg):
            gist = msg
        case .timedOut:
            gist = "Reached the time limit and stopped."
        case .cancelled:
            gist = "Stopped."
        }
        // Stable card ID across follow-up turns of the same session so selection never jumps away.
        let cardID = first.sessionID.map { "run-session:\($0)" } ?? "run:\(first.id.uuidString)"
        return AgentFeedItem(
            id: cardID,
            appName: latest.agent.displayName,
            appKey: latest.agentKey,
            modelName: latest.modelName ?? first.modelName,
            project: latest.folderName,
            branch: nil,
            title: title,
            gist: gist,
            priority: priority,
            timestamp: ts,
            isStale: isStale,
            isUnread: turns.contains(where: \.unread),
            payload: .cliRun(turns)
        )
    }

    @MainActor
    private static func makeItem(from status: AgentStatus, model: AgentsModel, now: Date) -> AgentFeedItem {
        let tier = AgentTier.of(status, now: now)
        let isGuess = model.itemState(status) == .new
        let priority: AgentFeedItem.Priority
        if tier == .needsYou || isGuess || status.state == .stopped {
            priority = .needsYou
        } else if status.state == .running {
            priority = .working
        } else if model.isNewSession(status) || now.timeIntervalSince(status.ts) < freshDoneThreshold {
            priority = .finished
        } else {
            priority = .recent
        }

        let isStale = priority == .recent && now.timeIntervalSince(status.ts) >= staleThreshold
        let project = normalizedProject(status)
        let rawTitle = cleanTitle(status.title, fallback: status.opening ?? "\(status.agent) session")
        let title = decorateWithEmoji(
            contextualSessionTitle(raw: rawTitle, summary: status.briefLine ?? status.summary, opening: status.opening, project: project),
            project: project
        )
        let gist: String
        if let q = status.question, !q.isEmpty {
            gist = firstSentence(q)
        } else if let brief = status.briefLine, !brief.isEmpty {
            gist = brief
        } else if let summary = status.summary, !summary.isEmpty {
            gist = summary
        } else if status.state == .running {
            gist = AgentWorkingQuips.phrase(seed: status.id, stepCount: status.tail.count)
        } else if !status.detail.isEmpty {
            gist = status.detail
        } else {
            gist = status.state.label
        }

        return AgentFeedItem(
            id: "status:\(status.id)",
            appName: status.agent,
            appKey: AgentConnections.key(status.agent),
            modelName: status.modelName,
            project: project,
            branch: status.branch.isEmpty ? nil : status.branch,
            title: title,
            gist: gist,
            priority: priority,
            timestamp: status.ts,
            isStale: isStale,
            isUnread: model.isNewSession(status),
            payload: .session(status)
        )
    }

    private static func normalizedProject(_ status: AgentStatus) -> String {
        if !status.project.isEmpty { return status.project }
        if let root = status.projectRoot, !root.isEmpty {
            return (root as NSString).lastPathComponent
        }
        let label = status.whereLabel
        if let dot = label.range(of: " · ") {
            return String(label[..<dot.lowerBound]).trimmingCharacters(in: .whitespaces)
        }
        return label.trimmingCharacters(in: .whitespaces)
    }

    private static func cleanTitle(_ text: String, fallback: String) -> String {
        let firstLine = text.components(separatedBy: .newlines).first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return firstLine.isEmpty ? fallback : firstLine
    }

    /// Produces a clean, contextual title from the latest prompt/answer (capitalized, concise, never a bare slug).
    private static func intelligentTitle(prompt: String, answer: String, fallback: String, appName: String) -> String {
        let candidate = cleanTitle(prompt, fallback: cleanTitle(fallback, fallback: "\(appName) session"))
        let stripped = candidate.replacingOccurrences(
            of: #"^(?:please\s+|can\s+you\s+|could\s+you\s+)"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        ).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !stripped.isEmpty else { return "\(appName) session" }
        let capitalized = stripped.prefix(1).uppercased() + stripped.dropFirst()
        if capitalized.count <= 64 { return capitalized }
        return String(capitalized.prefix(61)) + "…"
    }

    /// Replaces opaque slug titles (like `homelab-e8` or `Chat in Homelab`) with real context when available.
    private static func contextualSessionTitle(raw: String, summary: String?, opening: String?, project: String) -> String {
        let looksLikeSlug = !raw.contains(" ") && (raw.contains("-") || raw.contains("_"))
        let looksGeneric = raw.lowercased().hasPrefix("chat in ") || looksLikeSlug
        if looksGeneric {
            if let s = summary?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty,
               !s.lowercased().hasPrefix("waiting for"), !s.lowercased().hasPrefix("finished") {
                return intelligentTitle(prompt: s, answer: "", fallback: raw, appName: project)
            }
            if let o = opening?.trimmingCharacters(in: .whitespacesAndNewlines), !o.isEmpty {
                return intelligentTitle(prompt: o, answer: "", fallback: raw, appName: project)
            }
        }
        return raw
    }

    @MainActor private static var firstSentenceCache: [String: String] = [:]

    @MainActor
    private static func cachedFirstSentence(runID: UUID, text: String) -> String {
        let key = "\(runID.uuidString):\(text.count)"
        if let hit = firstSentenceCache[key] { return hit }
        let result = firstSentence(text)
        if firstSentenceCache.count >= 128 { firstSentenceCache.removeAll(keepingCapacity: true) }
        firstSentenceCache[key] = result
        return result
    }

    /// Adds a subtle contextual emoji prefix so sessions are scannable at a glance (skipped if title already starts with an emoji).
    static func decorateWithEmoji(_ title: String, project: String) -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return title }
        if let first = trimmed.unicodeScalars.first, first.properties.isEmojiPresentation || first.properties.generalCategory == .otherSymbol {
            return trimmed
        }
        let hay = (trimmed + " " + project).lowercased()
        let emoji: String
        if hay.contains("redesign") || hay.contains("design") || hay.contains("ui") || hay.contains("css") || hay.contains("layout") || hay.contains("theme") || hay.contains("pane") {
            emoji = "🎨"
        } else if hay.contains("launch") || hay.contains("release") || hay.contains("deploy") || hay.contains("ship") || hay.contains("onboard") {
            emoji = "🚀"
        } else if hay.contains("bug") || hay.contains("fix") || hay.contains("crash") || hay.contains("error") || hay.contains("debug") {
            emoji = "🐛"
        } else if hay.contains("test") || hay.contains("audit") || hay.contains("qa") || hay.contains("verify") {
            emoji = "🧪"
        } else if hay.contains("security") || hay.contains("auth") || hay.contains("token") || hay.contains("key") || hay.contains("sign") || hay.contains("permission") {
            emoji = "🔒"
        } else if hay.contains("report") || hay.contains("deck") || hay.contains("comp") || hay.contains("chart") || hay.contains("budget") || hay.contains("finance") || hay.contains("stock") {
            emoji = "📊"
        } else if hay.contains("website") || hay.contains("site") || hay.contains("web") || hay.contains("landing") || hay.contains("store") {
            emoji = "🌐"
        } else if hay.contains("mac") || hay.contains("xcode") || hay.contains("build") || hay.contains("disk") || hay.contains("homelab") || hay.contains("server") || hay.contains("docker") {
            emoji = "🖥️"
        } else if hay.contains("mail") || hay.contains("email") || hay.contains("inbox") || hay.contains("promo") {
            emoji = "📧"
        } else if hay.contains("calendar") || hay.contains("agenda") || hay.contains("schedule") || hay.contains("meeting") {
            emoji = "📅"
        } else if hay.contains("power apps") || hay.contains("sharepoint") || hay.contains("automat") || hay.contains("workflow") {
            emoji = "⚡"
        } else if hay.contains("refactor") || hay.contains("clean") || hay.contains("hygiene") || hay.contains("polish") {
            emoji = "✨"
        } else if hay.contains("agent") || hay.contains("claude") || hay.contains("codex") || hay.contains("t3") || hay.contains("ai") {
            emoji = "🤖"
        } else {
            emoji = "💬"
        }
        return "\(emoji) \(trimmed)"
    }

    private static func firstSentence(_ text: String) -> String {
        let compact = text
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: "  ", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if compact.count <= 140 { return compact }
        return String(compact.prefix(137)) + "…"
    }
}

/// Distills a multi-paragraph agent reply into a scannable 1-line summary headline + optional closing-status pill
/// (paying special attention to the closing sentence where agents report builds, tests, commits, and relaunches).
public enum AgentAnswerHeadline {
    public struct Distilled: Equatable, Sendable {
        public var headline: String
        public var outcomeTag: String?
    }

    public static func distill(_ raw: String, fallbackSummary: String? = nil) -> Distilled? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        // Only add a summary headline when the answer is longer than a short one-liner.
        guard trimmed.count > 160 || trimmed.contains("\n") else { return nil }

        let paragraphs = trimmed
            .components(separatedBy: "\n\n")
            .map { cleanMarkdown($0) }
            .filter { !$0.isEmpty }
        guard !paragraphs.isEmpty else { return nil }

        let lastPara = paragraphs.last ?? ""
        let lastSentence = closingSentence(of: lastPara)
        let outcome = outcomeBadge(from: lastSentence + " " + lastPara)

        // Prefer a model-written summary if present and specific; otherwise combine the opening action with the closing status.
        let lead: String
        if let s = fallbackSummary?.trimmingCharacters(in: .whitespacesAndNewlines),
           !s.isEmpty,
           !s.lowercased().hasPrefix("waiting for"),
           !s.lowercased().hasPrefix("answered the user"),
           !s.lowercased().hasPrefix("finished") {
            lead = s
        } else {
            let first = openingSentence(of: paragraphs[0])
            if paragraphs.count > 1, !lastSentence.isEmpty, lastSentence != first, hasActionSignal(lastSentence) {
                let shortFirst = clip(first, max: 68)
                let shortLast = clip(lastSentence, max: 72)
                lead = "\(shortFirst) — \(shortLast)"
            } else {
                lead = clip(first, max: 120)
            }
        }
        return Distilled(headline: lead, outcomeTag: outcome)
    }

    /// Clean single-paragraph preview text for collapsed timeline bubbles (strips raw Markdown & file:// URLs).
    public static func cleanPreview(_ raw: String) -> String {
        cleanMarkdown(raw)
    }

    /// Semantic label describing what an earlier assistant bubble did (Question, Fix applied, Building & testing, Plan, etc.).
    public static func turnBadge(for raw: String, stepCount: Int) -> (icon: String, label: String) {
        let cleaned = cleanMarkdown(raw)
        let l = cleaned.lowercased()
        if l.contains("failed") || l.contains("couldn't finish") || l.contains("blocked") || l.contains("error:") {
            return ("exclamationmark.triangle.fill", "Hit a snag")
        }
        if l.hasSuffix("?") || l.contains("want me to") || l.contains("would you like") || l.contains("should i ") || l.contains("say the word") {
            return ("questionmark.circle.fill", "Asked a question")
        }
        if l.contains("rebuilt") || l.contains("relaunched") || l.contains("committed") || l.contains("build succeeded") || l.contains("tests passed") {
            return ("checkmark.seal.fill", "Shipped & verified")
        }
        if l.contains("rebuilding") || l.contains("relaunching") || l.contains("running tests") || l.contains("re-running") || l.contains("building now") {
            return ("gearshape.2.fill", "Building & testing")
        }
        if l.contains("fixed ") || l.contains("fix ") || l.contains("culprit") || l.contains("moved the") || l.contains("resolved") {
            return ("wrench.and.screwdriver.fill", "Applied a fix")
        }
        if l.contains("here's how i'd design") || l.contains("proposal") || l.contains("plan") || l.contains("recommend") || l.contains("option") {
            return ("signpost.right.fill", "Proposed approach")
        }
        if stepCount >= 4 {
            return ("sparkles", "Worked through changes")
        }
        return ("text.bubble.fill", "Answered")
    }

    private static func cleanMarkdown(_ text: String) -> String {
        text
            .replacingOccurrences(of: #"\[([^\]]+)\]\([^\)]+\)"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: "**", with: "")
            .replacingOccurrences(of: "*", with: "")
            .replacingOccurrences(of: "`", with: "")
            .replacingOccurrences(of: #"^#+\s*"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "\n", with: " ")
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func openingSentence(of text: String) -> String {
        for sep in [". ", "! ", "? ", " — ", ": "] {
            if let r = text.range(of: sep), text.distance(from: text.startIndex, to: r.lowerBound) >= 18 {
                return String(text[..<r.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return text
    }

    private static func closingSentence(of text: String) -> String {
        let parts = text
            .replacingOccurrences(of: "! ", with: ". ")
            .replacingOccurrences(of: "? ", with: ". ")
            .components(separatedBy: ". ")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { $0.count >= 8 }
        return parts.last ?? text
    }

    private static func hasActionSignal(_ s: String) -> Bool {
        let l = s.lowercased()
        let signals = ["rebuilt", "relaunch", "reinstall", "running tests", "tests pass", "build succeeded",
                       "committed", "deployed", "installed", "ready to test", "fixed", "updated", "pushed", "failed", "blocked"]
        return signals.contains { l.contains($0) }
    }

    private static func outcomeBadge(from text: String) -> String? {
        let l = text.lowercased()
        if l.contains("relaunch") || l.contains("reinstall") {
            if l.contains("running") || l.contains("relaunching") || l.contains("reinstalling") || l.contains("now!") {
                return "Rebuilding & relaunching"
            }
            return "Rebuilt & relaunched"
        }
        if l.contains("running tests") || l.contains("building now") || l.contains("committing now") {
            return "Building & testing…"
        }
        if l.contains("tests passed") || l.contains("build succeeded") {
            return l.contains("committed") ? "Tested & committed" : "Build & tests passed"
        }
        if l.contains("committed") { return "Committed" }
        if l.contains("failed") || l.contains("blocked") { return "Needs attention" }
        return nil
    }

    private static func clip(_ s: String, max: Int) -> String {
        s.count <= max ? s : String(s.prefix(max - 1)).trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}
