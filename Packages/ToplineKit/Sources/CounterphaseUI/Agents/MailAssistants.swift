// Personal agents that reach the owner by email (owner, 3 December 2026): ChatGPT dots (proactive assistants inside
// ChatGPT, in the UK since 2 December 2026) and Claude Duet (Anthropic's always-on personal agent, a research preview),
// or any other assistant that emails. Neither has a public API to rely on, so Counterphase knows them by the sender
// addresses the owner confirms. Their mail is lifted into Agents → Personal agents (the latest update, a one-line
// summary when summaries are on, questions and approvals under Needs you and on the Brief) and, unless the owner says
// otherwise, kept out of Counterphase's Mail lists. Nothing leaves the mailbox, nothing is answered by itself: Reply
// opens the normal reply box.
//
// Detection only suggests: senders whose name or address mention ChatGPT, OpenAI or dots, or Duet, Claude or
// Anthropic. Adding one is always the owner's click.

import Foundation
import Observation
import CounterphaseCore
import CounterphaseStore

public enum MailAssistantKind: String, Codable, Sendable, CaseIterable, Identifiable, Hashable {
    case chatgptDots = "chatgpt-dots"
    case claudeDuet = "claude-duet"
    case metaMuse = "meta-muse"
    case other

    public var id: String { rawValue }

    /// The choice in "Add a personal agent".
    public var title: String {
        switch self {
        case .chatgptDots: "ChatGPT dots"
        case .claudeDuet: "Claude Duet"
        case .metaMuse: "Meta Muse"
        case .other: "Another assistant that emails you"
        }
    }

    /// The name on its small tile in "Add an agent…".
    public var shortTitle: String { self == .other ? "Other" : title }

    /// The name a new one starts with.
    public var defaultName: String {
        switch self {
        case .chatgptDots: "ChatGPT dots"
        case .claudeDuet: "Claude Duet"
        case .metaMuse: "Muse"
        case .other: "My assistant"
        }
    }

    /// One short line under the choice.
    public var blurb: String {
        switch self {
        case .chatgptDots: "OpenAI's proactive helpers in ChatGPT"
        case .claudeDuet: "Anthropic's always-on personal agent"
        case .metaMuse: "Meta's personal agent on its own cloud computer"
        case .other: "Any helper that keeps you posted by email"
        }
    }

    /// The hover explanation.
    public var help: String {
        switch self {
        case .chatgptDots:
            "Dots work in ChatGPT on their own cloud computer and keep in touch by email and notifications. Counterphase gathers their emails here; you answer from Mail."
        case .claudeDuet:
            "Duet looks after your email and calendar and brings you tasks to approve. Counterphase gathers its emails here; you approve or answer from Mail."
        case .metaMuse:
            "Muse works on its own cloud computer and has no API. Ask it to email you when something needs you, from an address you allow it to send to without asking. Counterphase gathers those emails here; you approve in Muse."
        case .other:
            "Any assistant that sends you updates by email. Tell Counterphase the address it writes from."
        }
    }

    public var symbol: String {
        switch self {
        case .chatgptDots: "circle.grid.2x2"
        case .claudeDuet: "person.2"
        case .metaMuse: "sparkle"
        case .other: "envelope.badge"
        }
    }

    /// Words that point to this assistant on their own, and words that only count beside an automated address.
    var strongHints: Set<String> {
        switch self {
        case .chatgptDots: ["chatgpt", "openai"]
        case .claudeDuet: ["duet", "anthropic"]
        // "Muse" alone is also a band, a magazine and a hundred shops: it only counts beside an automated address.
        case .metaMuse: []
        case .other: MailAssistantKind.chatgptDots.strongHints.union(MailAssistantKind.claudeDuet.strongHints)
        }
    }

    var weakHints: Set<String> {
        switch self {
        case .chatgptDots: ["dots", "dot"]
        case .claudeDuet: ["claude"]
        case .metaMuse: ["muse"]
        case .other: MailAssistantKind.chatgptDots.weakHints.union(MailAssistantKind.claudeDuet.weakHints).union(MailAssistantKind.metaMuse.weakHints)
        }
    }
}

/// One assistant the owner added, known by the addresses it emails from.
public struct MailAssistant: Codable, Sendable, Hashable, Identifiable {
    public var id: String
    public var kind: MailAssistantKind
    public var name: String
    /// Lower-case addresses.
    public var senders: [String]
    /// Its mail also shows in Counterphase's Mail lists. Off by default: it lives under Personal agents.
    public var showInMail: Bool
    public var created: Date

