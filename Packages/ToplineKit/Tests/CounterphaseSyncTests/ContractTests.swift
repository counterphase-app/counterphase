// Slice 0 of the iPhone plan (docs/proposals/2026-12-06-iphone-architecture.md §7): every record kind against a golden
// file, byte for byte; lenient enums; unknown kinds skipped by every transport; the clear `keyID`. Invented data only.

import Testing
import Foundation
import CloudKit
@testable import CounterphaseSync
@testable import CounterphaseSyncCloudKit

/// One invented sample per record kind, the content of the goldens.
enum GoldenSamples {
    static let intentID = UUID(uuidString: "0B7E4C2A-3D5F-4A61-9B8C-7D6E5F4A3B2C")!

    static func mail() -> MailSnapshot {
        MailSnapshot(composed: t0, device: "mac-1",
                     needsYou: [MailCard(id: "n1", from: "Sam Rivera", subject: "Venue", line: "Asks you to pick a venue.", place: .needsYou,
                                         received: t0.addingTimeInterval(-600), needsReply: true, why: "Asks you a question",
                                         excerpt: "Could you pick one of the two by Friday?",
                                         replies: [ReplyChip(label: "The first", body: "Hi Sam,\n\nThe first one, please.\n\nAlex"),
                                                   ReplyChip(label: "Ask", body: "Hi Sam,\n\n[gap]\n\nAlex", hasGap: true)],
                                         frame: ReplyFrame(greeting: "Hi Sam,", closing: "Alex"))],
                     worthReading: [MailCard(id: "w1", from: "The Weekly Field Notes", subject: "Rivers", line: "A long read.",
                                             place: .worthReading, received: t0.addingTimeInterval(-7200))],
                     held: [MailCard(id: "h1", from: "Harbour Books", subject: "Shipped", line: "Arrives Saturday.", place: .held,
                                     received: t0.addingTimeInterval(-3600), unread: false, why: "An order update")],
                     heldTotal: 12)
    }

    static func agents() -> AgentsSnapshot {
        AgentsSnapshot(composed: t0, device: "mac-1",
                       agents: [AgentInfo(id: "hermes", name: "Hermes", mark: "h", route: .unattended),
                                AgentInfo(id: "codex", name: "Codex", mark: "c", route: .attended)],
                       questions: [AgentQuestionCard(id: "q1", agent: "Hermes", question: "Book the 08:12 or the 09:40?", choices: ["08:12", "09:40"],
                                                     asked: t0.addingTimeInterval(-300), kind: .question, answerable: true, takesText: true,
                                                     requestID: "req-1", model: "Model A", project: "Trips", confirmed: true),
                                   AgentQuestionCard(id: "q2", agent: "Codex", question: "Run the tests?", asked: t0, kind: .approval,
                                                     detail: "make test")],
                       runs: [AgentRunCard(id: "r1", agent: "Hermes", model: "Model A", project: "Trips", state: .running, title: "Plan Saturday",
                                           step: "Checking trains", started: t0.addingTimeInterval(-900), updated: t0, helpers: 1,
                                           steps: ["Read the request", "Checking trains"])],
                       finished: [AgentRunCard(id: "r0", agent: "Hermes", state: .finished, title: "Weekly summary",
                                               started: t0.addingTimeInterval(-7200), updated: t0.addingTimeInterval(-6000))])
    }

    static func reading() -> ReadingSnapshot {
        ReadingSnapshot(composed: t0, device: "mac-1", items: [
            ReadingItem(id: "s1", kind: .article, title: "Quiet mornings", source: "Slow Notes", gist: "An essay.", minutes: 6, saved: t0,
                        url: URL(string: "https://example.com/a"), author: "J. Doe", why: "You read Slow Notes often", hasText: true),
            ReadingItem(id: "x1", kind: .post, shelf: .x, title: "A thread on maps", source: "X", saved: t0, handle: "@maps"),
        ])
    }

    static func text() -> ReadingText { ReadingText(id: "s1", text: "The whole essay, invented for the test.") }

    static func thread() -> ThreadBody {
        ThreadBody(id: "n1", summary: "Sam asks you to pick a venue.",
                   messages: [ThreadMessage(from: "Sam Rivera", at: t0.addingTimeInterval(-600), text: "Could you pick one by Friday?"),
                              ThreadMessage(from: "Alex", at: t0.addingTimeInterval(-86_400), text: "Happy to help.", mine: true)],
                   attachments: ["venues.pdf"], expires: t0.addingTimeInterval(ThreadBody.lifetime))
    }

