// Ambient sound for focus reading, made on the Mac as it plays: white, pink and brown noise and a soft rain texture,
// plus the session's end chime. Procedural only; no audio files, no recordings, no network. `NoiseGenerator` is
// the pure sample source (tested); `AmbientPlayer` runs it through AVAudioEngine with fades in and out.

import AVFoundation
import Foundation

public enum AmbientKind: String, CaseIterable, Codable, Sendable {
    case off, white, pink, brown, rain

    public var label: String {
        switch self {
        case .off: "Off"
        case .white: "White noise"
        case .pink: "Pink noise"
        case .brown: "Brown noise"
        case .rain: "Soft rain"
        }
    }
}

/// One channel of noise, sample by sample, from a small deterministic generator (xorshift), so tests can seed it.
public struct NoiseGenerator: Sendable {
    public var kind: AmbientKind
    public let sampleRate: Double
    private var seed: UInt64
    // Pink (Paul Kellet's refined filter)
    private var b0: Float = 0, b1: Float = 0, b2: Float = 0, b3: Float = 0, b4: Float = 0, b5: Float = 0, b6: Float = 0
    // Brown
    private var brown: Float = 0
    // Rain: a low, soft bed and short bright drops
    private var bed: Float = 0
    private var drop: Float = 0
    private var dropDecay: Float = 0.99
    private var lastWhite: Float = 0
    private var dropTone: Float = 0

    public init(kind: AmbientKind, sampleRate: Double = 44_100, seed: UInt64 = 0x9E37_79B9_7F4A_7C15) {
        self.kind = kind
        self.sampleRate = sampleRate
        self.seed = seed == 0 ? 1 : seed
    }

    /// A uniform value in -1…1.
    private mutating func white() -> Float {
        seed ^= seed << 13
        seed ^= seed >> 7
        seed ^= seed << 17
        return Float(Double(seed >> 11) / Double(1 << 53)) * 2 - 1
    }

    public mutating func next() -> Float {
        let out: Float
        switch kind {
        case .off:
            return 0
        case .white:
            out = white() * 0.35
        case .pink:
            out = pink(white()) * 0.9
        case .brown:
            let w = white()
            brown = (brown + 0.02 * w) / 1.02
            out = brown * 3.2
        case .rain:
            out = rain()
        }
        return max(-1, min(1, out))
    }

    public mutating func fill(_ buffer: UnsafeMutableBufferPointer<Float>) {
        for i in buffer.indices { buffer[i] = next() }
    }

    private mutating func pink(_ w: Float) -> Float {
        b0 = 0.99886 * b0 + w * 0.0555179
        b1 = 0.99332 * b1 + w * 0.0750759
        b2 = 0.96900 * b2 + w * 0.1538520
        b3 = 0.86650 * b3 + w * 0.3104856
        b4 = 0.55000 * b4 + w * 0.5329522
        b5 = -0.7616 * b5 - w * 0.0168980
        let p = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362
        b6 = w * 0.115926
        return p * 0.11
    }

    /// Rain: pink noise softened by a one-pole low-pass for the steady wash, plus random droplets (short, bright,
    /// quickly decaying bursts of high-passed noise) at roughly 40 per second.
    private mutating func rain() -> Float {
        let w = white()
        bed += (pink(w) - bed) * 0.18
        let dropsPerSecond = 40.0
        if Double(white() * 0.5 + 0.5) < dropsPerSecond / sampleRate {
            drop = 0.25 + (white() * 0.5 + 0.5) * 0.45
            dropDecay = 0.992 + (white() * 0.5 + 0.5) * 0.005
        }
        let bright = w - lastWhite
        lastWhite = w
        dropTone += (bright - dropTone) * 0.6
        drop *= dropDecay
        return bed * 1.1 + dropTone * drop * 0.5
    }
}

/// The session's end chime: two soft sine partials with a slow exponential decay.
struct Chime: Sendable {
    let sampleRate: Double
    var t = Int.max

    mutating func trigger() { t = 0 }

    mutating func next() -> Float {
        guard t < Int(sampleRate * 3) else { return 0 }
        let s = Double(t) / sampleRate
        t += 1
        let attack = min(1, s / 0.01)
        let env = attack * exp(-s * 2.2)
        return Float(env * (0.20 * sin(2 * .pi * 659.25 * s) + 0.10 * sin(2 * .pi * 987.77 * s) + 0.04 * sin(2 * .pi * 1318.5 * s)))
    }
}

