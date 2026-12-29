// One dictation from click to inserted text (8 December 2026). The microphone button owns a controller; the
// controller owns one backend per dictation, shows words in the field while they come, and on stop puts in the cleaned
// text (DictationCleaner), optionally polished by the assistant model for email. Esc, a second dictation elsewhere or
// the field going away cancel it and put back what the field held. Only one dictation runs at a time.

#if os(macOS)
import AppKit
#endif
import CounterphaseCore
import Foundation
import Observation
import SwiftUI

/// Where dictated words go. `begin` remembers the field and returns the text before where the words go; `show` puts
/// in the live words (replacing the previous live words); `commit` puts in the final words; `revert` takes the live
/// words out again.
@MainActor public protocol DictationSink: AnyObject {
    @discardableResult func begin() -> String
    func show(_ text: String)
    func commit(_ text: String)
    func revert()
}

/// A plain text binding (Ask, search, agent bars): dictated words go after what is already there, with a space.
@MainActor public final class BindingDictationSink: DictationSink {
    private let get: () -> String
    private let set: (String) -> Void
    private var base = ""

    public init(get: @escaping () -> String, set: @escaping (String) -> Void) {
        self.get = get
        self.set = set
    }

    public convenience init(_ binding: Binding<String>) {
        self.init(get: { binding.wrappedValue }, set: { binding.wrappedValue = $0 })
    }

    @discardableResult public func begin() -> String {
        base = get()
        return base
    }
    public func show(_ text: String) { set(DictationCleaner.join(base, text)) }
    public func commit(_ text: String) { set(DictationCleaner.join(base, text)) }
    public func revert() { set(base) }
}

@MainActor @Observable
public final class VoiceDictationController {
    public enum Phase: Equatable, Sendable {
        case idle
        /// Asking for permission and opening the microphone.
        case starting
        /// Apple's speech model for this language is being fetched (once).
        case preparingModel
        case listening
        /// The microphone is closed; the engine is finishing (a local server transcribes now).
        case transcribing
        /// The assistant model is tidying an email dictation.
        case polishing
        case failed(VoiceDictationError)

        public var isBusy: Bool {
            switch self {
            case .idle, .failed: false
            default: true
            }
        }
    }

    public private(set) var phase: Phase = .idle
    /// The words heard so far, while listening.
    public private(set) var heard = ""
    /// The engine of the current dictation.
    public private(set) var engine: VoiceDictationEngine = .apple

    @ObservationIgnored public var defaults: UserDefaults
    @ObservationIgnored public var makeBackend: @MainActor (VoiceDictationEngine, UserDefaults) -> any VoiceDictationBackend
    @ObservationIgnored private var backend: (any VoiceDictationBackend)?
    @ObservationIgnored private var sink: (any DictationSink)?
    @ObservationIgnored private var mode: DictationMode = .compact
    /// The words go mid-sentence, so the first one gets no capital.
    @ObservationIgnored private var continuing = false
    @ObservationIgnored private var polish: (@MainActor (String) async -> String?)?
    @ObservationIgnored private var generation = 0
    /// The running start or finish; tests wait on it.
    @ObservationIgnored var work: Task<Void, Never>?
    #if os(macOS)
    @ObservationIgnored private var escapeMonitor: Any?
    #endif

    /// The controller dictating now, so a second microphone click elsewhere ends the first dictation.
    private static weak var active: VoiceDictationController?

    public init(defaults: UserDefaults = .standard,
                makeBackend: @escaping @MainActor (VoiceDictationEngine, UserDefaults) -> any VoiceDictationBackend = { VoiceDictationBackends.make($0, defaults: $1) }) {
        self.defaults = defaults
        self.makeBackend = makeBackend
    }

    private var language: String? { VoiceDictationSettings.locale(defaults).language.languageCode?.identifier }

    // MARK: Start

