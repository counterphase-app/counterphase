// NVIDIA Parakeet TDT 0.6B v3 as Core ML (FluidInference's conversion), the speech model voice dictation runs inside
// Counterphase (8 December 2026). Never bundled: about 480 MB downloaded on request into
// `Application Support/Counterphase/Models` (inside the sandbox container), pinned to one Hugging Face revision with a
// size and SHA-256 per file, through the same resumable downloader as the built-in assistant model and GLiNER.
// Only the files the v3 decoder needs are fetched (the int8 encoder, the v3 joint, the preprocessor, the decoder and
// the vocabulary), not the rest of the repository.

import CounterphaseCore
import CounterphaseModels
import Foundation

public enum ParakeetModel {
    public static let title = "Parakeet TDT 0.6B v3"
    public static let repository = "FluidInference/parakeet-tdt-0.6b-v3-coreml"
    /// `main` on 19 August 2026, the revision FluidAudio 0.18.6 loads for v3.
    public static let revision = "7dd20fe6b1797d35f5e3307e8b1732d9a178edfe"
    /// The folder name FluidAudio and the apps built on it (TypeWhisper and others) download into.
    public static let folderName = "parakeet-tdt-0.6b-v3-coreml"

    /// The compiled models and the vocabulary a complete copy holds, wherever it came from, besides a joint.
    public static let requiredEntries = [
        "Preprocessor.mlmodelc", "Encoder.mlmodelc", "Decoder.mlmodelc", "parakeet_vocab.json",
    ]
    /// The joint, in the layout FluidAudio downloads today (with the top-K outputs a language hint uses)…
    public static let jointV3 = "JointDecisionv3.mlmodelc"
    /// …or as FluidAudio downloaded it before (spring 2026): the same weights, without the top-K outputs, so it works
    /// without the language hint. Copies other apps keep from then are still used rather than downloaded again.
    public static let jointLegacy = "JointDecision.mlmodelc"

    /// Languages Parakeet v3 transcribes (two-letter codes). Anything else falls back to letting it detect.
    public static let languages: Set<String> = [
        "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt", "mt", "pl", "pt", "ro",
        "sk", "sl", "es", "sv", "ru", "uk",
    ]

    public static let spec = ModelDownloadSpec(repository: repository, revision: revision, files: [
        f("Preprocessor.mlmodelc/analytics/coremldata.bin", 243, "c9beeb989c8d66f8be11df59bc6df277ec76cee404f6865b46243835ef562f6d"),
        f("Preprocessor.mlmodelc/coremldata.bin", 486, "dbde3f2300842c1fd51ef3ff948a0bcffe65ffd2dca10707f2509f32c1d65b1d"),
        f("Preprocessor.mlmodelc/metadata.json", 2841, "2a98699e22d279dd37fa1d238aeb1c6db1df0d6fad687775324157689d8f3acf"),
        f("Preprocessor.mlmodelc/model.mil", 28181, "4b8518a956450fec57f06c2a21bdffc26973f7f1fa6842fb38fe917f896b6b93"),
        f("Preprocessor.mlmodelc/weights/weight.bin", 491072, "129b76e3aeafa8afa3ea76d995b964b145fe83700d579f6ff42c4c38fa0968ea"),
        f("Encoder.mlmodelc/analytics/coremldata.bin", 243, "42e638870d73f26b332918a3496ce36793fbb413a81cbd3d16ba01328637a105"),
        f("Encoder.mlmodelc/coremldata.bin", 485, "d48034a167a82e88fc3df64f60af963ab3983538271175b8319e7d5720a0fb86"),
        f("Encoder.mlmodelc/metadata.json", 2921, "da24da9cca943fb29d7fa8e376d57fca7cb3aa08ca51b956b0b0e56813f087e9"),
        f("Encoder.mlmodelc/model.mil", 959769, "ed7b19156ca29fa7dfd6891deb9fda4b0e8893f68597c985d135736546a43808"),
        f("Encoder.mlmodelc/weights/weight.bin", 445187200, "e2020f323703477a5b21d7c2d282c403e371afb5962e79877e3033e73ba6f421"),
        f("Decoder.mlmodelc/analytics/coremldata.bin", 243, "4238c4e81ecd0dc94bd7dfbb60f7e2cc824107c1ffe0387b8607b72833dba350"),
        f("Decoder.mlmodelc/coremldata.bin", 554, "18647af085d87bd8f3121c8a9b4d4564c1ede038dab63d295b4e745cf2d7fb99"),
        f("Decoder.mlmodelc/metadata.json", 3427, "a39e93cd8371b8ded92635c7804fcd0590f0d1dd9415c6d19a0484be073077d9"),
        f("Decoder.mlmodelc/model.mil", 13110, "ef2a0a281695398a62fde86ac269c68f73d5b578d7ed3b31f2ba91a2d1ea1f35"),
        f("Decoder.mlmodelc/weights/weight.bin", 23604992, "48adf0f0d47c406c8253d4f7fef967436a39da14f5a65e66d5a4b407be355d41"),
        f("JointDecisionv3.mlmodelc/analytics/coremldata.bin", 243, "26def4bf73dd56d29dee21c8ef97cb8969e62f6120ed1adc91e46828e2737b6c"),
        f("JointDecisionv3.mlmodelc/coremldata.bin", 521, "f5fc08b741400f0088492c9e839418b1e18522f19cba28d361dd030c5f398342"),
        f("JointDecisionv3.mlmodelc/metadata.json", 3453, "d9307211b9a37e0f0ac260c7660b1571a3de25841035cfdf9b58fd40425f890f"),
        f("JointDecisionv3.mlmodelc/model.mil", 11775, "be60732943389a047175111a83f8839f3eb39d4803adafa828a0871b2f39818d"),
        f("JointDecisionv3.mlmodelc/weights/weight.bin", 12642764, "4e0e63d840032f7f07ddb1d64446051166281e5491bf22da8a945c41f6eedb3e"),
        f("parakeet_vocab.json", 151122, "7ec60e05f1b24480736ec0eed40900f4626bce1fa9a60fd700ec7e2a59198735"),
    ])

