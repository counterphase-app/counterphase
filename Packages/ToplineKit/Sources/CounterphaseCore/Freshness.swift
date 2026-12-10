// How fresh a thing is, so a feed stays short: new first, then recent, then one line for the rest.
// Port of tools/nc/nclib/tiers.py. Seen means the mailbox says \Seen or the item was opened in Counterphase;
// being shown does not count.

import Foundation

public enum Freshness {
    public static let day = 86400
    public static let newWindow = 2 * day
    public static let recentWindow = 7 * day
    public static let todoWindow = 30 * day
    public static let overdueWindow = 14 * day
    static let request = ["Waiting for your reply", "Asks you to act"]

    /// Automated replies and out-of-office acknowledgements are never an open "Still to do" request.
    static let autoReplySubjectPrefixes = [
        "automatic reply:", "auto-reply:", "auto reply:", "autoreply:",
        "out of office:", "réponse automatique", "automatische antwort",
    ]

    public static func isAutoReplySubject(_ subject: String) -> Bool {
        let s = subject.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return autoReplySubjectPrefixes.contains { s.hasPrefix($0) }
    }

    public static func isRequest(why: String, replied: Bool, subject: String = "") -> Bool {
        guard !replied, !isAutoReplySubject(subject) else { return false }
        return request.contains { why.pyStartsWith($0) }
    }

    /// (tier, todo). `todo` marks an open request or a pin, reachable from the Still to do line whatever its age.
    public static func mail(id: Int64, ts: Timestamp, unread: Bool, matters: Bool, pinned: Bool, why: String, replied: Bool,
                            subject: String = "", now: Timestamp, opened: Set<Int64> = [],
                            windows w: FreshnessWindows = .standard) -> (Tier, Bool) {
        let age = now - ts
        let todo = pinned || (isRequest(why: why, replied: replied, subject: subject) && age < w.todo)
        if !matters { return (age < w.recent ? .held : .heldOld, false) }
        let seen = !unread || opened.contains(id)
        if !seen && age < w.new { return (.new, todo) }
        if age < w.recent { return (.recent, todo) }
        return (.earlier, todo)
    }

    public static func mail(_ it: MailItem, now: Timestamp, opened: Set<Int64> = [], windows: FreshnessWindows = .standard) -> (Tier, Bool) {
        mail(id: it.id, ts: it.ts, unread: it.unread, matters: it.matters, pinned: it.pinned, why: it.why, replied: it.replied,
             subject: it.subject, now: now, opened: opened, windows: windows)
    }

    /// new: due today or overdue up to two weeks. recent: due in the next week. earlier: long overdue, or on top
    /// only for priority or being newly added. held: the rest.
    public static func reminder(matters: Bool, rank: Int, due: Timestamp?, now: Timestamp, windows: FreshnessWindows = .standard) -> Tier {
        if !matters { return .held }
        if rank <= 1 && (due == nil || now - due! <= windows.overdue) { return .new }
        if rank == 2 { return .recent }
        return .earlier
    }

    public static func reminder(_ it: ReminderItem, now: Timestamp, windows: FreshnessWindows = .standard) -> Tier {
        reminder(matters: it.matters, rank: it.rank, due: it.due, now: now, windows: windows)
    }
}

/// What "handled" means for a mail (owner, 2 December 2026; reaffirmed 6 December 2026): you replied to it. A handled
/// mail leaves the urgent sections at once (Matters now, Still relevant, Still to do and the Brief's Needs you, so
/// their counts drop) and waits in Earlier, still in the inbox and one click away — never vanishing from the list.
/// A pin is the reader's own choice: a pinned mail stays in Still to do as a pin, and only there. A saved draft is not
/// a reply. Applied after the tiers, on the store's items and on the screen's optimistic copy alike, so both read the
/// same.
public enum MailHandled {
    public static func apply(_ it: inout MailItem) {
        guard it.replied else { return }
        it.todo = it.pinned
        if it.tier == .new || it.tier == .recent { it.tier = .earlier }
    }

    public static func applied(_ it: MailItem) -> MailItem {
        var m = it
        apply(&m)
        return m
    }
}

/// Canonical conversation root ID derived from References / In-Reply-To / Message-ID headers.
/// Shared by `CounterphaseStore` (indexed `message.root`) and `CounterphaseUI` (`MailThreads`).
public enum ConversationRoot {
    public static func compute(mid: String, inReplyTo: String, refs: String) -> String? {
        func ids(_ s: String) -> [String] {
            s.split(whereSeparator: { $0.isWhitespace || $0 == "," }).map {
                $0.trimmingCharacters(in: CharacterSet(charactersIn: "<>")).lowercased()
            }.filter { $0.contains("@") && !$0.hasPrefix("nomid:") }
        }
        return ids(refs).first ?? ids(inReplyTo).first ?? ids(mid).first
    }
}
