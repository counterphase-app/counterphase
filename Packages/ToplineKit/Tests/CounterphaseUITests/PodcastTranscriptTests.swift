import CounterphaseCore
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI
import Foundation
import Testing

@Suite("PodcastTranscriptCoordinatorAndPrompts")
struct PodcastTranscriptTests {
    // MARK: Mock downloader & transcriber (no network, no real audio)

    final class MockDownloader: PodcastAudioDownloader, @unchecked Sendable {
        var createdFiles: [URL] = []
        var shouldFail = false
        let lock = NSLock()

        func download(episode: EpisodeMedia, progress: @escaping @Sendable (Double?) -> Void) async throws -> URL {
            if shouldFail { throw PodcastTranscriptionError.networkFailed }
            progress(0.5)
            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("mock-podcast-\(UUID().uuidString).mp3")
            try Data("synthetic-audio".utf8).write(to: url)
            lock.withLock { createdFiles.append(url) }
            progress(1.0)
            return url
        }
    }

    final class MockTranscriber: PodcastSpeechTranscriber, @unchecked Sendable {
        var segments: [EpisodeTranscriptSegment] = [
            EpisodeTranscriptSegment(start: 0, end: 8, text: "Synthetic opening line."),
            EpisodeTranscriptSegment(start: 65, end: 72, text: "Synthetic second line."),
        ]
        var waitUntilCancelled = false
        var started: CheckedContinuation<Void, Never>?
        var didStart = false
        let lock = NSLock()

        func waitForStart() async {
            await withCheckedContinuation { cont in
                lock.lock()
                if didStart {
                    lock.unlock()
                    cont.resume()
                } else {
                    started = cont
                    lock.unlock()
                }
            }
        }

        func transcribe(fileURL: URL, locale: Locale,
                        onPreparingModel: @escaping @Sendable () -> Void,
                        onProgress: @escaping @Sendable (Double?) -> Void) async throws -> [EpisodeTranscriptSegment] {
            let cont: CheckedContinuation<Void, Never>? = lock.withLock {
                didStart = true
                let c = started
                started = nil
                return c
            }
            cont?.resume()

            if waitUntilCancelled {
                while !Task.isCancelled {
                    try await Task.sleep(for: .milliseconds(20))
                }
                throw CancellationError()
            }
            onProgress(1.0)
            return segments
        }
    }

    private func sampleRef(transcripts: [EpisodeTranscriptLink] = []) -> PodcastEpisodeRef {
        PodcastEpisodeRef(
            ref: "feed:10:20",
            title: "Coastal Railways",
            show: "Harbour & Clock",
            feedID: 10,
            feedItemID: 20,
            episode: EpisodeMedia(audio: "https://example.org/ep20.mp3", type: "audio/mpeg", transcripts: transcripts),
            duration: 1800,
            notes: "Show notes about coastal railways."
        )
    }

    // MARK: Coordinator tests

    @Test @MainActor func localTranscriptionSavesToSQLiteAndDeletesTempFile() async throws {
        let store = try CounterphaseStore.inMemory()
        let downloader = MockDownloader()
        let transcriber = MockTranscriber()
        let coordinator = PodcastTranscriptCoordinator(store: store, downloader: downloader, transcriber: transcriber)
        let ref = sampleRef()

        var updatedKey: String?
        coordinator.onTranscriptUpdated = { key, _ in updatedKey = key }

        let task = coordinator.transcribeOnThisMac(for: ref)
        await task.value

        #expect(coordinator.phase(for: ref.ref) == .idle)
        #expect(updatedKey == ref.ref)
        let saved = try store.episodeTranscript(ref: ref.ref)
        #expect(saved?.source == .local)
        #expect(saved?.segments.count == 2)
        #expect(saved?.segments[1].start == 65)

        // Temp audio file must be deleted immediately when done.
        #expect(downloader.createdFiles.count == 1)
        #expect(!FileManager.default.fileExists(atPath: downloader.createdFiles[0].path))
    }

    @Test @MainActor func cancellingTranscriptionStopsWorkAndDeletesTempFile() async throws {
        let store = try CounterphaseStore.inMemory()
        let downloader = MockDownloader()
        let transcriber = MockTranscriber()
        transcriber.waitUntilCancelled = true
        let coordinator = PodcastTranscriptCoordinator(store: store, downloader: downloader, transcriber: transcriber)
        let ref = sampleRef()

        let task = coordinator.transcribeOnThisMac(for: ref)
        await transcriber.waitForStart()
        coordinator.cancel(ref: ref.ref)
        await task.value

        #expect(coordinator.phase(for: ref.ref) == .idle)
        #expect(try store.episodeTranscript(ref: ref.ref) == nil)
        #expect(downloader.createdFiles.count == 1)
        #expect(!FileManager.default.fileExists(atPath: downloader.createdFiles[0].path))
    }

