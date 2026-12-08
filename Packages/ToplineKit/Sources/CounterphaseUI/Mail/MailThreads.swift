// R2-A: mail from the same sender with the same subject within a day shows as one card ("2 updates · 15:19").
// Pure, so the feed and the tests share it.

import Foundation
import CounterphaseCore

public enum MailThreads {
    /// Mail closer together than this, same sender and same normalised subject, joins one card.
    public static let window: Timestamp = 24 * 3600

    /// The subject without reply and forward prefixes, bracketed tags, case and extra spaces:
    /// "RE: Fwd: [Case 12] Update on your file" → "update on your file".
    public static func normalisedSubject(_ subject: String) -> String {
        var s = subject.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefixes = ["re:", "fw:", "fwd:", "aw:", "wg:", "sv:", "tr:", "réf:"]
        var changed = true
        while changed {
            changed = false
            if s.hasPrefix("["), let close = s.firstIndex(of: "]") {
                s = String(s[s.index(after: close)...]).trimmingCharacters(in: .whitespaces)
                changed = true
            }
            let lower = s.lowercased()
            for p in prefixes where lower.hasPrefix(p) {
                s = String(s.dropFirst(p.count)).trimmingCharacters(in: .whitespaces)
                changed = true
                break
            }
        }
        return s.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Who sent it, for grouping: the address when there is one, else the name.
    public static func senderKey(_ item: MailItem) -> String {
        (item.addr.isEmpty ? item.from : item.addr).lowercased()
    }

    /// One card per run of related mail. `lead` is the newest; `earlier` the rest, newest first.
    public struct Cluster: Equatable, Sendable {
        public var lead: MailItem
        public var earlier: [MailItem]
        public var all: [MailItem] { [lead] + earlier }
    }

    /// Mail in one conversation (by Message-ID references) joins within this long.
    public static let conversationWindow: Timestamp = 30 * 24 * 3600

    /// The conversation a message belongs to: delegates to `ConversationRoot.compute` in `CounterphaseCore`.
    public static func conversationRoot(mid: String, inReplyTo: String, refs: String) -> String? {
        ConversationRoot.compute(mid: mid, inReplyTo: inReplyTo, refs: refs)
    }

    private struct AccountKey: Hashable {
        let account: String
        let key: String
    }

    /// Groups mail into clusters, within each account, keeping the order of the leads as given (pinned first, then newest, as the store sorts).
    /// A mail joins a cluster when it is in the same conversation (`conversations`, by Message-ID references, within
    /// 30 days) or shares sender and normalised subject with it within `window` of the cluster's newest mail. Mail with
    /// an empty normalised subject never groups by subject.
    public static func clusters(_ items: [MailItem], conversations: [Int64: String] = [:]) -> [Cluster] {
        var order: [Int64] = []
        var byLead: [Int64: Cluster] = [:]
        var open: [AccountKey: Int64] = [:]   // key → lead id
        var openConversation: [AccountKey: Int64] = [:]
        for it in items.sorted(by: { $0.ts != $1.ts ? $0.ts > $1.ts : $0.id > $1.id }) {
            let subject = normalisedSubject(it.subject)
            let key = AccountKey(account: it.account, key: senderKey(it) + "\u{1F}" + subject)
            let conversation = conversations[it.id].map { AccountKey(account: it.account, key: $0) }
            if let conversation, let lead = openConversation[conversation], var c = byLead[lead], c.lead.ts - it.ts <= conversationWindow {
                c.earlier.append(it)
                byLead[lead] = c
                if !subject.isEmpty, open[key] == nil { open[key] = lead }
                continue
            }
            if !subject.isEmpty, subject != "(no subject)", let lead = open[key], var c = byLead[lead], c.lead.ts - it.ts <= window {
                c.earlier.append(it)
                byLead[lead] = c
                if let conversation, openConversation[conversation] == nil { openConversation[conversation] = lead }
                continue
            }
            open[key] = it.id
            if let conversation { openConversation[conversation] = it.id }
            byLead[it.id] = Cluster(lead: it, earlier: [])
            order.append(it.id)
        }
        // Keep the caller's order of leads.
        let position = Dictionary(uniqueKeysWithValues: items.enumerated().map { ($1.id, $0) })
        return order.compactMap { byLead[$0] }.sorted { (position[$0.lead.id] ?? 0) < (position[$1.lead.id] ?? 0) }
    }

    /// A first name for the participants line: "Patricia" for "Patricia Gómez", "sam" for "sam@example.com".
    public static func shortName(_ from: String) -> String {
        let t = from.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.contains("@"), !t.contains(" ") { return String(t.split(separator: "@").first ?? Substring(t)) }
        if let comma = t.firstIndex(of: ","), t.split(separator: ",").count == 2 {   // "Gómez, Patricia"
            let given = t[t.index(after: comma)...].trimmingCharacters(in: .whitespaces)
            if !given.isEmpty { return String(given.split(separator: " ").first ?? Substring(given)) }
        }
        return String(t.split(separator: " ").first ?? Substring(t))
    }

    /// Who is in a conversation, oldest first: "Patricia, you, Laura". "you" follows a message you replied to. At most
    /// `limit` names, then "+N".
    public static func participants(_ items: [MailItem], limit: Int = 3) -> [String] {
        var names: [String] = []
        for it in items.sorted(by: { $0.ts != $1.ts ? $0.ts < $1.ts : $0.id < $1.id }) {
            if it.mine {
                if !names.contains("you") { names.append("you") }
            } else {
                let n = shortName(it.from)
                if !n.isEmpty, !names.contains(n) { names.append(n) }
                if it.replied, !names.contains("you") { names.append("you") }
            }
        }
        guard names.count > limit else { return names }
        return Array(names.prefix(limit)) + ["+\(names.count - limit)"]
    }

    /// "Patricia, you, Sam · 3" for a conversation with more than one voice; nil for one sender's run of updates.
    public static func participantsLine(_ items: [MailItem]) -> String? {
        let names = participants(items)
        guard items.count > 1, names.count > 1 else { return nil }
        return names.joined(separator: ", ") + " · \(items.count)"
    }

    /// The callout's text for a conversation: each message that has an AI summary, in order, ending with the newest.
    /// Never dumps raw truncated snippets of the owner's own sent messages on top of the latest reply's summary.
    public static func conversationSummary(_ items: [MailItem]) -> String? {
        guard items.count > 1 else { return nil }
        let ordered = items.sorted { $0.ts != $1.ts ? $0.ts < $1.ts : $0.id < $1.id }
        let lines = ordered.compactMap { it -> String? in
            let gist = it.summary.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !gist.isEmpty else { return nil }
            let label = it.mine ? "You" : shortName(it.from)
            return label + ": " + gist
        }
        guard lines.count > 1 else { return nil }
        return lines.joined(separator: "\n")
    }

    /// "2 updates · 15:19": how many mails the card stands for, and the newest one's time.
    /// A conversation with more than one voice reads "Patricia, you, Sam · 3" instead.
    public static func updatesLabel(_ cluster: Cluster, clock: MailClock) -> String {
        participantsLine(cluster.all) ?? "\(cluster.all.count) updates · " + clock.short(cluster.lead.ts)
    }
}