    static func answer() -> AskAnswer {
        AskAnswer(intent: intentID, text: "Two venues were offered [1].",
                  sources: [AnswerSource(number: 1, title: "Venue", target: .init(.mail, "n1"))], model: "Model A", at: t0)
    }

    static func draft() -> DraftText { DraftText(intent: intentID, text: "Hi Sam,\n\nThe first.\n\nAlex") }

    static func nudge() -> Nudge { Nudge(question: "q1", at: t0) }

    static func intent() -> ActionIntent {
        ActionIntent(id: intentID, created: t0, device: "phone-1", target: .init(.mail, "n1"), verb: .reply(text: "Hi Sam,\n\nThe first.\n\nAlex"),
                     notAfter: t0.addingTimeInterval(86_400), basis: t0.addingTimeInterval(-60))
    }

    static func ack() -> ActionAck { ActionAck(intent: intentID, outcome: .alreadyDone, message: "That mail is no longer in your inbox", at: t0) }

    static func device() -> DeviceInfo {
        DeviceInfo(id: "mac-1", name: "Test Mac", platform: .mac, appVersion: "0.1.0", schema: 1, lastSeen: t0, publishes: true)
    }

    /// Name, encoded bytes, and a check that the golden decodes to the sample.
    static func all() throws -> [(String, Data, (Data) throws -> Bool)] {
        func entry<R: SyncRecord & Equatable>(_ name: String, _ r: R) throws -> (String, Data, (Data) throws -> Bool) {
            (name, try Sealer.encoder().encode(r), { try Sealer.decoder().decode(R.self, from: $0) == r })
        }
        return [
            try entry("brief-v1", sampleBrief()), try entry("mail-v1", mail()), try entry("agents-v1", agents()),
            try entry("reading-v1", reading()), try entry("text-v1", text()), try entry("thread-v1", thread()),
            try entry("answer-v1", answer()), try entry("draft-v1", draft()), try entry("nudge-v1", nudge()),
            try entry("intent-v1", intent()), try entry("ack-v1", ack()), try entry("device-v1", device()),
        ]
    }
}

/// Writes the goldens once, by hand: `COUNTERPHASE_WRITE_GOLDEN=1 swift test --filter GoldenWriter`. Regenerated once on
/// 6 December 2026, before anything shipped (plan §2.3, rule 3). After the first TestFlight build they are fixed: never
/// regenerate them to make a failing compatibility test pass.
@Suite struct GoldenWriter {
    @Test func write() throws {
        guard ProcessInfo.processInfo.environment["COUNTERPHASE_WRITE_GOLDEN"] == "1" else { return }
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Golden")
        for (name, data, _) in try GoldenSamples.all() { try data.write(to: dir.appendingPathComponent(name + ".json")) }
    }
}

@Suite struct ContractTests {
    @Test func everyKindHasAGoldenThatDecodesAndReencodesByteForByte() throws {
        let samples = try GoldenSamples.all()
        // One golden per record kind, so a new kind cannot ship without one.
        let kinds = Set(samples.map { String($0.0.dropLast(3)) })
        #expect(kinds == Set(RecordKind.allCases.map(\.rawValue)))
        for (name, data, decodesToSample) in samples {
            let golden = try SnapshotCompatibilityTests.golden(name)
            #expect(try decodesToSample(golden), "\(name) decodes to the sample")
            #expect(data == golden, "\(name) re-encodes byte for byte")
        }
    }

