// Noise cancellation for Telegram messages (owner decision, 2 December 2026): a message shows only when it is from a
// priority contact, or is important. Priority contacts are the list the reader keeps (Settings → Feeds → Telegram
// messages, or "Always show messages from …" on a message) plus, when allowed, people the reader replied to in the
// last 30 days. Important: a direct question, a mention or reply in a group, something time-sensitive — by rules,
// then the sorting model when unsure (a direct message with nothing either way, a question to a whole group). A bot is an agent: the agent rule decides (CounterphaseCore/NoiseFilter.swift).
// Everything else is held quietly and only counted.

import Foundation
import CounterphaseCore

public struct TelegramPriorityContact: Codable, Sendable, Hashable, Identifiable {
    public var userID: Int64
    public var name: String
    public var id: Int64 { userID }
    public init(userID: Int64, name: String) { self.userID = userID; self.name = name }
}

/// Settings → Feeds → Telegram messages: who always shows.
public struct TelegramNoiseSettings: Codable, Sendable, Hashable {
    public static let key = "telegram.priority"
    public var contacts: [TelegramPriorityContact] = []
    /// Also show people the reader replied to recently.
    public var recentReplies = true
    public init(contacts: [TelegramPriorityContact] = [], recentReplies: Bool = true) {
        self.contacts = contacts; self.recentReplies = recentReplies
    }

    public var ids: Set<Int64> { Set(contacts.map(\.userID)) }
    public func contains(_ userID: Int64) -> Bool { contacts.contains { $0.userID == userID } }

    public mutating func add(userID: Int64, name: String) {
        guard !contains(userID) else { return }
        contacts.append(TelegramPriorityContact(userID: userID, name: name))
        contacts.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    public mutating func remove(_ userID: Int64) { contacts.removeAll { $0.userID == userID } }
}

public enum TelegramNoise {
    /// "Recently" for replies.
    public static let recentWindow: TimeInterval = 30 * 86_400

    /// The key a model verdict is kept under.
    public static func key(_ m: TelegramMessage) -> String { "\(m.chatID):\(m.id)" }

    /// The reader wrote in this chat within the window.
    public static func repliedRecently(_ list: [TelegramMessage], now: Date) -> Bool {
        list.contains { $0.outgoing && now.timeIntervalSince($0.date) <= recentWindow }
    }

    static let timeWords = ["today", "tonight", "tomorrow", "this morning", "this afternoon", "this evening", "asap", "urgent",
                            "right now", "in an hour", "in 10 minutes", "in ten minutes", "deadline", "before noon", "by noon",
                            "running late", "on my way", "cancelled", "canceled"]

    public static func timeSensitive(_ text: String) -> Bool { NoiseRules.has(text.lowercased(), timeWords) != nil }

    /// The rule verdict for one incoming message. Nil: unsure (a direct message with nothing either way; a bot's
    /// message the agent rule cannot read) — the sorting model decides, or it is held with AI off.
    public static func rules(_ m: TelegramMessage, chat: TelegramChat, priority: Set<Int64>, repliedRecently: Bool) -> NoiseVerdict? {
        if m.senderIsBot || chat.kind == .bot {
            let lines = m.text.split(separator: "\n", maxSplits: 1).map(String.init)
            return NoiseRules.wording(NoiseText(agent: m.senderName, title: lines.first ?? "", body: lines.dropFirst().first ?? ""))
        }
        if priority.contains(m.senderID) { return NoiseVerdict(.needsYou, "Priority: \(m.senderName) is on your list", basis: .fields) }
        switch chat.kind {
        case .direct:
            if repliedRecently { return NoiseVerdict(.needsYou, "Priority: you replied to \(m.senderName) recently", basis: .fields) }
            if TelegramDerive.isQuestion(m.text) { return NoiseVerdict(.needsYou, "Needs you: asks you a question", basis: .wording) }
            if timeSensitive(m.text) { return NoiseVerdict(.alert, "Alert: time-sensitive", basis: .wording) }
            return nil
        case .group:
            if m.mentionsMe { return NoiseVerdict(.needsYou, "Needs you: mentions or replies to you", basis: .fields) }
            // A question to everyone ("Is anyone free on Friday?") may matter: the model decides; held with AI off.
            if TelegramDerive.isQuestion(m.text) { return nil }
            return NoiseVerdict(.held, "Quiet: group chatter", basis: .fields)
        case .channel, .bot:
            return NoiseVerdict(.held, "Quiet: a channel post", basis: .fields)
        }
    }

    /// Rules, then a model verdict already known; unsure with no model is held.
    public static func verdict(_ m: TelegramMessage, chat: TelegramChat, priority: Set<Int64>, repliedRecently: Bool,
                               judged: [String: NoiseVerdict] = [:]) -> NoiseVerdict {
        rules(m, chat: chat, priority: priority, repliedRecently: repliedRecently) ?? judged[key(m)]
            ?? NoiseVerdict(.held, "Quiet: nothing in it needs you", basis: .unsure)
    }

    /// Incoming messages the rules leave unsure, newest first, at most `limit` (for the sorting model).
    public static func unsure(chats: [TelegramChat], messages: [Int64: [TelegramMessage]], priority: Set<Int64>, now: Date,
                              window: TimeInterval = 24 * 3600, limit: Int = 12) -> [TelegramMessage] {
        var out: [TelegramMessage] = []
        for chat in chats where !chat.muted && !chat.archived {
            let list = messages[chat.id] ?? []
            let replied = repliedRecently(list, now: now)
            for m in list where !m.outgoing && now.timeIntervalSince(m.date) <= window
                && rules(m, chat: chat, priority: priority, repliedRecently: replied) == nil {
                out.append(m)
            }
        }
        return Array(out.sorted { $0.date > $1.date }.prefix(limit))
    }
}
