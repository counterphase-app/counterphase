// Podcast player, slice 2: the audio engine behind `PodcastPlayer`, as a protocol so tests drive a fake and never
// play media. The app's engine is `AVPodcastAudio` (one AVPlayer, created on the first Play, never at launch).
// Streaming only (docs/proposals/2026-12-07-podcast-player-fable.md §5): AVPlayer buffers ahead and seeks with range
// requests; no audio is stored by Counterphase. Requests carry no cookies and a generic user agent.

import AVFoundation
import CounterphaseCore
import Foundation

/// What the engine tells the player.
public enum PodcastAudioEvent: Sendable, Equatable {
    /// The stream opened; its length when the file says.
    case ready(duration: Double?)
    case ended
    case failed(PodcastPlaybackError)
}

/// One streaming audio player. Main actor only.
@MainActor public protocol PodcastAudio: AnyObject {
    /// Called for each event, on the main actor.
    var onEvent: (@MainActor (PodcastAudioEvent) -> Void)? { get set }
    /// Seconds from the start, now.
    var currentTime: Double { get }
    /// Opens the address at `start` seconds. Replaces whatever was loaded.
    func load(_ url: URL, start: Double)
    func play(rate: Double)
    func pause()
    func seek(to seconds: Double)
    func setRate(_ rate: Double)
    /// Fades the volume to silence over `seconds`, then calls `done` (the sleep timer). A later `play` restores it.
    func fadeOut(over seconds: TimeInterval, done: @escaping @MainActor () -> Void)
    /// The scrubber's position twice a second, only while a player view is on screen; nil removes the observer.
    func observeTime(every seconds: Double, _ handler: (@MainActor (Double) -> Void)?)
    /// Called when playback crosses one of these times (chapter changes); empty removes the observer.
    func observeBoundaries(_ times: [Double], _ handler: (@MainActor () -> Void)?)
    /// Chapters inside the file (ID3 or MP4), read once the stream opens; empty when there are none.
    func fileChapters() async -> [EpisodeChapter]
    /// Releases the player and its buffer.
    func close()
}

/// The player's two timers (the 15 s save while playing, the sleep timer), so tests can count and fire them.
@MainActor public protocol PodcastClock: AnyObject {
    var now: Date { get }
    func schedule(after seconds: TimeInterval, repeats: Bool, _ fire: @escaping @MainActor () -> Void) -> any PodcastTimer
}

@MainActor public protocol PodcastTimer: AnyObject {
    func cancel()
}

/// Foundation timers on the main run loop, with a tolerance so the system can group wake-ups.
@MainActor public final class SystemPodcastClock: PodcastClock {
    public init() {}
    public var now: Date { Date() }

    public func schedule(after seconds: TimeInterval, repeats: Bool, _ fire: @escaping @MainActor () -> Void) -> any PodcastTimer {
        let t = Timer(timeInterval: max(0.05, seconds), repeats: repeats) { _ in MainActor.assumeIsolated { fire() } }
        t.tolerance = repeats ? 2 : 0.2
        RunLoop.main.add(t, forMode: .common)
        return Token(t)
    }

    final class Token: PodcastTimer {
        let timer: Timer
        init(_ t: Timer) { timer = t }
        func cancel() { timer.invalidate() }
    }
}

// MARK: - AVPlayer

@MainActor public final class AVPodcastAudio: PodcastAudio {
    public var onEvent: (@MainActor (PodcastAudioEvent) -> Void)?
    private var player: AVPlayer?
    private var asset: AVURLAsset?
    private var statusObservation: NSKeyValueObservation?
    private var endObservers: [NSObjectProtocol] = []
    private var timeObserver: Any?
    private var boundaryObserver: Any?
    private var fadeTimer: Timer?
    private var reportedReady = false

    public init() {}

    public var currentTime: Double {
        guard let t = player?.currentTime(), t.isNumeric else { return 0 }
        return t.seconds
    }

