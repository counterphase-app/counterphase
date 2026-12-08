// The integration runtime on fakes: a scripted sync that records synthetic mail into an in-memory store, a fake
// classifier, a fake summary model, in-memory Reminders and Calendar, and the real guarded writer behind a connector
// that only counts connection attempts. Nothing reaches a server, the Keychain or real Reminders.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
import ToplineAI
import ToplineCore
@testable import CounterphaseMail
@testable import CounterphaseUI

// MARK: - Fakes

private actor Gate {
    private var open = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    init(open: Bool = false) { self.open = open }
    func wait() async {
        if open { return }
        await withCheckedContinuation { waiters.append($0) }
    }
    func release() {
        open = true
        for w in waiters { w.resume() }
        waiters.removeAll()
    }
}

/// Records one scripted batch of messages per sync, as `MailSync` would after reading a server.
private actor ScriptedSync: MailSyncing {
    let store: CounterphaseStore
    var batches: [[FetchedMessage]]
    var reports: [[AccountSyncReport]] = []
    let gate: Gate
    private(set) var started = 0
    private(set) var completed = 0

    init(store: CounterphaseStore, batches: [[FetchedMessage]], gate: Gate = Gate(open: true)) {
        self.store = store; self.batches = batches; self.gate = gate
    }

    func script(reports: [[AccountSyncReport]]) { self.reports = reports }
    /// Mail recorded and announced before the gate, like the first batch of headers of a first pull.
    private var early: [FetchedMessage] = []
    func script(early: [FetchedMessage]) { self.early = early }

    func syncAll() async -> [AccountSyncReport] { await syncAll(landed: nil) }

    func syncAll(landed: MailLanded?) async -> [AccountSyncReport] {
        started += 1
        if !early.isEmpty {
            let n = (try? store.recordWithBodies(early, now: RT.nowStamp)) ?? 0
            early = []
            landed?(MailSyncProgress(account: "icloud", folder: "INBOX", firstPull: true, recorded: n, total: n + (batches.first?.count ?? 0)))
        }
        await gate.wait()
        var fresh = 0
        if !batches.isEmpty { fresh = (try? store.recordWithBodies(batches.removeFirst(), now: RT.nowStamp)) ?? 0 }
        completed += 1
        if !reports.isEmpty { return reports.removeFirst() }
        // Like MailSync: one report per configured account, none without accounts.
        guard !((try? MailAccounts.load(from: store)) ?? []).isEmpty else { return [] }
        return [AccountSyncReport(account: "icloud", folders: [SyncRun(ts: RT.nowStamp, account: "icloud", folder: "INBOX", newMessages: fresh)])]
    }
}

/// Answers from the subject and sender, like a model would; counts calls.
private final class FakeClassifier: Classifier, @unchecked Sendable {
    let id: ClassifierID
    let isLocal = true
    private let lock = NSLock()
    private var n = 0
    var calls: Int { lock.withLock { n } }
    init(_ id: String = "fake/v1") { self.id = ClassifierID(id) }

    func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        lock.withLock { n += 1 }
        let from = input.from.lowercased()
        let picks: [String: String]
        if input.subject.contains("?") { picks = ["sender": "person", "needs": "reply", "commercial": "no", "category": "personal"] }
        else if from.contains("school") { picks = ["sender": "school", "needs": "none", "commercial": "no", "category": "other"] }
        else if from.contains("letters") { picks = ["sender": "writer", "needs": "none", "commercial": "no", "category": "newsletter"] }
        else { picks = ["sender": "app", "needs": "none", "commercial": "no", "category": "notification"] }
        var answers: [String: [String: Double]] = [:]
        for (q, labels) in questions.questions {
            guard let p = picks[q] else { continue }
            answers[q] = Dictionary(uniqueKeysWithValues: labels.map { ($0, $0 == p ? 0.9 : 0.1 / Double(labels.count - 1)) })
        }
        return Classification(classifier: id, questionSet: questions.version, modelRevision: "test", answers: answers, latencyMs: 1)
    }
}

private actor Calls {
    var subjects: [String] = []
    func add(_ s: String) { subjects.append(s) }
}

/// A local summary model that answers in the schema from what the message says.
private struct FakeSummaryModel: ModelProvider {
    let id: ProviderID = "fake"
    let displayName = "Fake"
    let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let calls = Calls()
    /// Every request fails with this, when set (the side panel's Needs a hand).
    var failure: ModelError?

    func complete(_ request: ModelRequest) async throws -> ModelResponse {
        if let failure { throw failure }
        let text = request.messages.first?.text ?? ""
        let subject = text.components(separatedBy: "\n").first { $0.hasPrefix("Subject: ") }?.dropFirst(9) ?? ""
        await calls.add(String(subject))
        // Summary schema v3 (R2-B).
        var obj: [String: Any] = ["who": "someone", "sender_type": "person", "gist": "Asks whether you can help on Friday.", "topic": "",
                                  "ask": "reply", "ask_text": "", "content_location": "in_mail", "link_index": -1, "deadline": "",
                                  "relevance": "none", "topics": [String](), "commercial": false]
        if subject.contains("trip") {
            obj.merge(["sender_type": "school", "gist": "The class trip form is due.", "relevance": "school",
                       "ask": "none"]) { $1 }
        } else if subject.contains("Lunch") {
            obj["gist"] = "Asks about lunch next week."
        } else if subject.contains("gardens") {
            obj.merge(["sender_type": "newsletter", "gist": "This week in gardens.", "ask": "none"]) { $1 }
        }
        let json = String(decoding: try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]), as: UTF8.self)
        return ModelResponse(text: json, stopReason: .endTurn, usage: TokenUsage(inputTokens: 100, outputTokens: 20), model: "fake-local")
    }

    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { $0.finish(throwing: ModelError.unsupported("fake")) }
    }

    func embed(_ texts: [String]) async throws -> [[Float]] { [] }
}

/// Counts every attempt to open a connection for a write. The runtime must never make one by itself.
private final class Connections: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    var attempts: Int { lock.withLock { n } }
    func add() { lock.withLock { n += 1 } }
}

private struct NoServer: Error {}

private struct FixedCredentials: MailCredentials {
    func password(for account: MailAccount) throws -> String? { "app-password" }
}

private struct NoKeychain: AccountSaving {
    func save(_ account: MailAccount, password: String, in store: CounterphaseStore) throws {
        try MailAccounts.save([account], to: store)
    }
}

// MARK: - Synthetic mail

extension CounterphaseStore {
    /// Records the headers and, as MailSync does for inbox mail, a body for each (summaries wait for one).
    @discardableResult
    fileprivate func recordWithBodies(_ messages: [FetchedMessage], now: Timestamp) throws -> Int {
        let n = try record(messages, now: now)
        let have = try bodyIDs()
        for m in messages {
            guard let id = try message(mid: m.header.mid, account: m.header.account)?.id, !have.contains(id) else { continue }
            let text = m.header.snippet + "."
            try saveBody(StoredBody(msgID: id, raw: Data(("Subject: x\r\n\r\n" + text).utf8), text: text, kind: "plain", rich: false,
                                    fetched: now))
        }
        return n
    }
}