    @Test @MainActor func loadsFeedTranscriptOnDemandAndCachesInSQLite() async throws {
        let store = try CounterphaseStore.inMemory()
        let vtt = """
        WEBVTT

        00:00:02.000 --> 00:00:06.000
        <v Host>Welcome to episode twenty.</v>
        """
        let coordinator = PodcastTranscriptCoordinator(
            store: store,
            fetch: { _ in Data(vtt.utf8) }
        )
        let ref = sampleRef(transcripts: [
            EpisodeTranscriptLink(url: "https://example.org/ep20.vtt", type: "text/vtt", language: "en")
        ])

        // Nothing is fetched before the user clicks Load feed transcript.
        #expect(coordinator.transcript(for: ref.ref) == nil)

        let task = coordinator.loadFeedTranscript(for: ref)
        await task.value

        let loaded = coordinator.transcript(for: ref.ref)
        #expect(loaded?.source == .feed)
        #expect(loaded?.segments.first?.speaker == "Host")
        #expect(try store.episodeTranscript(ref: ref.ref) == loaded)
    }

    // MARK: Prompt building & AI-off guard tests

    @Test func askPromptUsesTranscriptWhenPresentAndFallsBackToShowNotesOtherwise() {
        let notes = "Episode overview: we discuss electric ferries."
        let chapters = [EpisodeChapter(start: 0, title: "Intro"), EpisodeChapter(start: 120, title: "Batteries")]

        // 1. No transcript: show notes only, explicit guidance mentioning "Transcribe on this Mac".
        var notesOnly = ItemAskSource(text: notes)
        ItemAskFeedText.apply(ItemAskFeedFacts(kind: .podcast, feedTitle: "Harbour & Clock", chapters: chapters),
                              to: &notesOnly, author: "Harbour & Clock")
        #expect(notesOnly.textLabel == "Episode notes, written by the show (no transcript)")
        #expect(notesOnly.guidance.contains("Going by the show notes only"))
        #expect(notesOnly.guidance.contains("Transcribe on this Mac"))

        // 2. With local transcript: includes timestamped transcript + chapters + notes.
        let transcript = EpisodeTranscript(segments: [
            EpisodeTranscriptSegment(start: 125, text: "Fast charging takes twelve minutes.", speaker: "Guest")
        ], source: .local)
        var withTranscript = ItemAskSource(text: notes)
        ItemAskFeedText.apply(ItemAskFeedFacts(kind: .podcast, feedTitle: "Harbour & Clock", transcript: transcript, chapters: chapters),
                              to: &withTranscript, author: "Harbour & Clock")
        #expect(withTranscript.textLabel.contains("transcribed on this Mac"))
        #expect(withTranscript.text.contains("[2:05] Guest: Fast charging takes twelve minutes."))
        #expect(withTranscript.text.contains("Show notes:\n\(notes)"))
        #expect(withTranscript.guidance.contains("square brackets"))

        // 3. AI-off / source policy blocked guard: sends nothing.
        var blocked = ItemAskSource(text: notes)
        ItemAskFeedText.apply(ItemAskFeedFacts(kind: .podcast, feedTitle: "Harbour & Clock", aiBlocked: "AI is off for this source.", transcript: transcript),
                              to: &blocked, author: "Harbour & Clock")
        #expect(blocked.blocked != nil)
        #expect(blocked.text.isEmpty)
    }

    @Test func summaryPromptDistinguishesTranscriptFromShowNotesOnly() {
        let notes = "Short show notes."
        let chapters = [EpisodeChapter(start: 0, title: "Welcome")]

        let notesOnlyText = PodcastTranscriptPrompt.summaryText(transcript: nil, notes: notes, chapters: chapters)
        #expect(notesOnlyText.contains("# Show notes"))
        #expect(!notesOnlyText.contains("# Episode transcript"))
        #expect(PodcastTranscriptPrompt.summaryVariant(for: nil) == "podcast-notes")
        #expect(PodcastTranscriptPrompt.summaryNote(for: nil).contains("show notes only"))
        #expect(PodcastTranscriptPrompt.summaryNote(for: nil).contains("Transcribe on this Mac"))

        let transcript = EpisodeTranscript(segments: [
            EpisodeTranscriptSegment(start: 90, text: "The sea wall was rebuilt in 1924.")
        ], source: .feed)
        let fullText = PodcastTranscriptPrompt.summaryText(transcript: transcript, notes: notes, chapters: chapters)
        #expect(fullText.contains("# Episode transcript (from the feed)"))
        #expect(fullText.contains("[1:30] The sea wall was rebuilt in 1924."))
        #expect(PodcastTranscriptPrompt.summaryVariant(for: transcript) == "podcast-transcript-feed")
        #expect(PodcastTranscriptPrompt.summaryNote(for: transcript).contains("From the feed's transcript"))
    }
}
