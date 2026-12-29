// Noise cancellation for agent messages: a table of synthetic posts and run states → needs you / done / alert / held,
// teaching per agent and kind, and the sorting model only when the rules are unsure. Invented text throughout.

import Testing
import Foundation
@testable import CounterphaseCore

@Suite struct NoiseFilterTests {
    static let ts = "2026-12-02T09:00:00Z"

    static func post(_ kind: AgentPostKind, _ title: String, body: String? = nil, items: [AgentPostItem]? = nil, handover: String? = nil,
                     options: [AgentPostOption]? = nil) -> AgentPost {
        AgentPost(agent: "helper", id: "p1", kind: kind, title: title, ts: ts, body: body, items: items, handoverID: handover, options: options)
    }

    struct Row: Sendable, CustomStringConvertible {
        var post: AgentPost
        var expect: NoiseSignal?
        var reason: String?
        var description: String { "\(post.kind.rawValue): \(post.title)" }
    }

    static let opts = [AgentPostOption(id: "a", label: "Yes"), AgentPostOption(id: "b", label: "No")]

    static let table: [Row] = [
        // Explicit fields
        Row(post: post(.question, "Book the table?", options: opts), expect: .needsYou, reason: "Needs you: asks you to decide"),
        Row(post: post(.note, "Done: everything synced"), expect: .held, reason: "Quiet: a note for the record"),
        Row(post: post(.alert, "Parcel delayed", items: [AgentPostItem(key: "k", title: "Courier moved it", due: "2026-12-02")]),
            expect: .alert, reason: "Alert: has a deadline"),
        Row(post: post(.result, "Draft ready", handover: "h-1"), expect: .done, reason: "Done: the work you handed over"),
        Row(post: post(.brief, "Morning", items: [AgentPostItem(key: "a", title: "A friend asks about lunch", suggest: "reply")]),
            expect: .needsYou, reason: "Needs you: something in it needs you"),
        Row(post: post(.brief, "Morning", items: [AgentPostItem(key: "a", title: "Photos from the walk", suggest: "read")]),
            expect: .done, reason: "Done: the digest you set up"),
        Row(post: post(.brief, "Morning", items: [AgentPostItem(key: "a", title: "Newsletter", hint: "low")]),
            expect: .held, reason: "Quiet: the agent marked it all low"),
        Row(post: post(.brief, "Morning"), expect: .held, reason: "Quiet: an empty digest"),
        // Wording
        Row(post: post(.alert, "Backup failed on the home server"), expect: .alert, reason: "Alert: something failed"),
        Row(post: post(.alert, "Please approve the renewal"), expect: .needsYou, reason: "Needs you: asks for approval"),
        Row(post: post(.result, "Blocked: need your login to continue"), expect: .needsYou, reason: "Needs you: blocked"),
        Row(post: post(.result, "Still working on the import, step 2 of 4"), expect: .held, reason: "Quiet: progress update"),
        Row(post: post(.result, "Heartbeat"), expect: .held, reason: "Quiet: routine check-in"),
        Row(post: post(.result, "Finished the report"), expect: .held, reason: "Quiet: a result you did not hand over"),
        Row(post: post(.result, "Which hotel should I pick?"), expect: .needsYou, reason: "Needs you: asks you a question"),
        // Unsure: nothing either way
        Row(post: post(.result, "Garden notes for the week"), expect: nil, reason: nil),
        Row(post: post(.alert, "Swimming pool timetable"), expect: nil, reason: nil),
    ]

    @Test(arguments: table)
    func classification(_ row: Row) {
        let v = AgentNoise.rules(row.post)
        #expect(v?.signal == row.expect)
        #expect(v?.reason == row.reason)
        // With no model, unsure is held and says so.
        if row.expect == nil {
            #expect(AgentNoise.unsure(row.post))
            #expect(AgentNoise.verdict(row.post) == NoiseVerdict(.held, "Quiet: nothing in it needs you", basis: .unsure))
        }
    }

    @Test(arguments: [
        ("needs_you", NoiseSignal.needsYou), ("awaiting_approval", .needsYou), ("blocked", .needsYou), ("requires_action", .needsYou),
        ("failed", .alert), ("error", .alert), ("stopped", .alert),
        ("completed", .done), ("finished", .done), ("succeeded", .done),
        ("started", .held), ("running", .held), ("queued", .held), ("in_progress", .held), ("heartbeat", .held),
        ("cancelled", .held), ("interrupted", .held),
    ])
    func runStates(_ word: String, _ signal: NoiseSignal) {
        let v = NoiseRules.runState(word)
        #expect(v?.signal == signal)
        #expect(v?.basis == .fields)
    }