private enum RT {
    static let now = MailFixtures.now
    static var nowStamp: Timestamp { Timestamp(now.timeIntervalSince1970) }
    static var calendar: Calendar { MailFixtures.clock.calendar }
    static let account = MailAccount.iCloud(username: "reader@example.test", id: "icloud")

    static func mail(_ uid: Int64, from name: String, _ addr: String, _ subject: String, ago minutes: Int, seen: Bool = false,
                     list: Bool = false) -> FetchedMessage {
        let header = MessageHeader(mid: "m\(uid)@example.test", account: "icloud", ts: nowStamp - minutes * 60, fromName: name,
                                   fromAddr: addr, toAddrs: "reader@example.test", subject: subject, listUnsub: list,
                                   listID: list ? "letters.example.test" : "", snippet: "About: " + subject)
        return FetchedMessage(header: header, location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 7, uid: uid),
                              role: .inbox, flags: seen ? ["\\Seen"] : [])
    }

    static let batch: [FetchedMessage] = [
        mail(1, from: "Ana Lima", "ana@example.test", "Can you help on Friday?", ago: 60),
        mail(2, from: "Ben Ode", "ben@example.test", "Lunch next week?", ago: 3 * 1440, seen: true),
        mail(3, from: "The Weekly Letter", "news@letters.example.test", "This week in gardens", ago: 120, list: true),
        mail(4, from: "Riverside School", "office@school.example.test", "Class trip form", ago: 300),
    ]

    static let reminders = [
        ReminderRecord(id: "R-1", title: "Pay the window cleaner", list: "Home", due: now.addingTimeInterval(-3600)),
    ]
    static let events = [
        EventRecord(id: "E-1", title: "Design review", start: now.addingTimeInterval(1800), end: now.addingTimeInterval(5400), calendar: "Work"),
    ]
}

@MainActor
private struct Harness {
    let store: CounterphaseStore
    let sync: ScriptedSync
    let classifier: FakeClassifier
    let summaries: FakeSummaryModel?
    let connections: Connections
    let reminderStore: InMemoryReminderStore
    let eventStore: InMemoryEventStore
    let runtime: CounterphaseRuntime

    init(store: CounterphaseStore? = nil, batches: [[FetchedMessage]] = [RT.batch], gate: Gate = Gate(open: true), summaries: Bool = false,
         shadow: (any Classifier)? = nil, accounts: [MailAccount] = [RT.account], summaryFailure: ModelError? = nil) throws {
        let store = try store ?? CounterphaseStore.inMemory()
        try MailAccounts.save(accounts, to: store)
        let connections = Connections()
        let writer = MailboxWriter(store: store, credentials: FixedCredentials(), clock: { RT.now }, timeZone: RT.calendar.timeZone) { _ in
            connections.add()
            throw NoServer()
        }
        let classifier = FakeClassifier()
        let model: FakeSummaryModel? = summaries ? { var m = FakeSummaryModel(); m.failure = summaryFailure; return m }() : nil
        let reminderStore = InMemoryReminderStore(RT.reminders)
        let eventStore = InMemoryEventStore(RT.events, permission: .notDetermined)
        let snoozes = MemorySnoozes()
        let deps = RuntimeDependencies(
            store: store, sync: ScriptedSync(store: store, batches: batches, gate: gate),
            mailActions: LiveMailActions(writer: writer, store: store, clock: { RT.now }),
            reminders: RemindersSource(store: reminderStore, snoozes: snoozes, timeZone: RT.calendar.timeZone, clock: { RT.now }),
            events: EventsSource(store: eventStore, timeZone: RT.calendar.timeZone, clock: { RT.now }),
            classifiers: { _ in ClassifierSet(primary: classifier, shadow: shadow, name: "fake") },
            summaries: { _ in try model.map { try ConfiguredModel(route: .llamaCpp(model: "fake"), provider: $0, consent: nil) } },
            now: { RT.now }, calendar: RT.calendar, interval: .seconds(3600))
        self.store = store
        self.sync = deps.sync as! ScriptedSync
        self.classifier = classifier
        self.summaries = model
        self.connections = connections
        self.reminderStore = reminderStore
        self.eventStore = eventStore
        runtime = CounterphaseRuntime(deps, accountSaver: NoKeychain())
    }

    var items: [MailItem] { runtime.shell.mail.items }
    func item(_ id: Int64) -> MailItem? { items.first { $0.id == id } }

    /// Runs the launch path to the end: paint, sync, pipeline, tags, summaries.
    func started() async -> Harness {
        await runtime.start()
        await runtime.waitUntilIdle()
        runtime.stop()
        return self
    }

    /// msg id → flags of its inbox copy, the unread proof.
    func inboxFlags() throws -> [Int64: [String]] { try store.inboxLocations().mapValues(\.flags) }
}

// MARK: - Tests

@MainActor @Suite struct RuntimeTests {
    @Test func firstPaintComesFromTheStoreBeforeAnyNetwork() async throws {
        // A previous session left mail and decisions in the store.
        let store = try CounterphaseStore.inMemory()
        try store.recordWithBodies(RT.batch, now: RT.nowStamp)
        try RuntimeStore(store).runPipeline(now: RT.nowStamp)

        let gate = Gate()
        let h = try Harness(store: store, batches: [], gate: gate)
        await h.runtime.start()
        #expect(await h.sync.completed == 0, "the sync is still waiting on the network")
        #expect(Set(h.items.map(\.id)) == [1, 2, 3, 4], "painted from the store")
        #expect(h.runtime.shell.brief.inputs.mail.count == 4)

        await gate.release()
        await h.runtime.waitUntilIdle()
        h.runtime.stop()
        #expect(await h.sync.completed == 1)
        #expect(h.runtime.shell.syncLine?.hasPrefix("synced 10:30") == true)
    }

    @Test func aFirstPullShowsInMailWhileTheSyncStillRuns() async throws {
        let gate = Gate()
        let h = try Harness(batches: [Array(RT.batch[2...])], gate: gate)
        await h.sync.script(early: Array(RT.batch[..<2]))
        await h.runtime.start()
        for _ in 0..<1000 where h.items.isEmpty { try await Task.sleep(for: .milliseconds(5)) }

        // The first batch of headers is on screen; the rest of the sync has not come back.
        #expect(await h.sync.completed == 0 && h.runtime.syncing)
        #expect(Set(h.items.map(\.id)) == [1, 2], "what has landed is sorted by the rules and shown")
        #expect(h.runtime.landing.passes == 1)
        #expect(h.classifier.calls == 0, "tags wait for the sync to end")
        #expect(h.runtime.shell.syncLine?.hasPrefix("syncing…") == true)

        await gate.release()
        await h.runtime.waitUntilIdle()
        h.runtime.stop()
        #expect(Set(h.items.map(\.id)) == [1, 2, 3, 4])
        #expect(h.classifier.calls == 4, "every mail is classified once, after the sync")
        #expect(h.item(1)?.matters == true && h.item(3)?.tier == .held)
    }

