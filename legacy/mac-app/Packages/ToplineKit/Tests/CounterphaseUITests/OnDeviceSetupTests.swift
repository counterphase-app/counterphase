// "On this Mac" with nothing to set up (3 December 2026): the recommended assistant across the matrix of Macs, the
// card's download line, Apple Intelligence's guidance, the built-in model's download controls, and screenshots of the
// models step in its three states. Everything runs on a fake Mac; nothing is downloaded.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
@testable import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

/// A Mac whose Apple Intelligence status, disk and download the test controls.
final class FakeOnDeviceMac: @unchecked Sendable {
    private let lock = NSLock()
    private var _apple: AppleModelStatus
    private var _installed = false
    private var _onDisk: Int64 = 0
    private var _hang = false
    private var _calls: [String] = []
    let total = BuiltInModel.spec.totalBytes

    init(apple: AppleModelStatus) { _apple = apple }

    var apple: AppleModelStatus { get { lock.withLock { _apple } } set { lock.withLock { _apple = newValue } } }
    var installed: Bool { get { lock.withLock { _installed } } set { lock.withLock { _installed = newValue } } }
    var onDisk: Int64 { get { lock.withLock { _onDisk } } set { lock.withLock { _onDisk = newValue } } }
    /// The next install stops half-way and waits (to be paused or cancelled).
    var hang: Bool { get { lock.withLock { _hang } } set { lock.withLock { _hang = newValue } } }
    var calls: [String] { lock.withLock { _calls } }
    func log(_ s: String) { lock.withLock { _calls.append(s) } }

    var services: OnDeviceSetup.Services {
        OnDeviceSetup.Services(
            appleStatus: { self.apple },
            builtInSupported: true, builtInBytes: total,
            builtInInstalled: { self.installed },
            builtInOnDisk: { self.onDisk },
            installBuiltIn: { progress in
                self.log("install from \(self.onDisk)")
                self.onDisk = max(self.onDisk, self.total / 2)
                progress(self.onDisk, self.total)
                if self.hang { try await Task.sleep(for: .seconds(3600)) }
                self.onDisk = self.total
                self.installed = true
                progress(self.total, self.total)
            },
            discardBuiltIn: { self.log("discard"); self.onDisk = 0 },
            removeBuiltIn: { self.log("remove"); self.installed = false; self.onDisk = 0 },
            openAppleSettings: { self.log("open settings") },
            pollInterval: .milliseconds(5))
    }
}

@MainActor
func settle(_ condition: () -> Bool) async {
    let deadline = ContinuousClock.now + .seconds(30)
    while !condition() && ContinuousClock.now < deadline {
        try? await Task.sleep(for: .milliseconds(5))
    }
}

// MARK: - Onboarding: the recommended assistant

@MainActor @Suite struct OnDeviceOnboardingTests {
    static let glinerBytes: Int64 = 358_769_061

    /// Every Apple status, with and without a running server, with and without a saved cloud key.
    @Test(arguments: AppleModelStatus.allCases)
    func theRecommendedAssistant(_ apple: AppleModelStatus) async throws {
        for server in [false, true] {
            for key in [false, true] {
                let mac = FakeOnDeviceMac(apple: apple)
                let h = try OnboardingHarness(servers: server ? [11434: ["llama3.1:8b"]] : [:], onDevice: mac.services)
                if key { try h.secrets.set("sk-synthetic", for: ModelRoute.anthropic().keychainAccount) }
                let f = h.flow!
                await h.reach(.models)
                #expect(f.place == .onThisMac && f.isRecommended, "\(apple) server \(server) key \(key)")
                if server {
                    #expect(f.summary.route?.model == "llama3.1:8b" && f.summary.route?.kind == .openAICompatible, "\(String(describing: f.summary.route)) \(f.servers.count)")
                    #expect(!f.needsBuiltIn && f.downloadBytes == Self.glinerBytes)
                } else if apple.isComing {
                    #expect(f.summary.route == .appleOnDevice)
                    // Off or preparing: the built-in model comes too, so summaries work at once.
                    #expect(f.needsBuiltIn == (apple != .ready))
                    #expect(f.downloadBytes == Self.glinerBytes + (apple == .ready ? 0 : mac.total))
                } else {
                    #expect(f.summary.route == .builtIn && f.needsBuiltIn && f.downloadBytes == Self.glinerBytes + mac.total)
                }
            }
        }
    }

