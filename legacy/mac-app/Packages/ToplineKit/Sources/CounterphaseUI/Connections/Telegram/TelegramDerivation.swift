// R3-C: what Counterphase makes of Telegram, computed on this Mac from the latest messages: "waiting on you" (direct chats
// whose last word is the other person's, unanswered for a while, from someone who matters) and one line per busy
// group ("12 messages in Allotment committee; one asks about Friday"). Only waiting items reach the Brief.
// Noise cancellation (2 December 2026, TelegramNoise.swift) decides who and what shows; the rest is held and counted.

import Foundation
import CounterphaseCore

public struct TelegramWaiting: Sendable, Hashable, Identifiable {
    public var chatID: Int64
    public var userID: Int64
    public var person: String
    /// The newest unanswered message.
    public var text: String
    /// How many messages since the reader last wrote.
    public var unanswered: Int
    /// The first unanswered message's time.
    public var since: Date
    /// Why noise cancellation let it through, for hover ("Priority: Noor is on your list").
    public var reason: String?
    /// A bot, judged as an agent.
    public var fromBot = false
    public var id: String { "tg:w:\(chatID)" }

    public init(chatID: Int64, userID: Int64, person: String, text: String, unanswered: Int, since: Date, reason: String? = nil,
                fromBot: Bool = false) {
        self.chatID = chatID; self.userID = userID; self.person = person; self.text = text; self.unanswered = unanswered; self.since = since
        self.reason = reason; self.fromBot = fromBot
    }

    /// The why, in code.
    public func why(now: Date) -> String {
        if fromBot { return reason ?? "A bot's message" }
        let age = TelegramDerive.ageWords(since, now: now)
        let n = unanswered == 1 ? "Their message" : "\(unanswered) messages"
        return "\(n) from \(age) \(unanswered == 1 ? "is" : "are") still unanswered"
    }

    public var openURL: URL? { URL(string: "tg://openmessage?user_id=\(userID)") }
}

public struct TelegramDigest: Sendable, Hashable, Identifiable {
    public var chatID: Int64
    public var title: String
    public var count: Int
    /// "asks about Friday", or nil when nobody asked anything.
    public var ask: String?
    public var mentionsYou: Bool
    public var latest: Date
    /// What the summary model wrote, when one is configured and allowed; else empty.
    public var gist = ""
    /// The messages the line was made from (newest last), for the summary model; never stored.
    public var recent: [TelegramMessage] = []
    public var id: String { "tg:g:\(chatID)" }

    public var line: String {
        var s = "\(count) message\(count == 1 ? "" : "s") in \(title)"
        if mentionsYou { s += "; you're mentioned" }
        if let ask { s += "; one \(ask)" }
        return s
    }

    public static func == (a: Self, b: Self) -> Bool {
        a.chatID == b.chatID && a.count == b.count && a.ask == b.ask && a.mentionsYou == b.mentionsYou && a.latest == b.latest && a.gist == b.gist
    }
    public func hash(into h: inout Hasher) { h.combine(chatID); h.combine(count); h.combine(latest) }
}

public struct TelegramSnapshot: Sendable, Hashable {
    public var waiting: [TelegramWaiting]
    public var digests: [TelegramDigest]
    /// Incoming messages of the last day that noise cancellation held: counted, never listed.
    public var quiet: Int
    public init(waiting: [TelegramWaiting] = [], digests: [TelegramDigest] = [], quiet: Int = 0) {
        self.waiting = waiting; self.digests = digests; self.quiet = quiet
    }
}

public enum TelegramDerive {
    public struct Rules: Sendable {
        /// Shorter than this is not yet "waiting": the reader may simply not have got to it.
        public var minAge: TimeInterval = 2 * 3600
        /// Older than this has gone cold and is dropped.
        public var maxAge: TimeInterval = 14 * 86_400
        /// The group digest covers this window.
        public var digestWindow: TimeInterval = 24 * 3600
        public init() {}
    }

