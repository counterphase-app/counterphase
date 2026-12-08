import CounterphaseCore
import CounterphaseStore
import Foundation
import GRDB
import Testing
import ToplineAI
import ToplineCore
@testable import CounterphaseModels

private let mail = ClassifierInput(id: 1, from: "Anna Keller <anna@example.com>", subject: "Dinner?", text: "Free on Saturday? Let me know.")

// MARK: Rules

struct FixedRules: CategoryRules {
    var verdict: RuleVerdict
    func verdict(_ headers: MailHeaders) -> RuleVerdict { verdict }
}

struct FakeHeaders: HeaderLookup {
    var headers: MailHeaders
    func headers(for messageID: Int64) async throws -> MailHeaders? { headers }
}

@Suite struct RulesClassifierTests {
    @Test func personalMailFromHeaders() async throws {
        let c = try await RulesClassifier().classify(mail, .v1)
        #expect(c.classifier == ClassifierID("rules/v1"))
        #expect(c.top("category") == "personal")
        #expect(c.top("sender") == "person")
        #expect(c.top("commercial") == "no")
        #expect(c.abstained["needs"] != nil)
        #expect(c.answers["category"]?["personal"] == 1.0)
    }

    @Test func listHeadersMakeBulk() async throws {
        let rules = RulesClassifier(headers: FakeHeaders(headers: MailHeaders(fromName: "Shop", fromAddr: "news@shop.example",
                                                                               subject: "Sale", listUnsubscribe: true)))
        let c = try await rules.classify(mail, .v1)
        #expect(c.top("category") == "promotion")
        #expect(c.top("commercial") == "yes")
        #expect(c.abstained["sender"] != nil)
    }

    @Test func noReplyIsANotification() {
        let v = BasicCategoryRules().verdict(MailHeaders(fromAddr: "no-reply@app.example", subject: "Your code"))
        #expect(v.category == .notification && v.bulk && !v.personal)
    }

    @Test func pluggedRulesDecideTheCategory() async throws {
        let rules = RulesClassifier(rules: FixedRules(verdict: RuleVerdict(category: .delivery, bulk: true, personal: false)), revision: "m1-1")
        let c = try await rules.classify(mail, .v1)
        #expect(c.top("category") == "delivery")
        #expect(c.modelRevision == "m1-1")
    }

    @Test func parsesTheFromLine() {
        let h = MailHeaders(ClassifierInput(id: 1, from: "\"Keller, Anna\" <anna@example.com>", subject: "s", text: "t"))
        #expect(h.fromName == "Keller, Anna" && h.fromAddr == "anna@example.com")
    }

    @Test func readsHeadersFromTheStore() async throws {
        let db = try CounterphaseSchema.open()
        try await db.write { db in
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, list_id) VALUES (5, 'm5', 'a', 0, 'Digest', 'digest@news.example', 'Weekly', 'list.example')")
        }
        let h = try await StoreHeaderLookup(db).headers(for: 5)
        #expect(h?.listID == "list.example")
        #expect(BasicCategoryRules().verdict(h!).category == .newsletter)
        #expect(try await StoreHeaderLookup(db).headers(for: 6) == nil)
    }
}

// MARK: Consent

@Suite struct ConsentTests {
    @Test func onlyTheExactStatementCreatesConsent() {
        #expect(CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "Items are sent to OpenAI.") != nil)
        #expect(CloudConsent(provider: "OpenAI", host: "api.openai.com", acceptedStatement: "OK") == nil)
    }

    @Test func loopbackOnlyCountsAsLocal() {
        #expect(Endpoint.isLoopback(URL(string: "http://127.0.0.1:18085/v1")!))
        #expect(Endpoint.isLoopback(URL(string: "http://localhost:11434/v1")!))
        #expect(Endpoint.isLoopback(URL(string: "http://[::1]:1234/v1")!))
        #expect(!Endpoint.isLoopback(URL(string: "http://192.168.1.20:8080/v1")!))
        #expect(!Endpoint.isLoopback(URL(string: "https://api.openai.com/v1")!))
        #expect(!Endpoint.isLoopback(URL(string: "http://127.0.0.1.example.com/v1")!))
    }
}

// MARK: LLM

