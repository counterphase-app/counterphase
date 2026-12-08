// Parakeet inside Counterphase (8 December 2026): finding a copy already on the Mac (Counterphase's own, a chosen
// folder, FluidAudio, TypeWhisper, the Hugging Face cache) in made-up temporary folders, the engine setting, the
// download state machine on a fake installer, the chosen-folder flow on fake bookmarks, the pinned model list, and
// routing a dictation to the in-app engine with a fake microphone and a fake transcriber. No model is downloaded or
// loaded here, and no real speech is used.

import AVFoundation
import Foundation
import Testing
import CounterphaseModels
import CounterphaseSpeech
@testable import CounterphaseUI

// MARK: - Fixtures

/// Writes a fake Parakeet copy: every compiled model folder with its two files, a joint, and the vocabulary.
func makeFakeParakeet(at dir: URL, omit: String? = nil, joint: String = ParakeetModel.jointV3, partial: Bool = false,
                      bytes: Int = 1_000) throws {
    let fm = FileManager.default
    for entry in ParakeetModel.requiredEntries + [joint] where entry != omit {
        let url = dir.appending(path: entry)
        if entry.hasSuffix(".mlmodelc") {
            try fm.createDirectory(at: url.appending(path: "weights"), withIntermediateDirectories: true)
            try Data(repeating: 1, count: 10).write(to: url.appending(path: "coremldata.bin"))
            try Data(repeating: 2, count: bytes).write(to: url.appending(path: "weights/weight.bin"))
        } else {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try Data("{\"0\":\"a\"}".utf8).write(to: url)
        }
    }
    if partial { try Data([0]).write(to: dir.appending(path: "Encoder.mlmodelc/weights/weight.bin.partial")) }
}

