// Counterphase's own assistant model, for a Mac with no Apple Intelligence and no model server: Qwen3-4B-Instruct-2507
// in 4-bit from mlx-community (Apache-2.0, 2.27 GB), run in-process with MLX (mlx-swift-lm's MLXLLM). No Ollama, no
// llama.cpp, no helper process. It downloads once into Application Support, loads on first use and unloads after a
// quiet spell, like GLiNER. Chosen on 3 December 2026: see MEMORY.md for the comparison.

import CounterphaseCore
import Foundation
import MLX
import MLXLLM
import MLXLMCommon
import Tokenizers
import ToplineCore

public enum BuiltInModel {
    /// mlx-community/Qwen3-4B-Instruct-2507-4bit at revision 50d42775 (Hugging Face API, read 3 December 2026). Only
    /// the files the loader reads: the config, the generation config (stop tokens), the tokenizer and the weights.
    public static let spec = ModelDownloadSpec(
        repository: "mlx-community/Qwen3-4B-Instruct-2507-4bit",
        revision: "50d427756c6b1b2fe0c0a10f67fbda1fc8e82c1b",
        files: [
            .init(name: "config.json", sha256: "574349e5a343236546fda55e4744a76e181f534182d7dc60ff1bad7e7a502849", size: 938),
            .init(name: "generation_config.json", sha256: "835fffe355c9438e7a25be099b3fccaa98350b83451f9fd2d99512e74f1ade48", size: 238),
            .init(name: "tokenizer_config.json", sha256: "4397cc477eb6d79715ccd2000accd6b3531928f30029665832fa1b255f24d2b9", size: 5_440),
            .init(name: "tokenizer.json", sha256: "aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4", size: 11_422_654),
            .init(name: "model.safetensors", sha256: "2a73c6c248601ab904e035548abd8e6abb65ea27dcb5f342fb0a8910eb44173f", size: 2_263_022_417),
        ])

    /// The route's model name and the usage rows' model.
    public static let modelName = "qwen3-4b-instruct-2507-4bit"
    public static let displayName = "Built-in model"
    /// "Built-in model, 2.3 GB download".
    public static var sizeText: String { ByteSize.text(spec.totalBytes) }

    /// MLX needs Apple silicon.
    public static var isSupported: Bool {
        #if arch(arm64)
        true
        #else
        false
        #endif
    }

    /// Physical memory threshold (16 GB) below which the 2.27 GB built-in model is not recommended or auto-selected (P3).
    public static let minimumRecommendedMemoryBytes: UInt64 = 16 * 1024 * 1024 * 1024

    public static func hasEnoughMemory(_ physicalMemory: UInt64) -> Bool {
        physicalMemory >= minimumRecommendedMemoryBytes
    }

    public static var hasEnoughMemoryForRecommendation: Bool {
        hasEnoughMemory(ProcessInfo.processInfo.physicalMemory)
    }

    public static let lowMemoryWarning =
        "This Mac has less than 16 GB of memory. Running the \(sizeText) built-in model can slow down your Mac; use a cloud API key or choose \"Not now\" instead."

    /// `Application Support/Counterphase/Models`, beside GLiNER. Inside the container in the sandboxed app.
    public static func modelsRoot() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return Brand.supportFolder(in: base).appending(path: "Models", directoryHint: .isDirectory)
    }

    public static func downloader(transport: any ModelTransport = URLSessionModelTransport()) throws -> ModelDownloader {
        ModelDownloader(spec: spec, directory: spec.directory(in: try modelsRoot()), transport: transport)
    }

    public static var isInstalled: Bool { isSupported && ((try? downloader().isInstalled) ?? false) }

    /// The app's provider when the model is on disk; nil otherwise. One runtime is shared by every provider built
    /// for it, so the weights are loaded once however many engines ask.
    /// The weights are in memory now. Used by the working phrase (CounterphaseCore/ModelWorkingPhrase.swift) so
    /// "Warming up on your Mac" is only said when it is true. Never loads anything.
    public static func isLoaded() async -> Bool {
        guard isSupported, let root = try? modelsRoot() else { return false }
        return await MLXBuiltInRuntime.shared(directory: spec.directory(in: root)).isLoaded
    }

    public static func installedProvider() -> BuiltInModelProvider? {
        guard isSupported, let d = try? downloader(), d.isInstalled else { return nil }
        return BuiltInModelProvider(generator: MLXBuiltInRuntime.shared(directory: d.directory))
    }
}

