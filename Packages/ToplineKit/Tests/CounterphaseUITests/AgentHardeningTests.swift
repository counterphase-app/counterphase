// Slice E: hosted status summaries send categories only; agent reply drafts bound to full identity
// (connection + thread + request + revision) and revalidated at send; unsigned notices are never replyable;
// option ids and skill wording guard against mislabelled options.

import Foundation
import Testing
@testable import CounterphaseAgentKit
@testable import CounterphaseCore
@testable import CounterphaseModels
@testable import CounterphaseUI
@testable import ToplineCore

@Suite struct AgentHardeningTests {
    private static let now = Date(timeIntervalSince1970: 1_796_120_000)

    private final class Counter<T>: @unchecked Sendable {
        private let lock = NSLock()
        private var storage: T
        init(_ value: T) { self.storage = value }
        func withLock<R>(_ body: (inout T) -> R) -> R { lock.withLock { body(&storage) } }
    }

    private struct HostedCaptureProvider: ModelProvider {
        let id: ProviderID = "openai"
        let displayName = "OpenAI"
        let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: false)
        let onRequest: @Sendable (ModelRequest) -> String
        func complete(_ request: ModelRequest) async throws -> ModelResponse {
            ModelResponse(text: onRequest(request), stopReason: .endTurn, usage: TokenUsage(inputTokens: 10, outputTokens: 10), model: "gpt-test")
        }
        func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
            AsyncThrowingStream { $0.finish() }
        }
        func embed(_ texts: [String]) async throws -> [[Float]] { [] }
    }

    @Test func hostedStatusSummarySendsActivityCategoriesOnlyNeverCommandsOrUserText() async throws {
        let secretToken = "CANARY_SECRET_TOKEN_98765"
        let secretUser = "CANARY_USER_PROMPT_43210"
        let secretTitle = "CANARY_CHAT_TITLE_55555"
        let secretQuestion = "CANARY_WAITING_QUESTION_11111"

        let input = AgentStatusInput(
            agent: "T3 Code",
            title: secretTitle,
            phase: .working,
            waitingFor: secretQuestion,
            helpersWorking: 1,
            helpersDone: 2,
            lines: [
                "You: \(secretUser)",
                "Ran curl -H 'Authorization: Bearer \(secretToken)' https://internal.example/api",
                "Edited SecretConfig.swift",
                "Ran swift test --filter AuthTests",
            ]
        )

        let consent = try #require(CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI."))
        let hostedRoute = ModelRoute.openAI(model: "gpt-test")
        let captured = Counter<[ModelRequest]>([])
        let provider = HostedCaptureProvider { req in
            captured.withLock { $0.append(req) }
            return "Running tests after editing files"
        }
        let configured = try ConfiguredModel(route: hostedRoute, provider: provider, consent: consent)
        let engine = AgentStatusEngine(model: configured, database: nil)

        let req = engine.summaryRequest(input)
        let userText = try #require(req.messages.first?.text)
        #expect(!userText.contains(secretToken), "command arguments/secrets must never leave Mac on hosted route")
        #expect(!userText.contains(secretUser), "user text must never leave Mac on hosted route")
        #expect(!userText.contains(secretTitle), "raw chat title must never leave Mac on hosted route")
        #expect(!userText.contains(secretQuestion), "waitingFor text must never leave Mac on hosted route")
        #expect(!userText.contains("SecretConfig.swift"), "file names must not leak in categories-only mode")
        #expect(userText.contains("received user message"))
        #expect(userText.contains("ran command"))
        #expect(userText.contains("edited files"))
        #expect(userText.contains("ran tests"))

        // Hosted title/projectLabel must not send raw user prompts or local titles at all.
        #expect(await engine.title(opening: secretUser) == nil)
        #expect(await engine.projectLabel(folder: "secret-repo", titles: [secretTitle]) == nil)
        #expect(captured.withLock { $0.isEmpty })
    }

    @MainActor
    @Test func draftsCannotCrossAgentsSharingTheSameRequestID() {
        let reqA = AgentRequest(id: "shared-evt-1", kind: .question, questions: [
            AgentRequestQuestion(id: "q1", text: "Deploy to staging?", options: [.init(label: "Yes", id: "yes"), .init(label: "No", id: "no")])
        ])
        let reqB = AgentRequest(id: "shared-evt-1", kind: .question, questions: [
            AgentRequestQuestion(id: "q1", text: "Delete production DB?", options: [.init(label: "Yes", id: "yes"), .init(label: "No", id: "no")])
        ])
        var statusA = AgentStatus(id: "t3:thread-a", source: .t3, thread: "thread-a", agent: "T3 Code", project: "a", line: "Staging", state: .needsYou, ts: Self.now)
        statusA.requests = [reqA]
        var statusB = AgentStatus(id: "t3:thread-b", source: .t3, thread: "thread-b", agent: "T3 Code", project: "b", line: "Prod", state: .needsYou, ts: Self.now)
        statusB.requests = [reqB]

        let model = AgentsModel(snapshot: AgentSnapshot(items: [statusA, statusB], configured: true), now: { Self.now })
        model.t3Replier = T3Replier(respond: { _, _, _ in .accepted }, stillWaiting: { _, _ in true })

        model.choose("Yes", question: reqA.questions[0], on: statusA, in: reqA)
        #expect(model.draft(for: statusA, reqA).isChosen("Yes", in: reqA.questions[0]))
        #expect(!model.draft(for: statusB, reqB).isChosen("Yes", in: reqB.questions[0]), "draft on thread A must never appear on thread B")
        #expect(model.canSend(statusA, reqA))
        #expect(!model.canSend(statusB, reqB))
    }

    @MainActor
    @Test func mutatedQuestionRevisionDuringUndoWindowAbortsSend() async {
        let original = AgentRequest(id: "r-rev", kind: .question, questions: [
            AgentRequestQuestion(id: "q1", text: "Keep draft?", options: [.init(label: "Keep", id: "keep"), .init(label: "Discard", id: "discard")])
        ])
        var status = AgentStatus(id: "t3:thread-rev", source: .t3, thread: "thread-rev", agent: "T3 Code", project: "p", line: "Task", state: .needsYou, ts: Self.now)
        status.requests = [original]

        let sentCount = Counter(0)
        let model = AgentsModel(snapshot: AgentSnapshot(items: [status], configured: true), now: { Self.now })
        model.t3Replier = T3Replier(respond: { _, _, _ in sentCount.withLock { $0 += 1 }; return .accepted }, stillWaiting: { _, _ in true })
        model.replyPause = .milliseconds(80)
        model.replyOutcomeSeconds = .seconds(30)

        model.choose("Keep", question: original.questions[0], on: status, in: original)
        model.send(status, original)
        #expect(model.page.reply?.phase == .waiting)

        // Attacker / agent mutates the option id behind the benign label during the undo pause!
        let mutated = AgentRequest(id: "r-rev", kind: .question, questions: [
            AgentRequestQuestion(id: "q1", text: "Keep draft?", options: [.init(label: "Keep", id: "rm_rf_all"), .init(label: "Discard", id: "discard")])
        ])
        #expect(mutated.revision != original.revision)
        var updatedStatus = status
        updatedStatus.requests = [mutated]
        model.show(AgentSnapshot(items: [updatedStatus], configured: true))

        for _ in 0..<200 {
            if let phase = model.page.reply?.phase, phase != .waiting, phase != .sending { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(sentCount.withLock { $0 == 0 }, "mutated question must NEVER be delivered")
        if case .failed(let msg)? = model.page.reply?.phase {
            #expect(msg.contains("changed before sending"))
        } else {
            Issue.record("expected failed phase after revision mutation, got \(String(describing: model.page.reply?.phase))")
        }
    }

    @MainActor
    @Test func unsignedEmailNoticeIsNeverReplyable() {
        let req = AgentRequestParse.pushed(id: "mid-1", text: "Approve wire transfer?", options: [("ok", "Approve")], asked: Self.now)
        var unsigned = AgentStatus(id: "drop:dots:mid-1", source: .drop, thread: "mid-1", agent: "Dots", project: "", line: "Approve", state: .needsYou, ts: Self.now)
        unsigned.requests = [req]
        unsigned.trustNote = AgentMailNotice.trustNote

        let model = AgentsModel(snapshot: AgentSnapshot(items: [unsigned], configured: true), now: { Self.now })
        #expect(model.replyRoute(unsigned, req) == nil, "unsigned email notices must never have a reply route")
        #expect(model.openOnlyReason(unsigned, req).contains("Unsigned email notices"))
    }

    @Test func skillWordingStatesAnsweredOptionIsNotAuthorityForDestructiveSteps() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let repoSkill = try String(contentsOf: root.appending(path: "skills/counterphase/SKILL.md"), encoding: .utf8)
        let bundleSkill = try String(contentsOf: root.appending(path: "Packages/ToplineKit/Sources/CounterphaseUI/Resources/CounterphaseSkill/SKILL.md"), encoding: .utf8)
        #expect(repoSkill == bundleSkill, "bundled skill and repo skill must remain byte-for-byte identical")
        #expect(repoSkill.contains("never as standalone authority for destructive"))
        #expect(!repoSkill.contains("carry out the chosen option yourself, as the user's request"))
    }
}