struct TempHome {
    let root: URL
    init() throws {
        root = FileManager.default.temporaryDirectory.appending(path: "speech-discovery-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    var home: URL { root.appending(path: "home", directoryHint: .isDirectory) }
    var container: URL { root.appending(path: "container/Application Support", directoryHint: .isDirectory) }
    var own: URL { ParakeetModel.ownDirectory(in: container.appending(path: "Counterphase/Models", directoryHint: .isDirectory)) }
    func discovery(chosen: URL? = nil) -> SpeechModelDiscovery {
        SpeechModelDiscovery(home: home, appSupport: container, ownDirectory: own, chosenFolder: chosen)
    }
    func remove() { try? FileManager.default.removeItem(at: root) }
}

// MARK: - Discovery

@Suite struct SpeechModelDiscoveryTests {
    @Test func findsNothingOnAnEmptyMac() throws {
        let t = try TempHome(); defer { t.remove() }
        #expect(t.discovery().find().isEmpty)
    }

    @Test func findsFluidAudiosCacheInTheRealHome() throws {
        let t = try TempHome(); defer { t.remove() }
        let dir = t.home.appending(path: "Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml")
        try makeFakeParakeet(at: dir)
        let found = t.discovery().find()
        #expect(found.map(\.source) == [.fluidAudio])
        #expect(found.first?.directory.path == dir.path)
        #expect(found.first?.isOwn == false)
        #expect((found.first?.bytes ?? 0) >= 4_000)
    }

    @Test func findsFluidAudiosCacheInsideTheContainer() throws {
        let t = try TempHome(); defer { t.remove() }
        try makeFakeParakeet(at: t.container.appending(path: "FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml"))
        #expect(t.discovery().find().map(\.source) == [.fluidAudio])
    }

    @Test func findsTypeWhispersCopyAFewFoldersDown() throws {
        let t = try TempHome(); defer { t.remove() }
        try makeFakeParakeet(at: t.home.appending(path: "Library/Application Support/TypeWhisper/Models/parakeet/v3"))
        #expect(t.discovery().find().map(\.source) == [.typeWhisper])
    }

    @Test func findsTheHuggingFaceSnapshotThroughItsLinks() throws {
        let t = try TempHome(); defer { t.remove() }
        let fm = FileManager.default
        let hub = t.home.appending(path: ".cache/huggingface/hub/models--FluidInference--parakeet-tdt-0.6b-v3-coreml")
        // The cache keeps real bytes in blobs/ and links to them from the snapshot.
        let blobs = hub.appending(path: "blobs")
        try makeFakeParakeet(at: blobs.appending(path: "real"), bytes: 5_000)
        let snapshot = hub.appending(path: "snapshots/abc123")
        try fm.createDirectory(at: snapshot, withIntermediateDirectories: true)
        for entry in ParakeetModel.requiredEntries + [ParakeetModel.jointV3] where entry.hasSuffix(".mlmodelc") {
            try fm.createDirectory(at: snapshot.appending(path: entry + "/weights"), withIntermediateDirectories: true)
            try fm.createSymbolicLink(at: snapshot.appending(path: entry + "/coremldata.bin"),
                                      withDestinationURL: blobs.appending(path: "real/\(entry)/coremldata.bin"))
            try fm.createSymbolicLink(at: snapshot.appending(path: entry + "/weights/weight.bin"),
                                      withDestinationURL: blobs.appending(path: "real/\(entry)/weights/weight.bin"))
        }
        try fm.createSymbolicLink(at: snapshot.appending(path: "parakeet_vocab.json"),
                                  withDestinationURL: blobs.appending(path: "real/parakeet_vocab.json"))
        try fm.createDirectory(at: hub.appending(path: "refs"), withIntermediateDirectories: true)
        try "abc123\n".write(to: hub.appending(path: "refs/main"), atomically: true, encoding: .utf8)

        let found = t.discovery().find()
        #expect(found.map(\.source) == [.huggingFace])
        // Sizes follow the links to the blobs: four weights of 5 000 bytes.
        #expect((found.first?.bytes ?? 0) >= 20_000)
    }

    @Test func incompleteOrHalfDownloadedCopiesDoNotCount() throws {
        let t = try TempHome(); defer { t.remove() }
        let base = t.home.appending(path: "Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml")
        try makeFakeParakeet(at: base, omit: "JointDecisionv3.mlmodelc")
        #expect(t.discovery().find().isEmpty)
        try makeFakeParakeet(at: t.container.appending(path: "FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml"), partial: true)
        #expect(t.discovery().find().isEmpty)
        #expect(!SpeechModelDiscovery.isComplete(base))
        #expect(SpeechModelDiscovery.joint(in: base) == nil)
    }

    /// FluidAudio's downloads from spring 2026 name the joint `JointDecision.mlmodelc`: still used, not downloaded again.
    @Test func anEarlierFluidAudioLayoutStillCounts() throws {
        let t = try TempHome(); defer { t.remove() }
        let dir = t.home.appending(path: "Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml")
        try makeFakeParakeet(at: dir, joint: ParakeetModel.jointLegacy)
        #expect(t.discovery().find().map(\.source) == [.fluidAudio])
        #expect(SpeechModelDiscovery.joint(in: dir) == ParakeetModel.jointLegacy)
        // With both, the v3 joint (language hints) wins.
        try makeFakeParakeet(at: dir, joint: ParakeetModel.jointV3)
        #expect(SpeechModelDiscovery.joint(in: dir) == ParakeetModel.jointV3)
    }

    @Test func ownCopyComesFirstThenTheChosenFolderThenOtherApps() throws {
        let t = try TempHome(); defer { t.remove() }
        try makeFakeParakeet(at: t.home.appending(path: "Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml"))
        let chosen = t.root.appending(path: "Elsewhere/parakeet-tdt-0.6b-v3-coreml")
        try makeFakeParakeet(at: chosen)
        try makeFakeParakeet(at: t.own)
        let found = t.discovery(chosen: chosen).find()
        #expect(found.map(\.source) == [.counterphase, .chosenFolder, .fluidAudio])
        #expect(found.first?.isOwn == true)
    }

    @Test func aParentFolderChosenByMistakeStillWorks() throws {
        let t = try TempHome(); defer { t.remove() }
        let models = t.root.appending(path: "SomeApp/Models")
        try makeFakeParakeet(at: models.appending(path: "parakeet-tdt-0.6b-v3-coreml"))
        let found = t.discovery(chosen: models).find()
        #expect(found.map(\.source) == [.chosenFolder])
        #expect(found.first?.directory.lastPathComponent == "parakeet-tdt-0.6b-v3-coreml")
    }

    @Test func theSameFolderIsListedOnce() throws {
        let t = try TempHome(); defer { t.remove() }
        let dir = t.home.appending(path: "Library/Application Support/FluidAudio/Models/parakeet-tdt-0.6b-v3-coreml")
        try makeFakeParakeet(at: dir)
        // Chosen by hand as well as found by itself.
        #expect(t.discovery(chosen: dir).find().count == 1)
    }

    @Test func realHomeIsNotTheContainer() {
        #expect(!SpeechModelDiscovery.realHome().path.contains("/Library/Containers/"))
    }
}

// MARK: - The pinned model

@Suite struct ParakeetModelSpecTests {
    @Test func specCoversEveryRequiredEntryWithPinnedHashes() {
        let spec = ParakeetModel.spec
        #expect(spec.repository == "FluidInference/parakeet-tdt-0.6b-v3-coreml")
        #expect(spec.revision.count == 40)
        #expect(spec.files.count == 21)
        for entry in ParakeetModel.requiredEntries + [ParakeetModel.jointV3] {
            #expect(spec.files.contains { $0.name == entry || $0.name.hasPrefix(entry + "/") }, "\(entry) is pinned")
        }
        for file in spec.files {
            #expect(file.sha256.count == 64 && file.sha256.allSatisfy(\.isHexDigit))
            #expect(file.size > 0)
        }
        // About 480 MB: never bundled, downloaded on request.
        #expect((470_000_000...500_000_000).contains(ParakeetModel.downloadSize))
        #expect(ParakeetModel.languages.contains("en") && ParakeetModel.languages.contains("fr") && ParakeetModel.languages.count == 25)
    }

    @Test func ownCopyLivesInCounterphasesModelsFolder() throws {
        let root = URL(filePath: "/tmp/Counterphase/Models")
        let dir = ParakeetModel.ownDirectory(in: root)
        #expect(dir.path == "/tmp/Counterphase/Models/FluidInference--parakeet-tdt-0.6b-v3-coreml/\(ParakeetModel.revision)")
    }

    /// Records whether each file's folder was there when its download began, then stops the download.
    final class FolderCheckingTransport: ModelTransport, @unchecked Sendable {
        let lock = NSLock()
        var parentsExisted: [Bool] = []
        func fetch(_ url: URL, offset: Int64, appendingTo destination: URL, progress: @escaping @Sendable (Int64) -> Void) async throws {
            let exists = FileManager.default.fileExists(atPath: destination.deletingLastPathComponent().path)
            lock.withLock { parentsExisted.append(exists) }
            throw ModelDownloadError.http(status: 404, file: url.lastPathComponent)
        }
    }

    @Test func installerMakesTheModelSubfoldersBeforeFetching() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "parakeet-install-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let transport = FolderCheckingTransport()
        let installer = ParakeetInstaller(root: root, transport: transport)
        await #expect(throws: ModelDownloadError.self) { try await installer.install { _, _ in } }
        #expect(transport.parentsExisted == [true])
        #expect(FileManager.default.fileExists(atPath: installer.directory.appending(path: "Encoder.mlmodelc/weights").path))
        #expect(!installer.isInstalled)
    }
}

// MARK: - Settings

@Suite struct VoiceDictationEngineSettingTests {
    func defaults() -> UserDefaults {
        let suite = "dictation-engine-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: suite)!
        d.removePersistentDomain(forName: suite)
        return d
    }

