// Noise cancellation in the app: held agent posts become Quiet updates and leave the Brief's counts; thumbs teach;
// Telegram shows priority contacts, recent replies, direct questions and group mentions, judges bots as agents and
// holds the rest; Settings is honest that this build cannot connect. Invented people and agents throughout.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct NoiseCancellationTests {
    nonisolated static let now = Date(timeIntervalSince1970: 1_780_000_000)
    static let cal: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "Europe/London")!; return c }()

    static func stored(_ p: AgentPost, minutes: Double) -> StoredAgentPost {
        let t = now.addingTimeInterval(-minutes * 60)
        return StoredAgentPost(agent: p.agent, postID: p.id, digest: p.id, status: .accepted, ts: t, imported: t, file: p.id + ".json", post: p)
    }

    static func post(_ id: String, _ kind: AgentPostKind, _ title: String, items: [AgentPostItem]? = nil, handover: String? = nil,
                     options: [AgentPostOption]? = nil) -> AgentPost {
        AgentPost(agent: "helper", id: id, kind: kind, title: title, ts: AgentPostDates.iso(now), items: items, handoverID: handover, options: options)
    }

    static let agent = PersonalAgent(id: "helper", name: "Helper", created: now.addingTimeInterval(-86_400))

    static func brief(_ posts: [AgentPost], teaching: NoiseTeaching = NoiseTeaching(), judged: [String: NoiseVerdict] = [:]) -> PersonalBrief {
        PersonalAdmission.compute(agents: [agent], posts: posts.enumerated().map { stored($0.element, minutes: Double($0.offset + 1)) },
                                  items: [], series: [], mail: [:], teaching: teaching, judged: judged, now: now, calendar: cal)
    }

    // MARK: Agent posts

    @Test func heldPostsAreQuietAndNotCounted() {
        let b = Self.brief([
            Self.post("q", .question, "Pick a time?", options: [AgentPostOption(id: "a", label: "9"), AgentPostOption(id: "b", label: "10")]),
            Self.post("r", .result, "Still working on the import, step 2 of 4"),
            Self.post("n", .note, "Heartbeat"),
            Self.post("d", .result, "Draft ready", handover: "h-1"),
            Self.post("f", .alert, "Backup failed on the home server"),
            Self.post("m", .brief, "Morning", items: [AgentPostItem(key: "x", title: "A neighbour asks about the fence", suggest: "reply")]),
        ])
        #expect(b.questions.map(\.postID) == ["q"])
        #expect(b.done.map(\.postID) == ["d"])
        #expect(b.toProcess.map(\.postID) == ["f"])            // an alert without a deadline now reaches To process
        #expect(b.digests.count == 1)
        #expect(b.count == 4)                                   // question + done + alert + one digest item
        #expect(Set(b.quiet["helper"]?.map(\.postID) ?? []) == ["r", "n"])
        #expect(b.quiet["helper"]?.first { $0.postID == "r" }?.reason == "Quiet: progress update")
        #expect(b.toProcess.first?.signal == "Alert: something failed")
        #expect(b.questions.first?.signal == "Needs you: asks you to decide")
    }

    @Test func allHeldMeansAnEmptyBrief() {
        let b = Self.brief([Self.post("r", .result, "Still working"), Self.post("n", .note, "Logged three runs")])
        #expect(b.isEmpty)
        #expect(b.count == 0)
        #expect(b.quiet["helper"]?.count == 2)
    }

    @Test func modelVerdictShowsAnUnsurePost() {
        let unsure = Self.post("u", .result, "Garden notes for the week")
        #expect(Self.brief([unsure]).quiet["helper"]?.first?.reason == "Quiet: nothing in it needs you")
        let b = Self.brief([unsure], judged: ["helper:u": NoiseVerdict(.needsYou, "Needs you: the sorting model reads it as asking you", basis: .model)])
        #expect(b.done.map(\.postID) == ["u"])
        #expect(b.quiet["helper"] == nil)
    }

    @Test func thumbsOnQuietUpdatesTeach() {
        var snap = PersonalSnapshot()
        snap.agents = [Self.agent]
        snap.posts = [Self.stored(Self.post("r1", .result, "Still working on the import"), minutes: 5),
                      Self.stored(Self.post("r2", .result, "Still working on the export"), minutes: 6)]
        let model = PersonalAgentsModel(snapshot: snap, now: { Self.now }, calendar: Self.cal)
        #expect(model.quiet(of: "helper").count == 2)
        model.teach(model.quiet(of: "helper")[0], show: true)
        #expect(model.quiet(of: "helper").count == 2)           // one thumb is not enough
        model.teach(model.quiet(of: "helper")[0], show: true)
        #expect(model.quiet(of: "helper").isEmpty)
        #expect(model.brief.done.count == 2)
        #expect(model.brief.done.first?.signal == "Shown: you asked to see these")
        #expect(model.snapshot.teaching.tally(agent: "helper", kind: "result").up == 2)
    }

    @Test func thumbsOnShownItemsTeachToo() {
        var snap = PersonalSnapshot()
        snap.agents = [Self.agent]
        snap.posts = [Self.stored(Self.post("d1", .result, "Draft ready", handover: "h-1"), minutes: 5)]
        let model = PersonalAgentsModel(snapshot: snap, now: { Self.now }, calendar: Self.cal)
        model.learn(agent: "helper", kind: .result, show: false)
        model.learn(agent: "helper", kind: .result, show: false)
        #expect(model.brief.done.isEmpty)
        #expect(model.quiet(of: "helper").first?.reason == "Quiet: you kept 2 like this quiet")
    }

    struct AskJudge: NoiseJudge {
        func judge(_ text: NoiseText) async -> NoiseVerdict? { NoiseVerdict(.needsYou, "Needs you: model", basis: .model) }
    }

    @Test func judgeIsAskedOnlyAboutUnsurePosts() async throws {
        var snap = PersonalSnapshot()
        snap.agents = [Self.agent]
        snap.posts = [Self.stored(Self.post("u", .result, "Garden notes"), minutes: 5), Self.stored(Self.post("n", .note, "Notes"), minutes: 6)]
        let model = PersonalAgentsModel(snapshot: snap, now: { Self.now }, calendar: Self.cal)
        model.judge = AskJudge()
        for _ in 0..<50 where model.judged.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        #expect(Array(model.judged.keys) == ["helper:u"])
        #expect(model.brief.done.map(\.postID) == ["u"])
    }

    @Test func codingAgentStatusReasons() {
        func status(_ s: AgentStatus.State, _ detail: String = "") -> AgentStatus {
            AgentStatus(id: "t3:1", source: .t3, thread: "1", agent: "T3 Code", project: "demo", branch: "main", line: "Refactor", state: s,
                        detail: detail, ts: Self.now)
        }
        #expect(status(.needsYou, "Awaiting approval").noise.reason == "Needs you: asks for approval")
        #expect(status(.stopped).noise.reason == "Alert: run failed")
        #expect(status(.running).noise.shows == false)
        #expect(status(.replied).noise.shows == false)
        #expect(status(.done).noise.signal == .done)
    }

    // MARK: Telegram

    static let me: Int64 = 1
    static func msg(_ id: Int64, chat: Int64, from: Int64, _ name: String, hoursAgo: Double, _ text: String, outgoing: Bool = false,
                    mention: Bool = false, bot: Bool = false) -> TelegramMessage {
        TelegramMessage(id: id, chatID: chat, senderID: outgoing ? me : from, senderName: outgoing ? "Me" : name, outgoing: outgoing,
                        date: now.addingTimeInterval(-hoursAgo * 3600), text: text, mentionsMe: mention, senderIsBot: bot)
    }

    static let chats = [
        TelegramChat(id: 10, title: "Priya Example", kind: .direct(userID: 100)),        // priority contact
        TelegramChat(id: 11, title: "Sam Example", kind: .direct(userID: 101)),          // replied recently
        TelegramChat(id: 12, title: "Kim Example", kind: .direct(userID: 102)),          // a stranger's question
        TelegramChat(id: 13, title: "Lee Example", kind: .direct(userID: 103)),          // a stranger's chatter
        TelegramChat(id: 20, title: "Book club", kind: .group),                          // mentions me
        TelegramChat(id: 21, title: "Street group", kind: .group),                       // chatter
        TelegramChat(id: 30, title: "Build bot", kind: .bot),                            // a bot, failed
        TelegramChat(id: 31, title: "Weather bot", kind: .bot),                          // a bot, routine
        TelegramChat(id: 14, title: "Old friend", kind: .direct(userID: 104)),           // replied long ago
    ]

    static let messages: [Int64: [TelegramMessage]] = [
        10: [msg(1, chat: 10, from: 100, "Priya Example", hoursAgo: 3, "Photos from Saturday")],
        11: [msg(2, chat: 11, from: 1, "", hoursAgo: 48, "See you then", outgoing: true),
             msg(3, chat: 11, from: 101, "Sam Example", hoursAgo: 3, "Good walk")],
        12: [msg(4, chat: 12, from: 102, "Kim Example", hoursAgo: 3, "Is the hall free on Friday?")],
        13: [msg(5, chat: 13, from: 103, "Lee Example", hoursAgo: 3, "Nice photo")],
        20: [msg(6, chat: 20, from: 200, "Ana", hoursAgo: 1, "Next book is up"), msg(7, chat: 20, from: 201, "Ben", hoursAgo: 1, "@reader can you host?", mention: true)],
        21: [msg(8, chat: 21, from: 202, "Cleo", hoursAgo: 1, "Bins went out"), msg(9, chat: 21, from: 203, "Dev", hoursAgo: 1, "Thanks")],
        30: [msg(10, chat: 30, from: 300, "Build bot", hoursAgo: 0.1, "Nightly build failed", bot: true)],
        31: [msg(11, chat: 31, from: 301, "Weather bot", hoursAgo: 0.1, "Heartbeat: forecast refreshed", bot: true)],
        14: [msg(12, chat: 14, from: 1, "", hoursAgo: 24 * 60, "Happy new year", outgoing: true),
             msg(13, chat: 14, from: 104, "Old friend", hoursAgo: 3, "Saw this and thought of you")],
    ]

    @Test func telegramShowsOnlyWhatMatters() async {
        let s = await TelegramDerive.derive(chats: Self.chats, messages: Self.messages, favourites: [100], now: Self.now)
        let reasons = Dictionary(uniqueKeysWithValues: s.waiting.map { ($0.chatID, $0.reason ?? "") })
        #expect(reasons[10] == "Priority: Priya Example is on your list")
        #expect(reasons[11] == "Priority: you replied to Sam Example recently")
        #expect(reasons[12] == "Needs you: asks you a question")
        #expect(reasons[30] == "Alert: something failed")
        #expect(reasons[13] == nil)                       // a stranger's chatter: held
        #expect(reasons[31] == nil)                       // a bot's routine message: held by the agent rule
        #expect(reasons[14] == nil)                       // replied two months ago: not recent
        #expect(s.waiting.first { $0.chatID == 30 }?.fromBot == true)
        #expect(s.digests.map(\.chatID) == [20])          // the group that mentions me; chatter held
        // Held and counted: Lee 1, street group 2, weather bot 1, old friend 1.
        #expect(s.quiet == 5)
    }

    @Test func recentRepliesCanBeTurnedOff() async {
        let s = await TelegramDerive.derive(chats: Self.chats, messages: Self.messages, favourites: [], recentReplies: false, now: Self.now)
        #expect(!s.waiting.contains { $0.chatID == 11 })
        #expect(!s.waiting.contains { $0.chatID == 10 })
    }

    struct ShowJudge: NoiseJudge {
        func judge(_ text: NoiseText) async -> NoiseVerdict? {
            text.title.contains("photo") ? NoiseVerdict(.needsYou, "Needs you: model", basis: .model) : nil
        }
    }

    @Test func modelDecidesTheUnsure() async {
        let s = await TelegramDerive.derive(chats: Self.chats, messages: Self.messages, favourites: [100], judge: ShowJudge(), now: Self.now)
        #expect(s.waiting.first { $0.chatID == 13 }?.reason == "Needs you: model")
        #expect(s.quiet == 4)
    }

    @Test func groupRules() {
        let group = TelegramChat(id: 20, title: "Club", kind: .group)
        let mention = Self.msg(1, chat: 20, from: 2, "Ana", hoursAgo: 1, "what do you think?", mention: true)
        #expect(TelegramNoise.rules(mention, chat: group, priority: [], repliedRecently: false)?.reason == "Needs you: mentions or replies to you")
        let chatter = Self.msg(2, chat: 20, from: 2, "Ana", hoursAgo: 1, "lovely evening")
        #expect(TelegramNoise.rules(chatter, chat: group, priority: [], repliedRecently: false)?.signal == .held)
        #expect(TelegramNoise.rules(chatter, chat: group, priority: [2], repliedRecently: false)?.shows == true)
        let ask = Self.msg(3, chat: 20, from: 2, "Ana", hoursAgo: 1, "Can anyone lend a ladder today?")
        #expect(TelegramNoise.rules(ask, chat: group, priority: [], repliedRecently: false) == nil)   // the model decides
    }

    @Test func priorityContactsFromTheMenu() {
        let c = TelegramConnection(client: InMemoryTelegramClient(), secrets: InMemoryTelegramSecrets(), store: nil, now: { Self.now })
        #expect(!c.isPriority(100))
        c.alwaysShow(userID: 100, name: "Priya Example")
        c.alwaysShow(userID: 100, name: "Priya Example")
        #expect(c.priority.contacts.count == 1)
        #expect(c.favourites().contains(100))
        c.stopAlwaysShowing(100)
        #expect(!c.isPriority(100))
        c.setRecentReplies(false)
        #expect(c.priority.recentReplies == false)
    }

    @Test func priorityContactsPersist() throws {
        let store = try CounterphaseStore.inMemory()
        let c = TelegramConnection(client: InMemoryTelegramClient(), secrets: InMemoryTelegramSecrets(), store: store, now: { Self.now })
        c.alwaysShow(userID: 7, name: "Robin Example")
        let again = TelegramConnection(client: InMemoryTelegramClient(), secrets: InMemoryTelegramSecrets(), store: store, now: { Self.now })
        #expect(again.priority.contacts == [TelegramPriorityContact(userID: 7, name: "Robin Example")])
    }

    @Test func thisBuildSaysItCannotConnect() {
        let c = TelegramConnection(client: UnavailableTelegramClient(), secrets: InMemoryTelegramSecrets(), store: nil)
        #expect(!c.canConnect)
        #expect(c.statusLine == "Not available in this build")
        if case .unavailable = c.auth {} else { Issue.record("expected unavailable, got \(c.auth)") }
        #expect(TelegramConnection(client: InMemoryTelegramClient(), secrets: InMemoryTelegramSecrets(), store: nil).canConnect)
    }
}
