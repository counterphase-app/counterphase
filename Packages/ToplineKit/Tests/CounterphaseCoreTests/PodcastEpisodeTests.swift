// Podcast player, slice 1: the episode model, chapters from the podcast namespace, Podlove times and show notes, and
// the times as text. Synthetic data only.

import Foundation
import Testing
@testable import CounterphaseCore

@Suite struct PodcastEpisodeTests {
    @Test func chaptersJSONKeepsTitledEntriesInOrderAndHidesTocFalse() {
        let json = """
            {"version": "1.2.0", "chapters": [
              {"startTime": 610.5, "title": "Three pours", "img": "https://cdn.example.org/c2.jpg"},
              {"startTime": 0, "title": "Hello"},
              {"startTime": 300, "title": "A word from a sponsor", "toc": false},
              {"startTime": "1200", "title": "Water and time", "url": "https://example.org/notes"},
              {"startTime": 1300, "title": "  "},
              {"startTime": -4, "title": "Broken"},
              {"startTime": 0, "title": "Duplicate start"}
            ]}
            """
        let c = PodcastChapters.json(Data(json.utf8))
        #expect(c.map(\.title) == ["Hello", "Three pours", "Water and time"])
        #expect(c[1].start == 610.5)
        #expect(c[1].image == "https://cdn.example.org/c2.jpg")
        #expect(c[2].url == "https://example.org/notes")
        #expect(PodcastChapters.json(Data("not json".utf8)).isEmpty)
    }

    @Test func podloveTimes() {
        #expect(PodcastChapters.pscTime("01:02:03.500") == 3723.5)
        #expect(PodcastChapters.pscTime("62:03") == 3723)
        #expect(PodcastChapters.pscTime("45") == 45)
        #expect(PodcastChapters.pscTime("1.5:00") == nil)
        #expect(PodcastChapters.pscTime("a:b") == nil)
        #expect(PodcastChapters.pscTime("") == nil)
    }

    @Test func showNotesTimestampsBecomeChaptersOnlyWhenTheyLookLikeAList() {
        let notes = """
            In this episode we talk about kettles.
            00:00 Hello
            (04:20) Three pours, one coffee
            - [11:30] – Water and time
            1:02:03 Questions from listeners
            """
        let c = PodcastChapters.notes(notes)
        #expect(c.map(\.title) == ["Hello", "Three pours, one coffee", "Water and time", "Questions from listeners"])
        #expect(c.map(\.start) == [0, 260, 690, 3723])
        // One stray time is not a chapter list.
        #expect(PodcastChapters.notes("We met at 10:30 and talked.").isEmpty)
        #expect(PodcastChapters.notes("10:30 Opening").isEmpty)
        // Falling times are not a chapter list.
        #expect(PodcastChapters.notes("00:00 A\n20:00 B\n10:00 C").isEmpty)
        // A list that starts late (an hour in) is not a chapter list either.
        #expect(PodcastChapters.notes("59:00 A\n1:20:00 B").isEmpty)
    }

    @Test func sourcesAreTriedInOrder() {
        let a = [EpisodeChapter(start: 0, title: "JSON")]
        let b = [EpisodeChapter(start: 0, title: "Podlove")]
        let n = [EpisodeChapter(start: 0, title: "Notes")]
        #expect(PodcastChapters.pick(json: a, podlove: b, file: [], notes: n)?.source == .podcastJSON)
        #expect(PodcastChapters.pick(json: [], podlove: b, file: [], notes: n)?.source == .podlove)
        #expect(PodcastChapters.pick(json: [], podlove: [], file: [EpisodeChapter(start: 3, title: "File")], notes: n)?.source == .file)
        #expect(PodcastChapters.pick(json: [], podlove: [], file: [], notes: n)?.source == .notes)
        #expect(PodcastChapters.pick(json: [], podlove: [], file: [], notes: []) == nil)
    }

    @Test func currentChapterAndLengths() {
        let c = [EpisodeChapter(start: 10, title: "A"), EpisodeChapter(start: 100, title: "B"), EpisodeChapter(start: 250, title: "C")]
        #expect(PodcastChapters.index(at: 5, in: c) == nil)
        #expect(PodcastChapters.index(at: 10, in: c) == 0)
        #expect(PodcastChapters.index(at: 249.9, in: c) == 1)
        #expect(PodcastChapters.index(at: 9000, in: c) == 2)
        #expect(PodcastChapters.lengths(c, duration: 300) == [90, 150, 50])
        #expect(PodcastChapters.lengths(c, duration: nil) == [90, 150, nil])
    }

    @Test func audioAddressesAreTriedOverHTTPSFirst() {
        let e = EpisodeMedia(audio: "http://media.example.org/ep41.mp3", type: "audio/mpeg", length: 1234)
        #expect(e.playURL?.absoluteString == "https://media.example.org/ep41.mp3")
        #expect(e.plainURL?.absoluteString == "http://media.example.org/ep41.mp3")
        #expect(e.isPlainHTTP)
        let s = EpisodeMedia(audio: "https://media.example.org/ep41.mp3")
        #expect(!s.isPlainHTTP)
        #expect(EpisodeMedia(audio: "file:///etc/passwd").playURL == nil)
        #expect(EpisodeMedia(audio: "javascript:alert(1)").playURL == nil)
    }

    @Test func enclosureTypes() {
        #expect(EpisodeMedia.isAudio(url: "https://x.example.org/a", type: "audio/mpeg"))
        #expect(EpisodeMedia.isAudio(url: "https://x.example.org/a.m4a", type: nil))
        #expect(EpisodeMedia.isAudio(url: "https://x.example.org/a.mp3?x=1", type: "application/octet-stream"))
        #expect(!EpisodeMedia.isAudio(url: "https://x.example.org/a.mp4", type: "video/mp4"))
        #expect(!EpisodeMedia.isAudio(url: "https://x.example.org/a.jpg", type: "image/jpeg"))
        #expect(!EpisodeMedia.isAudio(url: "https://x.example.org/page", type: nil))
    }

    @Test func storedFormRoundTripsAndOlderFormsDecode() {
        let e = EpisodeMedia(audio: "https://media.example.org/1.mp3", type: "audio/mpeg", length: 99, chapters: "https://example.org/c.json",
                             transcripts: [EpisodeTranscriptLink(url: "https://example.org/t.vtt", type: "text/vtt", language: "en")],
                             psc: [EpisodeChapter(start: 0, title: "Start")])
        #expect(EpisodeMedia.decode(e.json) == e)
        #expect(EpisodeMedia.decode(#"{"audio":"https://m.example.org/a.mp3"}"#)?.transcripts == [])
        #expect(EpisodeMedia.decode(nil) == nil)
        #expect(EpisodeMedia.decode("{") == nil)
        #expect(!EpisodeMedia(audio: "https://m.example.org/a.mp3").json.contains("transcripts"))
    }

    @Test func timesAsText() {
        #expect(PodcastTime.clock(0) == "0:00")
        #expect(PodcastTime.clock(978) == "16:18")
        #expect(PodcastTime.clock(3723) == "1:02:03")
        #expect(PodcastTime.clock(.nan) == "0:00")
        #expect(PodcastTime.length(2880) == "48 min")
        #expect(PodcastTime.length(3900) == "1 h 5 min")
        #expect(PodcastTime.length(3600) == "1 h")
        #expect(PodcastTime.left(1922) == "32 min left")
        #expect(PodcastTime.left(10) == "1 min left")
        #expect(PodcastTime.left(3900) == "1 h 5 min left")
    }
}