    @Test func syncTurnsIntoItemsWithTiersAndTags() async throws {
        let h = try await Harness().started()
        #expect(await h.sync.completed == 1)
        #expect(h.classifier.calls == 4, "every inbox mail is classified once")
        let rows = try await ClassificationStore(h.store.db).rows(classifier: h.classifier.id, shadow: false)
        #expect(rows.count == 4)

        let ask = try #require(h.item(1))
        #expect(ask.matters && ask.why == "Waiting for your reply" && ask.tier == .new && ask.todo && ask.needs == .reply)
        let lunch = try #require(h.item(2))
        #expect(lunch.matters && lunch.tier == .recent && !lunch.unread)
        let letter = try #require(h.item(3))
        #expect(!letter.matters && letter.tier == .held && letter.kind == .content)
        let school = try #require(h.item(4))
        #expect(!school.matters, "without a summary there is no relevance, so the family rule cannot fire")
        #expect(h.items.allSatisfy { !$0.summarised }, "no summary route is configured")

        // The Brief picks only new mail that matters.
        #expect(h.runtime.shell.brief.content.mail.map(\.id) == [1])
        // Nothing is classified twice on the next cycle.
        h.runtime.refresh()
        await h.runtime.waitUntilIdle()
        #expect(h.classifier.calls == 4)
    }

    @Test func summariesUpdateItemsInPlaceAndOnlyForMailThatMatters() async throws {
        let h = try await Harness(summaries: true).started()
        let asked = Set(await h.summaries!.calls.subjects)
        #expect(asked == ["Can you help on Friday?", "Lunch next week?"], "New and Recent mail that matters; held mail waits")
        #expect(h.item(1)?.summarised == true && h.item(1)?.summary == "Asks whether you can help on Friday.")
        #expect(h.item(2)?.summary == "Asks about lunch next week.")
        #expect(h.item(4)?.summarised == false)
        #expect(h.runtime.shell.modelChip != nil && h.runtime.shell.syncLine?.contains("\n") == false, "the models show on the chip; the sync line is one line")

        // Opening the school mail asks for its summary first; its relevance then lets the family rule fire.
        let school = try #require(h.item(4))
        h.runtime.shell.mail.open(school)
        await h.runtime.waitUntilIdle()
        let after = try #require(h.item(4))
        #expect(after.summarised && after.summary == "The class trip form is due.")
        #expect(after.matters && after.why == "Family · school")
    }

    @Test func actionsRefreshTheViews() async throws {
        let h = try await Harness().started()
        let letter = try #require(h.item(3))
        #expect(!letter.matters)

        h.runtime.shell.mail.perform(.teachMatters, on: letter)
        await h.runtime.shell.mail.pending?.value
        // It applies at once; the list re-sorts when the bar closes (nothing moves under the pointer).
        #expect(h.runtime.shell.taught.bar?.recordID != nil)
        h.runtime.shell.taught.closeBar()
        await h.runtime.shell.mail.pending?.value
        // Show on list mail (4 December 2026): the list chip, in Worth reading; never over-lifted to Matters now.
        #expect(h.item(3)?.lane == .worthReading && h.item(3)?.matters == false)
        #expect(h.item(3)?.why.hasPrefix("You said: show") == true)

        let ask = try #require(h.item(1))
        h.runtime.shell.mail.perform(.later(until: RT.nowStamp + 3600), on: ask)
        await h.runtime.shell.mail.pending?.value
        #expect(h.item(1)?.later == RT.nowStamp + 3600 && h.item(1)?.matters == false)
        #expect(!h.runtime.shell.brief.content.mail.contains { $0.id == 1 }, "the Brief follows the store too")

        h.runtime.shell.mail.undo()
        await h.runtime.shell.mail.pending?.value
        #expect(h.item(1)?.later == nil && h.item(1)?.matters == true)
        #expect(h.connections.attempts == 0, "Later and teaching are local")
    }

    @Test func aReadingListRuleMovesMailSummarisesItAndUndoBringsItBack() async throws {
        let h = try await Harness(summaries: true).started()
        let letter = try #require(h.item(3))
        let center = h.runtime.shell.taught

        h.runtime.shell.mail.perform(.teachMatters, on: letter)
        await h.runtime.shell.mail.pending?.value
        center.setPlace(.readingList)
        #expect(center.bar?.place == .readingList)
        #expect(center.bar?.sentence.hasSuffix("will go to your Reading list, summarised.") == true)
        await h.runtime.waitUntilIdle()
        #expect(h.item(3) != nil, "the mail in the open bar waits until the bar closes")

        center.closeBar()
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(3) == nil, "it leaves Mail")
        #expect(try h.store.hiddenIDs().contains(3))
        #expect(h.item(1) != nil && h.item(2) != nil, "a person's mail never takes a list rule")
        let saved = try #require(try h.store.savedItems().first { $0.mailID == 3 })
        #expect(saved.status == .saved)
        #expect(await h.summaries!.calls.subjects.contains("This week in gardens"), "its summary was made")
        let gist = try h.store.savedItem(ref: saved.ref)?.gist
        #expect(gist == "This week in gardens.")
        #expect(h.runtime.shell.readingList.summarising.isEmpty)
        #expect(h.connections.attempts == 0, "the mailbox is not touched")

