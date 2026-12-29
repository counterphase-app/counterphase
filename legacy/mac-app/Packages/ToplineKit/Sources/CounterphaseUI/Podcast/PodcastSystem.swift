// Podcast player, slice 3 (docs/proposals/2026-12-07-podcast-player-fable.md §4 Now Playing): what the system shows
// (Control Centre, the menu bar's Now Playing, the lock screen) and the commands it sends back (media keys, AirPods,
// Control Centre's buttons and scrubber). Updated on events only — play, pause, seek, chapter change, rate change —
// never on a clock: the system works the moving position out from the rate. Plus the AirPlay route picker.

import AppKit
import AVKit
import CounterphaseCore
import Foundation
import MediaPlayer
import SwiftUI

@MainActor public protocol PodcastSystem: AnyObject {
    /// Called on events only (play, pause, seek, chapter change, rate change, sleep timer); never on a clock.
    func update(_ player: PodcastPlayer)
    /// The player closed: Now Playing is cleared and the commands handed back.
    func clear()
}

// MARK: - What Now Playing shows

/// The Now Playing fields, worked out from the player. Pure, so tests read it without MediaPlayer.
public struct PodcastNowPlaying: Equatable, Sendable {
    public enum Playback: Equatable, Sendable { case playing, paused, stopped }

    public var title: String
    public var show: String
    public var duration: Double?
    public var elapsed: Double
    /// 0 while paused, else the speed.
    public var rate: Double
    public var defaultRate: Double
    /// 0-based, with the count, when the episode has chapters.
    public var chapter: Int?
    public var chapterCount: Int
    public var chapterTitle: String?
    public var playback: Playback
    public var artwork: URL?

    @MainActor public static func of(_ p: PodcastPlayer) -> PodcastNowPlaying? {
        guard let e = p.episode else { return nil }
        let playback: Playback = p.isPlaying ? .playing : p.state == .ended ? .stopped : .paused
        return PodcastNowPlaying(title: e.title, show: e.show, duration: p.duration, elapsed: p.now(),
                                 rate: playback == .playing ? p.rate : 0, defaultRate: p.rate,
                                 chapter: p.chapters.isEmpty ? nil : PodcastChapters.index(at: p.now(), in: p.chapters),
                                 chapterCount: p.chapters.count, chapterTitle: PodcastChapters.index(at: p.now(), in: p.chapters).map { p.chapters[$0].title },
                                 playback: playback, artwork: p.currentChapter?.image.flatMap(URL.init(string:)) ?? e.image)
    }

    /// The dictionary MPNowPlayingInfoCenter takes.
    public var info: [String: Any] {
        var d: [String: Any] = [
            MPMediaItemPropertyTitle: chapterTitle.map { "\(title) · \($0)" } ?? title,
            MPMediaItemPropertyArtist: show,
            MPMediaItemPropertyAlbumTitle: show,
            MPMediaItemPropertyMediaType: MPMediaType.podcast.rawValue,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: elapsed,
            MPNowPlayingInfoPropertyPlaybackRate: rate,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: defaultRate,
            MPNowPlayingInfoPropertyIsLiveStream: false,
        ]
        if let duration { d[MPMediaItemPropertyPlaybackDuration] = duration }
        if let chapter {
            d[MPNowPlayingInfoPropertyChapterNumber] = chapter
            d[MPNowPlayingInfoPropertyChapterCount] = chapterCount
        }
        return d
    }

    public var state: MPNowPlayingPlaybackState {
        switch playback {
        case .playing: .playing
        case .paused: .paused
        case .stopped: .stopped
        }
    }
}

// MARK: - Remote commands

/// What the system can ask for (§4): play, pause, toggle, skip back 15, skip forward 30, change position, change
/// rate; next and previous track map to the next and previous chapter, or to the skips without chapters.
public enum PodcastRemoteCommand: Equatable, Sendable {
    case play, pause, toggle, skipBack, skipForward, nextTrack, previousTrack
    case position(Double)
    case rate(Double)
}

extension PodcastPlayer {
    /// Carries out a command from the system. False when there is nothing loaded to act on.
    @discardableResult
    public func handle(remote c: PodcastRemoteCommand) -> Bool {
        guard let episode else { return false }
        switch c {
        case .play: if !isPlaying { play(state == .ended ? (next ?? episode) : episode) }
        case .pause: pause()
        case .toggle: toggle()
        case .skipBack: skipBack()
        case .skipForward: skipForward()
        case .nextTrack: nextChapter()
        case .previousTrack: previousChapter()
        case .position(let t): seek(to: t)
        case .rate(let r): setRate(r)
        }
        return true
    }
}

/// MPNowPlayingInfoCenter and MPRemoteCommandCenter. Commands are registered on the first update (the first Play)
/// and removed on Stop, so media keys go back to whichever app played before (§10).
@MainActor public final class SystemNowPlaying: PodcastSystem {
    private weak var player: PodcastPlayer?
    private var targets: [(MPRemoteCommand, Any)] = []
    private var artworkURL: URL?
    private var artwork: MPMediaItemArtwork?
    private var last: PodcastNowPlaying?

