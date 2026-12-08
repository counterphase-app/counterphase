// Hosted decision APIs: one HTTP adapter, one request/response mapping per provider. Never local; it cannot be built
// without the user's consent for the provider's host.
//
// Verification (re-checked 2 December 2026 against each provider's own documentation; nothing here has met a live
// endpoint):
// - OpenAI Decisions: developers.openai.com/api/reference/resources/decisions/methods/create. POST
//   https://api.openai.com/v1/decisions, `Authorization: Bearer`, `model` ("Only gpt-6-luna is supported"), `input`,
//   `questions[]` of `type: "choice"` with `name`, `instructions`, `choices[{value, description}]`; answers in question
//   order with `probabilities[{value, probability}]`, or `type: "refusal"`. VERIFIED AGAINST DOCS.
// - TypeSafe Jev (System One): docs.typesafe.ai quickstart. POST https://api.typesafe.ai/v1/systemone,
//   `Authorization: Bearer`, `model` ("jev-latest"; responses report e.g. "jev-1.14.0"), `state`, `questions` keyed by
//   name with `type`, `instructions` and `criteria{label: description}`; answers keyed by name with
//   `probabilities{label: p}`. VERIFIED AGAINST DOCS. The docs describe no refusal shape; a missing answer abstains.
// - Gemini Decision 1: aistudio.google.com/docs/decisions-api. POST
//   https://generativelanguage.googleapis.com/v1beta/decisions, `x-goog-api-key`, `model: "gemini-decision-1"`,
//   `input`, `questions` keyed by name with `type`, `instructions`, `criteria`; answers keyed by name with a
//   `probabilities` map. Blocked input is an HTTP 400 with `error.code` (no refusal answer). Host, path, header and
//   answer shape VERIFIED; the exact `criteria` shape for a choice question is not spelled out, so it is sent like
//   TypeSafe's label → description map and the provider stays marked unverified until a live call confirms it.

import CounterphaseCore
import Foundation

/// Sends one request. The app uses `URLSessionTransport`; tests use a fake. No test ever reaches the network.
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

/// Sends through a pinned ephemeral session (`ModelSessions`): no cookies or cache, no redirect off the origin.
public struct URLSessionTransport: HTTPTransport {
    let session: URLSession
    public init(session: URLSession) { self.session = session }
    public init(pinnedTo url: URL) { self.session = ModelSessions.session(for: url) }
    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClassifierError.transport("not an HTTP response") }
        return (data, http)
    }
}

public struct DecisionProvider: Sendable, Hashable {
    public enum Kind: String, Sendable, Hashable { case openAIDecisions, typeSafeJev, geminiDecision1 }
    public var kind: Kind
    public var displayName: String
    public var endpoint: URL
    public var model: String
    /// False while the request shape has not been confirmed against provider documentation.
    public var verified: Bool

    public static let openAIDecisions = DecisionProvider(
        kind: .openAIDecisions, displayName: "OpenAI", endpoint: URL(string: "https://api.openai.com/v1/decisions")!,
        model: "gpt-6-luna", verified: true)
    /// Verified against docs.typesafe.ai (see the file header).
    public static let typeSafeJev = DecisionProvider(
        kind: .typeSafeJev, displayName: "TypeSafe", endpoint: URL(string: "https://api.typesafe.ai/v1/systemone")!,
        model: "jev-latest", verified: true)
    /// Endpoint and header verified; the choice `criteria` shape is not (see the file header).
    public static let geminiDecision1 = DecisionProvider(
        kind: .geminiDecision1, displayName: "Google",
        endpoint: URL(string: "https://generativelanguage.googleapis.com/v1beta/decisions")!,
        model: "gemini-decision-1", verified: false)
}

public struct HostedDecisionClassifier: Classifier {
    public let id: ClassifierID
    public let isLocal = false
    public let provider: DecisionProvider
    let transport: any HTTPTransport
    let apiKey: @Sendable () throws -> String?

    /// Throws `insecureEndpoint` unless the endpoint is https, and `consentRequired` unless `consent` covers the
    /// provider's exact origin.
    public init(provider: DecisionProvider, consent: CloudConsent?, transport: (any HTTPTransport)? = nil,
                apiKey: @escaping @Sendable () throws -> String?) throws {
        guard provider.endpoint.scheme?.lowercased() == "https" else {
            throw ClassifierError.insecureEndpoint(provider.endpoint.host() ?? provider.displayName)
        }
        let transport = transport ?? URLSessionTransport(pinnedTo: provider.endpoint)
        guard let consent, consent.covers(provider.endpoint) else {
            throw ClassifierError.consentRequired(host: provider.endpoint.host() ?? provider.displayName)
        }
        self.provider = provider
        self.transport = transport
        self.apiKey = apiKey
        self.id = ClassifierID("\(provider.kind.rawValue)/\(provider.model)")
    }

    /// What each question asks, in words the decision models read.
    static let instructions: [String: String] = [
        "sender": "Who wrote this email?",
        "needs": "Does the recipient need to reply, or take an action such as pay, book, sign or confirm? 'none' if it is only information or marketing.",
        "category": "What kind of email is this?",
        "commercial": "Is this email selling or advertising something?",
        "tracker": "Is this email about a parcel on its way, or is it a bill, a booking, a subscription or something else?",
    ]

