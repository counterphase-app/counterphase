import CounterphaseCore
import Foundation
import Testing

@Suite("PodcastTranscriptParser")
struct PodcastTranscriptParserTests {
    @Test func parsesSRTWithTimestampsAndSpeakers() {
        let srt = """
        1
        00:00:01,500 --> 00:00:05,250
        Host: Welcome back to Harbour & Clock.

        2
        00:01:02,000 --> 00:01:08,500
        <i>Guest:</i> Thanks for having me &amp; happy to talk trains.
        """
        let transcript = PodcastTranscriptParser.parse(data: Data(srt.utf8), mimeType: "application/srt", language: "en")
        #expect(transcript != nil)
        #expect(transcript?.source == .feed)
        #expect(transcript?.language == "en")
        #expect(transcript?.segments.count == 2)
        #expect(transcript?.segments[0].start == 1.5)
        #expect(transcript?.segments[0].end == 5.25)
        #expect(transcript?.segments[0].speaker == "Host")
        #expect(transcript?.segments[0].text == "Welcome back to Harbour & Clock.")
        #expect(transcript?.segments[1].start == 62.0)
        #expect(transcript?.segments[1].speaker == "Guest")
        #expect(transcript?.segments[1].text == "Thanks for having me & happy to talk trains.")
    }

    @Test func parsesWebVTTWithVoiceTagsAndCueSettings() {
        let vtt = """
        WEBVTT

        NOTE synthetic test fixture

        00:00.000 --> 00:04.200 align:start position:0%
        <v Ada Fernwood>Good morning from the workshop.</v>

        01:02:03.500 --> 01:02:09.000
        <v.loud Ben Alder>Here is the closing thought.</v>
        """
        let transcript = PodcastTranscriptParser.parse(data: Data(vtt.utf8), mimeType: "text/vtt")
        #expect(transcript?.segments.count == 2)
        #expect(transcript?.segments[0].start == 0)
        #expect(transcript?.segments[0].speaker == "Ada Fernwood")
        #expect(transcript?.segments[0].text == "Good morning from the workshop.")
        #expect(transcript?.segments[1].start == 3723.5)
        #expect(transcript?.segments[1].speaker == "Ben Alder")
        #expect(transcript?.segments[1].text == "Here is the closing thought.")
    }

    @Test func parsesPodcasting20JSONTranscript() {
        let json = """
        {
          "version": "1.0.0",
          "segments": [
            {"speaker": "Clara", "startTime": 12.5, "endTime": 18.0, "body": "Let's start with timber bridges."},
            {"speaker": "Devon", "startTime": "02:15", "endTime": "02:30", "body": "Span length was the real limit."}
          ]
        }
        """
        let transcript = PodcastTranscriptParser.parse(data: Data(json.utf8), mimeType: "application/json")
        #expect(transcript?.segments.count == 2)
        #expect(transcript?.segments[0].start == 12.5)
        #expect(transcript?.segments[0].speaker == "Clara")
        #expect(transcript?.segments[0].text == "Let's start with timber bridges.")
        #expect(transcript?.segments[1].start == 135)
        #expect(transcript?.segments[1].speaker == "Devon")
        #expect(transcript?.segments[1].text == "Span length was the real limit.")
    }

    @Test func parsesPlainTextAndHTMLWithOptionalTimestamps() {
        let plain = """
        [00:10] Intro: Setting the scene.
        [05:30] Deep dive into coastal ferries.
        """
        let tPlain = PodcastTranscriptParser.parse(data: Data(plain.utf8), mimeType: "text/plain")
        #expect(tPlain?.segments.count == 2)
        #expect(tPlain?.segments[0].start == 10)
        #expect(tPlain?.segments[0].speaker == "Intro")
        #expect(tPlain?.segments[1].start == 330)
        #expect(tPlain?.segments[1].text == "Deep dive into coastal ferries.")

        let html = "<html><body><p>00:05 First paragraph &amp; notes.</p><p>01:00 Second paragraph.</p></body></html>"
        let tHTML = PodcastTranscriptParser.parse(data: Data(html.utf8), mimeType: "text/html")
        #expect(tHTML?.segments.count == 2)
        #expect(tHTML?.segments[0].start == 5)
        #expect(tHTML?.segments[0].text == "First paragraph & notes.")
        #expect(tHTML?.segments[1].start == 60)
    }

    @Test func prefersTimedLinksOverPlainTextAndHTML() {
        let links = [
            EpisodeTranscriptLink(url: "https://example.org/ep.html", type: "text/html"),
            EpisodeTranscriptLink(url: "https://example.org/ep.txt", type: "text/plain"),
            EpisodeTranscriptLink(url: "https://example.org/ep.json", type: "application/json"),
            EpisodeTranscriptLink(url: "https://example.org/ep.vtt", type: "text/vtt"),
            EpisodeTranscriptLink(url: "ftp://example.org/bad.srt", type: "application/srt"),
        ]
        let ordered = PodcastTranscriptParser.preferredLinks(links)
        #expect(ordered.map(\.url) == [
            "https://example.org/ep.vtt",
            "https://example.org/ep.json",
            "https://example.org/ep.txt",
            "https://example.org/ep.html",
        ])
    }

    @Test func promptFormattingAndTimestampExtraction() {
        let transcript = EpisodeTranscript(segments: [
            EpisodeTranscriptSegment(start: 0, text: "Opening remarks.", speaker: "Host"),
            EpisodeTranscriptSegment(start: 12, text: "Still in the opening.", speaker: "Host"),
            EpisodeTranscriptSegment(start: 860, text: "Pricing changed in autumn.", speaker: "Guest"),
        ], source: .local)

        let formatted = PodcastTranscriptPrompt.formattedTranscript(transcript)
        #expect(formatted.contains("[0:00] Host: Opening remarks. Still in the opening."))
        #expect(formatted.contains("[14:20] Guest: Pricing changed in autumn."))

        let matches = PodcastTranscriptPrompt.timestampMatches(in: "See [14:20] and [1:02:03] for details.")
        #expect(matches.count == 2)
        #expect(matches[0].seconds == 860)
        #expect(matches[1].seconds == 3723)
    }
}