/// Answers chat completions for hosts registered by each test; never touches the network.
final class StubProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handlers: [String: @Sendable (URLRequest) -> (Int, Data)] = [:]
    nonisolated(unsafe) static var bodies: [String: Data] = [:]
    static let lock = NSLock()

    static func register(_ key: String, _ handler: @escaping @Sendable (URLRequest) -> (Int, Data)) {
        lock.withLock { handlers[key] = handler }
    }

    static func key(_ url: URL?) -> String { "\(url?.host() ?? ""):\(url?.port ?? 0)" }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let k = Self.key(request.url)
        var body = request.httpBody
        if body == nil, let stream = request.httpBodyStream {
            stream.open(); var d = Data(); var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: 4096); if n <= 0 { break }; d.append(buf, count: n) }
            stream.close(); body = d
        }
        let handler = Self.lock.withLock { Self.bodies[k] = body; return Self.handlers[k] }
        let (status, data) = handler?(request) ?? (500, Data())
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    static var session: URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: config)
    }
}

private func chatReply(_ content: String, finish: String = "stop") -> Data {
    try! JSONSerialization.data(withJSONObject: ["model": "qwen-test", "choices": [["message": ["content": content], "finish_reason": finish]]])
}

@Suite struct LLMClassifierTests {
    @Test func loopbackEndpointIsLocalAndConstrainedByASchema() async throws {
        let url = URL(string: "http://127.0.0.1:41001/v1")!
        StubProtocol.register(StubProtocol.key(url)) { _ in
            (200, chatReply(#"{"sender":"person","needs":"reply","category":"personal","commercial":"no"}"#))
        }
        let llm = try LLMClassifier(endpoint: url, model: "qwen-test", session: StubProtocol.session)
        #expect(llm.isLocal)
        let c = try await llm.classify(mail, .v1)
        #expect(c.top("needs") == "reply" && c.top("sender") == "person")
        #expect(c.answers["needs"]?["reply"] == 1.0 && c.abstained.isEmpty)
        #expect(c.modelRevision == "qwen-test")

        let body = try #require(StubProtocol.lock.withLock { StubProtocol.bodies[StubProtocol.key(url)] })
        let json = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        let format = json["response_format"] as? [String: Any]
        #expect(format?["type"] as? String == "json_schema")
        let schema = (format?["json_schema"] as? [String: Any])?["schema"] as? [String: Any]
        let needs = (schema?["properties"] as? [String: Any])?["needs"] as? [String: Any]
        #expect(needs?["enum"] as? [String] == ["reply", "action", "none"])
    }

    @Test func labelsOutsideTheSetAndRefusalsAbstain() async throws {
        let url = URL(string: "http://127.0.0.1:41002/v1")!
        StubProtocol.register(StubProtocol.key(url)) { _ in
            (200, chatReply("```json\n{\"sender\":\"alien\",\"needs\":\"none\",\"category\":\"other\",\"commercial\":\"no\"}\n```"))
        }
        let c = try await LLMClassifier(endpoint: url, model: "m", session: StubProtocol.session).classify(mail, .v1)
        #expect(c.abstained["sender"] == "label outside the question set")
        #expect(c.top("needs") == "none")

        let refusing = URL(string: "http://127.0.0.1:41003/v1")!
        StubProtocol.register(StubProtocol.key(refusing)) { _ in (200, chatReply("", finish: "content_filter")) }
        let r = try await LLMClassifier(endpoint: refusing, model: "m", session: StubProtocol.session).classify(mail, .v1)
        #expect(r.answers.isEmpty && r.abstained.count == 4)
    }

    @Test func aRemoteEndpointNeedsConsentForItsHost() throws {
        let remote = URL(string: "https://api.example.com/v1")!
        #expect(throws: ClassifierError.consentRequired(host: "api.example.com")) {
            try LLMClassifier(endpoint: remote, model: "m", session: StubProtocol.session)
        }
        let other = CloudConsent(provider: "Other", host: "other.example.com", acceptedStatement: "Items are sent to Other.")
        #expect(throws: ClassifierError.consentRequired(host: "api.example.com")) {
            try LLMClassifier(endpoint: remote, model: "m", consent: other, session: StubProtocol.session)
        }
        let consent = CloudConsent(provider: "Example", host: "api.example.com", acceptedStatement: "Items are sent to Example.")
        let llm = try LLMClassifier(endpoint: remote, model: "m", consent: consent, session: StubProtocol.session)
        #expect(!llm.isLocal)
    }
}

// MARK: Hosted decisions