    public init(id: String, kind: MailAssistantKind, name: String, senders: [String], showInMail: Bool = false, created: Date) {
        self.id = id; self.kind = kind; self.name = name; self.senders = senders; self.showInMail = showInMail; self.created = created
    }

    public func sends(_ item: MailItem) -> Bool { senders.contains(MailAssistants.address(item.addr)) }
}

/// What is kept on this Mac: the assistants and the asks the owner dismissed.
public struct MailAssistantBook: Codable, Sendable, Hashable {
    public static let key = "agents.mail-assistants"
    public var assistants: [MailAssistant] = []
    /// Mail ids (as text) of asks dismissed, with when.
    public var dismissed: [String: Date] = [:]
    public init(assistants: [MailAssistant] = []) { self.assistants = assistants }

    public static func load(from store: CounterphaseStore) -> MailAssistantBook {
        ((try? store.setting(key, as: MailAssistantBook.self)) ?? nil) ?? MailAssistantBook()
    }
    public func save(to store: CounterphaseStore) throws { try store.setSetting(Self.key, json: self) }

    /// Senders whose mail stays out of Counterphase's Mail lists.
    public var hiddenSenders: Set<String> { Set(assistants.filter { !$0.showInMail }.flatMap(\.senders)) }
    public var allSenders: Set<String> { Set(assistants.flatMap(\.senders)) }
}

/// A sender found in recent mail that looks like an assistant. Shown with a tick box; never added by itself.
public struct MailAssistantCandidate: Sendable, Hashable, Identifiable {
    public var address: String
    public var name: String
    public var count: Int
    public var latest: Timestamp
    public var kind: MailAssistantKind
    public var id: String { address }
}

/// One email from an assistant, as its card and the ask cards show it.
public struct AssistantUpdate: Sendable, Hashable, Identifiable {
    public var item: MailItem
    public var assistant: MailAssistant
    /// It asks a question or for an approval, and has no reply yet.
    public var asks: Bool
    public var outbound = false
    public var question: String?
    public var askedAt: Date?
    var firstLine: String?
    public var id: Int64 { item.id }

    /// The one line under the subject: the summaries model's when it wrote one, else nothing (owner, 4 December 2026:
    /// an agent's raw text never fills the Brief; the subject leads and the email is one click away).
    public var line: String {
        if item.summarised, let first = MailAssistants.firstLine(item.summary) { return AgentUpdateLine.short(first) }
        return ""
    }
    public var lineIsSummary: Bool { item.summarised && MailAssistants.firstLine(item.summary) != nil }
    /// The message's first available line in Agents. Older mail may have only a snippet or subject.
    public var previewLine: String {
        firstLine.flatMap(AgentExchange.replyFirstLine)
            ?? AgentExchange.replyFirstLine(item.snippet)
            ?? item.subject
    }
    public var date: Date { Date(timeIntervalSince1970: TimeInterval(item.ts)) }
}

public enum MailAssistants {
    /// How far back detection and the cards look.
    public static let window: TimeInterval = 30 * 86_400
    /// Asks older than this stop showing under Needs you.
    public static let askWindow: TimeInterval = 7 * 86_400

    public static func address(_ s: String) -> String {
        var t = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let open = t.lastIndex(of: "<"), let close = t.lastIndex(of: ">"), open < close {
            t = String(t[t.index(after: open)..<close])
        }
        if t.hasPrefix("mailto:") { t.removeFirst(7) }
        return t
    }

    /// A plausible address: name@example.com, no spaces.
    public static func isAddress(_ s: String) -> Bool {
        let a = address(s)
        return a.range(of: #"^[^@\s<>]+@[^@\s<>]+\.[a-z0-9-]{2,}$"#, options: .regularExpression) != nil
    }

    static func words(_ s: String) -> Set<String> {
        Set(s.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init))
    }

    /// Automated senders: the only place a weak hint ("claude", "dots") counts.
    static let automated: Set<String> = ["noreply", "no", "reply", "notifications", "notification", "notify", "updates", "assistant",
                                         "agent", "bot", "alerts", "hello", "team", "mailer", "news"]

    /// Which assistant a sender looks like, or nil.
    public static func guess(name: String, address addr: String, kind: MailAssistantKind? = nil) -> MailAssistantKind? {
        let w = words(name).union(words(addr))
        let kinds = kind.map { [$0] } ?? [.chatgptDots, .claudeDuet, .metaMuse]
        let auto = !w.isDisjoint(with: automated)
        for k in kinds {
            if !w.isDisjoint(with: k.strongHints) { return k == .other ? (guess(name: name, address: addr) ?? .other) : k }
            if auto, !w.isDisjoint(with: k.weakHints) { return k == .other ? (guess(name: name, address: addr) ?? .other) : k }
        }
        return nil
    }