    /// Who shows: a priority contact (the reader's list, or someone they replied to recently), or an unanswered message
    /// that is important (a question, something time-sensitive, or the sorting model's say). Bots go by the agent rule.
    public static func waiting(chats: [TelegramChat], messages: [Int64: [TelegramMessage]], favourites: Set<Int64> = [],
                               recentReplies: Bool = true, judged: [String: NoiseVerdict] = [:],
                               dismissed: [Int64: Date] = [:], now: Date, rules: Rules = Rules()) -> [TelegramWaiting] {
        var out: [TelegramWaiting] = []
        for chat in chats where !chat.muted && !chat.archived {
            let userID: Int64
            switch chat.kind {
            case .direct(let u): userID = u
            case .bot: userID = chat.id
            case .group, .channel: continue
            }
            let list = (messages[chat.id] ?? []).sorted { $0.date < $1.date }
            guard let last = list.last, !last.outgoing else { continue }
            let replied = recentReplies && TelegramNoise.repliedRecently(list, now: now)
            let run = Array(list.reversed().prefix { !$0.outgoing })
            guard let first = run.last else { continue }
            // The newest message in the unanswered run that shows decides; its reason is the one on hover.
            let verdicts = run.map { TelegramNoise.verdict($0, chat: chat, priority: favourites, repliedRecently: replied, judged: judged) }
            guard let shown = verdicts.first(where: \.shows) else { continue }
            let age = now.timeIntervalSince(last.date)
            let bot = chat.kind == .bot || last.senderIsBot
            // Something time-sensitive, and an agent's message, cannot wait two hours; the rest can.
            guard age >= rules.minAge || shown.signal == .alert || bot, now.timeIntervalSince(first.date) <= rules.maxAge else { continue }
            if let d = dismissed[chat.id], d >= last.date { continue }   // "Not now" until something new arrives
            out.append(TelegramWaiting(chatID: chat.id, userID: userID, person: chat.title, text: last.text,
                                       unanswered: run.count, since: first.date, reason: shown.reason, fromBot: bot))
        }
        return out.sorted { $0.since < $1.since }
    }

    /// Incoming messages of the digest window that did not surface: in chats with no waiting item and groups with
    /// no digest. Muted and archived chats are the reader's own choice and are not counted.
    public static func quiet(chats: [TelegramChat], messages: [Int64: [TelegramMessage]], waiting: [TelegramWaiting],
                             digests: [TelegramDigest], now: Date, rules: Rules = Rules()) -> Int {
        let shown = Set(waiting.map(\.chatID)).union(digests.map(\.chatID))
        return chats.filter { !$0.muted && !$0.archived && !shown.contains($0.id) && $0.kind != .channel }.reduce(0) { n, chat in
            n + (messages[chat.id] ?? []).filter { !$0.outgoing && now.timeIntervalSince($0.date) <= rules.digestWindow }.count
        }
    }

    /// One line per group with something that shows (a mention or reply, a priority contact, the model's say); a
    /// group of chatter only is held.
    public static func digests(chats: [TelegramChat], messages: [Int64: [TelegramMessage]], favourites: Set<Int64> = [],
                               judged: [String: NoiseVerdict] = [:], now: Date, rules: Rules = Rules()) -> [TelegramDigest] {
        var out: [TelegramDigest] = []
        for chat in chats where chat.kind == .group && !chat.archived {
            let recent = (messages[chat.id] ?? []).filter { !$0.outgoing && now.timeIntervalSince($0.date) <= rules.digestWindow }
                .sorted { $0.date < $1.date }
            guard let latest = recent.last else { continue }
            guard recent.contains(where: { TelegramNoise.verdict($0, chat: chat, priority: favourites, repliedRecently: false, judged: judged).shows })
            else { continue }
            let mention = recent.last(where: \.mentionsMe)
            let question = mention.flatMap { isQuestion($0.text) ? $0 : nil } ?? recent.last { isQuestion($0.text) }
            out.append(TelegramDigest(chatID: chat.id, title: chat.title, count: recent.count, ask: question.map { askPhrase($0.text) },
                                      mentionsYou: mention != nil, latest: latest.date, recent: Array(recent.suffix(30))))
        }
        return out.sorted { a, b in
            if a.mentionsYou != b.mentionsYou { return a.mentionsYou }
            if (a.ask != nil) != (b.ask != nil) { return a.ask != nil }
            return a.latest > b.latest
        }
    }

