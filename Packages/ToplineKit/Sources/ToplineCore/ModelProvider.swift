import Foundation

/// Two tiers (PROJECT.md §5): fast runs on every item (cheap/local), smart runs briefings, replies and chat.
public enum ModelTier: String, Codable, Sendable, CaseIterable {
    case fast, smart
}

public struct ProviderID: RawRepresentable, Hashable, Codable, Sendable, ExpressibleByStringLiteral {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(stringLiteral value: String) { self.rawValue = value }

    public static let anthropic: ProviderID = "anthropic"
    public static let openAICompatible: ProviderID = "openai-compatible"
}

public struct ProviderCapabilities: Sendable, Hashable {
    public var streaming: Bool
    public var embeddings: Bool
    public var structuredOutput: Bool
    /// Runs on this machine; no data leaves the Mac.
    public var isLocal: Bool
    public init(streaming: Bool, embeddings: Bool, structuredOutput: Bool, isLocal: Bool) {
        self.streaming = streaming
        self.embeddings = embeddings
        self.structuredOutput = structuredOutput
        self.isLocal = isLocal
    }
}

/// An image sent with a message (vision input). Kept in memory only; callers never write it to disk.
public struct ImageAttachment: Codable, Hashable, Sendable {
    /// `image/jpeg` or `image/png`.
    public var mediaType: String
    public var data: Data
    public init(mediaType: String, data: Data) {
        self.mediaType = mediaType
        self.data = data
    }
}

public struct ChatMessage: Codable, Hashable, Sendable {
    public enum Role: String, Codable, Sendable { case user, assistant }
    public var role: Role
    public var text: String
    /// Images sent before the text (vision). Empty for ordinary text messages; providers send plain text then.
    public var images: [ImageAttachment]
    public init(_ role: Role, _ text: String, images: [ImageAttachment] = []) {
        self.role = role
        self.text = text
        self.images = images
    }

    private enum CodingKeys: String, CodingKey { case role, text, images }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        role = try c.decode(Role.self, forKey: .role)
        text = try c.decode(String.self, forKey: .text)
        images = try c.decodeIfPresent([ImageAttachment].self, forKey: .images) ?? []
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(role, forKey: .role)
        try c.encode(text, forKey: .text)
        if !images.isEmpty { try c.encode(images, forKey: .images) }
    }
}

public enum ResponseFormat: Sendable, Hashable {
    case text
    /// JSON Schema (as JSON bytes) the response must satisfy. Providers without native support
    /// add the schema to the system prompt and the caller validates.
    case jsonSchema(Data)
}

/// A provider-neutral request. Tool use for chat is added in Phase 1 by W2 as an additive change.
public struct ModelRequest: Sendable, Hashable {
    public var tier: ModelTier
    /// Explicit model ID; nil = the provider's configured model for `tier`.
    public var model: String?
    public var system: String?
    public var messages: [ChatMessage]
    public var maxTokens: Int
    public var format: ResponseFormat
    public init(tier: ModelTier, model: String? = nil, system: String? = nil, messages: [ChatMessage],
                maxTokens: Int = 4096, format: ResponseFormat = .text) {
        self.tier = tier
        self.model = model
        self.system = system
        self.messages = messages
        self.maxTokens = maxTokens
        self.format = format
    }
}

public enum StopReason: String, Sendable, Hashable, Codable {
    case endTurn, maxTokens, refusal, toolUse, other
}

/// Tokens one request used. `inputTokens` excludes cached tokens: Anthropic reports cache writes and
/// reads separately, and OpenAI's cached prompt tokens are moved from the prompt count to `cacheReadTokens`.
public struct TokenUsage: Sendable, Hashable, Codable {
    public var inputTokens: Int
    public var outputTokens: Int
    /// Tokens written to the prompt cache (Anthropic `cache_creation_input_tokens`).
    public var cacheWriteTokens: Int
    /// Tokens read from the prompt cache (Anthropic `cache_read_input_tokens`, OpenAI `cached_tokens`).
    public var cacheReadTokens: Int
    public init(inputTokens: Int = 0, outputTokens: Int = 0, cacheWriteTokens: Int = 0, cacheReadTokens: Int = 0) {
        self.inputTokens = inputTokens
        self.outputTokens = outputTokens
        self.cacheWriteTokens = cacheWriteTokens
        self.cacheReadTokens = cacheReadTokens
    }

    private enum CodingKeys: String, CodingKey { case inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        inputTokens = try c.decodeIfPresent(Int.self, forKey: .inputTokens) ?? 0
        outputTokens = try c.decodeIfPresent(Int.self, forKey: .outputTokens) ?? 0
        cacheWriteTokens = try c.decodeIfPresent(Int.self, forKey: .cacheWriteTokens) ?? 0
        cacheReadTokens = try c.decodeIfPresent(Int.self, forKey: .cacheReadTokens) ?? 0
    }

    /// Every token the request was billed for, cached or not.
    public var totalTokens: Int { inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens }

    public static func + (lhs: TokenUsage, rhs: TokenUsage) -> TokenUsage {
        TokenUsage(inputTokens: lhs.inputTokens + rhs.inputTokens, outputTokens: lhs.outputTokens + rhs.outputTokens,
                   cacheWriteTokens: lhs.cacheWriteTokens + rhs.cacheWriteTokens,
                   cacheReadTokens: lhs.cacheReadTokens + rhs.cacheReadTokens)
    }

    public static func += (lhs: inout TokenUsage, rhs: TokenUsage) { lhs = lhs + rhs }
}

public struct ModelResponse: Sendable, Hashable {
    public var text: String
    public var stopReason: StopReason
    public var usage: TokenUsage
    /// The model that actually answered (may differ from the request after a server-side fallback).
    public var model: String
    public init(text: String, stopReason: StopReason, usage: TokenUsage, model: String) {
        self.text = text
        self.stopReason = stopReason
        self.usage = usage
        self.model = model
    }
}

public enum ModelStreamEvent: Sendable, Hashable {
    case textDelta(String)
    case completed(ModelResponse)
}

public enum ModelError: Error, Sendable, Equatable {
    case missingAPIKey
    case unsupported(String)
    case http(status: Int, message: String)
    case rateLimited(retryAfter: TimeInterval?)
    case refused(category: String?)
    case decoding(String)
    case transport(String)
}

/// Any model backend: hosted API or local runtime. See docs/contracts.md §ModelProvider.
public protocol ModelProvider: Sendable {
    var id: ProviderID { get }
    var displayName: String { get }
    var capabilities: ProviderCapabilities { get }

    func complete(_ request: ModelRequest) async throws -> ModelResponse
    func stream(_ request: ModelRequest) -> AsyncThrowingStream<ModelStreamEvent, any Error>
    /// Throws `ModelError.unsupported` when `capabilities.embeddings` is false.
    func embed(_ texts: [String]) async throws -> [[Float]]
}