// MARK: - Generation

/// One request as the model sees it: instructions and the turns so far.
public struct BuiltInPrompt: Sendable, Hashable {
    public var system: String
    public var messages: [ChatMessage]
    public init(system: String, messages: [ChatMessage]) { self.system = system; self.messages = messages }

    /// Qwen's ChatML, written out by hand so no template engine runs. Mail text never carries a control token in:
    /// "<|" is broken up wherever it appears in content.
    public var chatML: String {
        func clean(_ s: String) -> String { s.replacingOccurrences(of: "<|", with: "< |") }
        var out = "<|im_start|>system\n\(clean(system))<|im_end|>\n"
        for m in messages {
            out += "<|im_start|>\(m.role == .user ? "user" : "assistant")\n\(clean(m.text))<|im_end|>\n"
        }
        return out + "<|im_start|>assistant\n"
    }
}

public struct BuiltInOutput: Sendable, Hashable {
    public var text: String
    public var promptTokens: Int
    public var outputTokens: Int
    /// The answer stopped at the token limit rather than at its end.
    public var truncated: Bool
    public init(text: String, promptTokens: Int, outputTokens: Int, truncated: Bool = false) {
        self.text = text; self.promptTokens = promptTokens; self.outputTokens = outputTokens; self.truncated = truncated
    }
}

/// Writes text for a prompt. The MLX runtime is the app's; tests pass a scripted fake.
public protocol BuiltInGenerating: Sendable {
    func generate(_ prompt: BuiltInPrompt, maxTokens: Int, temperature: Float) async throws -> BuiltInOutput
}

/// The weights in memory, loaded on first use and dropped after `idleAfter` without a request. Requests run one at a
/// time (the actor), which also bounds memory: one KV cache at a time.
public actor MLXBuiltInRuntime: BuiltInGenerating {
    private static let registry = RuntimeRegistry()

    /// The one runtime for a model folder.
    public static func shared(directory: URL) -> MLXBuiltInRuntime { registry.runtime(for: directory) }

    public nonisolated let directory: URL
    private let idleAfterOverride: Duration?
    private var container: ModelContainer?
    private var lastUse = 0
    private var activeGenerations = 0
    private var idleTask: Task<Void, Never>?

    public init(directory: URL, idleAfter: Duration? = nil) {
        self.directory = directory
        self.idleAfterOverride = idleAfter
    }

    public var isLoaded: Bool { container != nil }

    public func load() async throws {
        guard container == nil else { return }
        // Keep MLX's buffer cache small: freed buffers go back to the system rather than piling up beside the weights.
        Memory.cacheLimit = 256 << 20
        container = try await LLMModelFactory.shared.loadContainer(from: directory, using: TransformersTokenizerLoader())
    }

    public func unload() {
        idleTask?.cancel()
        idleTask = nil
        container = nil
        Memory.clearCache()
    }

    public func generate(_ prompt: BuiltInPrompt, maxTokens: Int, temperature: Float) async throws -> BuiltInOutput {
        try await MLXGate.shared.run { [self] in try await self.generateNow(prompt, maxTokens: maxTokens, temperature: temperature) }
    }

    /// The generation itself; runs only inside `MLXGate`, so it never overlaps GLiNER sorting on the GPU.
    private func generateNow(_ prompt: BuiltInPrompt, maxTokens: Int, temperature: Float) async throws -> BuiltInOutput {
        idleTask?.cancel()
        idleTask = nil
        activeGenerations += 1
        defer {
            Memory.clearCache()
            activeGenerations -= 1
            if activeGenerations == 0 { scheduleUnload() }
        }
        try await load()
        guard let container else { throw ModelError.unsupported("The built-in model could not be loaded.") }
        let text = prompt.chatML
        let tokens: [Int] = await container.perform { (context: ModelContext) in
            context.tokenizer.encode(text: text, addSpecialTokens: false)
        }
        let parameters = GenerateParameters(maxTokens: maxTokens, temperature: temperature, topP: 0.9)
        let stream = try await container.generate(input: LMInput(tokens: MLXArray(tokens)), parameters: parameters)
        var answer = ""
        var info: GenerateCompletionInfo?
        for await event in stream {
            switch event {
            case .chunk(let piece): answer += piece
            case .info(let i): info = i
            default: break
            }
        }
        try Task.checkCancellation()
        var truncated = false
        if case .length = info?.stopReason { truncated = true }
        return BuiltInOutput(text: answer, promptTokens: info?.promptTokenCount ?? tokens.count,
                             outputTokens: info?.generationTokenCount ?? 0, truncated: truncated)
    }

    private func scheduleUnload() {
        lastUse += 1
        let mark = lastUse
        idleTask?.cancel()
        guard let delay = idleAfterOverride ?? LocalModelIdlePolicy.current().duration() else {
            idleTask = nil
            return
        }
        idleTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.unloadIfIdle(since: mark)
        }
    }

    private func unloadIfIdle(since mark: Int) {
        guard activeGenerations == 0 else { return }
        if lastUse == mark { unload() }
    }
}

