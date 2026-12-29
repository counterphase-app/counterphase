// Whether "Hand to agent" shows at all (Marc, 3 December 2026: "for users that don't have agents set up will they see
// the hand over to agent button"). One pure rule, so the pill, the menus, the Focus toolbar, the newsletter overflow,
// ⇧A, Send to Agent… (⇧⌘K) and the sheet's target list all agree. The app detection is cached by `KnowledgeCenter`
// (at launch and when the app becomes active), never asked per row.

import Foundation

/// Legacy three-way visibility enum kept for decoding pre-opt-in settings. Hand to agent is now a boolean opt-in
/// (`KnowledgeSettings.handoverEnabled`), off by default for new installs.
public enum HandoverVisibility: String, Codable, Sendable, Hashable, CaseIterable, Identifiable {
    case automatic, on, off

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .automatic: "Automatic"
        case .on: "On"
        case .off: "Off"
        }
    }
}

/// What decides whether the verb shows, and which agents the sheet offers.
public struct HandoverAvailability: Sendable, Hashable {
    /// Agent apps found on this Mac, in `HandoverTarget.allCases` order.
    public var installed: [HandoverTarget]
    /// A Hand-overs folder was chosen in Settings → Knowledge.
    public var hasFolder: Bool
    /// Something was handed over or sent to an agent before.
    public var usedBefore: Bool
    /// A personal agent is connected to Send to agent (Hermes over its Runs API).
    public var personalAgents: Bool
    /// An assistant without an API (a ChatGPT dot) is set up: hand-overs to it are copied for pasting.
    public var pasteAgent: Bool
    /// Opt-in setting (owner, 6 December 2026): off by default for new installs.
    public var enabled: Bool
    public var setting: HandoverVisibility

    public init(installed: [HandoverTarget] = [], hasFolder: Bool = false, usedBefore: Bool = false, personalAgents: Bool = false,
                pasteAgent: Bool = false, enabled: Bool? = nil, setting: HandoverVisibility = .off) {
        self.installed = installed; self.hasFolder = hasFolder; self.usedBefore = usedBefore
        self.personalAgents = personalAgents; self.pasteAgent = pasteAgent
        let isOn = enabled ?? (setting == .on)
        self.enabled = isOn
        self.setting = isOn ? .on : .off
    }

    /// Off by default.
    public static let none = HandoverAvailability()

    /// The verb shows only when the user has opted in (or was migrated from an existing install with hand-over history).
    public var shows: Bool { enabled }

    /// Calm status note for Settings → Agents.
    public var reason: String {
        guard enabled else { return "Off. Messaging agents with your own text still works." }
        if let first = installed.first {
            let names = installed.map(\.label)
            return names.count == 1 ? "\(first.label) is on this Mac." : "\(ListFormatter.localizedString(byJoining: names)) are on this Mac."
        }
        if personalAgents || pasteAgent { return "A personal agent is connected." }
        if hasFolder { return "You chose a Hand-overs folder." }
        if usedBefore { return "You have handed items over before." }
        return "No agent app was found on this Mac."
    }

    // MARK: Detection

    /// The apps that stand for each target, by bundle identifier (checked on this Mac, 3 December 2026, with
    /// `mdls -name kMDItemCFBundleIdentifier`). Terminal alone never counts.
    public static func bundleIDs(_ target: HandoverTarget) -> [String] {
        switch target {
        // Claude Code only by its own evidence: the CLI's link handler, which appears once Claude Code has run
        // interactively. The Claude chat app alone is Claude, not Claude Code (9 December 2026: installing only Claude
        // Desktop offered both).
        case .claudeCode: ["com.anthropic.claude-code-url-handler"]
        case .claude: ["com.anthropic.claudefordesktop"]
        case .codex: ["com.openai.codex"]
        case .t3Code: ["com.t3tools.t3code"]
        case .other, .clipboard, .chatgpt: []        // ChatGPT on this Mac alone does not mean a dot is set up
        }
    }

    /// The links whose handler means the target is here. Claude Code's desktop Code tab (`claude://code/new`) is
    /// served by the Claude chat app, so only its CLI link counts; delivery still tries both (`HandoverLinks.plan`).
    public static func detectionLinks(_ target: HandoverTarget) -> [HandoverLinkKind] {
        target == .claudeCode ? [.claudeCLI] : HandoverLinks.plan(target)
    }

    /// The agent apps on this Mac: an app with one of the target's bundle ids, a handler for one of its own links, or
    /// (`cli`) other evidence of a command-line agent, such as Claude Code's `~/.claude/projects` sessions.
    public static func detect(hasApp: (String) -> Bool, handler: (URL) -> URL? = { _ in nil },
                              cli: (HandoverTarget) -> Bool = { _ in false }) -> [HandoverTarget] {
        HandoverTarget.allCases.filter { t in
            bundleIDs(t).contains(where: hasApp) || detectionLinks(t).contains { handler($0.probe) != nil } || cli(t)
        }
    }

    // MARK: The sheet

    /// The installed agents in their usual order, then the agent folder and the clipboard. Never an app that is not here.
    /// A set-up assistant without an API (`paste`) comes after the apps.
    public static func sheetTargets(installed: [HandoverTarget], paste: Bool = false) -> [HandoverTarget] {
        HandoverTarget.allCases.filter { installed.contains($0) && !HandoverLinks.plan($0).isEmpty } + (paste ? [.chatgpt] : [])
            + [.other, .clipboard]
    }

    public var sheetTargets: [HandoverTarget] { Self.sheetTargets(installed: installed, paste: pasteAgent) }

    /// The remembered choice while it is still offered, else the first installed agent, else the agent folder.
    public static func defaultTarget(remembered: HandoverTarget?, installed: [HandoverTarget], paste: Bool = false) -> HandoverTarget {
        let offered = sheetTargets(installed: installed, paste: paste)
        if let remembered, offered.contains(remembered) { return remembered }
        return offered.first ?? .other
    }
}
