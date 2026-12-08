// The default classifier: GLiNER2.5-Decide 4-bit in-process through MLX. Loaded on first use, unloaded after a quiet
// spell, and never sends anything off the Mac.

import CounterphaseCore
import Foundation
import MLX

/// Scores label wordings for one text. Internal seam so tests can run the classifier without weights or Metal.
protocol GLiNEREngine: AnyObject, Sendable {
    /// Logits per task, one per label, in the order given.
    func logits(text: String, tasks: [GLiNERTask]) throws -> [[Float]]
}

final class MLXGLiNEREngine: GLiNEREngine, @unchecked Sendable {
    let tokenizer: GLiNERTokenizer
    let network: GLiNERNetwork

    init(directory: URL) throws {
        let (config, quantization) = try GLiNEREncoderConfig.load(Data(contentsOf: directory.appending(path: "config.json")))
        tokenizer = try GLiNERTokenizer(contentsOf: directory.appending(path: "tokenizer.json"))
        for marker in ["[P]", "[L]", "[SEP_STRUCT]", "[SEP_TEXT]"] where tokenizer.addedTokens[marker] == nil {
            throw GLiNERError.unsupportedModel("tokenizer lacks \(marker)")
        }
        let weights = try loadArrays(url: directory.appending(path: "model.safetensors"))
        network = try GLiNERNetwork(config: config, quantization: quantization, weights: weights)
    }

    deinit { Memory.clearCache() }

    func encode(text: String, tasks: [GLiNERTask]) -> GLiNEREncodedInput {
        GLiNERPreprocessor.encode(text, tasks: tasks, tokenizer: tokenizer)
    }

    func logits(text: String, tasks: [GLiNERTask]) throws -> [[Float]] {
        network.classify(encode(text: text, tasks: tasks))
    }
}

public actor GLiNERClassifier: Classifier {
    public nonisolated let id: ClassifierID
    public nonisolated let isLocal = true
    public nonisolated let store: GLiNERModelStore
    private let idleAfter: Duration
    private let loader: @Sendable (URL) throws -> any GLiNEREngine
    private var engine: (any GLiNEREngine)?
    private var lastUse = 0
    private var idleTask: Task<Void, Never>?

    public init(store: GLiNERModelStore, idleAfter: Duration = .seconds(180)) {
        self.init(store: store, idleAfter: idleAfter, loader: { try MLXGLiNEREngine(directory: $0) })
    }

    init(store: GLiNERModelStore, idleAfter: Duration, loader: @escaping @Sendable (URL) throws -> any GLiNEREngine) {
        self.id = ClassifierID("gliner2.5-decide-4bit/v1")
        self.store = store
        self.idleAfter = idleAfter
        self.loader = loader
    }

    public var isLoaded: Bool { engine != nil }

    /// Loads the weights now, e.g. right after setup, so the first mail does not pay for it.
    public func load() throws {
        guard engine == nil else { return }
        guard store.isInstalled else { throw GLiNERError.modelNotInstalled }
        engine = try loader(store.directory)
    }

    /// Tests and the parity harness hand in an engine directly.
    func preload(_ engine: any GLiNEREngine) { self.engine = engine }

    public func unload() {
        idleTask?.cancel()
        idleTask = nil
        engine = nil
    }

    public func classify(_ input: ClassifierInput, _ questions: QuestionSet) async throws -> Classification {
        let plan = QuestionLabels.plan(for: questions)
        try load()
        guard let engine else { throw GLiNERError.modelNotInstalled }
        let tasks = plan.tasks.map { GLiNERTask(name: $0.question, labels: $0.labels.map(\.description)) }
        let text = GLiNERPreprocessor.text(from: input.from, subject: input.subject, body: input.text)
        let clock = ContinuousClock()
        let start = clock.now
        let logits = tasks.isEmpty ? [] : try await MLXGate.shared.run { try engine.logits(text: text, tasks: tasks) }
        let elapsed = clock.now - start
        var answers: [String: [String: Double]] = [:]
        for (task, row) in zip(plan.tasks, logits) {
            answers[task.question] = Dictionary(uniqueKeysWithValues: zip(task.labels.map(\.label), Self.softmax(row)))
        }
        scheduleUnload()
        return Classification(classifier: id, questionSet: questions.version, modelRevision: store.spec.revisionTag,
                              answers: answers, abstained: plan.unsupported, latencyMs: Elapsed.ms(elapsed))
    }

    private func scheduleUnload() {
        lastUse += 1
        let mark = lastUse
        idleTask?.cancel()
        let delay = idleAfter
        idleTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.unloadIfIdle(since: mark)
        }
    }

    private func unloadIfIdle(since mark: Int) {
        if lastUse == mark { engine = nil; idleTask = nil }
    }

    static func softmax(_ logits: [Float]) -> [Double] {
        let values = logits.map(Double.init)
        guard let peak = values.max() else { return [] }
        let exps = values.map { Foundation.exp($0 - peak) }
        let sum = exps.reduce(0, +)
        return exps.map { $0 / sum }
    }
}