        // Undo takes the rule back and brings the mail back.
        center.undo()
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(3) != nil)
        #expect(try !h.store.hiddenIDs().contains(3))
        #expect(try h.store.savedItem(ref: saved.ref)?.status == .dismissed)
        #expect(!center.rules.contains { $0.rule?.place == .readingList && $0.inForce(at: RT.nowStamp) })
    }

    // MARK: Teaching applies everywhere (Marc, 8 December 2026)

    /// The mail in Mail's Matters now (its section, as the list lays it out) and the count Held back's header shows.
    private static func mattersNow(_ h: Harness) -> (ids: [Int64], held: Int) {
        let rows = h.runtime.shell.mail.rows
        let ids = rows.filter { $0.section == .new }.compactMap(\.item?.id)
        let head = rows.first { if case .head(.held, _) = $0.kind { true } else { false } }
        return (ids, head?.count ?? 0)
    }

    /// The store gives its own ids: a fixture mail by its subject.
    private static func id(_ h: Harness, _ subject: String) throws -> Int64 {
        try #require(h.runtime.shell.mail.storeItems.first { $0.subject == subject }?.id)
    }

    /// A thumbs down on a Brief mail card leaves the Brief and moves the mail out of Matters now in Mail at once (owner,
    /// 7 December 2026: the item must not stay while the bar is open), the store's rebuild agrees and records the
    /// decision, and Undo restores both.
    @Test func aBriefThumbsDownDemotesTheMailInMailAtOnceAndUndoRestoresBoth() async throws {
        let h = try await Harness().started()
        let brief = h.runtime.shell.brief, taught = h.runtime.shell.taught, mail = h.runtime.shell.mail
        brief.refresh()
        await brief.pending?.value
        #expect(brief.content.mail.map(\.id) == [1])
        #expect(Self.mattersNow(h).ids.contains(1) && h.item(1)?.lane == .needsYou)
        let before = Self.mattersNow(h).held

        let card = try #require(brief.cards.first { $0.id == "m:1" })
        taught.give(.less, on: brief.subject(for: card), anchor: "brief:m:1")
        #expect(taught.rules.contains { $0.destination == .brief && $0.effect == .less }, "saved at once")
        // At once, with the bar still open (it moves to the Brief's dock): the Brief and Mail move together.
        #expect(taught.bar?.left == true)
        #expect(!brief.content.mail.contains { $0.id == 1 })
        #expect(h.item(1)?.lane == .held)
        taught.closeBar()
        #expect(!brief.content.mail.contains { $0.id == 1 })
        #expect(h.item(1)?.lane == .held && h.item(1)?.tier != .new && h.item(1)?.matters == false)
        #expect(!Self.mattersNow(h).ids.contains(1))
        #expect(Self.mattersNow(h).held == before + 1, "Held back's count follows")

        // The store's rebuild re-applies the rule: Mail's own list and the saved decision agree.
        await mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(mail.storeItems.first { $0.id == 1 }?.lane == .held)
        #expect(mail.overlay.isEmpty, "the store agrees, so the optimistic move is gone")
        #expect(h.item(1)?.lane == .held && !brief.content.mail.contains { $0.id == 1 })

        // Undo brings it back in both.
        taught.undo()
        await mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(1)?.lane == .needsYou && Self.mattersNow(h).ids.contains(1))
        #expect(Self.mattersNow(h).held == before)
        #expect(brief.content.mail.map(\.id) == [1])
    }

    /// Undo right after the bar closed, before the store was read again, takes the in-memory move back at once.
    @Test func undoBeforeTheRebuildTakesTheMoveBackAtOnce() async throws {
        let h = try await Harness().started()
        let brief = h.runtime.shell.brief, taught = h.runtime.shell.taught
        brief.refresh()
        await brief.pending?.value
        let card = try #require(brief.cards.first { $0.id == "m:1" })
        taught.give(.less, on: brief.subject(for: card), anchor: "brief:m:1")
        taught.closeBar()
        #expect(h.item(1)?.lane == .held)
        taught.undo()
        #expect(h.item(1)?.lane == .needsYou, "the move is taken back in the same tick")
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(1)?.lane == .needsYou && brief.content.mail.map(\.id) == [1])
    }

    /// A new sender rule given on the Brief re-lanes the sender's other mail already in Mail, not only future mail.
    @Test func aBriefSenderRuleReLanesExistingMailFromThatSender() async throws {
        let batch = [
            RT.mail(1, from: "Billing Desk", "billing@utility.example.test", "Can you confirm the direct debit?", ago: 60),
            RT.mail(5, from: "Billing Desk", "billing@utility.example.test", "Can you check the new schedule?", ago: 90),
            RT.mail(2, from: "Ben Ode", "ben@example.test", "Lunch next week?", ago: 30),
        ]
        let h = try await Harness(batches: [batch]).started()
        let brief = h.runtime.shell.brief, taught = h.runtime.shell.taught, mail = h.runtime.shell.mail
        let debit = try Self.id(h, "Can you confirm the direct debit?"), schedule = try Self.id(h, "Can you check the new schedule?")
        let lunch = try Self.id(h, "Lunch next week?")
        brief.refresh()
        await brief.pending?.value
        #expect([debit, schedule, lunch].allSatisfy { h.item($0)?.lane == .needsYou })
        let card = try #require(brief.cards.first { $0.id == "m:\(debit)" })
        let subject = brief.subject(for: card)
        let sender = try #require(subject.targets.first { $0.kind == .sender })
        taught.give(.less, on: subject, anchor: "brief:m:\(debit)", group: [sender])
        taught.closeBar()
        // Less on a sender: one place down, out of Matters now, for both of the sender's mails, at once.
        #expect(h.item(debit)?.lane == .worthReading && h.item(schedule)?.lane == .worthReading)
        #expect(h.item(lunch)?.lane == .needsYou, "another sender's mail stays")
        #expect(!Self.mattersNow(h).ids.contains(debit) && !Self.mattersNow(h).ids.contains(schedule))
        await mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(mail.storeItems.filter { [debit, schedule].contains($0.id) }.allSatisfy { $0.lane == .worthReading })
        #expect(!Self.mattersNow(h).ids.contains(debit) && !Self.mattersNow(h).ids.contains(schedule))
        #expect(Self.mattersNow(h).ids.contains(lunch))
        #expect(!brief.content.mail.contains { $0.id == debit || $0.id == schedule })

        taught.undo()
        await mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect([debit, schedule, lunch].allSatisfy { h.item($0)?.lane == .needsYou })
    }

    /// A Hold back taught in Mail on a sender re-lanes the sender's existing mail too, at once.
    @Test func aMailHoldBackOnASenderReLanesExistingMail() async throws {
        let batch = [
            RT.mail(1, from: "Billing Desk", "billing@utility.example.test", "Can you confirm the direct debit?", ago: 60),
            RT.mail(5, from: "Billing Desk", "billing@utility.example.test", "Can you check the new schedule?", ago: 90),
        ]
        let h = try await Harness(batches: [batch]).started()
        let taught = h.runtime.shell.taught, mail = h.runtime.shell.mail
        let debit = try Self.id(h, "Can you confirm the direct debit?"), schedule = try Self.id(h, "Can you check the new schedule?")
        let one = try #require(h.item(debit))
        let sender = try #require(taught.subject(for: one).targets.first { $0.kind == .sender })
        taught.teach(.holdBack, on: taught.subject(for: one), anchor: "mail:\(debit)", targets: [sender])
        // At once (7 December 2026): a thumbs down never leaves the mail where it was while the bar is open.
        #expect(h.item(debit)?.lane == .held && h.item(schedule)?.lane == .held, "both move in the same tick")
        taught.closeBar()
        #expect(h.item(debit)?.lane == .held && h.item(schedule)?.lane == .held)
        await mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(mail.storeItems.allSatisfy { $0.lane == .held })
        #expect(mail.overlay.isEmpty)
    }

    @Test func noWriteEverHappensWithoutAnExplicitAction() async throws {
        let h = try await Harness(summaries: true).started()
        let before = try h.inboxFlags()

        // Browse everything: open each mail, page the Brief, refresh, sync again.
        for item in h.items { h.runtime.shell.mail.open(item) }
        h.runtime.shell.mail.closeReader()
        h.runtime.shell.brief.refresh()
        await h.runtime.shell.brief.pending?.value
        h.runtime.refresh()
        await h.runtime.waitUntilIdle()

        #expect(h.connections.attempts == 0)
        #expect(try h.store.writeLog().isEmpty)
        #expect(try h.inboxFlags() == before, "the unread set is unchanged")
        #expect(await h.reminderStore.writes == 0)

        // An explicit archive is the first thing that reaches for the server.
        let ask = try #require(h.item(1))
        h.runtime.shell.mail.perform(.archive, on: ask)
        await h.runtime.shell.mail.pending?.value
        #expect(h.connections.attempts == 1)
        #expect(h.item(1) != nil, "the server refused, so the mail stays")
    }

    @Test func openingTheBriefNeverMarksRead() async throws {
        let h = try await Harness().started()
        let before = try h.inboxFlags()
        let brief = h.runtime.shell.brief
        brief.refresh()
        await brief.pending?.value
        #expect(brief.content.mail.map(\.id) == [1])

        brief.open("m:1")
        #expect(h.runtime.shell.tab == .mail && h.runtime.shell.mail.openID == 1)
        await h.runtime.waitUntilIdle()
        brief.perform(.markRead, on: h.item(1))          // never from the Brief
        await brief.pending?.value

        #expect(try h.inboxFlags() == before)
        #expect(h.item(1)?.unread == true)
        #expect(h.connections.attempts == 0)
        #expect(try h.store.feedback(kind: "open").map(\.msgID) == [1], "opened here, recorded locally")
        // Nothing was fetched here (no connection above): the reader shows what the sync stored, or the snippet.
        #expect(h.runtime.bodies[1] == nil || h.runtime.bodies[1]?.contains("Can you help on Friday?") == true)

        // Once the reader closes, the opened mail counts as seen and leaves New.
        h.runtime.shell.mail.closeReader()
        #expect(h.item(1)?.tier == .recent)
    }

    @Test func calendarIsAskedForWhenTheBriefFirstNeedsIt() async throws {
        let h = try await Harness().started()
        #expect(await h.eventStore.current == .notDetermined, "not asked at launch")
        let brief = h.runtime.shell.brief
        brief.refresh()
        await brief.pending?.value
        #expect(await h.eventStore.current == .granted)
        #expect(brief.content.events.map(\.title) == ["Design review"])
    }

    @Test func briefCompletesRemindersInRemindersAndRefreshes() async throws {
        let h = try await Harness().started()
        await h.runtime.shell.reminders.refresh(requestAccess: true)
        let brief = h.runtime.shell.brief
        brief.refresh()
        await brief.pending?.value
        let tile = try #require(brief.content.reminders.first)
        brief.complete(tile)
        await brief.pending?.value
        #expect(await h.reminderStore.records.first?.completed == true)
        #expect(h.runtime.shell.reminders.items.isEmpty, "the Reminders tab was read again")
        #expect(brief.status.hasPrefix("Completed"))

        brief.undo()
        await brief.pending?.value
        #expect(await h.reminderStore.records.first?.completed == false)
        #expect(h.runtime.shell.reminders.items.map(\.id) == ["R-1"])
    }

    @Test func tuneOpensTheBarForABriefRule() async throws {
        // F (Tune) now feeds a real rule: the bar opens on the card for words; with no assistant model, chips decide.
        let h = try await Harness().started()
        let brief = h.runtime.shell.brief
        let taught = h.runtime.shell.taught
        brief.tune("m:1")
        let bar = try #require(taught.bar)
        #expect(bar.anchor == "brief:m:1" && bar.composing && bar.destination == .brief && bar.recordID == nil)
        let source = try #require(bar.chips.first { $0.kind != .item })
        taught.toggle(source)
        #expect(taught.rules.contains { $0.destination == .brief && $0.targets == [source] })
        #expect(try h.store.feedback(kind: "refine").isEmpty, "no untyped notes any more")
    }

    @Test func faultsAndErrorsShowPlainly() async throws {
        let h = try Harness(batches: [])
        await h.sync.script(reports: [[AccountSyncReport(account: "icloud", folders: [
            SyncRun(ts: RT.nowStamp, account: "icloud", folder: "INBOX", unreadBefore: 3, unreadAfter: 2, unreadLost: 1,
                    fault: "unread set changed: 1 unread message(s) became read during sync"),
        ])], [AccountSyncReport(account: "icloud", folders: [], error: "no app password in the Keychain")]])
        _ = await h.started()
        #expect(h.runtime.shell.faults.count == 1)
        #expect(h.runtime.shell.faults.first?.contains("1 unread message(s) became read") == true)

        h.runtime.refresh()
        await h.runtime.waitUntilIdle()
        #expect(h.runtime.shell.syncLine?.hasPrefix("sync failed · icloud: no app password in the Keychain") == true)
        #expect(h.runtime.shell.faults.count == 1, "a fault stays visible after a later failed sync")
    }

    // The side panel's Needs a hand (Side/NeedsAHand.swift): the runtime's own signals become one card per cause.
    @Test func aFailedSummaryRequestBecomesOneCreditCard() async throws {
        let h = try await Harness(summaries: true, summaryFailure: .http(status: 429, message: "You exceeded your current quota")).started()
        #expect(h.runtime.summaryError?.hasPrefix("last request failed") == true)
        let report = h.runtime.shell.extras.report
        #expect(report.issues.filter { $0.id.hasPrefix("assistant.") }.map(\.id) == ["assistant.credit"], "several failed requests, one card")
        #expect(report.issues.first { $0.id == "assistant.credit" }?.evidence.contains("last request failed") == true,
                "summaryError is the card's evidence on hover")
        #expect(h.runtime.shell.extras.needsHand)
    }

    // The reader never says "Summarising…" for ever: with nothing coming, it says why and where to fix it.
    @Test func aFailedSummaryRequestIsSaidInTheReaderInsteadOfWorkingDots() async throws {
        let h = try await Harness(summaries: true, summaryFailure: .http(status: 401, message: "invalid x-api-key")).started()
        let note = try #require(h.runtime.shell.mail.summaryNote)
        #expect(note.hasPrefix("No summary: the assistant's API key was refused") && note.contains("Settings → AI & Usage"))
        let line = SummaryWait.line(summarising: false, preparing: false, onDeviceComing: true, note: note)
        #expect(line.text == note && !line.working, "no dots when nothing is at work")
    }

    @Test func withNoAssistantModelTheReaderSaysSo() async throws {
        let h = try await Harness(batches: []).started()
        #expect(h.runtime.summariesName == "none")
        #expect(h.runtime.shell.mail.summaryNote == "No summary: no assistant model is chosen. Choose one in Settings → AI & Usage.")
    }

    @Test func theReadersWaitingLine() {
        // A request is running, or about to: the dots.
        #expect(SummaryWait.line(summarising: true, preparing: false, onDeviceComing: true, note: "No summary: …") == (SummaryWait.working, true))
        #expect(SummaryWait.line(summarising: false, preparing: false, onDeviceComing: true, note: nil) == (SummaryWait.working, true))
        // The on-device model is downloading: it is coming. Put off, paused or failed: say what to do, no dots.
        #expect(SummaryWait.line(summarising: false, preparing: true, onDeviceComing: true, note: nil) == (SummaryWait.preparing, true))
        #expect(SummaryWait.line(summarising: false, preparing: true, onDeviceComing: false, note: nil) == (SummaryWait.notSetUp, false))
        // A model server that is not running is named as such.
        #expect(AssistantFailure.offline.noSummary(local: true).contains("Ollama"))
        #expect(!AssistantFailure.offline.noSummary(local: false).contains("Ollama"))
        #expect(AssistantFailure.noCredit.noSummary(local: false).contains("out of credit"))
    }

    @Test func aRateLimitedSummaryRequestIsSelfHealing() async throws {
        let h = try await Harness(summaries: true, summaryFailure: .rateLimited(retryAfter: 30)).started()
        #expect(h.runtime.summaryError != nil)
        #expect(!h.runtime.shell.extras.report.issues.contains { $0.id.hasPrefix("assistant.") }, "the app is already retrying")
    }

    @Test func aRefusedLoginIsACardAtOnceAndAGoodSyncClearsIt() async throws {
        let h = try Harness(batches: [])
        await h.sync.script(reports: [[AccountSyncReport(account: "icloud", folders: [], error: "unauthorised(\"IMAP authentication failed.\")")]])
        _ = await h.started()
        let card = try #require(h.runtime.shell.extras.report.issues.first { $0.id == "mail.login:icloud" })
        #expect(card.kind == .needsYou && card.title == "iCloud mail stopped")
        #expect(card.actions.first?.fix == .settings(.accounts))
        #expect(h.runtime.shell.extras.needsHand)

        h.runtime.refresh()             // the script is used up: the next sync succeeds
        await h.runtime.waitUntilIdle()
        #expect(!h.runtime.shell.extras.report.issues.contains { $0.id.hasPrefix("mail.") } && !h.runtime.shell.extras.needsHand)
        #expect(h.runtime.shell.extras.runtimeHealth.mail.first?.failures == 0)
    }

    @Test func aConnectionFailureWaitsForThreeSyncs() async throws {
        let h = try Harness(batches: [])
        let down = AccountSyncReport(account: "icloud", folders: [], error: "connection refused")
        await h.sync.script(reports: [[down], [down], [down]])
        _ = await h.started()
        // (The harness chooses GLiNER without its weights: an amber "rules are sorting" card, never a needs-you one.)
        func needsYou() -> [String] { h.runtime.shell.extras.report.issues.filter { $0.kind == .needsYou }.map(\.id) }
        #expect(needsYou().isEmpty, "one failed sync heals by itself")
        h.runtime.refresh(); await h.runtime.waitUntilIdle()
        #expect(needsYou().isEmpty)
        h.runtime.refresh(); await h.runtime.waitUntilIdle()
        #expect(needsYou() == ["mail.connection:icloud"])
    }

    @Test func noAccountAsksForOnboarding() async throws {
        let h = try Harness(batches: [], accounts: [])
        #expect(h.runtime.needsOnboarding)
        await h.runtime.start()
        await h.runtime.waitUntilIdle()
        h.runtime.stop()
        #expect(h.runtime.shell.syncLine?.hasPrefix("no mail account yet") == true)
        try h.runtime.addAccount(RT.account, password: "x")
        #expect(h.runtime.accounts == [RT.account])
        await h.runtime.waitUntilIdle()
        h.runtime.finishOnboarding()
        #expect(!h.runtime.needsOnboarding && OnboardingRecord.isComplete(h.store))
    }

    @Test func anExistingSetupSkipsOnboarding() async throws {
        let h = try Harness()
        #expect(!h.runtime.needsOnboarding)
        #expect(OnboardingRecord.isComplete(h.store), "accounts set up before onboarding existed count as onboarded")
    }

    /// Beta test, 5 December 2026: quitting during onboarding after connecting mail skipped the rest on next launch.
    @Test func anOnboardingCutShortAfterConnectResumes() async throws {
        let fresh = try Harness(batches: [], accounts: [])
        #expect(fresh.runtime.needsOnboarding && OnboardingRecord.isStarted(fresh.store), "a first run records that it began")
        let store = try CounterphaseStore.inMemory()
        try OnboardingRecord.markStarted(store)
        let h = try Harness(store: store)       // an account was connected, then the app quit
        #expect(h.runtime.needsOnboarding && !OnboardingRecord.isComplete(h.store))
        h.runtime.finishOnboarding()
        #expect(!h.runtime.needsOnboarding && OnboardingRecord.isComplete(h.store))
    }

    @Test func shadowRowsNeverReachTheScreen() async throws {
        let shadow = FakeClassifier("shadow/v1")
        let h = try await Harness(shadow: shadow).started()
        let store = ClassificationStore(h.store.db)
        #expect(try await store.rows(classifier: shadow.id, shadow: true).count == 4)
        #expect(try await store.rows(shadow: false).allSatisfy { $0.classification.classifier == h.classifier.id })
        #expect(h.item(1)?.matters == true)
    }

    @Test func rulesFloorTagsMailWhenTheClassifierFails() async throws {
        struct Broken: Classifier {
            let id = ClassifierID("broken/v1")
            let isLocal = true
            func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification { throw NoServer() }
        }
        let store = try CounterphaseStore.inMemory()
        try MailAccounts.save([RT.account], to: store)
        let deps = RuntimeDependencies(
            store: store, sync: ScriptedSync(store: store, batches: [RT.batch]), mailActions: PreviewMailActions(),
            reminders: RemindersSource(store: InMemoryReminderStore([]), snoozes: MemorySnoozes()),
            events: EventsSource(store: InMemoryEventStore([])),
            classifiers: { _ in ClassifierSet(primary: Broken(), name: "broken") },
            summaries: { _ in nil }, now: { RT.now }, calendar: RT.calendar, interval: .seconds(3600))
        let runtime = CounterphaseRuntime(deps, accountSaver: NoKeychain())
        await runtime.start()
        await runtime.waitUntilIdle()
        runtime.stop()
        let rows = try await ClassificationStore(store.db).rows(shadow: false)
        #expect(rows.count == 4 && rows.allSatisfy { $0.classification.classifier.rawValue == "rules/v1" })
        // The floor cannot read requests, so only history and the person rule speak.
        #expect(runtime.shell.mail.items.first { $0.id == 1 }?.needs == Needs.none)
    }
}

