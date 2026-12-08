// Apple's on-device model as a `ModelProvider` for summaries and drafts, where the system has it. Guided generation
// stands in for the JSON schema: the summary and reply shapes are `@Generable` types, and the answer is handed back as
// JSON text so the engines validate it like any other. A refusal or guardrail stop comes back as `.refusal`, which the
// engines turn into "no summary". It reports no token counts and
// costs nothing, so its usage rows carry counts estimated from the length of the text (UsageLedger).

import Foundation
import ToplineCore
#if canImport(FoundationModels)
import FoundationModels
#endif

public struct AppleFoundationProvider: ModelProvider {
    public static let modelName = "apple-foundation"

    /// Which generable shape a request asks for, read from its schema.
    enum Shape: Sendable, Equatable { case summary, reply, text, deepFull, deepChunk, deepOverview }
    enum Outcome: Sendable, Equatable { case text(String), refused(String) }

    public let id: ProviderID = "apple-foundation"
    public let displayName = "Apple on-device"
    public let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let respond: @Sendable (_ instructions: String, _ prompt: String, _ shape: Shape) async throws -> Outcome

    init(respond: @escaping @Sendable (_ instructions: String, _ prompt: String, _ shape: Shape) async throws -> Outcome) {
        self.respond = respond
    }

    /// The system model when this Mac has it ready; nil otherwise.
    public static func systemModel() -> AppleFoundationProvider? {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, iOS 26.0, *) {
            guard case .available = SystemLanguageModel.default.availability else { return nil }
            return AppleFoundationProvider(respond: AppleGeneration.respond)
        }
        #endif
        return nil
    }

    static func shape(of format: ResponseFormat) -> Shape {
        guard case .jsonSchema(let data) = format,
              let schema = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let properties = schema["properties"] as? [String: Any] else { return .text }
        // R4 deep summary: the one-shot, map (part notes) and reduce (overview) shapes.
        if properties["executive_summary"] != nil { return properties["sections"] != nil ? .deepFull : .deepOverview }
        if properties["sections"] != nil { return .deepChunk }
        if properties["gist"] != nil || properties["summary"] != nil { return .summary }
        if properties["reply"] != nil { return .reply }
        return .text
    }

    /// One prompt from the turns: the last user turn, preceded by any earlier exchange (the fact-check retry).
    static func prompt(_ messages: [ChatMessage]) -> String {
        guard messages.count > 1 else { return messages.first?.text ?? "" }
        return messages.map { ($0.role == .user ? "User: " : "Your earlier answer: ") + $0.text }.joined(separator: "\n\n")
    }

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        let outcome = try await respond(request.system ?? "", Self.prompt(request.messages), Self.shape(of: request.format))
        switch outcome {
        case .text(let text): return ModelResponse(text: text, stopReason: .endTurn, usage: TokenUsage(), model: Self.modelName)
        case .refused: return ModelResponse(text: "", stopReason: .refusal, usage: TokenUsage(), model: Self.modelName)
        }
    }

    public func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    continuation.yield(.completed(try await complete(request)))
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    public func embed(_ texts: [String]) async throws -> [[Float]] { throw ModelError.unsupported("No embeddings on Apple's model") }
}

#if canImport(FoundationModels)
@available(macOS 26.0, iOS 26.0, *)
enum AppleGeneration {
    @Generable enum SenderType: String {
        case person, service, school, kids_activity, money, public_or_health, home, work, shop, writer, app, other
    }
    @Generable enum Relevance: String { case none, family, kids, school, home, health, money, travel, work }
    @Generable enum Ask: String { case reply, act, check, read, none }
    @Generable enum ContentLocation: String { case in_mail, behind_link, attachment }
    @Generable enum Stance: String { case accept, decline, ask, neutral }

    /// A reply candidate (summary v4).
    @Generable struct ReplyChoice {
        @Guide(description: "Two to four words in English stating the answer, such as 'Thursday works'")
        var label: String
        var stance: Stance
        @Guide(description: "One to three short sentences as the reader, no greeting or closing; gaps such as [time] where the reader must supply something")
        var body: String
    }