    private static func f(_ name: String, _ size: Int64, _ sha: String) -> ModelDownloadSpec.File {
        ModelDownloadSpec.File(name: name, sha256: sha, size: size)
    }

    public static var downloadSize: Int64 { spec.totalBytes }

    /// `Application Support/Counterphase/Models`, beside the assistant model and GLiNER.
    public static func modelsRoot() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return Brand.supportFolder(in: base).appending(path: "Models", directoryHint: .isDirectory)
    }

    /// Where Counterphase's own download goes.
    public static func ownDirectory(in root: URL) -> URL { spec.directory(in: root) }

    /// Parakeet only runs on Apple silicon (Core ML on the Neural Engine).
    public static var isSupported: Bool {
        #if arch(arm64)
        true
        #else
        false
        #endif
    }
}

/// Downloads, checks and removes Counterphase's own copy. A protocol so the settings' state machine is tested on a fake.
public protocol SpeechModelInstalling: Sendable {
    var directory: URL { get }
    var isInstalled: Bool { get }
    var totalBytes: Int64 { get }
    func install(progress: @escaping @Sendable (Int64, Int64) -> Void) async throws
    func discardPartials()
    func remove() throws
}

/// The real installer: the pinned downloader, with the `.mlmodelc` sub-folders made first (the downloader writes
/// each file beside where it lands, and the models are folders of files).
public struct ParakeetInstaller: SpeechModelInstalling {
    public let downloader: ModelDownloader

    public init(root: URL, transport: any ModelTransport = URLSessionModelTransport()) {
        downloader = ModelDownloader(spec: ParakeetModel.spec, directory: ParakeetModel.ownDirectory(in: root), transport: transport)
    }

    public static func applicationSupport() throws -> ParakeetInstaller { ParakeetInstaller(root: try ParakeetModel.modelsRoot()) }

    public var directory: URL { downloader.directory }
    public var isInstalled: Bool { downloader.isInstalled }
    public var totalBytes: Int64 { downloader.spec.totalBytes }

    public func install(progress: @escaping @Sendable (Int64, Int64) -> Void) async throws {
        let fm = FileManager.default
        for file in downloader.spec.files {
            let parent = directory.appending(path: file.name).deletingLastPathComponent()
            do { try fm.createDirectory(at: parent, withIntermediateDirectories: true) } catch {
                throw ModelDownloadError.writeFailure(error)
            }
        }
        try await downloader.install(progress: progress)
    }

    public func discardPartials() { downloader.discardPartials() }
    public func remove() throws { try downloader.remove() }
}

extension ModelDownloadError {
    /// `writeFailure` for this module (the downloader's own is internal to CounterphaseModels).
    static func writeFailure(_ error: any Error) -> ModelDownloadError {
        isOutOfSpace(error) ? .diskFull(needed: 0) : .cannotWrite
    }
}