@Suite struct TagMappingTests {
    func classification(_ picks: [String: String], abstain: [String] = []) -> Classification {
        var answers: [String: [String: Double]] = [:]
        for (q, labels) in QuestionSet.v1.questions where !abstain.contains(q) {
            if let p = picks[q] { answers[q] = Dictionary(uniqueKeysWithValues: labels.map { ($0, $0 == p ? 0.8 : 0.02) }) }
        }
        return Classification(classifier: ClassifierID("t"), questionSet: "v1", modelRevision: "t", answers: answers,
                              abstained: Dictionary(uniqueKeysWithValues: abstain.map { ($0, "no") }), latencyMs: 0)
    }

    @Test func nothingMeansNoTags() {
        #expect(TagMapping.tags(nil, summary: nil) == nil)
    }

    @Test func classifierAloneHasNoRelevance() throws {
        let t = try #require(TagMapping.tags(classification(["sender": "school", "needs": "action", "commercial": "yes"]), summary: nil))
        #expect(t.senderType == "school" && t.needs == "action" && t.commercial && t.relevance == "none" && t.summary.isEmpty)
    }

    @Test func summaryAddsRelevanceActionAndTopics() throws {
        let s = MailSummary(summary: "Text.", senderType: "person", relevance: "kids", needs: "reply", action: "Confirm", topics: ["swim"])
        let t = try #require(TagMapping.tags(classification(["sender": "kids_activity", "needs": "none", "commercial": "no"]), summary: s))
        #expect(t.senderType == "kids_activity" && t.needs == "none", "the classifier's answers win where it answered")
        #expect(t.relevance == "kids" && t.action == "Confirm" && t.topics == ["swim"] && t.summary == "Text.")
    }

