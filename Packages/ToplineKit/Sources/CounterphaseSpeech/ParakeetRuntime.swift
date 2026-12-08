// Runs Parakeet TDT 0.6B v3 inside Counterphase through FluidAudio (Core ML, on the Neural Engine) (8 December 2026).
// Loaded on the first dictation, kept while dictations follow one another, and dropped after three quiet minutes so
// the app goes back to its usual footprint (PROJECT.md §6). One transcription at a time (the actor). Audio arrives as
// 16 kHz mono samples held in memory; nothing is written to disk.

import AVFoundation
@preconcurrency import CoreML
import FluidAudio
import Foundation

/// Turns 16 kHz mono samples into text. The dictation backend talks to this, so tests use a fake.
public protocol SpeechTranscribing: Sendable {
    /// `language` is a two-letter code, or nil to let the model detect it.
    func transcribe(samples: [Float], directory: URL, language: String?) async throws -> String
    /// Starts loading the model while the owner speaks, so the stop waits less. Errors surface at `transcribe`.
    func prepare(directory: URL) async
}

extension SpeechTranscribing {
    public func prepare(directory: URL) async {}
}

public enum ParakeetRuntimeError: Error, Sendable, Equatable {
    /// The folder is incomplete, unreadable or not a Parakeet v3 copy.
    case cannotLoad(String)
    case failed(String)
    case unsupportedMac
}