    @Test func useRecommendedOnAPlainMacSavesAppleAndDownloadsEverything() async throws {
        let mac = FakeOnDeviceMac(apple: .notEnabled)
        let h = try OnboardingHarness(servers: [:], onDevice: mac.services)
        let f = h.flow!
        await h.reach(.models)
        #expect(f.primaryTitle == "Use recommended")
        await f.primary()
        #expect(f.step == .agents)
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .appleOnDevice)
        await settle { f.glinerInstalled && f.onDevice.builtInReady }
        #expect(f.glinerInstalled && f.onDevice.builtInReady && mac.calls == ["install from 0"])
        #expect(f.downloadParts == [.gliner, .builtIn])
    }

    @Test func useRecommendedOnAnIneligibleMacSavesTheBuiltInModel() async throws {
        let mac = FakeOnDeviceMac(apple: .notEligible)
        let h = try OnboardingHarness(servers: [:], onDevice: mac.services)
        await h.reach(.models)
        await h.flow.primary()
        #expect(try ModelRouteSetting.load(from: h.store)?.route == .builtIn)
        await settle { h.flow.onDevice.builtInReady }
        #expect(h.flow.onDevice.builtInReady)
    }

    @Test func lowMemoryMacDoesNotAutoSelectBuiltInModelInOnboarding() async throws {
        let mac = FakeOnDeviceMac(apple: .unsupported)
        var services = mac.services
        services.builtInRecommended = false
        let h = try OnboardingHarness(servers: [:], onDevice: services)
        let f = h.flow!
        await h.reach(.models)
        #expect(f.lowMemoryForBuiltIn)
        #expect(f.summary.place == .notNow, "below 16 GB must not auto-select the built-in model")
        #expect(!f.needsBuiltIn && f.downloadBytes == Self.glinerBytes)
        await f.primary()
        #expect(try ModelRouteSetting.load(from: h.store) == nil)
        #expect(mac.calls.isEmpty, "must never auto-download the built-in model below 16 GB")
    }

    @Test func turningOnAppleIntelligenceIsNoticedByItself() async throws {
        let mac = FakeOnDeviceMac(apple: .notEnabled)
        let setup = OnDeviceSetup(services: mac.services)
        var changes = 0
        setup.changed = { changes += 1 }
        setup.openAppleSettings()
        #expect(mac.calls == ["open settings"] && setup.watchingApple)
        mac.apple = .ready
        await settle { setup.apple == .ready && !setup.watchingApple }
        #expect(setup.apple == .ready && !setup.watchingApple && changes == 1)
    }

    @Test func eachAppleStateHasPlainGuidance() {
        #expect(AppleModelStatus.notEnabled.guidance.title == "Turn on Apple Intelligence")
        #expect(AppleModelStatus.preparing.guidance.title == "Apple is still preparing its model")
        #expect(AppleModelStatus.notEligible.guidance.detail.contains("built-in model"))
        #expect(AppleModelStatus.settingsURL.scheme == "x-apple.systempreferences")
    }
}

// MARK: - The built-in model's download controls

@MainActor @Suite struct OnDeviceSetupTests {
    @Test func downloadPauseResumeCancelRemove() async throws {
        let mac = FakeOnDeviceMac(apple: .notEligible)
        mac.hang = true
        let setup = OnDeviceSetup(services: mac.services)
        var changes = 0
        setup.changed = { changes += 1 }
        #expect(setup.builtIn == .absent(onDisk: 0))

        setup.downloadBuiltIn()
        await settle { (setup.progress ?? 0) > 0.4 }
        setup.pause()
        await settle { if case .paused = setup.builtIn { true } else { false } }
        #expect(setup.builtIn == .paused(done: mac.total / 2, total: mac.total))

        mac.hang = false
        setup.downloadBuiltIn()                    // Resume
        await settle { setup.builtInReady }
        #expect(setup.builtInReady && changes == 1)
        #expect(mac.calls == ["install from 0", "install from \(mac.total / 2)"], "the second run resumes")

        setup.removeBuiltIn()
        #expect(setup.builtIn == .absent(onDisk: 0) && mac.calls.last == "remove" && changes == 2)

        mac.hang = true
        setup.downloadBuiltIn()
        await settle { (setup.progress ?? 0) > 0.4 }
        setup.cancel()
        await settle { if case .absent = setup.builtIn { true } else { false } }
        #expect(setup.builtIn == .absent(onDisk: 0) && mac.calls.last == "discard")
    }

    @Test func reDownloadWhileADownloadRunsStopsItAndStartsAgain() async throws {
        let mac = FakeOnDeviceMac(apple: .notEligible)
        let setup = OnDeviceSetup(services: mac.services)
        var changes = 0
        setup.changed = { changes += 1 }
        mac.hang = true
        setup.downloadBuiltIn()
        await settle { (setup.progress ?? 0) > 0.4 }

        mac.hang = false
        setup.redownload()
        #expect(setup.builtIn == .downloading(done: 0, total: mac.total), "it shows as starting again at once")
        await settle { setup.builtInReady }
        #expect(setup.builtInReady, "the new download ran to the end")
        // The running download ends first; only then are its files removed and a new one started, from nothing.
        #expect(mac.calls == ["install from 0", "discard", "remove", "install from 0"])
        #expect(mac.installed && mac.onDisk == mac.total)

        // With nothing running it is discard, remove, then download, as before.
        setup.redownload()
        await settle { setup.builtInReady && mac.calls.count == 7 }
        #expect(Array(mac.calls.suffix(2)) == ["remove", "install from 0"] && setup.builtInReady)
    }