    static func questions(_ set: QuestionSet) -> [(name: String, instructions: String, choices: [(label: String, description: String?)])] {
        let wording = Dictionary(uniqueKeysWithValues: (QuestionLabels.v1 + QuestionLabels.extra).map { ($0.question, Dictionary(uniqueKeysWithValues: $0.labels.map { ($0.label, $0.description) })) })
        let v1 = Set(QuestionLabels.v1.map(\.question))
        let order = QuestionLabels.v1.map(\.question).filter { set.questions[$0] != nil } + set.questions.keys.filter { !v1.contains($0) }.sorted()
        return order.map { q in
            (q, instructions[q] ?? q, set.questions[q]!.map { ($0, wording[q]?[$0]) })
        }
    }

    func request(_ input: ClassifierInput, _ set: QuestionSet) throws -> URLRequest {
        var r = URLRequest(url: provider.endpoint)
        r.httpMethod = "POST"
        r.timeoutInterval = 60
        r.setValue("application/json", forHTTPHeaderField: "content-type")
        let key = try apiKey() ?? ""
        let fence = UntrustedFence(name: "EMAIL")
        let email = ClassifierPrompt.instructions(fence) + "\n\n" + ClassifierPrompt.message(input, fence: fence)
        let qs = Self.questions(set)
        let body: [String: Any]
        switch provider.kind {
        case .openAIDecisions:
            if !key.isEmpty { r.setValue("Bearer \(key)", forHTTPHeaderField: "authorization") }
            body = ["model": provider.model, "input": email, "questions": qs.map { q in
                ["type": "choice", "name": q.name, "instructions": q.instructions,
                 "choices": q.choices.map { c in c.description.map { ["value": c.label, "description": $0] } ?? ["value": c.label] }]
            }]
        case .typeSafeJev:
            if !key.isEmpty { r.setValue("Bearer \(key)", forHTTPHeaderField: "authorization") }
            body = ["model": provider.model, "state": email, "questions": Dictionary(uniqueKeysWithValues: qs.map { q in
                (q.name, ["type": "choice", "instructions": q.instructions,
                          "criteria": Dictionary(uniqueKeysWithValues: q.choices.map { ($0.label, $0.description ?? $0.label) })] as [String: Any])
            })]
        case .geminiDecision1:
            if !key.isEmpty { r.setValue(key, forHTTPHeaderField: "x-goog-api-key") }
            // `criteria` as a label → description map is the one unverified part (see the file header).
            body = ["model": provider.model, "input": email, "questions": Dictionary(uniqueKeysWithValues: qs.map { q in
                (q.name, ["type": "choice", "instructions": q.instructions,
                          "criteria": Dictionary(uniqueKeysWithValues: q.choices.map { ($0.label, $0.description ?? $0.label) })] as [String: Any])
            })]
        }
        r.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
        return r
    }

    /// Probabilities per question; refusals and malformed answers become abstentions.
    func parse(_ data: Data, _ set: QuestionSet) throws -> (answers: [String: [String: Double]], abstained: [String: String], model: String) {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ClassifierError.unreadableAnswer("not a JSON object")
        }
        var raw: [String: Any] = [:]   // question -> answer object
        if let list = root["answers"] as? [[String: Any]] {
            for a in list { if let name = a["name"] as? String { raw[name] = a } }
        } else if let map = root["answers"] as? [String: Any] {
            raw = map
        } else {
            throw ClassifierError.unreadableAnswer("no answers")
        }
        var answers: [String: [String: Double]] = [:], abstained: [String: String] = [:]
        for (question, labels) in set.questions {
            guard let a = raw[question] as? [String: Any] else { abstained[question] = "no answer"; continue }
            if a["type"] as? String == "refusal" { abstained[question] = "refused"; continue }
            var probs: [String: Double] = [:]
            if let list = a["probabilities"] as? [[String: Any]] {
                for p in list { if let v = p["value"] as? String, let x = (p["probability"] as? NSNumber)?.doubleValue { probs[v] = x } }
            } else if let map = a["probabilities"] as? [String: Any] {
                for (k, v) in map { if let x = (v as? NSNumber)?.doubleValue { probs[k] = x } }
            }
            let known = probs.filter { labels.contains($0.key) }
            if known.isEmpty { abstained[question] = "no probabilities for the question's labels"; continue }
            answers[question] = Dictionary(uniqueKeysWithValues: labels.map { ($0, known[$0] ?? 0) })
        }
        return (answers, abstained, root["model"] as? String ?? provider.model)
    }

    public func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        let req = try request(input, questions)
        let ((data, response), ms) = try await Elapsed.measure { try await transport.send(req) }
        guard (200..<300).contains(response.statusCode) else {
            let message = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]).flatMap {
                ($0["error"] as? [String: Any])?["message"] as? String ?? $0["error"] as? String
            } ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
            throw ClassifierError.http(status: response.statusCode, message: message)
        }
        UsageProbe.report(json: data)
        let parsed = try parse(data, questions)
        return Classification(classifier: id, questionSet: questions.version, modelRevision: parsed.model,
                              answers: parsed.answers, abstained: parsed.abstained, latencyMs: ms)
    }
}
