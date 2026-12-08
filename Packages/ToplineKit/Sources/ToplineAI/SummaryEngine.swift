import Foundation
import ToplineCore

/// Runs one on-demand summary template without writing to the item's stored insight.
public struct SummaryEngine: Sendable {
    public enum Style: String, Sendable {
        case short, full

        var tier: ModelTier { self == .short ? .fast : .smart }
        var maxTokens: Int { self == .short ? 1024 : 4096 }
    }

    public struct Result: Sendable {
        public let markdown: String
        public let producedBy: String
        public let usage: TokenUsage
    }

    private let template: PromptTemplate
    private let provider: any ModelProvider
    private let style: Style
    private let model: String?
    private let schema: Data

    public init(template: PromptTemplate, provider: any ModelProvider, model: String? = nil) throws {
        guard template.name.hasPrefix("summary-"),
              let style = Style(rawValue: String(template.name.dropFirst("summary-".count))),
              template.tier == style.tier,
              template.user.components(separatedBy: "{{input}}").count == 2,
              let schema = template.outputSchema else {
            throw ModelError.decoding("Summary requires a matching template with one input slot and an output schema")
        }
        self.template = template
        self.provider = provider
        self.style = style
        self.model = model
        self.schema = schema
    }

    public func summarise(_ item: Item) async throws -> Result {
        try Task.checkCancellation()
        try PrivacyGate.of(provider).check(item, feature: "Summaries")
        let request = try makeRequest(item)
        let response = try await provider.complete(request)
        try Task.checkCancellation()
        switch response.stopReason {
        case .refusal: throw ModelError.refused(category: nil)
        case .maxTokens, .toolUse: throw ModelError.decoding("Incomplete summary output")
        default: break
        }
        let markdown = try SummaryOutput.markdown(from: response.text, style: style, item: item)
        let responseModel = response.model.isEmpty ? (model ?? "unknown") : response.model
        return Result(markdown: markdown, producedBy: "\(template.tag) / \(responseModel)", usage: response.usage)
    }

    private func makeRequest(_ item: Item) throws -> ModelRequest {
        struct Input: Encodable {
            let kind: ItemKind
            let sourceKind: SourceKind
            let title: String
            let author: String?
            let body: String
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let input = Input(kind: item.kind, sourceKind: item.sourceKind, title: item.title, author: item.author?.name,
                          body: item.body)
        let json = String(decoding: try encoder.encode(input), as: UTF8.self)
            .replacingOccurrences(of: "\u{2028}", with: #"\u2028"#)
            .replacingOccurrences(of: "\u{2029}", with: #"\u2029"#)
        var request = template.request(["input": json], maxTokens: style.maxTokens)
        request.model = model
        if !provider.capabilities.structuredOutput {
            request.format = .text
            request.system = template.system + "\nOutput schema:\n" + String(decoding: schema, as: UTF8.self)
        }
        return request
    }
}