    @Test func abstentionsFallBackToTheSummary() throws {
        let s = MailSummary(summary: "", senderType: "work", needs: "reply", commercial: true)
        let t = try #require(TagMapping.tags(classification(["sender": "person"], abstain: ["needs", "commercial"]), summary: s))
        #expect(t.senderType == "person" && t.needs == "reply" && t.commercial)
    }

    @Test func aRefusedSummaryIsNoSummary() throws {
        let refused = MailSummary(summary: "", fallback: true, refused: true)
        #expect(TagMapping.tags(nil, summary: refused) == nil)
        #expect(!TagMapping.shows(refused))
    }

    /// 6 December 2026: a writer's newsletter (category newsletter, summary "writer, not commercial") still showed
    /// "shopping", because the on-device classifier's `shop` beat the summary in TagMapping, whatever the prompt said.
    @Test func aRealSummarysNotAShopBeatsTheClassifiersShop() throws {
        let c = classification(["sender": "shop", "needs": "none", "commercial": "yes"])
        let writer = MailSummary(summary: "This week's essay.", senderType: "writer", needs: "none", commercial: false)
        let t = try #require(TagMapping.tags(c, summary: writer))
        #expect(t.senderType == "writer" && !t.commercial)
        #expect(MattersRules.resolvedKind(category: "newsletter", tags: t, isFavourite: false, bulk: true) == .content)

        // The classifier still wins without a summary, against a summary that agrees it sells, and over a fallback.
        let alone = try #require(TagMapping.tags(c, summary: nil))
        #expect(alone.senderType == "shop" && alone.commercial)
        let selling = MailSummary(summary: "Sale.", senderType: "other", needs: "none", commercial: true)
        #expect(try #require(TagMapping.tags(c, summary: selling)).senderType == "shop")
        let shop = MailSummary(summary: "Order.", senderType: "shop", needs: "none", commercial: false)
        #expect(try #require(TagMapping.tags(c, summary: shop)).senderType == "shop")
        let fallback = MailSummary(summary: "", senderType: "writer", fallback: true)
        let kept = try #require(TagMapping.tags(c, summary: fallback))
        #expect(kept.senderType == "shop" && kept.commercial, "a summary that did not survive the fact check decides nothing")
        // Other classifier answers are untouched.
        let school = try #require(TagMapping.tags(classification(["sender": "school", "commercial": "no"]), summary: writer))
        #expect(school.senderType == "school")
    }