    public init() {}

    public func update(_ player: PodcastPlayer) {
        self.player = player
        guard let np = PodcastNowPlaying.of(player) else { clear(); return }
        if targets.isEmpty { register() }
        let center = MPNowPlayingInfoCenter.default()
        var info = np.info
        if np.artwork != artworkURL {
            artworkURL = np.artwork
            artwork = nil
            if let url = np.artwork { loadArtwork(url) }
        }
        if let artwork { info[MPMediaItemPropertyArtwork] = artwork }
        center.nowPlayingInfo = info
        center.playbackState = np.state        // on the Mac this must be set by hand
        let commands = MPRemoteCommandCenter.shared()
        commands.changePlaybackRateCommand.supportedPlaybackRates = PodcastRules.speeds.map { NSNumber(value: $0) }
        last = np
    }

    public func clear() {
        let center = MPNowPlayingInfoCenter.default()
        center.nowPlayingInfo = nil
        center.playbackState = .stopped
        for (command, target) in targets { command.removeTarget(target) }
        targets = []
        artwork = nil
        artworkURL = nil
        last = nil
    }

    private func loadArtwork(_ url: URL) {
        Task { [weak self] in
            guard let image = await FeedImageStore.shared.load(url, pixels: 600), let self, self.artworkURL == url else { return }
            self.artwork = Self.artwork(image)
            if let player = self.player { self.update(player) }
        }
    }

    /// The system asks for the picture on its own queue. Made outside the main actor, or Swift 6 would treat the
    /// handler as main-actor code and stop the app when the system calls it from elsewhere.
    nonisolated static func artwork(_ image: NSImage) -> MPMediaItemArtwork {
        nonisolated(unsafe) let image = image
        return MPMediaItemArtwork(boundsSize: image.size) { @Sendable _ in image }
    }

    /// A command's handler, made outside the main actor for the same reason: it reads the event where the system
    /// calls it, then acts on the main thread whichever thread that was.
    nonisolated static func handler(_ make: @escaping @Sendable (MPRemoteCommandEvent) -> PodcastRemoteCommand?,
                                    _ act: @escaping @MainActor @Sendable (PodcastRemoteCommand) -> MPRemoteCommandHandlerStatus)
        -> @Sendable (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus {
        { event in
            guard let cmd = make(event) else { return .commandFailed }
            return onMain(cmd, act)
        }
    }

    /// Carries a command out on the main thread, from whichever thread the system used.
    nonisolated static func onMain(_ cmd: PodcastRemoteCommand,
                                   _ act: @escaping @MainActor @Sendable (PodcastRemoteCommand) -> MPRemoteCommandHandlerStatus)
        -> MPRemoteCommandHandlerStatus {
        if Thread.isMainThread { return MainActor.assumeIsolated { act(cmd) } }
        return DispatchQueue.main.sync { act(cmd) }
    }

    private func register() {
        let c = MPRemoteCommandCenter.shared()
        func on(_ command: MPRemoteCommand, _ make: @escaping @Sendable (MPRemoteCommandEvent) -> PodcastRemoteCommand?) {
            command.isEnabled = true
            let target = command.addTarget(handler: Self.handler(make) { [weak self] cmd in
                guard let player = self?.player else { return .commandFailed }
                return player.handle(remote: cmd) ? .success : .noActionableNowPlayingItem
            })
            targets.append((command, target))
        }
        c.skipBackwardCommand.preferredIntervals = [NSNumber(value: PodcastRules.skipBack)]
        c.skipForwardCommand.preferredIntervals = [NSNumber(value: PodcastRules.skipForward)]
        on(c.playCommand) { _ in .play }
        on(c.pauseCommand) { _ in .pause }
        on(c.togglePlayPauseCommand) { _ in .toggle }
        on(c.skipBackwardCommand) { _ in .skipBack }
        on(c.skipForwardCommand) { _ in .skipForward }
        on(c.nextTrackCommand) { _ in .nextTrack }
        on(c.previousTrackCommand) { _ in .previousTrack }
        on(c.changePlaybackPositionCommand) { e in (e as? MPChangePlaybackPositionCommandEvent).map { .position($0.positionTime) } }
        on(c.changePlaybackRateCommand) { e in (e as? MPChangePlaybackRateCommandEvent).map { .rate(Double($0.playbackRate)) } }
    }
}

// MARK: - AirPlay

/// The system route picker (HomePod, Apple TV, AirPlay speakers), as a small button.
struct AirPlayButton: NSViewRepresentable {
    var tint: NSColor

    func makeNSView(context: Context) -> AVRoutePickerView {
        let v = AVRoutePickerView()
        v.isRoutePickerButtonBordered = false
        v.setRoutePickerButtonColor(tint, for: .normal)
        v.setRoutePickerButtonColor(tint, for: .normalHighlighted)
        v.setAccessibilityLabel("AirPlay")
        return v
    }

    func updateNSView(_ v: AVRoutePickerView, context: Context) {
        v.setRoutePickerButtonColor(tint, for: .normal)
    }
}