    static func isQuestion(_ text: String) -> Bool {
        let t = text.lowercased()
        if t.contains("?") { return true }
        return ["can anyone", "does anyone", "is anyone", "who can", "who's", "anyone know"].contains { t.hasPrefix($0) }
    }

    static let days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "today", "tonight",
                       "tomorrow", "this weekend", "next week"]

    /// "asks about Friday", "asks about the boiler", or the question itself, short.
    static func askPhrase(_ text: String) -> String {
        let lower = text.lowercased()
        if let day = days.first(where: { lower.range(of: "\\b\($0)\\b", options: .regularExpression) != nil }) {
            return "asks about " + (day.hasPrefix("this") || day.hasPrefix("next") || ["today", "tonight", "tomorrow"].contains(day) ? day : day.capitalized)
        }
        if let r = lower.range(of: " about ") {
            let words = text[r.upperBound...].split(whereSeparator: { $0.isWhitespace }).prefix(4)
                .map { $0.trimmingCharacters(in: CharacterSet.punctuationCharacters) }.filter { !$0.isEmpty }
            if !words.isEmpty { return "asks about " + words.joined(separator: " ") }
        }
        let q = text.split(separator: "?").first.map(String.init)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? text
        let short = q.count > 60 ? String(q.prefix(57)).trimmingCharacters(in: .whitespaces) + "…" : q
        return "asks “\(short)?”"
    }

    /// "this morning", "yesterday", "3 days ago".
    public static func ageWords(_ date: Date, now: Date) -> String {
        let h = now.timeIntervalSince(date) / 3600
        if h < 1 { return "under an hour ago" }
        if h < 24 { return "\(Int(h)) hour\(Int(h) == 1 ? "" : "s") ago" }
        let d = Int(h / 24)
        return d == 1 ? "yesterday" : "\(d) days ago"
    }

    /// Reads what the client offers and derives both lists. Direct chats and groups only; channels are left out.
    /// Reads what the client offers, asks the sorting model about messages the rules leave unsure (when a judge is
    /// given: AI off means none), and derives both lists and the quiet count. Channels are left out.
    public static func read(_ client: any TelegramClient, favourites: Set<Int64> = [], recentReplies: Bool = true,
                            judge: (any NoiseJudge)? = nil, dismissed: [Int64: Date] = [:], now: Date,
                            chatLimit: Int = 100, messageLimit: Int = 30) async throws -> TelegramSnapshot {
        let chats = try await client.chats(limit: chatLimit)
        var messages: [Int64: [TelegramMessage]] = [:]
        for chat in chats where !chat.archived {
            switch chat.kind {
            case .direct, .group, .bot: messages[chat.id] = try await client.latestMessages(chat: chat.id, limit: messageLimit)
            case .channel: continue
            }
        }
        return await derive(chats: chats, messages: messages, favourites: favourites, recentReplies: recentReplies, judge: judge,
                            dismissed: dismissed, now: now)
    }

    public static func derive(chats: [TelegramChat], messages: [Int64: [TelegramMessage]], favourites: Set<Int64> = [],
                              recentReplies: Bool = true, judge: (any NoiseJudge)? = nil, dismissed: [Int64: Date] = [:],
                              now: Date) async -> TelegramSnapshot {
        var judged: [String: NoiseVerdict] = [:]
        if let judge {
            for m in TelegramNoise.unsure(chats: chats, messages: messages, priority: favourites, now: now) {
                let lines = m.text.split(separator: "\n", maxSplits: 1).map(String.init)
                if let v = await judge.judge(NoiseText(agent: m.senderName, title: lines.first ?? "", body: lines.dropFirst().first ?? "")) {
                    judged[TelegramNoise.key(m)] = v
                }
            }
        }
        let w = waiting(chats: chats, messages: messages, favourites: favourites, recentReplies: recentReplies, judged: judged,
                        dismissed: dismissed, now: now)
        let d = digests(chats: chats, messages: messages, favourites: favourites, judged: judged, now: now)
        return TelegramSnapshot(waiting: w, digests: d, quiet: quiet(chats: chats, messages: messages, waiting: w, digests: d, now: now))
    }
}
