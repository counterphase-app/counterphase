// Visual type distinction for Reading list rows (7 December 2026):
// Each saved kind (podcast, video, article/newsletter/post, mail) gets a calm, restrained visual identity so
// scanning the list tells types apart at a glance without noisy pills or heavy borders.
// Pure presentation helpers so thumbnail framing, metadata formatting and podcast controls are directly unit tested.

import Foundation
import CounterphaseCore
import CounterphaseStore

/// The podcast player's live state for one saved episode row, decoupled from `PodcastPlayer` for pure testing.
public struct ReadingRowPodcastState: Equatable, Sendable {
    public var isPlaying: Bool
    public var isLoaded: Bool
    /// 0…1 when the episode has been started and is not marked done.
    public var progressFraction: Double?
    /// Remaining playback seconds when started and not marked done.
    public var remainingSeconds: Double?
    /// Total duration in seconds, from player progress or `SavedItem.minutes`.
    public var durationSeconds: Double?
    /// True when the row has playable audio and is not marked done.
    public var canPlay: Bool

    public init(isPlaying: Bool = false, isLoaded: Bool = false, progressFraction: Double? = nil,
                remainingSeconds: Double? = nil, durationSeconds: Double? = nil, canPlay: Bool = false) {
        self.isPlaying = isPlaying
        self.isLoaded = isLoaded
        self.progressFraction = progressFraction
        self.remainingSeconds = remainingSeconds
        self.durationSeconds = durationSeconds
        self.canPlay = canPlay
    }

    @MainActor public static func from(item: SavedItem, player: PodcastPlayer?) -> ReadingRowPodcastState? {
        guard item.kind == .podcast else { return nil }
        let done = item.status == .done
        let progress = player?.progress(for: item.ref)
        let started = !done && (progress?.isStarted ?? false)
        let playing = !done && (player?.isPlaying(item.ref) ?? false)
        let loaded = player?.isLoaded(item.ref) ?? false
        let duration = progress?.duration ?? item.minutes.map { Double($0) * 60 }
        let canPlay = !done && player != nil && item.episode?.playURL != nil
        return ReadingRowPodcastState(
            isPlaying: playing,
            isLoaded: loaded,
            progressFraction: started ? progress?.fraction : nil,
            remainingSeconds: started ? progress?.remaining : nil,
            durationSeconds: duration,
            canPlay: canPlay
        )
    }
}

/// The leading visual identity of a Reading list row.
public enum ReadingRowVisual: Equatable, Sendable {
    /// Square show artwork (44×44) with subtle headphones/playing cue and bottom progress bar when started.
    case podcast(artwork: URL?, progress: Double?, isPlaying: Bool)
    /// Widescreen 16:9 thumbnail frame (56×32) with play cue and optional compact duration pill in the corner.
    case video(thumbnail: URL?, isShort: Bool, durationBadge: String?)
    /// Quiet editorial thumbnail (40×40) or restrained icon tile (36×36) for articles, newsletters and posts.
    case article(thumbnail: URL?, symbol: String)
    /// Quiet warm-tinted envelope tile (36×36) for saved mail.
    case mail
}

/// The metadata line of a Reading list row.
public struct ReadingRowMeta: Equatable, Sendable {
    public var kindSymbol: String
    public var sourceLabel: String
    public var detailText: String?
    public var isPlayingDetail: Bool
    public var showPlayNextTag: Bool
    public var savedAgo: String
    public var domain: String?
    /// "Readwise" on items that came from or went to Readwise Reader; nil otherwise.
    public var sourceBadge: String?

    public init(kindSymbol: String, sourceLabel: String, detailText: String? = nil, isPlayingDetail: Bool = false,
                showPlayNextTag: Bool = false, savedAgo: String, domain: String? = nil, sourceBadge: String? = nil) {
        self.kindSymbol = kindSymbol
        self.sourceLabel = sourceLabel
        self.detailText = detailText
        self.isPlayingDetail = isPlayingDetail
        self.showPlayNextTag = showPlayNextTag
        self.savedAgo = savedAgo
        self.domain = domain
        self.sourceBadge = sourceBadge
    }
}

/// Pure row presentation for one `SavedItem` in the Reading list.
public struct ReadingRowPresentation: Equatable, Sendable {
    public var visual: ReadingRowVisual
    public var meta: ReadingRowMeta
    public var podcast: ReadingRowPodcastState?
    public var accessibilityLabel: String

    public init(item: SavedItem, now: Date, calendar: Calendar = .current, podcast: ReadingRowPodcastState? = nil) {
        let done = item.status == .done
        let domain = Self.domain(from: item.url)
        self.podcast = podcast
        self.visual = Self.visual(for: item, podcast: podcast)
        self.meta = Self.meta(for: item, now: now, calendar: calendar, domain: domain, podcast: podcast)

        var parts = ["\(item.kind.noun): \(item.title)"]
        if !meta.sourceLabel.isEmpty { parts.append(meta.sourceLabel) }
        if let detail = meta.detailText, !detail.isEmpty { parts.append(detail) }
        if done { parts.append("done") }
        self.accessibilityLabel = parts.joined(separator: ", ")
    }

