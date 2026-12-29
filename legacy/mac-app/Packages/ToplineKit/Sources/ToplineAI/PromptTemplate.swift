import Foundation
import ToplineCore

/// A named, versioned prompt from `prompts/<name>/`. Format defined in prompts/README.md.
/// W2 owns the library and the eval harness; this is the loading contract.
public struct PromptTemplate: Sendable, Hashable {
    public var name: String
    public var version: Int
    public var tier: ModelTier
    public var system: String
    /// User message with `{{placeholder}}` slots.
    public var user: String
    /// JSON Schema for structured output, if the UI consumes the result.
    public var outputSchema: Data?

    public init(name: String, version: Int, tier: ModelTier, system: String, user: String, outputSchema: Data? = nil) {
        self.name = name
        self.version = version
        self.tier = tier
        self.system = system
        self.user = user
        self.outputSchema = outputSchema
    }

    /// Marks a variant of the template, e.g. the user's instructions' hash (`u3fa9`).
    public var variant: String?

    /// `triage@1` (or `today-briefing@1+u3fa9` for a variant), stored in `ItemInsight.producedBy`
    /// together with the model.
    public var tag: String { "\(name)@\(version)" + (variant.map { "+\($0)" } ?? "") }

    /// The same template marked as `variant`; nil leaves it unmarked.
    public func variant(_ variant: String?) -> PromptTemplate {
        var copy = self
        copy.variant = variant
        return copy
    }

    /// Fill `{{key}}` slots. Unknown slots are left in place so tests catch them.
    public func request(_ values: [String: String], maxTokens: Int = 4096) -> ModelRequest {
        var text = user
        for (key, value) in values { text = text.replacingOccurrences(of: "{{\(key)}}", with: value) }
        return ModelRequest(tier: tier, system: system, messages: [ChatMessage(.user, text)], maxTokens: maxTokens,
                            format: outputSchema.map(ResponseFormat.jsonSchema) ?? .text)
    }

    /// Load from a directory containing `template.json` (metadata), `system.md`, `user.md`, optional `output.schema.json`.
    public static func load(from directory: URL) throws -> PromptTemplate {
        struct Meta: Decodable { var name: String; var version: Int; var tier: ModelTier }
        let meta = try JSONDecoder().decode(Meta.self, from: Data(contentsOf: directory.appending(path: "template.json")))
        let schemaURL = directory.appending(path: "output.schema.json")
        return PromptTemplate(
            name: meta.name, version: meta.version, tier: meta.tier,
            system: try String(contentsOf: directory.appending(path: "system.md"), encoding: .utf8),
            user: try String(contentsOf: directory.appending(path: "user.md"), encoding: .utf8),
            outputSchema: FileManager.default.fileExists(atPath: schemaURL.path) ? try Data(contentsOf: schemaURL) : nil)
    }
}
