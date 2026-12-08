import CounterphaseCore
import CounterphaseStore
import Foundation
import Testing

@Suite("PodcastTranscriptStore")
struct PodcastTranscriptStoreTests {
    @Test func savesReloadsAndPreservesChaptersAlongsideTranscript() throws {
        let store = try CounterphaseStore.inMemory()
        let now = Date(timeIntervalSince1970: 1_765_100_000)
        let ref = "feed:42:9001"

        let chapters = [
            EpisodeChapter(start: 0, title: "Intro"),
            EpisodeChapter(start: 300, title: "Main topic"),
        ]
        try store.setEpisodeChapters(ref: ref, chapters, source: .podcastJSON, now: now)

        let transcript = EpisodeTranscript(segments: [
            EpisodeTranscriptSegment(start: 0, end: 10, text: "Hello everyone.", speaker: "Host"),
            EpisodeTranscriptSegment(start: 300, end: 320, text: "Now for the main topic.", speaker: "Guest"),
        ], source: .local, language: "en_GB")
        try store.setEpisodeTranscript(ref: ref, transcript, now: now.addingTimeInterval(60))

        let loadedText = try store.episodeText(ref: ref)
        #expect(loadedText?.chapters == chapters)
        #expect(loadedText?.source == .podcastJSON)
        #expect(loadedText?.transcript == transcript)
        #expect(loadedText?.transcript?.source == .local)

        let direct = try store.episodeTranscript(ref: ref)
        #expect(direct == transcript)

        // Updating chapters later must not wipe the cached transcript.
        try store.setEpisodeChapters(ref: ref, [EpisodeChapter(start: 0, title: "Updated")], source: .podlove, now: now.addingTimeInterval(120))
        let afterChapters = try store.episodeText(ref: ref)
        #expect(afterChapters?.chapters.first?.title == "Updated")
        #expect(afterChapters?.transcript == transcript)

        // Deleting transcript clears transcript while leaving chapters intact.
        try store.deleteEpisodeTranscript(ref: ref)
        let afterDelete = try store.episodeText(ref: ref)
        #expect(afterDelete?.transcript == nil)
        #expect(afterDelete?.chapters.first?.title == "Updated")
    }

    @Test func feedTranscriptPersistsAndReloadsFromDisk() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-transcript-store-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let dbURL = dir.appendingPathComponent("store.sqlite")
        let now = Date(timeIntervalSince1970: 1_765_100_000)

        let transcript = EpisodeTranscript(segments: [
            EpisodeTranscriptSegment(start: 5, text: "Synthetic feed line one."),
            EpisodeTranscriptSegment(start: 45, text: "Synthetic feed line two."),
        ], source: .feed, language: "en")

        do {
            let store = try CounterphaseStore(url: dbURL)
            try store.setEpisodeTranscript(ref: "feed:7:11", transcript, now: now)
        }
        // Reopen from disk to confirm persistence and migration idempotency.
        let reopened = try CounterphaseStore(url: dbURL)
        let reloaded = try reopened.episodeTranscript(ref: "feed:7:11")
        #expect(reloaded == transcript)
    }
}