    /// Senders in recent mail that look like an assistant of this kind (any kind for "another assistant"), most mail
    /// first. Senders already added are left out.
    public static func candidates(in mail: [MailItem], kind: MailAssistantKind, known: Set<String>, now: Date, limit: Int = 6) -> [MailAssistantCandidate] {
        let since = Timestamp(now.addingTimeInterval(-window).timeIntervalSince1970)
        var byAddress: [String: MailAssistantCandidate] = [:]
        for it in mail where it.ts >= since {
            let a = address(it.addr)
            guard !a.isEmpty, !known.contains(a), let k = guess(name: it.from, address: a, kind: kind) else { continue }
            var c = byAddress[a] ?? MailAssistantCandidate(address: a, name: it.from, count: 0, latest: it.ts, kind: k)
            c.count += 1
            if it.ts >= c.latest { c.latest = it.ts; if !it.from.isEmpty { c.name = it.from } }
            byAddress[a] = c
        }
        return byAddress.values.sorted { ($0.count, $0.latest, $1.address) > ($1.count, $1.latest, $0.address) }.prefix(limit).map { $0 }
    }

    /// Phrases that ask the owner to decide, approve or answer.
    static let askPhrases = ["approve", "approval", "your go-ahead", "go ahead?", "confirm", "should i", "shall i", "can i ", "may i ",
                             "do you want", "would you like", "waiting for you", "waiting on you", "needs your", "need your", "let me know",
                             "ok to ", "okay to ", "your answer", "your decision", "please reply", "reply to this", "action needed",
                             "action required"]

    /// It asks something of the owner: when summarised, trust the AI's `needs` (.reply or .action) instead of substring
    /// phrases; before summarisation, fall back to `?` in the subject or `askPhrases` in the subject/snippet.
    public static func asks(_ item: MailItem) -> Bool {
        if item.needs == .reply || item.needs == .action { return true }
        if item.summarised { return false }
        if item.subject.contains("?") { return true }
        let text = (item.subject + " " + item.snippet).lowercased()
        return askPhrases.contains { text.contains($0) }
    }

    /// The first non-empty line, trimmed, at most 200 characters.
    static func firstLine(_ s: String) -> String? {
        guard let line = s.split(whereSeparator: \.isNewline).map({ $0.trimmingCharacters(in: .whitespaces) }).first(where: { !$0.isEmpty })
        else { return nil }
        return line.count > 200 ? String(line.prefix(199)) + "…" : line
    }

    /// Mail the assistants sent, newest first, as updates.
    public static func updates(_ book: MailAssistantBook, mail: [MailItem], now: Date) -> [AssistantUpdate] {
        let since = Timestamp(now.addingTimeInterval(-window).timeIntervalSince1970)
        let askSince = Timestamp(now.addingTimeInterval(-askWindow).timeIntervalSince1970)
        var bySender: [String: MailAssistant] = [:]
        for a in book.assistants { for s in a.senders where bySender[s] == nil { bySender[s] = a } }
        guard !bySender.isEmpty else { return [] }
        return mail.compactMap { it -> AssistantUpdate? in
            guard it.ts >= since, let a = bySender[address(it.addr)] else { return nil }
            let open = it.inbox && !it.replied && it.ts >= askSince && book.dismissed[String(it.id)] == nil
            return AssistantUpdate(item: it, assistant: a, asks: open && asks(it))
        }
        .sorted { ($0.item.ts, $0.item.id) > ($1.item.ts, $1.item.id) }
    }

    /// An id for a new assistant: its kind, then a number if taken.
    static func newID(_ kind: MailAssistantKind, name: String, taken: Set<String>) -> String {
        let base = kind == .other ? "mail-" + PersonalAgent.slug(name) : kind.rawValue
        var id = base, n = 2
        while taken.contains(id) { id = base + "-\(n)"; n += 1 }
        return id
    }
}

