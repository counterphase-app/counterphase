// The built-in model as a `ModelProvider`. A small model has no native structured output, so a JSON-schema request is
// guided by the prompt (the schema and a short example of the shape), then checked: the answer is pulled out of any
// code fence, parsed, and held against the schema (types, enums, required fields; arrays cut to their maximum, unknown
// fields dropped). An answer that fails is sent back once or twice with the reason; a third failure is a decoding
// error, which the engines treat like any other failed request. Long input is cut to fit the context the Mac can
// afford, keeping the start and the end of the item.

import Foundation
import ToplineCore

public struct BuiltInModelProvider: ModelProvider {
    public let id: ProviderID = "builtin-mlx"
    public let displayName = BuiltInModel.displayName
    public let capabilities = ProviderCapabilities(streaming: false, embeddings: false, structuredOutput: true, isLocal: true)
    let generator: any BuiltInGenerating
    /// Answers per request: the first and up to two corrections.
    let attempts: Int
    /// Characters of conversation sent per request (about 6,000 tokens of English), so the KV cache stays near
    /// 0.9 GB beside the 2.3 GB of weights on a 16 GB Mac.
    let contextChars: Int
    /// The longest answer: summaries and replies are short, deep-summary notes are the longest.
    let maxOutputTokens: Int

    public init(generator: any BuiltInGenerating, attempts: Int = 3, contextChars: Int = 24_000, maxOutputTokens: Int = 1_536) {
        self.generator = generator
        self.attempts = attempts
        self.contextChars = contextChars
        self.maxOutputTokens = maxOutputTokens
    }

    public func complete(_ request: ModelRequest) async throws -> ModelResponse {
        var schema: [String: Any]?
        var system = request.system ?? ""
        if case .jsonSchema(let data) = request.format {
            schema = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            system += (system.isEmpty ? "" : "\n\n") + StructuredPrompt.instructions(schemaJSON: String(decoding: data, as: UTF8.self))
        }
        var messages = Self.fit(request.messages, chars: contextChars - system.count)
        let limit = min(request.maxTokens, maxOutputTokens)
        var usage = TokenUsage()
        var lastProblem = ""
        for attempt in 0..<max(1, attempts) {
            try Task.checkCancellation()
            // A little more freedom on a retry, so the same wrong answer is not simply repeated.
            let out = try await generator.generate(BuiltInPrompt(system: system, messages: messages), maxTokens: limit,
                                                   temperature: attempt == 0 ? 0.3 : 0.5)
            usage += TokenUsage(inputTokens: out.promptTokens, outputTokens: out.outputTokens)
            guard let schema else {
                let text = out.text.trimmingCharacters(in: .whitespacesAndNewlines)
                return ModelResponse(text: text, stopReason: out.truncated ? .maxTokens : .endTurn, usage: usage, model: BuiltInModel.modelName)
            }
            switch JSONSchemaCheck.validate(out.text, against: schema) {
            case .valid(let json):
                return ModelResponse(text: json, stopReason: .endTurn, usage: usage, model: BuiltInModel.modelName)
            case .invalid(let why):
                lastProblem = why
                messages.append(ChatMessage(.assistant, String(out.text.prefix(4_000))))
                messages.append(ChatMessage(.user, StructuredPrompt.correction(why)))
            }
        }
        throw ModelError.decoding("The built-in model's answer did not fit the requested shape: \(lastProblem)")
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

    public func embed(_ texts: [String]) async throws -> [[Float]] { throw ModelError.unsupported("No embeddings on the built-in model") }

    /// Cuts the longest turn (the item) to fit, keeping its start and its end; the other turns are short.
    static func fit(_ messages: [ChatMessage], chars: Int) -> [ChatMessage] {
        let total = messages.reduce(0) { $0 + $1.text.count }
        guard total > chars, let longest = messages.indices.max(by: { messages[$0].text.count < messages[$1].text.count }) else { return messages }
        var out = messages
        let text = out[longest].text
        let keep = max(1_000, text.count - (total - chars))
        let head = text.prefix(keep * 3 / 4), tail = text.suffix(keep / 4)
        out[longest].text = head + "\n\n[…the middle of this item was left out to fit…]\n\n" + tail
        return out
    }
}

/// The words that guide a small model to the schema, and the note sent back when it misses.
public enum StructuredPrompt {
    public static func instructions(schemaJSON: String) -> String {
        """
        Answer with one JSON object and nothing else: no explanation, no code fence. It must match this JSON Schema exactly, \
        with every required field present, the exact field names, and only the listed values where a field has a list:
        \(schemaJSON)
        """
    }