    @Test func appleIsTheDefaultAndTheInAppChoiceIsKept() {
        let d = defaults()
        #expect(VoiceDictationSettings.engine(d) == .apple)
        d.set(VoiceDictationEngine.inApp.rawValue, forKey: VoiceDictationSettings.engineKey)
        #expect(VoiceDictationSettings.engine(d) == .inApp)
        d.set("whisperkit", forKey: VoiceDictationSettings.engineKey)
        #expect(VoiceDictationSettings.engine(d) == .apple)
    }

    @Test func pickerOffersThreeEnginesInOrder() {
        #expect(VoiceDictationEngine.allCases == [.apple, .inApp, .localServer])
        #expect(VoiceDictationEngine.apple.pickerLabel == "Apple Speech · built in · on this Mac")
        #expect(VoiceDictationEngine.inApp.pickerLabel == "Parakeet · runs inside Counterphase")
        #expect(VoiceDictationEngine.localServer.pickerLabel == "Local speech server · your own server on this Mac")
        // The earlier server setting keeps its stored value.
        #expect(VoiceDictationEngine.localServer.rawValue == "localServer")
    }

    @Test func missingModelPointsToCounterphasesSettings() {
        #expect(VoiceDictationError.modelNotInstalled.opensCounterphaseSettings)
        #expect(VoiceDictationError.modelFailed("x").opensCounterphaseSettings)
        #expect(VoiceDictationError.modelNotInstalled.message.contains("Settings → AI & Usage → Voice dictation"))
    }
}

// MARK: - Download state machine

final class FakeInstaller: SpeechModelInstalling, @unchecked Sendable {
    let lock = NSLock()
    let directory = URL(filePath: "/tmp/fake-parakeet")
    let totalBytes: Int64 = 1_000
    var installed = false
    var failWith: (any Error)?
    /// The install waits here until the test lets it finish.
    var gate: CheckedContinuation<Void, Never>?
    var waitsForGate = false
    private(set) var discarded = 0
    private(set) var removed = 0