    @Test func summaryBeatsRulesClassifierWhenNonRefused() throws {
        var rules = classification(["sender": "shop", "needs": "none", "commercial": "yes"])
        rules.classifier = ClassifierID("rules/v1")
        // Instant floor when summary is nil or refused.
        let floor = try #require(TagMapping.tags(rules, summary: nil))
        #expect(floor.senderType == "shop" && floor.needs == "none" && floor.commercial)
        let refusedFloor = try #require(TagMapping.tags(rules, summary: MailSummary(summary: "", fallback: true, refused: true)))
        #expect(refusedFloor.senderType == "shop" && refusedFloor.commercial)
        // Once a non-refused summary arrives, its tags beat rules/v1.
        let s = MailSummary(summary: "Friend asking about dinner.", senderType: "person", relevance: "family",
                            needs: "reply", action: "Reply", commercial: false)
        let upgraded = try #require(TagMapping.tags(rules, summary: s))
        #expect(upgraded.senderType == "person" && upgraded.needs == "reply" && !upgraded.commercial && upgraded.relevance == "family")
    }
}

/// Settings → Appearance reaches the running app through `loadPreferences`, as the Settings scene calls it.
@MainActor @Suite struct RuntimeAppearanceTests {
    @Test func runtimePicksUpTheAppearanceChoiceLive() throws {
        let h = try Harness()
        #expect(h.runtime.appearance == AppearancePreferences())
        try h.store.setSetting(AppearancePreferences.key, json: AppearancePreferences(mode: .dark, darkStyle: .mocha))
        h.runtime.loadPreferences()
        #expect(h.runtime.appearance == AppearancePreferences(mode: .dark, darkStyle: .mocha))
    }
}

// MARK: - Later, Read later and the checkmark on the live store (3 December 2026)

@MainActor @Suite struct LaterAndReadLaterRuntimeTests {
    /// The regression for "The Later button doesn't seem to do anything in email": the pill's path, end to end through
    /// the guarded writer and the store. The mail leaves the list and stays out after the reload.
    @Test func laterFromThePillSnoozesAndTheMailLeavesTheList() async throws {
        let h = try await Harness().started()
        let mail = h.runtime.shell.mail
        let ask = try #require(h.item(1))
        let place = try #require(mail.rows.first { $0.item?.id == 1 && !$0.id.hasPrefix("i:later") }?.id)
        mail.beginLater(for: ask)
        #expect(mail.choosingLater && mail.laterChoices.allSatisfy { $0.until > RT.nowStamp })
        let until = mail.laterChoices[1].until
        mail.chooseLater(2)
        await mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(try h.store.snoozed(kind: "mail", now: RT.nowStamp)["1"] == until)
        #expect(h.item(1)?.later == until)
        #expect(!mail.rows.contains { $0.id == place }, "not in its old place after the reload either")
        #expect(mail.rows.contains { $0.id == "g:later" })
        #expect(h.connections.attempts == 0, "Later is local")
    }

    /// Read later hides the mail here only, the Reading list keeps the body while it is saved, and archiving or
    /// pruning at the source never takes it off the Reading list.
    @Test func readLaterHidesTheMailLocallyAndTheReadingListKeepsIt() async throws {
        let h = try await Harness().started()
        let letter = try #require(h.item(3))
        try h.store.saveBody(StoredBody(msgID: 3, raw: Data("Subject: x\r\n\r\nThe whole letter.".utf8), text: "The whole letter.",
                                        kind: "plain", rich: false, fetched: RT.nowStamp))
        h.runtime.shell.saveForLater(letter)
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(3) == nil, "out of Mail")
        #expect(try h.store.hiddenIDs().contains(3))
        #expect(try h.store.inboxLocations()[3] != nil, "the mailbox is not touched")
        #expect(h.connections.attempts == 0)
        let saved = try #require(h.runtime.shell.readingList.saved.first { $0.mailID == 3 })
        #expect(h.runtime.shell.readingList.isSaved(ref: saved.ref))