    public static func correction(_ why: String) -> String {
        "That answer could not be used: \(why). Reply again with only the corrected JSON object, matching the schema."
    }
}

/// A small JSON Schema check for the shapes Counterphase asks for: object, array, string, integer, number, boolean,
/// `properties`, `required`, `enum`, `items`, `maxItems` and `additionalProperties: false`. It repairs what is safe to
/// repair (drops unknown fields, cuts arrays to `maxItems`, reads 3.0 as 3) and reports the rest.
public enum JSONSchemaCheck {
    public enum Result: Equatable, Sendable {
        /// The answer as clean JSON (sorted keys).
        case valid(String)
        case invalid(String)
    }

    public static func validate(_ text: String, against schema: [String: Any]) -> Result {
        guard let body = extractJSON(text), let data = body.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return .invalid("it was not a JSON object")
        }
        let defs = schema["$defs"] as? [String: Any] ?? [:]
        switch check(value, schema, defs: defs, path: "answer") {
        case .failure(let e): return .invalid(e.why)
        case .success(let clean):
            guard let out = try? JSONSerialization.data(withJSONObject: clean, options: [.sortedKeys]) else {
                return .invalid("it could not be written back as JSON")
            }
            return .valid(String(decoding: out, as: UTF8.self))
        }
    }

    struct Problem: Error { var why: String }

    /// The object in the answer: inside a ```json fence if there is one, else from the first "{" to the last "}".
    static func extractJSON(_ text: String) -> String? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let fence = t.range(of: "```") {
            let after = t[fence.upperBound...].drop(while: { $0 != "\n" })
            if let end = after.range(of: "```") { t = String(after[..<end.lowerBound]) }
        }
        guard let start = t.firstIndex(of: "{"), let end = t.lastIndex(of: "}"), start < end else { return nil }
        return String(t[start...end])
    }

    static func check(_ value: Any, _ schema: [String: Any], defs: [String: Any] = [:], path: String) -> Swift.Result<Any, Problem> {
        if let ref = schema["$ref"] as? String, ref.hasPrefix("#/$defs/"),
           let target = defs[String(ref.dropFirst("#/$defs/".count))] as? [String: Any] {
            return check(value, target, defs: defs, path: path)
        }
        if value is NSNull {
            let types = schema["type"] as? [String] ?? []
            let hasNullEnum = (schema["enum"] as? [Any])?.contains(where: { $0 is NSNull }) == true
            if types.contains("null") || hasNullEnum { return .success(value) }
        }
        if let options = schema["enum"] as? [Any] {
            let allowed = options.compactMap { $0 as? String }
            guard let s = value as? String, allowed.contains(s) else {
                return .failure(Problem(why: "\(path) must be one of \(allowed.joined(separator: ", "))"))
            }
            return .success(s)
        }
        switch schema["type"] as? String {
        case "object":
            guard let object = value as? [String: Any] else { return .failure(Problem(why: "\(path) must be an object")) }
            let properties = schema["properties"] as? [String: Any] ?? [:]
            for key in schema["required"] as? [String] ?? [] where object[key] == nil {
                return .failure(Problem(why: "the field \"\(key)\" is missing"))
            }
            var out: [String: Any] = [:]
            for (key, v) in object {
                guard let sub = properties[key] as? [String: Any] else {
                    if (schema["additionalProperties"] as? Bool) == false { continue }   // dropped
                    out[key] = v
                    continue
                }
                switch check(v, sub, defs: defs, path: "\"\(key)\"") {
                case .success(let clean): out[key] = clean
                case .failure(let e): return .failure(e)
                }
            }
            return .success(out)
        case "array":
            guard var array = value as? [Any] else { return .failure(Problem(why: "\(path) must be a list")) }
            if let max = schema["maxItems"] as? Int, array.count > max { array = Array(array.prefix(max)) }
            guard let items = schema["items"] as? [String: Any] else { return .success(array) }
            var out: [Any] = []
            for (i, v) in array.enumerated() {
                switch check(v, items, defs: defs, path: "\(path)[\(i)]") {
                case .success(let clean): out.append(clean)
                case .failure(let e): return .failure(e)
                }
            }
            return .success(out)
        case "string":
            guard let s = value as? String else { return .failure(Problem(why: "\(path) must be text")) }
            return .success(s)
        case "integer":
            if let n = value as? NSNumber, !isBool(n), n.doubleValue.rounded() == n.doubleValue { return .success(n.intValue) }
            if let s = value as? String, let n = Int(s.trimmingCharacters(in: .whitespaces)) { return .success(n) }
            return .failure(Problem(why: "\(path) must be a whole number"))
        case "number":
            if let n = value as? NSNumber, !isBool(n) { return .success(n.doubleValue) }
            return .failure(Problem(why: "\(path) must be a number"))
        case "boolean":
            if let n = value as? NSNumber, isBool(n) { return .success(n.boolValue) }
            if let s = value as? String, ["true", "false"].contains(s.lowercased()) { return .success(s.lowercased() == "true") }
            return .failure(Problem(why: "\(path) must be true or false"))
        default:
            return .success(value)
        }
    }

    static func isBool(_ n: NSNumber) -> Bool { CFGetTypeID(n) == CFBooleanGetTypeID() }
}