    /// Starts listening into `sink`. Only ever called from a click.
    public func start(into sink: any DictationSink, mode: DictationMode, polish: (@MainActor (String) async -> String?)? = nil) {
        guard !phase.isBusy else { return }
        if let other = Self.active, other !== self { other.cancel() }
        Self.active = self
        generation += 1
        let gen = generation
        self.sink = sink
        self.mode = mode
        self.polish = polish
        heard = ""
        engine = VoiceDictationSettings.engine(defaults)
        let backend = makeBackend(engine, defaults)
        self.backend = backend
        continuing = DictationCleaner.continuesSentence(sink.begin())
        phase = .starting
        installEscape()

        let callbacks = DictationCallbacks(
            partial: { [weak self] text in Task { @MainActor in self?.received(text, generation: gen) } },
            preparingModel: { [weak self] in
                Task { @MainActor in
                    guard let self, self.generation == gen, self.phase == .starting else { return }
                    self.phase = .preparingModel
                }
            })
        let locale = VoiceDictationSettings.locale(defaults)
        work = Task { [weak self] in
            do {
                try await backend.start(locale: locale, callbacks: callbacks)
                guard let self, self.generation == gen else { await backend.cancel(); return }
                self.phase = .listening
            } catch {
                await backend.cancel()
                guard let self, self.generation == gen else { return }
                if error is CancellationError { self.reset(revert: true) } else { self.fail(error) }
            }
        }
    }

    private func received(_ text: String, generation gen: Int) {
        guard gen == generation, phase == .listening || phase == .starting || phase == .preparingModel else { return }
        heard = text
        // Live words get the light pass only (no full stop yet); the full pass runs on stop.
        sink?.show(VoiceDictationSettings.cleansUp(defaults)
                   ? DictationCleaner.clean(text, mode: .compact, language: language, continuing: continuing) : text)
    }

    // MARK: Stop

    /// Stops listening and puts the cleaned words in. Before the microphone is open, stopping cancels.
    public func stop() {
        switch phase {
        case .listening: break
        case .starting, .preparingModel: cancel(); return
        default: return
        }
        guard let backend, let sink else { return }
        let gen = generation
        phase = .transcribing
        let mode = self.mode, polish = self.polish, language = self.language, defaults = self.defaults, continuing = self.continuing
        work = Task { [weak self] in
            do {
                let raw = try await backend.finish()
                guard let self, self.generation == gen else { return }
                var text = VoiceDictationSettings.cleansUp(defaults)
                    ? DictationCleaner.clean(raw, mode: mode, language: language, continuing: continuing)
                    : raw.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else {
                    sink.revert()
                    self.fail(VoiceDictationError.nothingHeard)
                    return
                }
                if let polish, mode == .prose, VoiceDictationSettings.polishesEmails(defaults) {
                    sink.show(text)
                    self.phase = .polishing
                    let polished = await polish(text)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard self.generation == gen else { return }
                    if let polished, !polished.isEmpty { text = polished }
                }
                sink.commit(text)
                self.reset(revert: false)
            } catch {
                guard let self, self.generation == gen else { return }
                sink.revert()
                if error is CancellationError { self.reset(revert: false) } else { self.fail(error) }
            }
        }
    }

    /// Click: start when idle, stop when listening, cancel while getting ready. Ignored while finishing.
    public func toggle(into makeSink: () -> (any DictationSink)?, mode: DictationMode, polish: (@MainActor (String) async -> String?)? = nil) {
        switch phase {
        case .idle, .failed:
            guard let sink = makeSink() else { return }
            start(into: sink, mode: mode, polish: polish)
        case .listening: stop()
        case .starting, .preparingModel: cancel()
        case .transcribing, .polishing: break
        }
    }

    // MARK: Cancel

    /// Esc, the field going away or another dictation: the microphone closes now and the field gets back what it held.
    public func cancel() {
        guard phase.isBusy else {
            if case .failed = phase { phase = .idle }
            return
        }
        generation += 1
        work?.cancel()
        let backend = self.backend
        reset(revert: true)
        if let backend { Task { await backend.cancel() } }
    }

    /// Closes a failure message.
    public func dismissError() {
        if case .failed = phase { phase = .idle }
    }

    private func fail(_ error: Error) {
        let e = (error as? VoiceDictationError) ?? .failed("Dictation stopped: \(error.localizedDescription)")
        reset(revert: false)
        phase = .failed(e)
    }

    private func reset(revert: Bool) {
        if revert { sink?.revert() }
        removeEscape()
        sink = nil
        backend = nil
        polish = nil
        heard = ""
        phase = .idle
        if Self.active === self { Self.active = nil }
    }

    // MARK: Esc

    private func installEscape() {
        #if os(macOS)
        guard escapeMonitor == nil, NSApp != nil else { return }
        escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard event.keyCode == 53, let self, self.phase.isBusy else { return event }
            self.cancel()
            return nil
        }
        #endif
    }

    private func removeEscape() {
        #if os(macOS)
        if let escapeMonitor { NSEvent.removeMonitor(escapeMonitor) }
        escapeMonitor = nil
        #endif
    }
}