    @Test func aDownloadPutOffPausedOrFailedWaitsOnYou() async throws {
        // "Download later": nothing on disk, Apple's model not available.
        let mac = FakeOnDeviceMac(apple: .notEligible)
        let setup = OnDeviceSetup(services: mac.services)
        #expect(setup.waitsOn == .notDownloaded)

        mac.hang = true
        setup.downloadBuiltIn()
        await settle { (setup.progress ?? 0) > 0.4 }
        #expect(setup.waitsOn == nil, "downloading: on its way by itself")
        setup.pause()
        await settle { if case .paused = setup.builtIn { true } else { false } }
        #expect(setup.waitsOn == .paused)

        // A download left part way before the app quit reads as paused too.
        let later = FakeOnDeviceMac(apple: .notEnabled)
        later.onDisk = later.total / 3
        #expect(OnDeviceSetup(services: later.services).waitsOn == .paused)

        var failing = FakeOnDeviceMac(apple: .notEligible).services
        failing.installBuiltIn = { _ in throw ModelDownloadError.diskFull(needed: 1_900_000_000) }
        let failed = OnDeviceSetup(services: failing)
        failed.downloadBuiltIn()
        await settle { if case .failed = failed.builtIn { true } else { false } }
        #expect(failed.waitsOn == .failed("This Mac ran out of space during the download. Free about 1.9 GB and try again; it picks up where it left off."))

        // Apple preparing its own model, or ready: nothing to ask of anyone.
        #expect(OnDeviceSetup(services: FakeOnDeviceMac(apple: .preparing).services).waitsOn == nil)
        #expect(OnDeviceSetup(services: FakeOnDeviceMac(apple: .ready).services).waitsOn == nil)
        // No built-in model on this Mac and Apple Intelligence switched off.
        #expect(OnDeviceSetup(services: .fixed(apple: { .notEnabled }, supported: false)).waitsOn == .appleOff)
        let done = FakeOnDeviceMac(apple: .notEligible)
        done.installed = true
        #expect(OnDeviceSetup(services: done.services).waitsOn == nil)
    }

    @Test func aFailedDownloadSaysWhyAndCanBeTriedAgain() async throws {
        let mac = FakeOnDeviceMac(apple: .notEligible)
        var services = mac.services
        services.installBuiltIn = { _ in throw ModelDownloadError.notEnoughSpace(needed: 2_800_000_000, free: 1_000_000_000) }
        let setup = OnDeviceSetup(services: services)
        setup.downloadBuiltIn()
        await settle { if case .failed = setup.builtIn { true } else { false } }
        #expect(setup.builtIn == .failed("This Mac needs 2.8 GB free for the download and has 1.0 GB. Free some space and try again."))
    }

    @Test func settingsShowsThePanel() async throws {
        let mac = FakeOnDeviceMac(apple: .ready)
        mac.installed = true
        let setup = OnDeviceSetup(services: mac.services)
        #expect(setup.builtInReady)
        let view = OnDevicePanel(setup: setup, route: .appleOnDevice)
            .counterphaseTheme().environment(\.apStaticRendering, true).frame(width: 640)
        let image = try #require(ImageRenderer(content: view).cgImage)
        if let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] {
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("settings-on-device-panel.png"))
        }
        // The reader's placeholder while the on-device model is not ready.
        let summary = ModelChip.make(classifier: ClassifierSetting(primary: .gliner), glinerInstalled: true,
                                     summaries: ModelRouteSetting(route: .builtIn))
        #expect(summary.label == "GLiNER · Built-in model")
    }
}

// MARK: - Screenshots of the models step

@MainActor @Suite struct OnDeviceSnapshotTests {
    func render(_ name: String, scheme: ColorScheme, _ flow: OnboardingFlow) throws {
        let size = OnboardingView.defaultSize
        let content = OnboardingView(flow: flow)
            .counterphaseTheme()
            .environment(\.colorScheme, scheme)
            .environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }

    func models(_ apple: AppleModelStatus, gliner: Bool = false) async throws -> OnboardingFlow {
        let h = try OnboardingHarness(servers: [:], gliner: gliner, onDevice: FakeOnDeviceMac(apple: apple).services)
        await h.reach(.models)
        return h.flow
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func appleIntelligenceReady(_ scheme: ColorScheme) async throws {
        try render("onboarding-3d-models-apple-ready", scheme: scheme, try await models(.ready))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func turnOnAppleIntelligence(_ scheme: ColorScheme) async throws {
        try render("onboarding-3e-models-turn-on-apple", scheme: scheme, try await models(.notEnabled))
    }

    @Test(arguments: [ColorScheme.light, .dark])
    func downloadBuiltInModel(_ scheme: ColorScheme) async throws {
        try render("onboarding-3f-models-built-in", scheme: scheme, try await models(.notEligible))
    }
}