    @Test func runStateReasons() {
        #expect(NoiseRules.runState("failed")?.reason == "Alert: run failed")
        #expect(NoiseRules.runState("completed")?.reason == "Done")
        #expect(NoiseRules.runState("awaiting_approval")?.reason == "Needs you: asks for approval")
        #expect(NoiseRules.runState("whatever") == nil)
    }

    @Test func modelVerdictSupersedesWordingAndUnsureButNeverFields() {
        let unsure = Self.post(.result, "Garden notes for the week")
        let model = NoiseVerdict(.needsYou, "Needs you: the sorting model reads it as asking you", basis: .model)
        #expect(AgentNoise.unsure(unsure))
        #expect(AgentNoise.verdict(unsure, model: model) == model)
        // Wording is the instant floor when model == nil, but a cached model verdict supersedes it.
        let wording = Self.post(.result, "Finished the report")
        #expect(AgentNoise.rules(wording)?.basis == .wording)
        #expect(AgentNoise.unsure(wording))
        #expect(AgentNoise.verdict(wording).signal == .held)
        let done = NoiseVerdict(.done, "Done: the model saw a finished deliverable", basis: .model)
        #expect(AgentNoise.verdict(wording, model: done) == done)
        // Explicit fields are never overridden by the model and do not request model judgement.
        let note = Self.post(.note, "Garden notes for the week")
        #expect(!AgentNoise.unsure(note))
        #expect(AgentNoise.verdict(note, model: model).signal == .held)
        let question = Self.post(.question, "Pick one", options: Self.opts)
        let quiet = NoiseVerdict(.held, "Quiet: routine", basis: .model)
        #expect(!AgentNoise.unsure(question))
        #expect(AgentNoise.verdict(question, model: quiet).signal == .needsYou)
    }

    @Test func teachingHoldsAndShowsPerAgentAndKind() {
        var t = NoiseTeaching()
        let done = Self.post(.result, "Draft ready", handover: "h-1")
        t.record(agent: "helper", kind: "result", show: false)
        #expect(AgentNoise.verdict(done, teaching: t).signal == .done)        // one thumb is not enough
        t.record(agent: "helper", kind: "result", show: false)
        let held = AgentNoise.verdict(done, teaching: t)
        #expect(held.signal == .held && held.basis == .taught)
        #expect(held.reason == "Quiet: you kept 2 like this quiet")
        // Another agent, or another kind, is untouched.
        var other = done; other.agent = "other"
        #expect(AgentNoise.verdict(other, teaching: t).signal == .done)
        // A question is never held by teaching; a failure neither.
        t.record(agent: "helper", kind: "question", show: false); t.record(agent: "helper", kind: "question", show: false)
        #expect(AgentNoise.verdict(Self.post(.question, "Pick one", options: Self.opts), teaching: t).signal == .needsYou)

        var up = NoiseTeaching()
        let progress = Self.post(.result, "Still working on the import, step 2 of 4")
        up.record(agent: "helper", kind: "result", show: true); up.record(agent: "helper", kind: "result", show: true)
        #expect(AgentNoise.verdict(progress, teaching: up) == NoiseVerdict(.done, "Shown: you asked to see these", basis: .taught))
        // Notes never show by teaching.
        up.record(agent: "helper", kind: "note", show: true); up.record(agent: "helper", kind: "note", show: true)
        #expect(AgentNoise.verdict(Self.post(.note, "For the record"), teaching: up).signal == .held)
    }

    @Test func teachingRoundTrips() throws {
        var t = NoiseTeaching()
        t.record(agent: "helper", kind: "alert", show: true)
        let back = try JSONDecoder().decode(NoiseTeaching.self, from: JSONEncoder().encode(t))
        #expect(back.tally(agent: "helper", kind: "alert") == NoiseTeaching.Tally(up: 1, down: 0))
    }

    struct FakeClassifier: Classifier {
        var needs: [String: Double]
        var id: ClassifierID { ClassifierID("fake/v1") }
        var isLocal: Bool { true }
        func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
            Classification(classifier: id, questionSet: "v1", modelRevision: "1", answers: ["needs": needs], latencyMs: 1)
        }
    }

    @Test func classifierJudge() async {
        let text = NoiseText(agent: "helper", title: "Garden notes")
        #expect(await ClassifierNoiseJudge(FakeClassifier(needs: ["action": 0.8, "none": 0.2])).judge(text)?.signal == .needsYou)
        #expect(await ClassifierNoiseJudge(FakeClassifier(needs: ["none": 0.9])).judge(text)?.signal == .held)
        // Not confident either way: no verdict.
        #expect(await ClassifierNoiseJudge(FakeClassifier(needs: ["reply": 0.5, "none": 0.5])).judge(text) == nil)
    }
}
