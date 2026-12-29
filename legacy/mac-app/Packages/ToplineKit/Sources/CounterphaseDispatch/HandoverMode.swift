// Per-agent hand-over execution mode (docs/proposals/2026-12-06-prompt-injection-plan.md, slice D):
// read-only, propose-only (the default) or full. Carried into every packet's Rules header, Hermes standing
// instructions (including prompt-only requests), deep-link pointer prompts, and CLI launch commands.

import Foundation

public enum HandoverMode: String, Codable, Sendable, Hashable, CaseIterable, Identifiable {
    case readOnly = "read_only"
    case proposeOnly = "propose_only"
    case full = "full"

    public static let `default`: HandoverMode = .proposeOnly

    public var id: String { rawValue }

    /// Short UI label.
    public var label: String {
        switch self {
        case .readOnly: "Read-only"
        case .proposeOnly: "Propose only"
        case .full: "Full"
        }
    }

    /// Lowercase token written into packets, instructions and pointer prompts.
    public var packetLabel: String {
        switch self {
        case .readOnly: "read-only"
        case .proposeOnly: "propose-only"
        case .full: "full"
        }
    }

    /// Calm hover explanation for Settings and the composer.
    public var help: String {
        switch self {
        case .readOnly:
            "Read and summarise from the packet only. No edits, commands, network requests, extra files or opening links."
        case .proposeOnly:
            "Prepare and propose only without acting. No commands, network requests, extra files or opening links."
        case .full:
            "May act on your request, while still treating the untrusted block as data only."
        }
    }

    /// Hover explanation for the mode setting itself.
    public static let settingHelp = "How much freedom this agent is asked to take when you hand it an item. Propose only is the default; carried into launch commands where supported."
}