    @Test func aSnapshotWithUnknownValuesStillDecodes() throws {
        // A newer Mac: a new shelf, a new mail place, a new outcome, platform, route and run state.
        let reading = #"{"composed":1796370000000,"device":"mac-1","items":[{"id":"a","kind":"podcast","shelf":"listen","title":"New","source":"S","saved":1796370000000},{"id":"b","kind":"article","shelf":"forYou","title":"Kept","source":"S","saved":1796370000000}]}"#
        let r = try Sealer.decoder().decode(ReadingSnapshot.self, from: Data(reading.utf8))
        #expect(r.items.map(\.id) == ["b"])                                  // the unknown shelf is dropped
        let kindOnly = #"{"id":"a","kind":"podcast","shelf":"forYou","title":"T","source":"S","saved":1796370000000}"#
        #expect(try Sealer.decoder().decode(ReadingItem.self, from: Data(kindOnly.utf8)).kind == .article)     // defaulted

        let card = #"{"id":"c","from":"F","subject":"S","line":"L","place":"pinnedForever","received":1796370000000}"#
        #expect(try Sealer.decoder().decode(MailCard.self, from: Data(card.utf8)).place == .unknown)
        let mail = #"{"composed":1796370000000,"device":"mac-1","needsYou":[\#(card)]}"#
        #expect(try Sealer.decoder().decode(MailSnapshot.self, from: Data(mail.utf8)).needsYou.count == 1)

        let ack = #"{"intent":"0B7E4C2A-3D5F-4A61-9B8C-7D6E5F4A3B2C","outcome":"partly","message":"m","at":1796370000000}"#
        #expect(try Sealer.decoder().decode(ActionAck.self, from: Data(ack.utf8)).outcome == .unknown)
        let device = #"{"id":"d","name":"N","platform":"vision","appVersion":"1","schema":1,"lastSeen":1796370000000}"#
        #expect(try Sealer.decoder().decode(DeviceInfo.self, from: Data(device.utf8)).platform == .unknown)
        let agent = #"{"id":"a","name":"A","route":"teleport"}"#
        #expect(try Sealer.decoder().decode(AgentInfo.self, from: Data(agent.utf8)).route == AgentInfo.Route.none)
        let question = #"{"id":"q","agent":"A","question":"Q","asked":1796370000000,"kind":"poll","answerable":true}"#
        let q = try Sealer.decoder().decode(AgentQuestionCard.self, from: Data(question.utf8))
        #expect(q.kind == .unknown && !q.showsChips)                         // never answerable from the phone
        let target = #"{"kind":"calendar","id":"x"}"#
        #expect(try Sealer.decoder().decode(ActionIntent.Target.self, from: Data(target.utf8)).kind == .unknown)
        #expect(try Sealer.decoder().decode(IntentState.self, from: Data(#""paused""#.utf8)) == .unknown)
    }

    @Test func approvalsAndSecretsNeverShowChips() {
        for kind in [AgentQuestionCard.Kind.approval, .secret, .unknown] {
            #expect(!AgentQuestionCard(id: "q", agent: "A", question: "Q", choices: ["Yes", "No"], asked: t0, kind: kind, answerable: true).showsChips)
        }
        #expect(AgentQuestionCard(id: "q", agent: "A", question: "Q", choices: ["Yes"], asked: t0, answerable: true).showsChips)
        #expect(!AgentQuestionCard(id: "q", agent: "A", question: "Q", asked: t0, answerable: true, confirmed: false).showsChips)
    }

    @Test func everyVerbRoundTripsAndHasItsClass() throws {
        let verbs: [(ActionIntent.Verb, ActionIntent.IntentClass)] = [
            (.archive, .reversible), (.later(until: t0), .reversible), (.show, .reversible), (.holdBack, .reversible),
            (.save(url: URL(string: "https://example.com")!, title: "T"), .reversible), (.done, .reversible),
            (.teachFeed(less: true), .reversible), (.highlight(quote: "Q", note: "N"), .reversible), (.markDone, .reversible),
            (.reply(text: "R"), .irreversible), (.answer(text: "A"), .irreversible), (.dispatch(text: "D"), .irreversible),
            (.handOff(agent: "hermes", note: "N"), .irreversible),
            (.ask(text: "Q"), .request), (.fetchThread, .request), (.rewrite(text: "T", tone: "shorter"), .request),
            (.unknown("future"), .unknown),
        ]
        for (verb, cls) in verbs {
            #expect(verb.intentClass == cls)
            if case .unknown = verb { continue }
            #expect(try Sealer.decoder().decode(ActionIntent.Verb.self, from: Sealer.encoder().encode(verb)) == verb)
        }
        // Lifetimes (plan §4.1): 24 hours for irreversible, 2 hours for ask, 10 minutes for the other requests.
        let reply = ActionIntent.make(created: t0, device: "p", target: .init(.mail, "c"), verb: .reply(text: "R"))
        #expect(reply.deadline == t0.addingTimeInterval(86_400))
        #expect(ActionIntent.make(created: t0, device: "p", target: .init(.none, ""), verb: .ask(text: "Q")).deadline == t0.addingTimeInterval(7200))
        #expect(ActionIntent.make(created: t0, device: "p", target: .init(.mail, "c"), verb: .fetchThread).deadline == t0.addingTimeInterval(600))
        #expect(ActionIntent.make(created: t0, device: "p", target: .init(.mail, "c"), verb: .archive).notAfter == nil)
    }