    var isInstalled: Bool { lock.withLock { installed } }

    func install(progress: @escaping @Sendable (Int64, Int64) -> Void) async throws {
        progress(250, totalBytes)
        progress(500, totalBytes)
        if lock.withLock({ waitsForGate }) {
            await withCheckedContinuation { c in lock.withLock { gate = c } }
        }
        try Task.checkCancellation()
        if let failWith { throw failWith }
        progress(totalBytes, totalBytes)
        lock.withLock { installed = true }
    }

    func release() { lock.withLock { let g = gate; gate = nil; return g }?.resume() }
    var isWaiting: Bool { lock.withLock { gate != nil } }

    func discardPartials() { lock.withLock { discarded += 1 } }
    func remove() throws { lock.withLock { removed += 1; installed = false } }
}

@MainActor final class FakeBookmarks: SpeechModelBookmarks {
    var stored: URL?
    var saves = 0
    func resolve() -> URL? { stored }
    func save(_ url: URL) -> Bool { saves += 1; stored = url; return true }
    func clear() { stored = nil }
}

final class UnloadCounter: @unchecked Sendable {
    let lock = NSLock()
    private(set) var count = 0
    func hit() { lock.withLock { count += 1 } }
}

@MainActor @Suite(.serialized) struct SpeechModelManagerTests {
    let installer = FakeInstaller()
    let bookmarks = FakeBookmarks()
    let unloads = UnloadCounter()

    func manager(supported: Bool = true) -> SpeechModelManager {
        let installer = self.installer
        let unloads = self.unloads
        return SpeechModelManager(installer: installer, discover: { chosen in
            var found: [SpeechModelLocation] = []
            if installer.isInstalled { found.append(SpeechModelLocation(source: .counterphase, directory: installer.directory, bytes: 1_000)) }
            if let chosen { found.append(SpeechModelLocation(source: .chosenFolder, directory: chosen, bytes: 900)) }
            return found
        }, bookmarks: bookmarks, unloadModel: { unloads.hit() }, supported: supported)
    }

    func settle() async { for _ in 0..<30 { await Task.yield() } }

    @Test func startsUncheckedThenFindsNothing() async {
        let m = manager()
        #expect(!m.hasChecked && m.active == nil)
        await m.refresh()
        #expect(m.hasChecked && m.active == nil && m.phase == .idle)
        #expect(m.downloadSize == 1_000)
    }