    public func load(_ url: URL, start: Double) {
        tearDownItem()
        // No cookies and a generic user agent (§5 Privacy); seeking does not ask for precise timing, which would read
        // the whole file on a stream (§10).
        let asset = AVURLAsset(url: url, options: [
            AVURLAssetHTTPCookiesKey: [HTTPCookie](),
            AVURLAssetHTTPUserAgentKey: "Counterphase",
            AVURLAssetPreferPreciseDurationAndTimingKey: false,
        ])
        self.asset = asset
        let item = AVPlayerItem(asset: asset)
        item.audioTimePitchAlgorithm = .timeDomain      // pitch kept, made for speech, the cheap one
        let player = self.player ?? AVPlayer()
        player.automaticallyWaitsToMinimizeStalling = true
        player.replaceCurrentItem(with: item)
        player.volume = 1
        self.player = player
        reportedReady = false
        if start > 0 { player.seek(to: CMTime(seconds: start, preferredTimescale: 600)) }
        statusObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            let status = item.status
            let error = item.error
            Task { @MainActor [weak self] in self?.statusChanged(status, error: error) }
        }
        endObservers = [
            NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.onEvent?(.ended) }
            },
            NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] n in
                let error = n.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError
                MainActor.assumeIsolated { self?.onEvent?(.failed(Self.plain(error))) }
            },
        ]
    }

    private func statusChanged(_ status: AVPlayerItem.Status, error: (any Error)?) {
        switch status {
        case .readyToPlay:
            guard !reportedReady else { return }
            reportedReady = true
            let d = player?.currentItem?.duration
            onEvent?(.ready(duration: d.flatMap { $0.isNumeric && $0.seconds > 0 ? $0.seconds : nil }))
        case .failed:
            onEvent?(.failed(Self.plain(error as NSError?)))
        default: break
        }
    }

    static func plain(_ error: NSError?) -> PodcastPlaybackError {
        guard let error else { return .other }
        let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError
        let url = [error, underlying].compactMap { $0 }.first { $0.domain == NSURLErrorDomain }
        if let url { return .from(urlErrorCode: url.code) }
        if error.domain == AVFoundationErrorDomain {
            switch error.code {
            case AVError.Code.fileFormatNotRecognized.rawValue, AVError.Code.decoderNotFound.rawValue,
                 AVError.Code.failedToParse.rawValue: return .unsupported
            case AVError.Code.contentIsUnavailable.rawValue, AVError.Code.noLongerPlayable.rawValue: return .notFound
            default: break
            }
            if let underlying, underlying.domain == NSURLErrorDomain { return .from(urlErrorCode: underlying.code) }
        }
        return .other
    }

    public func play(rate: Double) {
        fadeTimer?.invalidate()
        fadeTimer = nil
        player?.volume = 1
        player?.defaultRate = Float(rate)
        player?.rate = Float(rate)
    }

    public func pause() { player?.pause() }

    public func seek(to seconds: Double) {
        player?.seek(to: CMTime(seconds: max(0, seconds), preferredTimescale: 600))
    }

    public func setRate(_ rate: Double) {
        player?.defaultRate = Float(rate)
        if let p = player, p.rate > 0 { p.rate = Float(rate) }
    }

    public func fadeOut(over seconds: TimeInterval, done: @escaping @MainActor () -> Void) {
        fadeTimer?.invalidate()
        guard let player else { done(); return }
        let steps = 20
        var step = 0
        // Only while fading: twenty small steps over the last seconds, then the player pauses.
        let t = Timer(timeInterval: seconds / Double(steps), repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                step += 1
                player.volume = max(0, 1 - Float(step) / Float(steps))
                if step >= steps {
                    self?.fadeTimer?.invalidate()
                    self?.fadeTimer = nil
                    done()
                }
            }
        }
        RunLoop.main.add(t, forMode: .common)
        fadeTimer = t
    }

    public func observeTime(every seconds: Double, _ handler: (@MainActor (Double) -> Void)?) {
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        timeObserver = nil
        guard let handler, let player else { return }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: seconds, preferredTimescale: 600), queue: .main) { t in
            MainActor.assumeIsolated { handler(t.seconds) }
        }
    }

    public func observeBoundaries(_ times: [Double], _ handler: (@MainActor () -> Void)?) {
        if let boundaryObserver { player?.removeTimeObserver(boundaryObserver) }
        boundaryObserver = nil
        guard let handler, let player, !times.isEmpty else { return }
        let values = times.filter { $0 > 0 }.map { NSValue(time: CMTime(seconds: $0, preferredTimescale: 600)) }
        guard !values.isEmpty else { return }
        boundaryObserver = player.addBoundaryTimeObserver(forTimes: values, queue: .main) {
            MainActor.assumeIsolated { handler() }
        }
    }

    public func fileChapters() async -> [EpisodeChapter] {
        guard let asset else { return [] }
        // Load available chapter locales first: for streaming MP3s with ID3v2 CHAP frames, this prompts AVFoundation
        // to read the ID3 header and also discovers chapters whose language tag is empty/"und" (missed by preferredLanguages alone).
        let locales = (try? await asset.load(.availableChapterLocales)) ?? []
        var languages = Locale.preferredLanguages
        for locale in locales {
            let id = locale.identifier
            if !languages.contains(id) { languages.append(id) }
        }
        var groups = (try? await asset.loadChapterMetadataGroups(bestMatchingPreferredLanguages: languages)) ?? []
        if groups.isEmpty {
            for locale in locales {
                let candidate = (try? await asset.loadChapterMetadataGroups(withTitleLocale: locale, containingItemsWithCommonKeys: [.commonKeyTitle])) ?? []
                if !candidate.isEmpty { groups = candidate; break }
            }
        }
        var out: [EpisodeChapter] = []
        for g in groups.prefix(PodcastChapters.maxCount) {
            let start = g.timeRange.start.seconds
            guard start.isFinite else { continue }
            let titleItem = AVMetadataItem.metadataItems(from: g.items, filteredByIdentifier: .commonIdentifierTitle).first
                ?? AVMetadataItem.metadataItems(from: g.items, filteredByIdentifier: .id3MetadataTitleDescription).first
                ?? AVMetadataItem.metadataItems(from: g.items, filteredByIdentifier: .iTunesMetadataSongName).first
            let title = (try? await titleItem?.load(.stringValue)) ?? nil
            guard let title, !title.trimmingCharacters(in: .whitespaces).isEmpty else { continue }
            let urlItem = AVMetadataItem.metadataItems(from: g.items, filteredByIdentifier: .id3MetadataUserURL).first
            let rawLink = (try? await urlItem?.load(.stringValue)) ?? nil
            let link = rawLink.flatMap { EpisodeMedia.webURL($0)?.absoluteString }
            out.append(EpisodeChapter(start: start, title: String(title.prefix(200)), url: link))
        }
        return PodcastChapters.tidy(out)
    }

    private func tearDownItem() {
        fadeTimer?.invalidate()
        fadeTimer = nil
        if let timeObserver { player?.removeTimeObserver(timeObserver) }
        if let boundaryObserver { player?.removeTimeObserver(boundaryObserver) }
        timeObserver = nil
        boundaryObserver = nil
        statusObservation?.invalidate()
        statusObservation = nil
        for o in endObservers { NotificationCenter.default.removeObserver(o) }
        endObservers = []
    }

    public func close() {
        tearDownItem()
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        asset = nil
    }
}