    @Test func capsHold() {
        let long = String(repeating: "x", count: 1000)
        let card = MailCard(id: "c", from: "F", subject: "S", line: "L", place: .needsYou, received: t0, excerpt: long,
                            replies: [ReplyChip(label: "1", body: "a"), ReplyChip(label: "2", body: "b"), ReplyChip(label: "3", body: "c")])
        #expect(card.excerpt?.count == MailCard.excerptCap && card.replies.count == 2)
        let many = (0..<50).map { MailCard(id: "\($0)", from: "F", subject: "S", line: "L", place: .needsYou, received: t0) }
        #expect(MailSnapshot(composed: t0, device: "m", needsYou: many).needsYou.count == 30)
        let messages = (0..<10).map { _ in ThreadMessage(from: "F", at: t0, text: String(repeating: "y", count: 3000)) }
        let thread = ThreadBody(id: "t", summary: "S", messages: messages, expires: t0)
        let total = thread.messages.reduce(0) { $0 + $1.text.count }
        #expect(thread.messages.count <= ThreadBody.messagesCap && total <= ThreadBody.characterCap)
        #expect(thread.cut)
        #expect(ReadingText(id: "r", text: String(repeating: "z", count: 70_000)).cut)
    }

    @Test func anEnvelopeOfAnUnknownKindIsSkippedByEveryTransport() async throws {
        let ring = SyncKeyring.generate()
        let good = try Sealer.seal(sampleBrief(), with: ring, at: t0)
        var json = String(decoding: try Sealer.encoder().encode(good), as: UTF8.self)
        json = json.replacingOccurrences(of: #""kind":"brief""#, with: #""kind":"hologram""#)

        // Folder: a file of an unknown kind, filed among the Briefs, and a folder of its own.
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("cp-unknown-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let folder = FolderSyncTransport(root: root)
        try await folder.put(good)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("hologram"), withIntermediateDirectories: true)
        try Data(json.utf8).write(to: root.appendingPathComponent("brief/other.json"))
        try Data(json.utf8).write(to: root.appendingPathComponent("hologram/x.json"))
        #expect(try await folder.list(.briefSnapshot).map(\.recordID) == ["current"])
        #expect(try await folder.get(.briefSnapshot, id: "other") == nil)

        // Mirror: the same file left on disk is removed on load, and counted.
        let mirrorRoot = root.appendingPathComponent("mirror")
        let mirror = SyncMirror(root: mirrorRoot)
        try await mirror.write(MirrorEntry(envelope: good))
        let entry = String(decoding: try Sealer.encoder().encode(MirrorEntry(envelope: good)), as: UTF8.self)
            .replacingOccurrences(of: #""kind":"brief""#, with: #""kind":"hologram""#)
        try Data(entry.utf8).write(to: mirrorRoot.appendingPathComponent("brief/stray.json"))
        let reopened = SyncMirror(root: mirrorRoot)
        #expect(try await reopened.list(.briefSnapshot).map(\.envelope.recordID) == ["current"])

        // CloudKit: a record of an unknown kind maps to nothing.
        let record = CKSyncEngineDriver.record(for: ServerRecord(envelope: good))
        record["kind"] = "hologram" as NSString
        #expect(CKSyncEngineDriver.envelope(from: record) == nil)
        #expect(RecordName.parse("hologram.x") == nil)

        // Composite and memory carry only what decodes: the JSON itself does not.
        #expect((try? Sealer.decoder().decode(Envelope.self, from: Data(json.utf8))) == nil)
    }

    @Test func twoDifferentKeysSaySoInsteadOfTampering() throws {
        let mine = SyncKeyring.generate()
        let theirs = SyncKeyring.generate()      // also version 1, another key
        let env = try Sealer.seal(sampleBrief(), with: theirs)
        #expect(env.keyID == theirs.current.id && env.keyID?.count == 8)
        #expect(throws: SealError.otherKey(version: 1, found: theirs.current.id)) { try Sealer.open(env, as: BriefSnapshot.self, with: mine) }
        // An envelope from before keyID still opens, and still reports tampering under the wrong key.
        var old = env
        old.keyID = nil
        #expect(throws: SealError.tampered) { try Sealer.open(old, as: BriefSnapshot.self, with: mine) }
        #expect(try Sealer.open(old, as: BriefSnapshot.self, with: theirs) == sampleBrief())
    }

    @Test func intentsAreSealedPendingAndTheStateIsOutsideTheSeal() throws {
        let ring = SyncKeyring.generate()
        let env = try Sealer.seal(GoldenSamples.intent(), with: ring)
        #expect(env.state == .pending)
        let claimed = env.with(state: .claimed, by: "mac-1")
        #expect(claimed.stamp == IntentStamp(.claimed, by: "mac-1"))
        // Changing the state does not break the seal.
        #expect(try Sealer.open(claimed, as: ActionIntent.self, with: ring) == GoldenSamples.intent())
    }
}
