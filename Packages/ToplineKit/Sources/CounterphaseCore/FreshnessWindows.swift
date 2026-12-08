// The freshness windows as one value, so a config file can change them. `standard` is the prototype's
// (tools/nc/nclib/tiers.py) and the golden tests run on it.

import Foundation

public struct FreshnessWindows: Sendable, Hashable, Codable {
    /// Unseen mail that matters is New for this long (seconds).
    public var new: Int
    /// Mail that matters is Recent for this long; held mail older than this is "Older than a week".
    public var recent: Int
    /// An open request stays in Still to do for this long.
    public var todo: Int
    /// A reminder overdue by up to this long still counts as due now.
    public var overdue: Int

    public init(new: Int, recent: Int, todo: Int, overdue: Int) {
        self.new = new; self.recent = recent; self.todo = todo; self.overdue = overdue
    }

    public static let standard = FreshnessWindows(new: Freshness.newWindow, recent: Freshness.recentWindow,
                                                  todo: Freshness.todoWindow, overdue: Freshness.overdueWindow)
}
