// One ambient sound for the whole app (owner, 3 December 2026): the Brief's Sound widget and focus reading play
// through the same engine, so starting rain on the Brief and opening an article is one sound, not two. It wraps the
// focus reader's `AmbientPlayer` (same sounds, same fades, same chime) and remembers what is playing, so both places
// show the same state.

import Foundation
import Observation

@MainActor @Observable
public final class AmbientSession: AmbientPlaying {
    /// What is playing now; `.off` when quiet.
    public private(set) var playing: AmbientKind = .off
    /// 0…1, kept while quiet so the next play starts where you left it.
    public private(set) var volume: Double = 0.5
    /// The sound last chosen, so Play resumes it.
    public private(set) var chosen: AmbientKind = .white

    @ObservationIgnored let engine: any AmbientPlaying

    /// `engine` makes the sound; nil is silence (fixtures and tests never play audio).
    public init(engine: (any AmbientPlaying)? = nil) {
        self.engine = engine ?? SilentAmbientPlayer()
    }

    public var isPlaying: Bool { playing != .off }

    public func play(_ kind: AmbientKind, volume: Double) {
        guard kind != .off else { stop(); return }
        let v = min(max(volume, 0), 1)
        chosen = kind
        if kind == playing {            // the same sound again: no fade out and back in
            if v != self.volume { setVolume(v) }
            return
        }
        playing = kind
        self.volume = v
        engine.play(kind, volume: v)
    }

    public func setVolume(_ volume: Double) {
        let v = min(max(volume, 0), 1)
        self.volume = v
        if isPlaying { engine.setVolume(v) }
    }

    /// Fades out. Nothing happens when already quiet, so a chime still ringing is not cut short.
    public func stop() {
        guard isPlaying else { return }
        playing = .off
        engine.stop()
    }

    public func chime() { engine.chime() }

    /// Play or pause the sound last chosen.
    public func toggle() {
        if isPlaying { stop() } else { play(chosen, volume: volume) }
    }

    /// A new sound: plays at once if something was playing, otherwise it is only chosen.
    public func choose(_ kind: AmbientKind) {
        guard kind != .off else { stop(); return }
        if isPlaying { play(kind, volume: volume) } else { chosen = kind }
    }

    public var nowPlaying: AmbientKind { playing }
    public var nowVolume: Double { volume }
}

extension AmbientPlaying {
    /// What is playing; players that do not keep track say nothing is.
    public var nowPlaying: AmbientKind { .off }
    public var nowVolume: Double { 0.5 }
}