    /// Quiet Play / Pause button shows for playable podcasts on hover, selection, or while actively playing.
    public func showPodcastPlayButton(hover: Bool, selected: Bool) -> Bool {
        guard let podcast, podcast.canPlay else { return false }
        return hover || selected || podcast.isPlaying
    }

    // MARK: - Builders

    public static func visual(for item: SavedItem, podcast: ReadingRowPodcastState?) -> ReadingRowVisual {
        let done = item.status == .done
        switch item.kind {
        case .podcast:
            let progress = done ? nil : podcast?.progressFraction.flatMap { $0 > 0 ? $0 : nil }
            return .podcast(artwork: item.image, progress: progress, isPlaying: !done && (podcast?.isPlaying ?? false))
        case .video:
            let parsed = item.url.flatMap(FeedVideo.parse)
            let thumb = item.image ?? parsed.map { FeedVideo(id: $0.id, isShort: $0.isShort).thumbnail }
            return .video(thumbnail: thumb, isShort: parsed?.isShort ?? false, durationBadge: compactDuration(minutes: item.minutes))
        case .mail:
            return .mail
        case .article, .newsletter, .post:
            return .article(thumbnail: item.image, symbol: item.kind.symbol)
        }
    }

    public static func meta(for item: SavedItem, now: Date, calendar: Calendar, domain: String?,
                            podcast: ReadingRowPodcastState?) -> ReadingRowMeta {
        let done = item.status == .done
        let trimmedSource = item.source.trimmingCharacters(in: .whitespacesAndNewlines)
        let savedAgo = ReadingListCopy.savedAgo(item.saved, now: now, calendar: calendar)

        let sourceLabel: String
        switch item.kind {
        case .mail:
            sourceLabel = trimmedSource.isEmpty ? "Mail" : "From \(trimmedSource)"
        default:
            if !trimmedSource.isEmpty {
                sourceLabel = trimmedSource
            } else if let domain {
                sourceLabel = domain
            } else {
                sourceLabel = item.kind.noun
            }
        }

        var detailText: String?
        var isPlayingDetail = false
        var showPlayNextTag = false

        switch item.kind {
        case .podcast:
            if !done, podcast?.isPlaying == true {
                detailText = "Playing"
                isPlayingDetail = true
            } else if !done, let rem = podcast?.remainingSeconds, rem > 0 {
                detailText = PodcastTime.left(rem)
            } else if let dur = podcast?.durationSeconds, dur > 0 {
                detailText = PodcastTime.length(dur)
            } else if let m = item.minutes, m > 0 {
                detailText = PodcastTime.length(Double(m) * 60)
            } else {
                detailText = item.kind.noun
            }
            showPlayNextTag = !done && item.playNext != nil && !(podcast?.isLoaded ?? false)

        case .video:
            if let m = item.minutes, m > 0 {
                detailText = videoDuration(minutes: m)
            } else {
                detailText = item.kind.noun
            }

        case .article, .newsletter, .post:
            if let m = item.minutes, m > 0 {
                detailText = "\(m) min read"
            } else if let distinct = distinctDomain(domain: domain, source: trimmedSource) {
                detailText = distinct
            }

        case .mail:
            if let m = item.minutes, m > 0 {
                detailText = "\(m) min read"
            }
        }

        return ReadingRowMeta(
            kindSymbol: item.kind.symbol,
            sourceLabel: sourceLabel,
            detailText: detailText,
            isPlayingDetail: isPlayingDetail,
            showPlayNextTag: showPlayNextTag,
            savedAgo: savedAgo,
            domain: domain,
            sourceBadge: item.readwiseID == nil ? nil : ReadwiseCopy.badge
        )
    }

    // MARK: - Formatting helpers

    /// Compact badge for video thumbnail corners: "14m", "1h", "1h 5m". Nil when unknown or non-positive.
    public static func compactDuration(minutes: Int?) -> String? {
        guard let minutes, minutes > 0 else { return nil }
        if minutes < 60 { return "\(minutes)m" }
        let h = minutes / 60, m = minutes % 60
        return m == 0 ? "\(h)h" : "\(h)h \(m)m"
    }

    /// Readable video duration for the metadata line: "14 min", "1 h", "1 h 5 min".
    public static func videoDuration(minutes: Int) -> String {
        guard minutes > 0 else { return "Video" }
        if minutes < 60 { return "\(minutes) min" }
        let h = minutes / 60, m = minutes % 60
        return m == 0 ? "\(h) h" : "\(h) h \(m) min"
    }

    /// Clean host name without leading `www.` or `m.`.
    public static func domain(from url: URL?) -> String? {
        guard var host = url?.host(percentEncoded: false)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !host.isEmpty else { return nil }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        else if host.hasPrefix("m.") { host.removeFirst(2) }
        return host.isEmpty ? nil : host
    }

    /// Returns `domain` only when it adds information beyond `source` (not already contained in `source`).
    public static func distinctDomain(domain: String?, source: String) -> String? {
        guard let domain, !domain.isEmpty else { return nil }
        if source.isEmpty { return nil } // already used as sourceLabel
        let lowerSource = source.lowercased()
        if lowerSource.contains(domain) { return nil }
        return domain
    }
}