/// The assistants on the main actor: the Agents tab's cards, the asks under Needs you and on the Brief, and setup.
@MainActor @Observable
public final class MailAssistantsModel {
    /// How many stored messages to load per page for mail-assistant history.
    public static let historyPageSize = 50
    public private(set) var book = MailAssistantBook()
    /// The mail Counterphase holds (the store's inbox list), for the cards and for detection.
    public private(set) var mail: [MailItem] = []
    private var storedHistory: [String: [StoredAssistantTurn]] = [:]
    private var historyLimits: [String: Int] = [:]
    public var notice: String?
    @ObservationIgnored public var store: CounterphaseStore?
    @ObservationIgnored public var now: () -> Date
    @ObservationIgnored public var openMail: (@MainActor (Int64) -> Void)?
    /// Opens a mail item in Mail's reader even when archived and absent from Mail's inbox list.
    @ObservationIgnored public var openItem: (@MainActor (MailItem) -> Void)?
    /// Opens the mail with the normal reply box. Nothing is sent without the owner.
    @ObservationIgnored public var reply: (@MainActor (Int64) -> Void)?
    @ObservationIgnored public var openURL: @MainActor (URL) -> Void = { AgentLinkOpener.open($0) }
    /// The senders kept out of Mail changed: the runtime redraws Mail and the Brief.
    @ObservationIgnored public var changed: (@MainActor () -> Void)?

    public init(book: MailAssistantBook = MailAssistantBook(), mail: [MailItem] = [], now: @escaping () -> Date = { Date() }) {
        self.book = book; self.mail = mail; self.now = now
    }

    public func load() {
        guard let store else { return }
        book = MailAssistantBook.load(from: store)
        reloadHistory()
    }

    public func update(mail: [MailItem]) {
        if mail != self.mail { self.mail = mail }
        reloadHistory()
    }

    private func historyLimit(_ a: MailAssistant) -> Int {
        historyLimits[a.id] ?? Self.historyPageSize
    }

    public func hasMoreHistory(of a: MailAssistant) -> Bool {
        if store == nil { return mail.lazy.filter(a.sends).prefix(historyLimit(a) + 1).count > historyLimit(a) }
        return (storedHistory[a.id]?.count ?? 0) > historyLimit(a)
    }

    private func reloadHistory() {
        guard let store else { return }
        var next: [String: [StoredAssistantTurn]] = [:]
        for a in assistants {
            next[a.id] = (try? store.assistantTurns(senders: a.senders, limit: historyLimit(a) + 1)) ?? storedHistory[a.id]
        }
        if next != storedHistory { storedHistory = next }
    }

    public func loadMoreHistory(of a: MailAssistant) {
        guard hasMoreHistory(of: a) else { return }
        historyLimits[a.id] = historyLimit(a) + Self.historyPageSize
        reloadHistory()
    }

    public var assistants: [MailAssistant] { book.assistants }
    public var hiddenSenders: Set<String> { book.hiddenSenders }

    public var updates: [AssistantUpdate] { MailAssistants.updates(book, mail: mail, now: now()) }

    public func updates(of a: MailAssistant) -> [AssistantUpdate] { updates.filter { $0.assistant.id == a.id } }

