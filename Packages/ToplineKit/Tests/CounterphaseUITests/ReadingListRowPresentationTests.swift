// Visual type distinction for Reading list rows (7 December 2026):
// Covers row presentation helpers, thumbnail framing, metadata formatting, and podcast play controls for
// podcasts, YouTube videos, articles/newsletters/posts, and mail. Synthetic data only.

import Foundation
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReadingListRowPresentationTests {
    static let now = Date(timeIntervalSince1970: 1_796_000_000)
    static var cal: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Europe/London")!
        return c
    }

    // MARK: - Podcasts

    @Test func podcastUnstartedShowsArtworkAndDurationAndHidesPlayUntilHovered() {
        let art = URL(string: "https://cdn.example.test/show.jpg")!
        let episode = EpisodeMedia(audio: "https://cdn.example.test/ep88.mp3")
        let item = SavedItem(ref: "feed:4:88", kind: .podcast, title: "Episode 88: compost myths", source: "The Potting Shed",
                             url: URL(string: "https://pod.example.test/88"), image: art,
                             saved: Self.now.addingTimeInterval(-3_600), minutes: 42, episode: episode)
        let state = ReadingRowPodcastState(durationSeconds: 42 * 60, canPlay: true)
        let pres = ReadingRowPresentation(item: item, now: Self.now, calendar: Self.cal, podcast: state)

        #expect(pres.visual == .podcast(artwork: art, progress: nil, isPlaying: false))
        #expect(pres.meta.kindSymbol == "headphones")
        #expect(pres.meta.sourceLabel == "The Potting Shed")
        #expect(pres.meta.detailText == "42 min")
        #expect(!pres.meta.isPlayingDetail)
        #expect(!pres.showPodcastPlayButton(hover: false, selected: false))
        #expect(pres.showPodcastPlayButton(hover: true, selected: false))
        #expect(pres.showPodcastPlayButton(hover: false, selected: true))
    }

    @Test func podcastInProgressShowsProgressBarAndTimeLeft() {
        let episode = EpisodeMedia(audio: "https://cdn.example.test/ep89.mp3")
        let item = SavedItem(ref: "feed:4:89", kind: .podcast, title: "Episode 89: winter soil", source: "The Potting Shed",
                             saved: Self.now.addingTimeInterval(-86_400), minutes: 40, episode: episode, playNext: Self.now)
        let state = ReadingRowPodcastState(isPlaying: false, isLoaded: false, progressFraction: 0.65,
                                           remainingSeconds: 14 * 60, durationSeconds: 40 * 60, canPlay: true)
        let pres = ReadingRowPresentation(item: item, now: Self.now, calendar: Self.cal, podcast: state)

        #expect(pres.visual == .podcast(artwork: nil, progress: 0.65, isPlaying: false))
        #expect(pres.meta.detailText == "14 min left")
        #expect(pres.meta.showPlayNextTag)
        #expect(pres.accessibilityLabel == "Podcast: Episode 89: winter soil, The Potting Shed, 14 min left")
    }

    @Test func podcastPlayingShowsPlayingStateAndKeepsPlayButtonVisible() {
        let episode = EpisodeMedia(audio: "https://cdn.example.test/ep90.mp3")
        let item = SavedItem(ref: "feed:4:90", kind: .podcast, title: "Episode 90: pruning", source: "The Potting Shed",
                             saved: Self.now, minutes: 65, episode: episode)
        let state = ReadingRowPodcastState(isPlaying: true, isLoaded: true, progressFraction: 0.2,
                                           remainingSeconds: 52 * 60, durationSeconds: 65 * 60, canPlay: true)
        let pres = ReadingRowPresentation(item: item, now: Self.now, calendar: Self.cal, podcast: state)

        #expect(pres.visual == .podcast(artwork: nil, progress: 0.2, isPlaying: true))
        #expect(pres.meta.detailText == "Playing")
        #expect(pres.meta.isPlayingDetail)
        #expect(pres.showPodcastPlayButton(hover: false, selected: false))
    }

    @Test func donePodcastHidesProgressAndPlayButton() {
        let episode = EpisodeMedia(audio: "https://cdn.example.test/ep91.mp3")
        let item = SavedItem(ref: "feed:4:91", kind: .podcast, title: "Episode 91: mulch", source: "The Potting Shed",
                             saved: Self.now, minutes: 30, status: .done, episode: episode)
        let state = ReadingRowPodcastState(isPlaying: false, progressFraction: 0.9, remainingSeconds: 180,
                                           durationSeconds: 30 * 60, canPlay: false)
        let pres = ReadingRowPresentation(item: item, now: Self.now, calendar: Self.cal, podcast: state)

        #expect(pres.visual == .podcast(artwork: nil, progress: nil, isPlaying: false))
        #expect(!pres.showPodcastPlayButton(hover: true, selected: true))
        #expect(pres.accessibilityLabel.hasSuffix(", done"))
    }

    // MARK: - YouTube videos

    @Test func youtubeVideoUsesWidescreenThumbnailAndDurationBadge() {
        let item = SavedItem(ref: "feed:2:10", kind: .video, title: "The canal that never opened", source: "Local History Channel",
                             url: URL(string: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
                             saved: Self.now.addingTimeInterval(-86_400), minutes: 18)
        let pres = ReadingRowPresentation(item: item, now: Self.now, calendar: Self.cal)

        #expect(pres.visual == .video(thumbnail: URL(string: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"),
                                      isShort: false, durationBadge: "18m"))
        #expect(pres.meta.kindSymbol == "play.rectangle")
        #expect(pres.meta.sourceLabel == "Local History Channel")
        #expect(pres.meta.detailText == "18 min")
        #expect(pres.meta.savedAgo == "Saved yesterday")
    }

    @Test func longVideoAndShortFormatDurationsAndAspect() {
        let longVideo = SavedItem(ref: "feed:2:11", kind: .video, title: "Full bridge documentary", source: "Engineering Archive",
                                  url: URL(string: "https://youtu.be/abc123DEF45"), saved: Self.now, minutes: 75)
        let longPres = ReadingRowPresentation(item: longVideo, now: Self.now, calendar: Self.cal)
        #expect(longPres.visual == .video(thumbnail: URL(string: "https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg"),
                                          isShort: false, durationBadge: "1h 15m"))
        #expect(longPres.meta.detailText == "1 h 15 min")

        let shortVideo = SavedItem(ref: "feed:2:12", kind: .video, title: "Quick lock mechanism", source: "Engineering Archive",
                                   url: URL(string: "https://www.youtube.com/shorts/xyz987UVW12"), saved: Self.now, minutes: nil)
        let shortPres = ReadingRowPresentation(item: shortVideo, now: Self.now, calendar: Self.cal)
        #expect(shortPres.visual == .video(thumbnail: URL(string: "https://i.ytimg.com/vi/xyz987UVW12/hqdefault.jpg"),
                                           isShort: true, durationBadge: nil))
        #expect(shortPres.meta.detailText == "Video")
    }

    @Test func savedDraftFeedPreservesVideoAndPodcastDurationAndYoutubeThumbnail() {
        var video = SocialItem(id: 50, feedID: 2, creator: "Local History Channel", title: "Dry canal walk",
                               link: URL(string: "https://www.youtube.com/watch?v=abc123DEF45"),
                               published: Self.now, text: "", kind: .video)
        video.sourceTitle = "Local History Channel"
        video.duration = 870
        let savedVideo = SavedDraft.feed(video)
        #expect(savedVideo.kind == .video)
        #expect(savedVideo.minutes == 15)
        #expect(savedVideo.image == URL(string: "https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg"))

        var pod = SocialItem(id: 51, feedID: 4, creator: "The Potting Shed", title: "Episode 92",
                             link: URL(string: "https://pod.example.test/92"),
                             published: Self.now, text: "", kind: .podcast)
        pod.sourceTitle = "The Potting Shed"
        pod.duration = 2_520
        pod.episode = EpisodeMedia(audio: "https://cdn.example.test/ep92.mp3")
        let savedPod = SavedDraft.feed(pod)
        #expect(savedPod.kind == .podcast)
        #expect(savedPod.minutes == 42)
    }

    // MARK: - Articles, newsletters & posts

    @Test func articleShowsReadingTimeOrDistinctDomainCue() {
        let withTime = SavedItem(ref: "feed:1:1", kind: .article, title: "A field guide to quiet software", source: "Longread Weekly",
                                 url: URL(string: "https://www.longread.example.com/quiet"), saved: Self.now, minutes: 9)
        let p1 = ReadingRowPresentation(item: withTime, now: Self.now, calendar: Self.cal)
        #expect(p1.visual == .article(thumbnail: nil, symbol: "doc.text"))
        #expect(p1.meta.kindSymbol == "doc.text")
        #expect(p1.meta.sourceLabel == "Longread Weekly")
        #expect(p1.meta.detailText == "9 min read")
        #expect(p1.meta.domain == "longread.example.com")

        let noTime = SavedItem(ref: "feed:1:2", kind: .article, title: "Notes on typography", source: "A. Author",
                               url: URL(string: "https://www.typecraft.example.org/notes"), saved: Self.now, minutes: nil)
        let p2 = ReadingRowPresentation(item: noTime, now: Self.now, calendar: Self.cal)
        #expect(p2.meta.detailText == "typecraft.example.org")

        let sameHostSource = SavedItem(ref: "feed:1:3", kind: .article, title: "Release notes", source: "typecraft.example.org",
                                       url: URL(string: "https://typecraft.example.org/releases"), saved: Self.now, minutes: nil)
        let p3 = ReadingRowPresentation(item: sameHostSource, now: Self.now, calendar: Self.cal)
        #expect(p3.meta.detailText == nil)

        let post = SavedItem(ref: "feed:3:4", kind: .post, title: "Seed swap at the library", source: "@jo@social.example.net",
                             saved: Self.now, minutes: 1)
        let p4 = ReadingRowPresentation(item: post, now: Self.now, calendar: Self.cal)
        #expect(p4.visual == .article(thumbnail: nil, symbol: "text.bubble"))
        #expect(p4.meta.kindSymbol == "text.bubble")
        #expect(p4.meta.detailText == "1 min read")
    }

    // MARK: - Mail

    @Test func mailShowsEnvelopeIconAndSenderCue() {
        let mail = SavedItem(ref: "mail:101", kind: .mail, title: "Autumn timetable and ferry notes", source: "Ada Fernwood",
                             mailID: 101, saved: Self.now, minutes: 3)
        let pres = ReadingRowPresentation(item: mail, now: Self.now, calendar: Self.cal)

        #expect(pres.visual == .mail)
        #expect(pres.meta.kindSymbol == "envelope")
        #expect(pres.meta.sourceLabel == "From Ada Fernwood")
        #expect(pres.meta.detailText == "3 min read")
        #expect(pres.accessibilityLabel == "Mail: Autumn timetable and ferry notes, From Ada Fernwood, 3 min read")

        let anonymousMail = SavedItem(ref: "mail:102", kind: .mail, title: "Untitled note", source: "  ", mailID: 102, saved: Self.now)
        let anonPres = ReadingRowPresentation(item: anonymousMail, now: Self.now, calendar: Self.cal)
        #expect(anonPres.meta.sourceLabel == "Mail")
        #expect(anonPres.meta.detailText == nil)
    }
}
