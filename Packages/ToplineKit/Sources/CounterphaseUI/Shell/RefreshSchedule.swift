// Manual refresh (3 December 2026; Marc: "for stuff like the feed, users are used to pull to refresh. On the Mac app
// maybe we should offer a manual refresh button?"). Feeds and Mail each have an arrow.clockwise button beside their
// search field that spins while fetching, and ⌘R (⇧⌘R stays Sync Now for everything). The status bar says when the
// tab last updated and when it checks next ("Updated 2 min ago · next in 13 min"); the schedule in words is on hover.
// Pull to refresh is not offered: macOS scroll views have no overscroll refresh gesture, and faking one needs an
// NSScrollView subclass or event monitoring (see MEMORY.md, 3 December 2026).

import SwiftUI
import CounterphaseMail

/// When a tab last updated and when it checks next, from the runtime. Nil dates: not known (fixtures, tests).
public struct RefreshSchedule: Sendable, Equatable {
    public var updated: Date?
    public var next: Date?

    public init(updated: Date? = nil, next: Date? = nil) { self.updated = updated; self.next = next }

    /// Known once the runtime has said anything; fixtures and previews show no schedule.
    public var isKnown: Bool { updated != nil || next != nil }

    /// "Updated 2 min ago · next in 13 min". While a fetch runs, `running` ("Checking feeds…") stands first.
    public func line(now: Date, running: String? = nil) -> String {
        var parts: [String] = []
        if let running { parts.append(running) } else if let updated { parts.append("Updated " + Self.ago(now.timeIntervalSince(updated))) }
        else { parts.append("Not updated yet") }
        if running == nil, let next { parts.append("next " + Self.until(next.timeIntervalSince(now))) }
        return parts.joined(separator: " · ")
    }

    /// "just now", "1 min ago", "2 h ago", "3 days ago". Whole units, rounded down.
    static func ago(_ seconds: TimeInterval) -> String {
        let s = max(0, seconds)
        if s < 60 { return "just now" }
        let min = Int(s / 60)
        if min < 60 { return "\(min) min ago" }
        let h = min / 60
        if h < 24 { return "\(h) h ago" }
        let d = h / 24
        return d == 1 ? "yesterday" : "\(d) days ago"
    }

    /// "in 13 min" (rounded up, so the last minute reads "in 1 min"), "in under a minute", "any moment" when overdue.
    static func until(_ seconds: TimeInterval) -> String {
        if seconds <= 0 { return "any moment" }
        if seconds < 60 { return "in under a minute" }
        let min = Int((seconds / 60).rounded(.up))
        if min < 60 { return "in \(min) min" }
        return "in \(Int((Double(min) / 60).rounded())) h"
    }
}

/// The schedule in plain words, for the status bar's hover. Built from the timers in the code, so it stays true.
public enum RefreshCopy {
    static func minutes(_ d: Duration) -> Int { Int(d.components.seconds / 60) }

    /// "Feeds are checked every 15 minutes and fetched when 30 minutes old; you can refresh any time with ⌘R."
    public static var feeds: String {
        "Feeds are checked every \(minutes(LiveMailTiming.fullSync)) minutes and fetched when \(Int(FeedRefresher.defaultInterval / 60)) minutes old; "
            + "you can refresh any time with ⌘R."
    }

    /// Mail: live where the server allows it, polled where not, every folder on the full sync.
    public static var mail: String {
        "New mail arrives as your server sends it, or every \(minutes(LiveMailTiming.pollActive)) minutes where it can't; "
            + "every folder is checked every \(minutes(LiveMailTiming.fullSync)) minutes and when you come back to the window. "
            + "You can sync any time with ⌘R."
    }
}

/// The arrow.clockwise beside a list's search field: spins while fetching, ⌘R does the same.
struct RefreshButton: View {
    @Environment(\.apPalette) private var p
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hover = false
    var spinning: Bool
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.clockwise")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(spinning ? p.ink : hover ? p.ink : p.dim)
                .symbolEffect(.rotate, options: .repeat(.continuous), isActive: spinning && !reduceMotion)
                .frame(width: 28, height: 28)
                .background(Circle().fill(hover ? p.card2 : p.card))
                .overlay(Circle().strokeBorder(p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(spinning)
        .onHover { hover = $0 }
        .help(help)
        .accessibilityLabel(Text(spinning ? "Refreshing" : help))
    }
}