public actor ParakeetRuntime: SpeechTranscribing {
    /// The one runtime in the app, so the weights are in memory at most once.
    public static let shared = ParakeetRuntime()

    private let idleAfterOverride: Duration?
    private var manager: AsrManager?
    private var loadedFrom: URL?
    /// A load under way, so a dictation's early `prepare` and its `transcribe` share it.
    private var loading: (directory: URL, task: Task<(AsrManager, Bool), Error>)?
    private var usesV3Joint = true
    private var lastUse = 0
    private var activeTranscriptions = 0
    private var idleTask: Task<Void, Never>?

    public init(idleAfter: Duration? = nil) {
        self.idleAfterOverride = idleAfter
    }

    /// Reads the shared RAM-aware local model idle-unload policy (`LocalModelIdlePolicy.defaultsKey`).
    private static func configuredIdleDuration() -> Duration? {
        switch UserDefaults.standard.string(forKey: "counterphase.localModels.idleUnload") {
        case "oneMinute": return .seconds(60)
        case "threeMinutes": return .seconds(180)
        case "tenMinutes": return .seconds(600)
        case "thirtyMinutes": return .seconds(1800)
        case "never": return nil
        default:
            let gib = ProcessInfo.processInfo.physicalMemory / (1024 * 1024 * 1024)
            if gib <= 16 { return .seconds(180) }
            if gib <= 32 { return .seconds(600) }
            return .seconds(1800)
        }
    }

    public var isLoaded: Bool { manager != nil }

    public func transcribe(samples: [Float], directory: URL, language: String?) async throws -> String {
        guard ParakeetModel.isSupported else { throw ParakeetRuntimeError.unsupportedMac }
        idleTask?.cancel()
        idleTask = nil
        activeTranscriptions += 1
        defer {
            activeTranscriptions -= 1
            if activeTranscriptions == 0 { scheduleUnload() }
        }
        let manager = try await load(directory)
        // The language hint needs the v3 joint's top-K outputs; the earlier joint detects the language by itself.
        let hint = usesV3Joint ? language.flatMap { ParakeetModel.languages.contains($0) ? Language(rawValue: $0) : nil } : nil
        var state = TdtDecoderState.make(decoderLayers: await manager.decoderLayerCount)
        do {
            let result = try await manager.transcribe(samples, decoderState: &state, language: hint)
            return result.text.trimmingCharacters(in: .whitespacesAndNewlines)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw ParakeetRuntimeError.failed(error.localizedDescription)
        }
    }

    public func prepare(directory: URL) async {
        guard ParakeetModel.isSupported else { return }
        if (try? await load(directory)) != nil { scheduleUnload() }
    }

    /// Loads the models (the first dictation, or `prepare` as it starts). A different folder replaces the loaded one.
    /// The first load on a Mac also compiles the models for the Neural Engine, which takes a while; later loads are
    /// quick.
    @discardableResult
    public func load(_ directory: URL) async throws -> AsrManager {
        idleTask?.cancel()
        idleTask = nil
        if let manager, loadedFrom == directory { return manager }
        if let loading, loading.directory == directory {
            return try await finishLoading(loading.task, directory: directory)
        }
        unload()
        let task = Task.detached(priority: .userInitiated) { try await Self.makeManager(directory) }
        loading = (directory, task)
        return try await finishLoading(task, directory: directory)
    }

    private func finishLoading(_ task: Task<(AsrManager, Bool), Error>, directory: URL) async throws -> AsrManager {
        do {
            let (manager, v3) = try await task.value
            if let current = self.manager, loadedFrom == directory { return current }
            // Kept only if nothing unloaded or replaced it meanwhile (Remove, another folder).
            if loading?.task == task {
                loading = nil
                self.manager = manager
                self.loadedFrom = directory
                self.usesV3Joint = v3
            }
            return manager
        } catch {
            if loading?.task == task { loading = nil }
            throw error
        }
    }

    private static func makeManager(_ directory: URL) async throws -> (AsrManager, Bool) {
        let models: AsrModels
        let joint = SpeechModelDiscovery.joint(in: directory)
        do {
            switch joint {
            case ParakeetModel.jointV3?: models = try AsrModels.loadLocal(from: directory, version: .v3)
            case ParakeetModel.jointLegacy?: models = try loadLegacy(from: directory)
            default: throw ParakeetRuntimeError.cannotLoad("no joint model in the folder")
            }
        } catch let error as ParakeetRuntimeError {
            throw error
        } catch {
            throw ParakeetRuntimeError.cannotLoad(error.localizedDescription)
        }
        let manager = AsrManager(config: .default)
        do {
            try await manager.loadModels(models)
        } catch {
            throw ParakeetRuntimeError.cannotLoad(error.localizedDescription)
        }
        return (manager, joint == ParakeetModel.jointV3)
    }

    /// A copy with the earlier joint, loaded as `AsrModels.loadLocal` loads v3 (preprocessor on the CPU, the rest on
    /// the Neural Engine), with that joint in place of `JointDecisionv3`.
    static func loadLegacy(from directory: URL) throws -> AsrModels {
        let config = AsrModels.defaultConfiguration()
        func model(_ name: String, _ units: MLComputeUnits) throws -> MLModel {
            let c = MLModelConfiguration()
            c.computeUnits = units
            c.allowLowPrecisionAccumulationOnGPU = config.allowLowPrecisionAccumulationOnGPU
            return try MLModel(contentsOf: directory.appending(path: name), configuration: c)
        }
        let data = try Data(contentsOf: directory.appending(path: "parakeet_vocab.json"))
        guard let dict = try JSONSerialization.jsonObject(with: data) as? [String: String] else {
            throw ParakeetRuntimeError.cannotLoad("the vocabulary isn't a Parakeet v3 vocabulary")
        }
        var vocabulary: [Int: String] = [:]
        for (key, value) in dict { if let id = Int(key) { vocabulary[id] = value } }
        guard (0..<AsrModelVersion.v3.blankId).allSatisfy({ vocabulary[$0] != nil }) else {
            throw ParakeetRuntimeError.cannotLoad("the vocabulary is incomplete")
        }
        return AsrModels(encoder: try model("Encoder.mlmodelc", config.computeUnits),
                         preprocessor: try model("Preprocessor.mlmodelc", .cpuOnly),
                         decoder: try model("Decoder.mlmodelc", config.computeUnits),
                         joint: try model(ParakeetModel.jointLegacy, config.computeUnits),
                         configuration: config, vocabulary: vocabulary, version: .v3)
    }

    /// Drops the weights from memory. Also before the model's folder is removed.
    public func unload() {
        idleTask?.cancel()
        idleTask = nil
        if let manager { Task { await manager.cleanup() } }
        manager = nil
        loadedFrom = nil
        loading = nil
    }

    private func scheduleUnload() {
        lastUse += 1
        let mark = lastUse
        idleTask?.cancel()
        guard let delay = idleAfterOverride ?? Self.configuredIdleDuration() else {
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
        guard activeTranscriptions == 0 else { return }
        if lastUse == mark { unload() }
    }
}