final class FakeTransport: HTTPTransport, @unchecked Sendable {
    let status: Int
    let reply: Data
    private(set) var sent: [URLRequest] = []
    init(status: Int = 200, reply: Data) { self.status = status; self.reply = reply }
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        sent.append(request)
        return (reply, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

private func consent(for p: DecisionProvider) -> CloudConsent {
    CloudConsent(provider: p.displayName, host: p.endpoint.host()!, acceptedStatement: CloudConsent.statement(for: p.displayName))!
}

private func body(_ r: URLRequest?) throws -> [String: Any] {
    let data = try #require(r?.httpBody)
    return try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
}

@Suite struct HostedDecisionClassifierTests {
    @Test func cannotBeBuiltWithoutConsent() {
        #expect(throws: ClassifierError.consentRequired(host: "api.openai.com")) {
            try HostedDecisionClassifier(provider: .openAIDecisions, consent: nil, transport: FakeTransport(reply: Data()), apiKey: { "k" })
        }
        #expect(throws: ClassifierError.consentRequired(host: "api.openai.com")) {
            try HostedDecisionClassifier(provider: .openAIDecisions, consent: consent(for: .typeSafeJev),
                                         transport: FakeTransport(reply: Data()), apiKey: { "k" })
        }
    }

    @Test func openAIDecisionsMapping() async throws {
        let reply = #"""
        {"model":"gpt-6-luna","answers":[
          {"type":"choice","name":"sender","choice":"person","confidence":0.9,"probabilities":[{"value":"person","probability":0.9},{"value":"work","probability":0.1}]},
          {"type":"choice","name":"needs","choice":"reply","confidence":0.8,"probabilities":[{"value":"reply","probability":0.8},{"value":"none","probability":0.2}]},
          {"type":"refusal","name":"category"},
          {"type":"choice","name":"commercial","choice":"no","confidence":0.9,"probabilities":[{"value":"no","probability":0.95},{"value":"yes","probability":0.05}]}],
         "usage":{"input_tokens":40,"output_tokens":0,"total_tokens":40}}
        """#
        let t = FakeTransport(reply: Data(reply.utf8))
        let hosted = try HostedDecisionClassifier(provider: .openAIDecisions, consent: consent(for: .openAIDecisions), transport: t, apiKey: { "sk-test" })
        #expect(!hosted.isLocal)
        let c = try await hosted.classify(mail, .v1)
        #expect(c.classifier == ClassifierID("openAIDecisions/gpt-6-luna"))
        #expect(c.top("sender") == "person" && c.answers["sender"]?["school"] == 0)
        #expect(c.top("needs") == "reply")
        #expect(c.abstained["category"] == "refused")

        let r = t.sent.first
        #expect(r?.url?.absoluteString == "https://api.openai.com/v1/decisions")
        #expect(r?.value(forHTTPHeaderField: "authorization") == "Bearer sk-test")
        let b = try body(r)
        #expect(b["model"] as? String == "gpt-6-luna")
        #expect((b["input"] as? String)?.contains("Subject: Dinner?") == true)
        let questions = try #require(b["questions"] as? [[String: Any]])
        #expect(questions.map { $0["name"] as? String } == ["sender", "needs", "category", "commercial"])
        #expect(questions[1]["type"] as? String == "choice")
        #expect((questions[1]["choices"] as? [[String: Any]])?.map { $0["value"] as? String } == ["reply", "action", "none"])
    }

    @Test func typeSafeJevMapping() async throws {
        let reply = #"{"model":"jev-1.14.0","answers":{"needs":{"type":"choice","choice":"action","confidence":0.9,"probabilities":{"reply":0.05,"action":0.9,"none":0.05}}}}"#
        let t = FakeTransport(reply: Data(reply.utf8))
        let hosted = try HostedDecisionClassifier(provider: .typeSafeJev, consent: consent(for: .typeSafeJev), transport: t, apiKey: { "k" })
        let c = try await hosted.classify(mail, .v1)
        #expect(c.top("needs") == "action" && c.modelRevision == "jev-1.14.0")
        #expect(c.abstained["sender"] == "no answer")
        let b = try body(t.sent.first)
        #expect(b["state"] is String)
        let needs = (b["questions"] as? [String: Any])?["needs"] as? [String: Any]
        #expect((needs?["criteria"] as? [String: String])?["reply"] == "asks the reader to reply")
        // Verified against docs.typesafe.ai on 2 December 2026.
        #expect(DecisionProvider.typeSafeJev.verified && b["model"] as? String == "jev-latest")
        #expect(t.sent.first?.value(forHTTPHeaderField: "authorization") == "Bearer k")
    }

    @Test func geminiPlaceholderMappingAndHTTPErrors() async throws {
        let ok = FakeTransport(reply: Data(#"{"answers":[{"name":"commercial","probabilities":[{"value":"yes","probability":0.7},{"value":"no","probability":0.3}]}]}"#.utf8))
        let gemini = try HostedDecisionClassifier(provider: .geminiDecision1, consent: consent(for: .geminiDecision1), transport: ok, apiKey: { "g" })
        #expect(try await gemini.classify(mail, .v1).top("commercial") == "yes")
        #expect(ok.sent.first?.value(forHTTPHeaderField: "x-goog-api-key") == "g")
        #expect(ok.sent.first?.url?.absoluteString == "https://generativelanguage.googleapis.com/v1beta/decisions")
        let gb = try body(ok.sent.first)
        #expect(gb["model"] as? String == "gemini-decision-1" && gb["input"] is String)
        #expect(((gb["questions"] as? [String: Any])?["needs"] as? [String: Any])?["type"] as? String == "choice")
        #expect(!DecisionProvider.geminiDecision1.verified)

        let failing = FakeTransport(status: 403, reply: Data(#"{"error":{"message":"not enabled"}}"#.utf8))
        let hosted = try HostedDecisionClassifier(provider: .openAIDecisions, consent: consent(for: .openAIDecisions), transport: failing, apiKey: { "k" })
        await #expect(throws: ClassifierError.http(status: 403, message: "not enabled")) { try await hosted.classify(mail, .v1) }
    }
}

// MARK: Apple

@Suite struct AppleClassifierTests {
    @Test func picksBecomeOneHotAnswers() async throws {
        let apple = AppleClassifier { _, prompt in
            #expect(prompt.contains("From: Anna Keller"))
            return .picks(["sender": "person", "needs": "reply", "category": "personal", "commercial": "no"])
        }
        let c = try await apple.classify(mail, .v1)
        #expect(apple.isLocal && c.top("needs") == "reply" && c.abstained.isEmpty)
    }

    @Test func aRefusalIsAnAbstention() async throws {
        let c = try await AppleClassifier { _, _ in .refused("guardrail") }.classify(mail, .v1)
        #expect(c.answers.isEmpty)
        #expect(c.abstained == ["sender": "guardrail", "needs": "guardrail", "category": "guardrail", "commercial": "guardrail"])
    }
}

// MARK: Shadow

private func seededDB() async throws -> DatabaseQueue {
    let db = try CounterphaseSchema.open()
    let now = Int(Date().timeIntervalSince1970)
    try await db.write { db in
        for (id, age) in [(1, 3600), (2, 7200), (3, 90 * 86_400)] {
            try db.execute(sql: "INSERT INTO message(id, mid, account, ts, from_name, from_addr, subject, snippet) VALUES (?, ?, 'acct', ?, 'Anna Keller', 'anna@example.com', ?, 'short')",
                           arguments: [id, "m\(id)", now - age, "Subject \(id)"])
        }
        try db.execute(sql: "INSERT INTO body(msg_id, text, fetched) VALUES (1, 'Free   on\nSaturday?', 0)")
    }
    return db
}

struct CountingClassifier: Classifier {
    var id = ClassifierID("gliner2.5-decide-4bit/v1")
    var isLocal = true
    func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        if input.id == 2 { throw ClassifierError.transport("boom") }
        return Classification(classifier: id, questionSet: questions.version, modelRevision: "rev", answers: ["needs": ["reply": 0.7, "action": 0.2, "none": 0.1]],
                              abstained: ["sender": "x"], latencyMs: 12)
    }
}

@Suite struct ShadowRunnerTests {
    @Test func storesShadowRowsForRecentUnlabelledMail() async throws {
        let db = try await seededDB()
        let runner = ShadowRunner(shadow: CountingClassifier(), db: db)
        let pending = try await runner.pending()
        #expect(pending.map(\.id) == [1, 2])                         // newest first; the 90-day-old mail is out
        #expect(pending.first?.text == "Free on Saturday?")
        #expect(pending.first?.from == "Anna Keller <anna@example.com>")

        let summary = try await runner.runPending()
        #expect(summary.labelled == 1 && summary.failed == 1 && summary.withAbstentions == 1 && summary.medianLatencyMs == 12)
        let rows = try await ClassificationStore(db).rows(shadow: true)
        #expect(rows.count == 1 && rows[0].messageID == 1 && rows[0].shadow)
        #expect(rows[0].classification.top("needs") == "reply")
        #expect(try await runner.pending().map(\.id) == [2])          // labelled mail is not asked again
    }

    @Test func aShadowRowNeverReplacesAPrimaryRow() async throws {
        let db = try await seededDB()
        let store = ClassificationStore(db)
        let primary = Classification(classifier: ClassifierID("rules/v1"), questionSet: "v1", modelRevision: "basic-1",
                                     answers: ["category": ["personal": 1]], latencyMs: 0)
        try await store.save(primary, messageID: 1, shadow: false)
        var shadow = primary
        shadow.answers = ["category": ["other": 1]]
        try await store.save(shadow, messageID: 1, shadow: true)
        let rows = try await store.rows()
        #expect(rows.count == 1 && !rows[0].shadow && rows[0].classification.top("category") == "personal")
    }
}
