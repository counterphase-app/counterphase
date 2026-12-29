// The coding agents Settings → Agents can watch, and the grant for each (moved here from onboarding on 3 December
// 2026, when the agents step left first run).

import Foundation

/// The sources "Watch your coding agents" offers: the same grants as Settings → Agents.
public enum WatchedAgent: String, Sendable, Hashable, CaseIterable, Identifiable {
    case claudeCode, codex, t3Code, dropFolder

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .t3Code: "T3 Code"
        case .dropFolder: "Drop folder"
        }
    }

    public var symbol: String {
        switch self {
        case .claudeCode: "asterisk"
        case .codex: "chevron.left.forwardslash.chevron.right"
        case .t3Code: "rectangle.split.3x1"
        case .dropFolder: "tray.and.arrow.down"
        }
    }

    /// Where the agent keeps its state, under the home folder; nil for the drop folder, which is the owner's choice.
    public var folder: String? {
        switch self {
        case .claudeCode: ".claude"
        case .codex: ".codex"
        case .t3Code: ".t3/userdata"
        case .dropFolder: nil
        }
    }

    /// What Counterphase reads there, said on hover (as in Settings → Agents).
    public var help: String {
        switch self {
        case .claudeCode: "Reads ~/.claude/sessions (idle or busy) and, from each session's log, only the branch, a custom title and whether the last reply stopped at a tool step. Message text is skipped as it is read."
        case .codex: "The Codex app and command line share ~/.codex. Reads thread titles, folders, branches and turn states; never prompts or transcripts."
        case .t3Code: "Choose T3 Code's userdata folder (~/.t3/userdata). Opens its state read-only: run states, pending requests, branches, linked pull requests and titles."
        case .dropFolder: "Any agent or hook can append one JSON line per update to a .jsonl file here: state, time and a line. Needed for Claude Code and Codex approvals."
        }
    }
}

extension AgentSourceSettings {
    /// The grant for one watched agent.
    public subscript(agent: WatchedAgent) -> GrantedPath? {
        get {
            switch agent {
            case .claudeCode: claude
            case .codex: codex
            case .t3Code: t3
            case .dropFolder: dropFolder
            }
        }
        set {
            switch agent {
            case .claudeCode: claude = newValue
            case .codex: codex = newValue
            case .t3Code: t3 = newValue
            case .dropFolder: dropFolder = newValue
            }
        }
    }
}