    @Test func downloadShowsProgressThenTheOwnCopyIsReady() async {
        let m = manager()
        await m.refresh()
        installer.waitsForGate = true
        m.startDownload()
        #expect(m.phase == .downloading(done: 0, total: 1_000))
        while !installer.isWaiting { await Task.yield() }
        await settle()
        #expect(m.phase == .downloading(done: 500, total: 1_000))
        // A second click while it downloads changes nothing.
        m.startDownload()
        installer.release()
        await m.waitForDownload()
        #expect(m.phase == .idle)
        #expect(m.active?.source == .counterphase && m.active?.isOwn == true)
    }

    @Test func cancelStopsAndForgetsTheUnfinishedFiles() async {
        let m = manager()
        installer.waitsForGate = true
        m.startDownload()
        while !installer.isWaiting { await Task.yield() }
        m.cancelDownload()
        #expect(m.phase == .idle)
        #expect(installer.discarded == 1)
        installer.release()
        await m.waitForDownload()
        await settle()
        // The cancelled run's late progress or end never comes back.
        #expect(m.phase == .idle && m.active == nil)
    }

    @Test func aFailedDownloadSaysWhyInPlainWords() async {
        let m = manager()
        installer.failWith = ModelDownloadError.notEnoughSpace(needed: 2_000_000_000, free: 1_000_000_000)
        m.startDownload()
        await m.waitForDownload()
        guard case .failed(let message) = m.phase else { Issue.record("expected a failure"); return }
        #expect(message.contains("free"))
        m.dismissFailure()
        #expect(m.phase == .idle)
    }

    @Test func removeDropsTheModelFromMemoryAndDeletesOnlyTheOwnCopy() async {
        let m = manager()
        m.startDownload()
        await m.waitForDownload()
        #expect(m.active?.isOwn == true)
        await m.removeOwnCopy()
        #expect(installer.removed == 1)
        #expect(unloads.count == 1)
        #expect(m.active == nil)
    }

    @Test func aChosenFolderMustHoldACompleteCopy() async throws {
        let t = try TempHome(); defer { t.remove() }
        let m = manager()
        let empty = t.root.appending(path: "Empty")
        try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
        #expect(await m.useFolder(empty) == false)
        #expect(m.folderProblem != nil)
        #expect(bookmarks.saves == 0)

        let good = t.root.appending(path: "Other/parakeet-tdt-0.6b-v3-coreml")
        try makeFakeParakeet(at: good)
        #expect(await m.useFolder(good))
        #expect(m.folderProblem == nil)
        #expect(m.active?.source == .chosenFolder)
        #expect(unloads.count == 1)

        await m.forgetChosenFolder()
        #expect(m.active == nil && bookmarks.stored == nil)
    }

    @Test func activeDirectoryLooksFirstWhenNothingWasChecked() async {
        installer.installed = true
        let m = manager()
        #expect(await m.activeDirectory() == installer.directory)
        #expect(m.hasChecked)
    }

    @Test func anIntelMacGetsNoDownload() async {
        let m = manager(supported: false)
        #expect(!m.isSupported)
        m.startDownload()
        #expect(m.phase == .idle)
    }
}

// MARK: - Routing a dictation to Parakeet

/// One second of a quiet made-up tone at 16 kHz, delivered at once.
final class ToneSource: DictationAudioSource, @unchecked Sendable {
    var needsMicrophonePermission: Bool { false }
    private(set) var stopped = false
    func start(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> AVAudioFormat {
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_000)!
        buffer.frameLength = 16_000
        for i in 0..<16_000 { buffer.floatChannelData![0][i] = 0.1 * sin(Float(i) * 0.05) }
        onBuffer(buffer)
        return format
    }
    func stop() { stopped = true }
}

final class FakeTranscriber: SpeechTranscribing, @unchecked Sendable {
    let lock = NSLock()
    var reply: Result<String, any Error> = .success("dictated words")
    private(set) var calls: [(samples: Int, directory: URL, language: String?)] = []
    func transcribe(samples: [Float], directory: URL, language: String?) async throws -> String {
        lock.withLock { calls.append((samples.count, directory, language)) }
        return try reply.get()
    }
}

@MainActor @Suite(.serialized) struct InAppDictationRoutingTests {
    @Test func theInAppEngineBuildsTheInAppBackend() {
        let backend = VoiceDictationBackends.make(.inApp)
        #expect(backend is InAppDictation)
        #expect(!backend.streamsPartials)
        #expect(VoiceDictationBackends.make(.localServer) is LocalServerDictation)
        #expect(VoiceDictationBackends.make(.apple) is AppleSpeechDictation)
    }

