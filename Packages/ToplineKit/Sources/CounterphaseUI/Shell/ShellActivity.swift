// The processing indicator (Marc, 2 December 2026): whenever mail, reminders, feeds or posts are being fetched or
// processed (sync, sorting, summaries), small WorkingDots sit in the sidebar beside the section being worked on, and
// hovering names the work ("Sorting 3 new emails", "Summarising 2"). Idle, it takes no space; with Reduce Motion the
// dots are still.

import Foundation
import Observation

/// What is being worked on, per sidebar section. Each piece of work has a key, so a later update replaces the text
/// ("Summarising 3" → "Summarising 2") and ending it removes only that piece.
@MainActor @Observable
public final class ShellActivity {
    private var work: [ShellTab: [(key: String, text: String)]] = [:]

    public init() {}

    /// Starts, updates (same key) or, with nil, ends a piece of work beside `tab`.
    public func set(_ tab: ShellTab, _ key: String, _ text: String?) {
        var list = work[tab] ?? []
        if let text {
            if let at = list.firstIndex(where: { $0.key == key }) {
                guard list[at].text != text else { return }
                list[at].text = text
            } else {
                list.append((key, text))
            }
        } else {
            guard let at = list.firstIndex(where: { $0.key == key }) else { return }
            list.remove(at: at)
        }
        work[tab] = list.isEmpty ? nil : list
    }

    /// The hover text beside `tab`, or nil when nothing is happening there.
    public func label(for tab: ShellTab) -> String? {
        guard let list = work[tab], !list.isEmpty else { return nil }
        return list.map(\.text).joined(separator: " · ")
    }

    public var isIdle: Bool { work.isEmpty }
}

/// The indicator's words: plain, short, British English.
public enum ActivityText {
    public static let checkingMail = "Checking for new mail"
    public static let checkingReminders = "Checking reminders"
    public static let fetchingFeeds = "Fetching feeds"
    public static let fetchingPosts = "Fetching posts"
    public static let readingAgentPosts = "Reading agent posts"
    public static let sortingAgentUpdates = "Sorting agent updates"
    public static let summarisingAgentWork = "Summarising agent work"
    public static let researching = "Researching topics"

    /// "Sorting 1 new email", "Sorting 3 new emails".
    public static func sorting(_ n: Int) -> String { n == 1 ? "Sorting 1 new email" : "Sorting \(n) new emails" }

    /// "Summarising 2".
    public static func summarising(_ n: Int) -> String { "Summarising \(n)" }
    public static let summarisingPosts = "Summarising new posts"
    public static let choosingForYou = "Choosing what is for you"
}