final class RuntimeRegistry: @unchecked Sendable {
    private let lock = NSLock()
    private var runtimes: [String: MLXBuiltInRuntime] = [:]
    func runtime(for directory: URL) -> MLXBuiltInRuntime {
        lock.withLock {
            if let r = runtimes[directory.path] { return r }
            let r = MLXBuiltInRuntime(directory: directory)
            runtimes[directory.path] = r
            return r
        }
    }
}

/// swift-transformers' tokenizer behind mlx-swift-lm's protocol: reads tokenizer.json and tokenizer_config.json from
/// the model folder. Nothing is downloaded.
struct TransformersTokenizerLoader: MLXLMCommon.TokenizerLoader {
    func load(from directory: URL) async throws -> any MLXLMCommon.Tokenizer {
        TokenizerBridge(try await Tokenizers.AutoTokenizer.from(modelFolder: directory))
    }
}

struct TokenizerBridge: MLXLMCommon.Tokenizer {
    let upstream: any Tokenizers.Tokenizer
    init(_ upstream: any Tokenizers.Tokenizer) { self.upstream = upstream }

    func encode(text: String, addSpecialTokens: Bool) -> [Int] { upstream.encode(text: text, addSpecialTokens: addSpecialTokens) }
    func decode(tokenIds: [Int], skipSpecialTokens: Bool) -> String { upstream.decode(tokens: tokenIds, skipSpecialTokens: skipSpecialTokens) }
    func convertTokenToId(_ token: String) -> Int? { upstream.convertTokenToId(token) }
    func convertIdToToken(_ id: Int) -> String? { upstream.convertIdToToken(id) }
    var bosToken: String? { upstream.bosToken }
    var eosToken: String? { upstream.eosToken }
    var unknownToken: String? { upstream.unknownToken }

    func applyChatTemplate(messages: [[String: any Sendable]], tools: [[String: any Sendable]]?,
                           additionalContext: [String: any Sendable]?) throws -> [Int] {
        do {
            return try upstream.applyChatTemplate(messages: messages, tools: tools, additionalContext: additionalContext)
        } catch Tokenizers.TokenizerError.missingChatTemplate {
            throw MLXLMCommon.TokenizerError.missingChatTemplate
        }
    }
}