    /// Summary schema v5 (reply drafting; who is writing), field for field with `SummaryPrompt.schemaJSON`.
    @Generable struct Summary {
        @Guide(description: "A few words saying what kind of sender this is")
        var who: String
        @Guide(description: "The name the latest message is signed with, else the Writer line's name; empty when unknown or when the writer is the reader")
        var writer: String
        var sender_type: SenderType
        @Guide(description: "One sentence of at most 16 words to 'you', starting with what changed; no reference numbers, not the subject")
        var gist: String
        @Guide(description: "Two to four words naming what this is about in the reader's terms, such as 'your remortgage'")
        var topic: String
        var ask: Ask
        @Guide(description: "At most eight words saying what to do; empty when ask is none")
        var ask_text: String
        var content_location: ContentLocation
        @Guide(description: "The number of the listed link that leads to the content, or -1 when none fits", .range(-1...7))
        var link_index: Int
        @Guide(description: "The date by which the reader must act, as YYYY-MM-DD, only when the email states it; otherwise empty")
        var deadline: String
        var relevance: Relevance
        @Guide(description: "Up to four short lower-case themes, no dates or numbers", .maximumCount(4))
        var topics: [String]
        @Guide(description: "True when the main purpose is to sell or promote something")
        var commercial: Bool
        @Guide(description: "Only when the message says 'Suggest replies: yes' and a person waits for an answer: up to two short answers; otherwise empty", .maximumCount(2))
        var replies: [ReplyChoice]
    }

    /// R4 deep summary shapes, field for field with `DeepSummaryPrompt`'s schemas.
    @Generable struct DeepSection {
        @Guide(description: "The article's own heading for this part, or a few words naming it")
        var heading: String
        @Guide(description: "One to three sentences on what this part says")
        var summary: String
    }

    @Generable struct DeepFull {
        @Guide(description: "Two to five short themes", .maximumCount(5))
        var topics: [String]
        @Guide(description: "Up to eight specific terms, names or places", .maximumCount(8))
        var keywords: [String]
        @Guide(description: "Two to four sentences: who writes, what about, the central claim and why it matters")
        var executive_summary: String
        @Guide(description: "Four to ten complete sentences worth remembering", .maximumCount(10))
        var key_points: [String]
        @Guide(description: "The article's parts in order", .maximumCount(20))
        var sections: [DeepSection]
    }

    @Generable struct DeepChunk {
        @Guide(description: "The parts of this excerpt in order", .maximumCount(12))
        var sections: [DeepSection]
        @Guide(description: "Up to eight complete sentences worth remembering", .maximumCount(8))
        var key_points: [String]
        @Guide(description: "Up to three short themes", .maximumCount(3))
        var topics: [String]
    }

    @Generable struct DeepOverview {
        @Guide(description: "Two to five short themes", .maximumCount(5))
        var topics: [String]
        @Guide(description: "Up to eight specific terms, names or places", .maximumCount(8))
        var keywords: [String]
        @Guide(description: "Two to four sentences: who writes, what about, the central claim and why it matters")
        var executive_summary: String
        @Guide(description: "Four to ten complete sentences worth remembering", .maximumCount(10))
        var key_points: [String]
    }

    static func sections(_ list: [DeepSection]) -> [[String: String]] { list.map { ["heading": $0.heading, "summary": $0.summary] } }

    @Generable struct Reply {
        @Guide(description: "The reply text, from the greeting to the closing line")
        var reply: String
    }

    @Sendable static func respond(instructions: String, prompt: String, shape: AppleFoundationProvider.Shape) async throws
        -> AppleFoundationProvider.Outcome {
        let session = LanguageModelSession(instructions: instructions)
        do {
            switch shape {
            case .summary:
                let s = try await session.respond(to: prompt, generating: Summary.self).content
                return .text(try json(["who": s.who, "writer": s.writer, "sender_type": s.sender_type.rawValue, "gist": s.gist, "topic": s.topic,
                                       "ask": s.ask.rawValue, "ask_text": s.ask_text, "content_location": s.content_location.rawValue,
                                       "link_index": s.link_index, "deadline": s.deadline, "relevance": s.relevance.rawValue,
                                       "topics": s.topics, "commercial": s.commercial,
                                       "replies": s.replies.map { ["label": $0.label, "stance": $0.stance.rawValue, "body": $0.body] }]))
            case .reply:
                let r = try await session.respond(to: prompt, generating: Reply.self).content
                return .text(try json(["reply": r.reply]))
            case .deepFull:
                let d = try await session.respond(to: prompt, generating: DeepFull.self).content
                return .text(try json(["topics": d.topics, "keywords": d.keywords, "executive_summary": d.executive_summary,
                                       "key_points": d.key_points, "sections": sections(d.sections)]))
            case .deepChunk:
                let d = try await session.respond(to: prompt, generating: DeepChunk.self).content
                return .text(try json(["sections": sections(d.sections), "key_points": d.key_points, "topics": d.topics]))
            case .deepOverview:
                let d = try await session.respond(to: prompt, generating: DeepOverview.self).content
                return .text(try json(["topics": d.topics, "keywords": d.keywords, "executive_summary": d.executive_summary,
                                       "key_points": d.key_points]))
            case .text:
                return .text(try await session.respond(to: prompt).content)
            }
        } catch let error as LanguageModelSession.GenerationError {
            switch error {
            case .guardrailViolation: return .refused("guardrail")
            case .refusal: return .refused("refused")
            default: throw error
            }
        }
    }

    static func json(_ object: [String: Any]) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
    }
}
#endif
