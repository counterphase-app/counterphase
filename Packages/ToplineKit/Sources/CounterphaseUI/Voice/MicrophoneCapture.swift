// The microphone for voice dictation (8 December 2026). An AVAudioEngine input tap that exists only between a click
// and stop: `stop()` removes the tap, stops the engine and lets it go, so macOS's orange microphone dot goes out at
// once. Nothing is recorded to disk. Permission is asked only from `requestAccess()`, which only a click reaches.

import AVFoundation
import Foundation

enum MicrophonePermission {
    /// True when Counterphase may use the microphone; asks macOS the first time. Never called at launch.
    static func requestAccess() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .audio)
        default: return false
        }
    }
}

/// Where a dictation's audio comes from: the microphone in the app, an audio file in tests.
protocol DictationAudioSource: AnyObject, Sendable {
    /// Whether macOS must allow the microphone first.
    var needsMicrophonePermission: Bool { get }
    /// Starts delivering buffers (on any thread) and returns their format.
    func start(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> AVAudioFormat
    /// Stops delivering buffers. Safe to call more than once.
    func stop()
}

extension DictationAudioSource {
    /// Asks for the microphone when this source needs it. Throws `microphoneDenied` when macOS says no.
    func requestPermission() async throws {
        guard needsMicrophonePermission else { return }
        guard await MicrophonePermission.requestAccess() else { throw VoiceDictationError.microphoneDenied }
    }
}

/// Opens the default input while dictating. Buffers arrive on Core Audio's thread.
final class MicrophoneCapture: DictationAudioSource, @unchecked Sendable {
    var needsMicrophonePermission: Bool { true }

    private let lock = NSLock()
    private var engine: AVAudioEngine?

    /// Starts the input tap and returns the microphone's format. Throws `VoiceDictationError.noMicrophone` when
    /// there is no usable input.
    func start(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> AVAudioFormat {
        stop()
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw VoiceDictationError.noMicrophone }
        input.installTap(onBus: 0, bufferSize: 2_048, format: format) { @Sendable buffer, _ in onBuffer(buffer) }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw VoiceDictationError.noMicrophone
        }
        lock.withLock { self.engine = engine }
        return format
    }

    /// Closes the microphone. Safe to call more than once.
    func stop() {
        let engine: AVAudioEngine? = lock.withLock {
            defer { self.engine = nil }
            return self.engine
        }
        guard let engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        engine.reset()
    }

    var isRunning: Bool { lock.withLock { engine != nil } }
}

/// Converts the microphone's buffers to the format a speech engine wants (sample rate, channels, sample type). Built
/// from the first buffer's own format, so the microphone opens only once. Used on Core Audio's thread only.
final class AudioBufferConverter: @unchecked Sendable {
    let target: AVAudioFormat
    private var source: AVAudioFormat?
    private var converter: AVAudioConverter?

    init(to target: AVAudioFormat) {
        self.target = target
    }

    /// The buffer in the target format, or nil when it could not be converted.
    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == target { return buffer }
        if source != buffer.format {
            source = buffer.format
            converter = AVAudioConverter(from: buffer.format, to: target)
            converter?.primeMethod = .none
        }
        guard let converter else { return nil }
        let ratio = target.sampleRate / max(1, buffer.format.sampleRate)
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up)) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        var consumed = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if consumed {
                inputStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, error == nil, out.frameLength > 0 else { return nil }
        return out
    }
}