    @Test func recordingGoesToParakeetWithTheFolderAndLanguage() async throws {
        guard ParakeetModel.isSupported else { return }
        let dir = URL(filePath: "/tmp/some-parakeet")
        let transcriber = FakeTranscriber()
        let source = ToneSource()
        let backend = InAppDictation(directory: { dir }, transcriber: transcriber, source: source)
        try await backend.start(locale: Locale(identifier: "fr-FR"), callbacks: DictationCallbacks())
        let text = try await backend.finish()
        #expect(text == "dictated words")
        #expect(source.stopped)
        let call = try #require(transcriber.calls.first)
        #expect(call.directory == dir && call.language == "fr")
        #expect(call.samples >= 15_000)
    }

    @Test func noModelFailsBeforeTheMicrophoneOpens() async {
        guard ParakeetModel.isSupported else { return }
        let source = ToneSource()
        let backend = InAppDictation(directory: { nil }, transcriber: FakeTranscriber(), source: source)
        await #expect(throws: VoiceDictationError.modelNotInstalled) {
            try await backend.start(locale: Locale(identifier: "en-GB"), callbacks: DictationCallbacks())
        }
    }

    @Test func aModelThatWontLoadSaysSoCalmly() async throws {
        guard ParakeetModel.isSupported else { return }
        let transcriber = FakeTranscriber()
        transcriber.reply = .failure(ParakeetRuntimeError.cannotLoad("missing file"))
        let backend = InAppDictation(directory: { URL(filePath: "/tmp/x") }, transcriber: transcriber, source: ToneSource())
        try await backend.start(locale: Locale(identifier: "en-GB"), callbacks: DictationCallbacks())
        do {
            _ = try await backend.finish()
            Issue.record("expected a failure")
        } catch let error as VoiceDictationError {
            guard case .modelFailed(let detail) = error else { Issue.record("wrong error \(error)"); return }
            #expect(detail.contains("Download it again"))
            #expect(error.opensCounterphaseSettings)
        }
    }
}

/// In the serialised dictation suite: controllers share one "dictation in progress", so they must not run alongside it.
extension VoiceDictationTests {
    @Test func theControllerUsesParakeetWhenChosen() async {
        guard ParakeetModel.isSupported else { return }
        let suite = "dictation-inapp-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(VoiceDictationEngine.inApp.rawValue, forKey: VoiceDictationSettings.engineKey)
        let transcriber = FakeTranscriber()
        transcriber.reply = .success("um so let's meet on Friday")
        let c = VoiceDictationController(defaults: defaults) { engine, _ in
            #expect(engine == .inApp)
            return InAppDictation(directory: { URL(filePath: "/tmp/p") }, transcriber: transcriber, source: ToneSource())
        }
        let box = TextBox()
        c.start(into: box.sink, mode: .prose)
        await c.work?.value
        #expect(c.engine == .inApp && c.phase == .listening)
        c.stop()
        await c.work?.value
        #expect(c.phase == .idle)
        #expect(box.text == "So let's meet on Friday.")
    }

    @Test func theControllerShowsTheMissingModel() async {
        guard ParakeetModel.isSupported else { return }
        let suite = "dictation-inapp-missing-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(VoiceDictationEngine.inApp.rawValue, forKey: VoiceDictationSettings.engineKey)
        let c = VoiceDictationController(defaults: defaults) { _, _ in
            InAppDictation(directory: { nil }, transcriber: FakeTranscriber(), source: ToneSource())
        }
        let box = TextBox("Kept")
        c.start(into: box.sink, mode: .compact)
        await c.work?.value
        #expect(c.phase == .failed(.modelNotInstalled))
        #expect(box.text == "Kept")
    }
}