    /// Indexed mail remains in the conversation after it leaves the inbox.
    public func history(of a: MailAssistant) -> [AssistantUpdate] {
        let askSince = Timestamp(now().addingTimeInterval(-MailAssistants.askWindow).timeIntervalSince1970)
        let live = Dictionary(mail.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        func update(_ item: MailItem, outbound: Bool = false) -> AssistantUpdate {
            let asks = !outbound && item.inbox && !item.replied && item.ts >= askSince
                && book.dismissed[String(item.id)] == nil && MailAssistants.asks(item)
            return AssistantUpdate(item: item, assistant: a, asks: asks, outbound: outbound)
        }
        guard store != nil else {
            return mail.filter(a.sends).sorted { ($0.ts, $0.id) > ($1.ts, $1.id) }
                .prefix(historyLimit(a)).map { update($0) }
        }
        return (storedHistory[a.id] ?? []).prefix(historyLimit(a)).map { turn in
            var row = update(live[turn.message.id] ?? MailSearch.item(turn.message), outbound: turn.outbound)
            row.firstLine = turn.replyLine
            row.question = turn.question
            row.askedAt = turn.askedAt.map { Date(timeIntervalSince1970: TimeInterval($0)) }
            return row
        }
    }

    /// Questions and approvals waiting on the owner, newest first.
    public var asks: [AssistantUpdate] { updates.filter(\.asks) }

    /// The newest mail of each assistant, to summarise.
    public var summaryIDs: [Int64] {
        var seen = Set<String>(), out: [Int64] = []
        for u in updates where !u.item.summarised {
            let newest = seen.insert(u.assistant.id).inserted
            if u.asks || newest { out.append(u.id) }
        }
        return out
    }

    public func candidates(for kind: MailAssistantKind) -> [MailAssistantCandidate] {
        MailAssistants.candidates(in: mail, kind: kind, known: book.allSenders, now: now())
    }

    // MARK: Changes (each on the owner's click)

    /// Adds an assistant with the senders the owner confirmed. Returns a problem to show, or nil.
    @discardableResult
    public func add(kind: MailAssistantKind, name: String, senders: [String], showInMail: Bool = false) -> String? {
        let list = senders.map(MailAssistants.address).filter { !$0.isEmpty }
        guard !list.isEmpty else { return "Add the address it emails you from." }
        if let bad = list.first(where: { !MailAssistants.isAddress($0) }) { return "\(bad) doesn't look like an email address." }
        let known = book.allSenders
        let fresh = Array(NSOrderedSet(array: list.filter { !known.contains($0) })).compactMap { $0 as? String }
        guard !fresh.isEmpty else { return "Counterphase already knows that address." }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = trimmed.isEmpty ? kind.defaultName : String(trimmed.prefix(60))
        let a = MailAssistant(id: MailAssistants.newID(kind, name: title, taken: Set(book.assistants.map(\.id))), kind: kind, name: title,
                              senders: fresh, showInMail: showInMail, created: now())
        book.assistants.append(a)
        save()
        notice = showInMail ? "\(title) added. Its emails show here and in Mail." : "\(title) added. Its emails now show here, not in Mail."
        return nil
    }

    public func remove(_ id: String) {
        guard let a = book.assistants.first(where: { $0.id == id }) else { return }
        book.assistants.removeAll { $0.id == id }
        save()
        notice = "\(a.name) removed. Its emails are back in Mail."
    }

    public func setShowInMail(_ id: String, _ on: Bool) {
        guard let n = book.assistants.firstIndex(where: { $0.id == id }), book.assistants[n].showInMail != on else { return }
        book.assistants[n].showInMail = on
        save()
        notice = on ? "\(book.assistants[n].name)'s emails show in Mail too." : "\(book.assistants[n].name)'s emails stay here, not in Mail."
    }

    /// Takes an ask off Needs you and the Brief. The mail stays in the mailbox.
    public func dismiss(_ u: AssistantUpdate) {
        book.dismissed[String(u.id)] = now()
        let cutoff = now().addingTimeInterval(-MailAssistants.window)
        book.dismissed = book.dismissed.filter { $0.value > cutoff }
        save(redraw: false)
    }

    public func open(_ u: AssistantUpdate) {
        if let openItem { openItem(u.item) } else { openMail?(u.id) }
    }
    public func reply(_ u: AssistantUpdate) { reply?(u.id) }

    private func save(redraw: Bool = true) {
        if let store { try? book.save(to: store) }
        reloadHistory()
        if redraw { changed?() }
    }

    // MARK: Fixtures

    /// Invented assistants and mail for previews, screenshots and the fixture shell. example.com senders only.
    public static func fixtures(now: Date = Date(timeIntervalSince1970: 1_780_000_000)) -> MailAssistantsModel {
        let t = { (m: Double) in Timestamp(now.addingTimeInterval(-m * 60).timeIntervalSince1970) }
        func mail(_ id: Int64, _ from: String, _ addr: String, _ subject: String, _ snippet: String, _ minutes: Double,
                  summary: String = "") -> MailItem {
            MailItem(id: id, mid: "<a\(id)@example.com>", account: "example", from: from, addr: addr, subject: subject, ts: t(minutes),
                     unread: true, pinned: false, replied: false, inbox: true, category: .other, kind: .notification, matters: false, why: "",
                     needs: .none, action: "", summary: summary, summarised: !summary.isEmpty, snippet: snippet, files: [], later: nil,
                     tier: .recent, todo: false)
        }
        let book = MailAssistantBook(assistants: [
            MailAssistant(id: "chatgpt-dots", kind: .chatgptDots, name: "ChatGPT dots", senders: ["dots@example.com"],
                          created: now.addingTimeInterval(-86_400)),
            MailAssistant(id: "claude-duet", kind: .claudeDuet, name: "Claude Duet", senders: ["duet@example.com"],
                          created: now.addingTimeInterval(-86_400)),
        ])
        let items = [
            mail(9001, "Claude Duet", "duet@example.com", "Approve the dentist booking for Tuesday?",
                 "I found a 10:30 slot and drafted a reply. Approve and I'll send it.", 25),
            mail(9002, "ChatGPT dots", "dots@example.com", "Your trip folder is ready",
                 "Trains, the hotel and a rainy-day list are in one place.", 70,
                 summary: "Trip folder ready: trains, hotel and a rainy-day list."),
            mail(9003, "ChatGPT dots", "dots@example.com", "Weekly reading round-up", "Five articles saved from your newsletters.", 1_500),
        ]
        return MailAssistantsModel(book: book, mail: items, now: { now })
    }
}