        // Gone from the inbox elsewhere (archived on another device): the body stays while it is saved.
        let loc = try #require(try h.store.inboxLocations()[3])
        _ = try h.store.markGone(account: loc.location.account, folder: loc.location.folder, uidvalidity: loc.location.uidvalidity,
                                 uids: [loc.location.uid], now: RT.nowStamp)
        try h.store.pruneBodies()
        #expect(try h.store.body(msgID: 3)?.text == "The whole letter.")
        h.runtime.shell.readingList.reload()
        #expect(h.runtime.shell.readingList.saved.contains { $0.mailID == 3 }, "still on the Reading list")
        #expect(try h.store.savedText(ref: saved.ref) != nil)
    }

    @Test func readLaterUndoShowsTheMailAgain() async throws {
        let h = try await Harness().started()
        let letter = try #require(h.item(3))
        h.runtime.shell.saveForLater(letter)
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(3) == nil)
        h.runtime.shell.mail.undo()
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        #expect(h.item(3) != nil)
        #expect(try !h.store.hiddenIDs().contains(3))
        #expect(!h.runtime.shell.readingList.saved.contains { $0.mailID == 3 })
    }

    @Test func checkmarkFollowsTheMailSetting() async throws {
        let h = try await Harness().started()
        var prefs = MailPreferences()
        prefs.checkmark = .delete
        try h.store.setSetting(MailPreferences.key, json: prefs)
        h.runtime.loadPreferences()
        #expect(h.runtime.shell.mail.checkmark == .delete)
        let ask = try #require(h.item(1))
        h.runtime.shell.mail.dismiss(ask)
        #expect(h.item(1) == nil, "it leaves at once")
        await h.runtime.shell.mail.pending?.value
        await h.runtime.waitUntilIdle()
        // No server here: the move to Trash fails and the mail comes back with a fixed line.
        #expect(h.item(1) != nil)
        #expect(h.connections.attempts == 1)
        #expect(h.runtime.shell.mail.status.hasSuffix("the mail is back in the inbox"))
    }
}

/// The bonsai's records (Bonsai/, Runtime/RuntimeBonsai.swift) reach the shell with the other preferences, and a drink
/// is saved to the store.
@MainActor @Suite struct RuntimeBonsaiTests {
    @Test func notPlantedOnAFreshStore() throws {
        let h = try Harness()
        let bonsai = h.runtime.shell.bonsai
        #expect(bonsai.showing == nil)
        #expect(BonsaiSectionState(shown: h.runtime.shell.extras.shows(.bonsai), model: bonsai) == .notPlanted)
        #expect(try h.store.setting(BonsaiGarden.key) == nil, "nothing is written until you pick one")
    }

    @Test func settingsSwitchPlantsAndADrinkIsKept() throws {
        let h = try Harness()
        try h.store.setSetting(BonsaiPreferences.key, json: BonsaiPreferences(enabled: true, style: .maple, offerAnswered: true))
        h.runtime.loadPreferences()
        let bonsai = h.runtime.shell.bonsai
        bonsai.tidies = false
        #expect(bonsai.showing == .maple)
        bonsai.water()
        let stored = try #require(try h.store.setting(BonsaiGarden.key, as: BonsaiGarden.self))
        #expect(stored[.maple]?.lastWatered == RT.now)
        #expect(stored[.juniper] == nil)
        // A relaunch reads the same tree.
        h.runtime.loadPreferences(launch: true)
        #expect(h.runtime.shell.bonsai.garden == stored)
        // Hiding the section keeps the tree planted.
        h.runtime.shell.extras.setShown(.bonsai, false)
        #expect(try h.store.setting(BonsaiPreferences.key, as: BonsaiPreferences.self)?.enabled == true)
        h.runtime.loadPreferences(launch: true)
        #expect(BonsaiSectionState(shown: h.runtime.shell.extras.shows(.bonsai), model: h.runtime.shell.bonsai) == .hidden)
        #expect(h.runtime.shell.bonsai.showing == .maple)
    }

    @Test func threeTreesFromTheFirstVersionBecomeOneAtLaunch() throws {
        let h = try Harness()
        // Exactly what the first version wrote.
        try h.store.setSetting(BonsaiPreferences.key, #"{"enabled":true,"styles":["juniper","maple","cherry"],"offerAnswered":true}"#)
        let planted = RT.now.addingTimeInterval(-40 * 86_400)
        let garden = BonsaiGarden(trees: ["juniper": BonsaiTree(planted: planted, lastWatered: RT.now.addingTimeInterval(-3600), tended: 30),
                                          "maple": BonsaiTree(planted: planted, tended: 12), "cherry": BonsaiTree(planted: planted, tended: 20)])
        try h.store.setSetting(BonsaiGarden.key, json: garden)
        h.runtime.loadPreferences(launch: true)
        let bonsai = h.runtime.shell.bonsai
        #expect(bonsai.showing == .juniper && bonsai.tree?.tended == 30)
        #expect(bonsai.garden == garden, "the other two are kept")
    }
}

/// The side panel's first look at Focus timer, Sound and Bonsai, read from the Brief's old records at launch
/// (Runtime/RuntimeExtras.swift), and the focus tools' record (Runtime/RuntimeFocusTools.swift).
@MainActor @Suite struct RuntimeSidePanelMigrationTests {
    @Test func aFreshStoreFoldsThemAndSavesTheFirstLookOnce() throws {
        let h = try Harness()
        let extras = h.runtime.shell.extras
        #expect(ExtrasSection.calm.allSatisfy { extras.shows($0) && extras.isFolded($0) })
        let stored = try #require(try h.store.setting(ExtrasPreferences.key, as: ExtrasPreferences.self))
        #expect(Set(stored.met) == Set(ExtrasSection.allCases))
        // Opened and then relaunched: not folded again.
        extras.toggleFold(.sound)
        h.runtime.loadPreferences(launch: true)
        #expect(!h.runtime.shell.extras.isFolded(.sound))
    }

    @Test func whatWasOnTheBriefShowsInThePanel() throws {
        let h = try Harness()
        try h.store.setSetting(ExtrasPreferences.key, #"{"hidden":["spending"],"folded":[],"order":["notes"]}"#)
        try h.store.setSetting(FocusToolPreferences.key, #"{"shown":["pomodoro"],"focusMinutes":45,"encouraging":false}"#)
        try h.store.setSetting(BonsaiPreferences.key, #"{"enabled":true,"style":"cherry","size":3.8,"spot":{"side":"left","level":"top"},"offerAnswered":true}"#)
        h.runtime.loadPreferences(launch: true)
        let shell = h.runtime.shell
        #expect(shell.extras.shows(.focusTimer) && !shell.extras.isFolded(.focusTimer))
        #expect(shell.extras.shows(.bonsai) && !shell.extras.isFolded(.bonsai) && shell.bonsai.showing == .cherry)
        #expect(shell.extras.shows(.sound) && shell.extras.isFolded(.sound), "the Sound widget was not on the Brief")
        #expect(!shell.extras.shows(.spending) && shell.extras.ordered.first == .notes, "earlier choices kept")
        #expect(shell.focusTools.preferences.focusMinutes == 45 && shell.focusTools.pomodoro.label(at: RT.now) == "45:00")
        #expect(!shell.brief.encouraging, "the greeting switch still reads from the same record")
        // The old records are only read.
        #expect(try h.store.setting(FocusToolPreferences.key, as: FocusToolPreferences.self)?.legacyShown == ["pomodoro"])
    }

    @Test func aBonsaiTurnedDownOnTheBriefStaysHidden() throws {
        let h = try Harness()
        try h.store.setSetting(ExtrasPreferences.key, nil)        // as before the move: no side panel record yet
        try h.store.setSetting(BonsaiPreferences.key, json: BonsaiPreferences(enabled: false, offerAnswered: true))
        h.runtime.loadPreferences(launch: true)
        #expect(!h.runtime.shell.extras.shows(.bonsai))
        #expect(BonsaiSectionState(shown: h.runtime.shell.extras.shows(.bonsai), model: h.runtime.shell.bonsai) == .hidden)
    }
}