/// What the realtime render thread reads. Written from the main actor only as whole-word stores (kind, target
/// gain, a chime request); a torn read would at worst click once, so no lock on the audio thread.
final class AmbientRenderState: @unchecked Sendable {
    var generator: NoiseGenerator
    var chime: Chime
    var gain: Float = 0
    var target: Float = 0
    var step: Float
    var chimeRequested = false
    var pendingKind: AmbientKind?

    init(sampleRate: Double, fade: Double) {
        generator = NoiseGenerator(kind: .off, sampleRate: sampleRate, seed: UInt64(Date().timeIntervalSince1970 * 1000))
        chime = Chime(sampleRate: sampleRate)
        step = Float(1 / (fade * sampleRate))
    }

    func render(_ out: UnsafeMutableBufferPointer<Float>) {
        if chimeRequested { chimeRequested = false; chime.trigger() }
        if let k = pendingKind, gain <= 0.0001 || generator.kind == .off { generator.kind = k; pendingKind = nil }
        let goal = pendingKind == nil ? target : 0   // fade out before switching sound
        for i in out.indices {
            gain += max(-step, min(step, goal - gain))
            out[i] = generator.next() * gain + chime.next()
        }
    }
}

/// Plays the ambient sound and the chime. Fades in on start and out on stop; the engine stops after the fade.
@MainActor
public protocol AmbientPlaying: AnyObject {
    func play(_ kind: AmbientKind, volume: Double)
    func setVolume(_ volume: Double)
    func stop()
    func chime()
    /// What is playing now (`AmbientSession` keeps track; a bare player says `.off`).
    var nowPlaying: AmbientKind { get }
    var nowVolume: Double { get }
}

@MainActor
public final class AmbientPlayer: AmbientPlaying {
    private var engine: AVAudioEngine?
    private var state: AmbientRenderState?
    private var stopping: Task<Void, Never>?
    private let fade: Double

    public init(fade: Double = 1.2) { self.fade = fade }

    public func play(_ kind: AmbientKind, volume: Double) {
        guard kind != .off else { stop(); return }
        guard let state = ensureEngine() else { return }
        state.pendingKind = kind
        state.target = Float(min(max(volume, 0), 1)) * 0.6
    }

    public func setVolume(_ volume: Double) {
        state?.target = Float(min(max(volume, 0), 1)) * 0.6
    }

    public func chime() {
        guard let state = ensureEngine() else { return }
        state.chimeRequested = true
        if state.generator.kind == .off, state.pendingKind == nil { scheduleStop(after: 3.2) }
    }

    /// Fades out, then stops the engine.
    public func stop() {
        guard let state else { return }
        state.target = 0
        scheduleStop(after: fade + 0.2)
    }

    private func scheduleStop(after seconds: Double) {
        stopping?.cancel()
        stopping = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self else { return }
            self.engine?.stop()
            self.engine = nil
            self.state = nil
        }
    }

    private func ensureEngine() -> AmbientRenderState? {
        stopping?.cancel()
        stopping = nil
        if let state, engine?.isRunning == true { return state }
        let engine = AVAudioEngine()
        let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate
        let sampleRate = rate > 0 ? rate : 44_100
        guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1) else { return nil }
        let state = AmbientRenderState(sampleRate: sampleRate, fade: fade)
        let node = Self.sourceNode(state)
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        do { try engine.start() } catch { return nil }
        self.engine = engine
        self.state = state
        return state
    }

    /// Built outside the main actor, so the render block carries no actor isolation onto the audio thread.
    nonisolated private static func sourceNode(_ state: AmbientRenderState) -> AVAudioSourceNode {
        AVAudioSourceNode { _, _, frameCount, audioBufferList -> OSStatus in
            let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
            guard let first = buffers.first, let data = first.mData else { return noErr }
            let out = UnsafeMutableBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: Int(frameCount))
            state.render(out)
            for b in buffers.dropFirst() {
                if let d = b.mData { d.copyMemory(from: data, byteCount: Int(frameCount) * MemoryLayout<Float>.size) }
            }
            return noErr
        }
    }
}

/// Silence, for fixtures and tests.
@MainActor
public final class SilentAmbientPlayer: AmbientPlaying {
    public private(set) var playing: AmbientKind = .off
    public private(set) var chimes = 0
    public init() {}
    public func play(_ kind: AmbientKind, volume: Double) { playing = kind }
    public func setVolume(_ volume: Double) {}
    public func stop() { playing = .off }
    public func chime() { chimes += 1 }
}
