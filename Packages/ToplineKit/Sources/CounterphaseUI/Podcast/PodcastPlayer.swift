// Podcast player, slice 2 (docs/proposals/2026-12-07-podcast-player-fable.md §3–§5): one player for the whole app,
// owned by the shell so it keeps going across tabs. Play, pause, seek, skip back 15 / forward 30, speed per show,
// resume per episode (`episode_progress`), the sleep timer, the finished rule and errors in plain words.
//
// Energy (§5): nothing at cold start — the audio engine is made on the first Play; a restored mini-player is one row
// from SQLite. While paused there are no timers, no observers and no network. While playing there is one 15 s save
// timer, the sleep timer when one is set, and the scrubber's observer only while a player view is on screen.

import CounterphaseCore
import CounterphaseStore
import Foundation
import Observation

/// One playable episode, whichever list it came from.
public struct PodcastEpisodeRef: Sendable, Hashable, Identifiable {
    /// The knowledge key ("feed:<feed>:<item>"): positions, chapters and the Reading list all use it.
    public var ref: String
    public var title: String
    public var show: String
    public var feedID: Int64?
    public var feedItemID: Int64?
    public var image: URL?
    public var episode: EpisodeMedia
    /// Seconds, from the feed, until the stream says.
    public var duration: Double?
    /// The show notes (plain text), for chapters written as timestamps.
    public var notes: String
    public var link: URL?

    public var id: String { ref }

    public init(ref: String, title: String, show: String, feedID: Int64? = nil, feedItemID: Int64? = nil, image: URL? = nil,
                episode: EpisodeMedia, duration: Double? = nil, notes: String = "", link: URL? = nil) {
        self.ref = ref; self.title = title; self.show = show; self.feedID = feedID; self.feedItemID = feedItemID; self.image = image
        self.episode = episode; self.duration = duration; self.notes = notes; self.link = link
    }

    /// A Feeds item with audio; nil for one stored before 0.1.1 (its pill stays "Open in browser").
    public static func feed(_ i: SocialItem) -> PodcastEpisodeRef? {
        guard let e = i.episode, e.playURL != nil else { return nil }
        return PodcastEpisodeRef(ref: KnowledgeSubject.feed(i).key, title: i.title, show: i.sourceTitle.isEmpty ? i.creator : i.sourceTitle,
                                 feedID: i.feedID, feedItemID: i.id, image: i.image, episode: e, duration: i.duration.map(Double.init),
                                 notes: i.text, link: i.link)
    }

    /// A Reading list item with audio.
    public static func saved(_ s: SavedItem, duration: Double? = nil) -> PodcastEpisodeRef? {
        guard let e = s.episode, e.playURL != nil else { return nil }
        return PodcastEpisodeRef(ref: s.ref, title: s.title, show: s.source, feedID: s.feedID, feedItemID: s.feedItemID, image: s.image,
                                 episode: e, duration: duration, notes: s.text, link: s.url)
    }

    /// The row restored after a relaunch.
    static func restored(_ p: EpisodeProgress) -> PodcastEpisodeRef? {
        guard let e = p.episode else { return nil }
        return PodcastEpisodeRef(ref: p.ref, title: p.title, show: p.show, feedID: p.feedID, image: p.image, episode: e, duration: p.duration)
    }
}

@MainActor @Observable
public final class PodcastPlayer {
    public enum State: Sendable, Equatable {
        /// Loaded and not playing (after a pause, a restore, a failure or the sleep timer).
        case paused
        /// Opening the stream.
        case loading
        case playing
        /// Played to the end; the mini-player offers the next one.
        case ended
    }

    // MARK: What views read

    /// The loaded episode; nil when the player is closed (the mini-player is hidden).
    public private(set) var episode: PodcastEpisodeRef?
    public private(set) var state: State = .paused
    /// The position views show: updated on events, and twice a second while a player view is on screen.
    public private(set) var position: Double = 0
    public private(set) var duration: Double?
    public private(set) var rate: Double = PodcastRules.defaultSpeed
    public private(set) var chapters: [EpisodeChapter] = []
    public private(set) var chapterSource: ChapterSource?
    public private(set) var sleep: SleepTimer?
    /// When the sleep timer stops playback (wall clock).
    public private(set) var sleepEnds: Date?
    public private(set) var error: PodcastPlaybackError?
    /// After an episode ends: the next one in Listen later, offered for one click.
    public private(set) var next: PodcastEpisodeRef?
    /// Playing over http because the show serves nothing else ("Not encrypted").
    public private(set) var unencrypted = false

    /// Every stored position, for rows ("32 min left" and the progress line); refreshed when one is saved.
    public private(set) var progress: [String: EpisodeProgress] = [:]

    public var isPlaying: Bool { state == .playing || state == .loading }
    public var remaining: Double? { duration.map { max(0, $0 - position) } }
    public var fraction: Double {
        guard let duration, duration > 0 else { return 0 }
        return min(1, max(0, position / duration))
    }
    public var chapterIndex: Int? { PodcastChapters.index(at: position, in: chapters) }
    public var currentChapter: EpisodeChapter? { chapterIndex.map { chapters[$0] } }
    public func isLoaded(_ ref: String) -> Bool { episode?.ref == ref }
    public func isPlaying(_ ref: String) -> Bool { isPlaying && episode?.ref == ref }

    // MARK: Wiring

    /// The app's store; the runtime sets it (nil in the fixture shell: nothing is saved).
    @ObservationIgnored public var store: CounterphaseStore? {
        didSet { transcripts.store = store }
    }
    /// Per-episode transcript cache, on-demand feed transcript loader, and opt-in on-device transcriber.
    public let transcripts: PodcastTranscriptCoordinator
    @ObservationIgnored var clock: any PodcastClock
    @ObservationIgnored var makeAudio: @MainActor () -> any PodcastAudio
    @ObservationIgnored var defaults: UserDefaults
    @ObservationIgnored var fetch: @Sendable (URL) async throws -> Data
    @ObservationIgnored private(set) var audio: (any PodcastAudio)?
    @ObservationIgnored private var saveTimer: (any PodcastTimer)?
    @ObservationIgnored private var sleepTimer: (any PodcastTimer)?
    @ObservationIgnored private var viewers = 0
    @ObservationIgnored private var chaptersTask: Task<Void, Never>?
    @ObservationIgnored private var listenedFrom: Double?
    @ObservationIgnored private var listened: Double = 0
    @ObservationIgnored private var signalled: Set<String> = []
    @ObservationIgnored private var lastPlayed: Date?
    @ObservationIgnored private var finished = false
    /// The stream opened at least once for this load: a later failure is the network, not an https-only refusal.
    @ObservationIgnored private var opened = false
    /// The sleep timer's fade is running (the last 10 s).
    @ObservationIgnored private var fading = false

    /// The next episode after this one in Listen later (the Reading list's order); set by the shell.
    @ObservationIgnored public var upNext: @MainActor (_ after: String) -> PodcastEpisodeRef? = { _ in nil }
    /// A saved episode played to the end: the Reading list marks it Done with Undo.
    @ObservationIgnored public var finishedEpisode: @MainActor (PodcastEpisodeRef) -> Void = { _ in }
    /// Listening signals (§7): opened, read, readDeeply.
    @ObservationIgnored public var signal: @MainActor (PodcastEpisodeRef, PodcastRules.Signal) -> Void = { _, _ in }
    /// Opens the episode's page where it lives (the mini-player's title).
    @ObservationIgnored public var openEpisode: @MainActor (PodcastEpisodeRef) -> Void = { _ in }
    /// Now Playing and the remote commands (slice 3); nil in tests that do not look at it.
    @ObservationIgnored public var system: (any PodcastSystem)?
    /// Called just before podcast audio begins or resumes playing (e.g. to pause an active YouTube video).
    @ObservationIgnored public var onWillPlay: (@MainActor () -> Void)?

    public init(store: CounterphaseStore?, clock: any PodcastClock = SystemPodcastClock(),
                makeAudio: @escaping @MainActor () -> any PodcastAudio = { AVPodcastAudio() },
                defaults: UserDefaults = .standard,
                fetch: @escaping @Sendable (URL) async throws -> Data = PodcastFetch.data) {
        self.store = store; self.clock = clock; self.makeAudio = makeAudio; self.defaults = defaults; self.fetch = fetch
        self.transcripts = PodcastTranscriptCoordinator(store: store, fetch: fetch, clock: clock, defaults: defaults)
    }

    private static let dismissedKey = "counterphase.podcast.miniPlayerDismissed"
    private static let dismissHintCountKey = "counterphase.podcast.dismissHintCount"

    /// The last episode the user closed from the mini-player (or the last unfinished episode on launch when the
    /// mini-player was previously dismissed), so a discreet headphones icon can reopen it on click.
    public private(set) var lastDismissed: PodcastEpisodeRef?
    /// Shown briefly the first two times the user dismisses the mini-player, pointing to the reopen button and Reading list.
    public private(set) var showDismissHint = false
    @ObservationIgnored private var dismissHintTask: Task<Void, Never>?

    // MARK: Launch

    /// After a relaunch: the last unfinished episode played in the past 7 days comes back paused — unless the user
    /// explicitly closed the mini-player, in which case it stays closed and offers the discreet reopen icon instead.
    public func restore() {
        refreshProgress()
        guard episode == nil, let p = try? store?.lastUnfinishedEpisode(now: clock.now), let ref = PodcastEpisodeRef.restored(p) else { return }
        if defaults.bool(forKey: Self.dismissedKey) {
            lastDismissed = ref
            return
        }
        episode = ref
        position = p.position
        duration = p.duration ?? ref.duration
        lastPlayed = p.played
        rate = speed(for: ref)
        state = .paused
    }

    /// Reopens the previously dismissed episode in the mini-player (paused at its saved position).
    public func reopenLast() {
        guard let ref = lastDismissed else { return }
        defaults.set(false, forKey: Self.dismissedKey)
        lastDismissed = nil
        dismissHintNow()
        let saved = try? store?.episodeProgress(ref: ref.ref)
        episode = ref
        position = saved?.position ?? 0
        duration = saved?.duration ?? ref.duration
        lastPlayed = saved?.played
        rate = speed(for: ref)
        state = .paused
    }

    // MARK: Play and pause

    /// Plays an episode: the loaded one resumes; another is loaded at its saved position.
    public func play(_ ref: PodcastEpisodeRef) {
        defaults.set(false, forKey: Self.dismissedKey)
        lastDismissed = nil
        dismissHintNow()
        if episode?.ref == ref.ref, audio != nil, state != .ended {
            resume()
            return
        }
        if episode != nil, episode?.ref != ref.ref { saveProgress() }
        load(ref)
        resume()
        // A first play writes its position at once, so the episode is kept from the first second (Feeds never prunes
        // an episode with an unfinished position).
        if progress[ref.ref] == nil { saveProgress() }
    }

    /// P and the lead pill: play or pause the loaded episode.
    public func toggle() {
        guard let episode else { return }
        switch state {
        case .playing, .loading: pause()
        case .paused: if audio == nil { play(episode) } else { resume() }
        case .ended: play(next ?? episode)
        }
    }

    public func pause() {
        guard let audio, isPlaying else { return }
        position = audio.currentTime
        audio.pause()
        state = .paused
        fading = false
        stopTimers(keepSleepChoice: true)
        detachObservers()
        noteListening()
        saveProgress()
        system?.update(self)
    }

    /// Stop closes the player, keeps the position (§2), and remembers dismissal across launches.
    public func stop() {
        if isPlaying, let audio { position = audio.currentTime; audio.pause() }
        let closed = episode
        noteListening()
        saveProgress()
        tearDown()
        episode = nil
        lastDismissed = closed
        defaults.set(true, forKey: Self.dismissedKey)
        if closed != nil {
            let shown = defaults.integer(forKey: Self.dismissHintCountKey)
            if shown < 2 {
                defaults.set(shown + 1, forKey: Self.dismissHintCountKey)
                showDismissHint = true
                dismissHintTask?.cancel()
                dismissHintTask = Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(7))
                    guard !Task.isCancelled else { return }
                    self?.showDismissHint = false
                }
            }
        }
        next = nil
        error = nil
        state = .paused
        system?.clear()
    }

    public func dismissHintNow() {
        dismissHintTask?.cancel()
        dismissHintTask = nil
        showDismissHint = false
    }

    /// The app is quitting: save where it is.
    public func willTerminate() {
        if let audio { position = audio.currentTime }
        saveProgress()
    }

    private func load(_ ref: PodcastEpisodeRef) {
        tearDown()
        episode = ref
        next = nil
        error = nil
        finished = false
        unencrypted = false
        chapters = []
        chapterSource = nil
        let saved = try? store?.episodeProgress(ref: ref.ref)
        duration = saved?.duration ?? ref.duration
        position = PodcastRules.startPosition(saved: saved?.position, finished: saved?.finished != nil, lastPlayed: saved?.played,
                                              now: clock.now)
        lastPlayed = saved?.played
        rate = speed(for: ref)
        listened = 0
        signalled = []
        loadChapters(ref)
    }

    private func resume() {
        guard let ref = episode else { return }
        if audio == nil {
            guard let url = ref.episode.playURL else { error = .noAudio; return }
            unencrypted = false
            opened = false
            let a = makeAudio()
            a.onEvent = { [weak self] e in self?.handle(e) }
            audio = a
            a.load(url, start: position)
            state = .loading
        } else {
            if state == .ended { audio?.seek(to: 0); position = 0 }
            state = .playing
        }
        error = nil
        onWillPlay?()
        audio?.play(rate: rate)
        listenedFrom = position
        scheduleSave()
        rescheduleSleep()
        attachObservers()
        if !signalled.contains("opened") {
            signalled.insert("opened")
            signal(ref, .opened)
        }
        saveProgress()
        system?.update(self)
    }

    /// Seek, speed and the sleep timer tell the system only once this episode has played: an episode brought back
    /// paused after a relaunch must not take the media keys from another app.
    private func tellSystem() {
        if audio != nil { system?.update(self) }
    }

    // MARK: Engine events

    func handle(_ event: PodcastAudioEvent) {
        switch event {
        case .ready(let d):
            if let d { duration = d }
            opened = true
            if state == .loading { state = .playing }
            system?.update(self)
            loadFileChapters()
        case .ended:
            ended()
        case .failed(let e):
            // https first; an http-only show plays unencrypted (§5 Privacy). Only when https never opened: a stream
            // that drops midway is the network, and must not fall back to http.
            if !unencrypted, !opened, let plain = episode?.episode.plainURL, let audio {
                unencrypted = true
                audio.load(plain, start: position)
                audio.play(rate: rate)
                state = .loading
                attachObservers()       // loading replaced the item and its observers
                return
            }
            if let audio, opened { position = audio.currentTime }
            error = e
            state = .paused
            stopTimers(keepSleepChoice: false)
            detachObservers()
            // A failed stream cannot be resumed: release it, so the next Play opens it again at this position.
            audio?.close()
            audio = nil
            fading = false
            noteListening()
            saveProgress()
            system?.update(self)
        }
    }

    private func ended() {
        guard let ref = episode else { return }
        position = duration ?? position
        finished = true
        noteListening()
        saveProgress()
        state = .ended
        // A sleep timer set to the end of the episode (or mid-fade) means stop here, whatever Settings says.
        let sleeping = sleep == .endOfEpisode || fading
        fading = false
        stopTimers(keepSleepChoice: false)
        detachObservers()
        finishedEpisode(ref)
        next = upNext(ref.ref)
        system?.update(self)
        if let next, !sleeping, PodcastAfterEpisode(rawValue: defaults.string(forKey: PodcastAfterEpisode.key) ?? "") == .keepPlaying {
            play(next)
        }
    }

    // MARK: Seek, skip, chapters

    public func seek(to seconds: Double) {
        guard episode != nil else { return }
        let upper = duration.map { max(0, $0 - 0.5) } ?? .infinity
        let t = min(max(0, seconds), upper)
        position = t
        if state == .ended { state = .paused; finished = false }
        audio?.seek(to: t)
        if !isPlaying { saveProgress() }
        if isPlaying { listenedFrom = t }
        rescheduleSleep()
        tellSystem()
    }

    public func skipBack() { seek(to: now() - PodcastRules.skipBack) }
    public func skipForward() { seek(to: now() + PodcastRules.skipForward) }

    /// ⇧→: the next chapter's start, or skip forward when there are no chapters.
    public func nextChapter() {
        let t = now()
        guard let c = chapters.first(where: { $0.start > t + 0.5 }) else {
            if chapters.isEmpty { skipForward() }
            return
        }
        seek(to: c.start)
    }

    /// ⇧←: the start of this chapter, or the one before when within its first 3 seconds.
    public func previousChapter() {
        let t = now()
        guard let i = PodcastChapters.index(at: t, in: chapters) else {
            if chapters.isEmpty { skipBack() } else { seek(to: 0) }
            return
        }
        if t - chapters[i].start > 3 || i == 0 { seek(to: chapters[i].start) } else { seek(to: chapters[i - 1].start) }
    }

    public func jump(toChapter i: Int) {
        guard chapters.indices.contains(i) else { return }
        seek(to: chapters[i].start)
        if !isPlaying, let ep = episode { play(ep) }
    }

    /// The engine's time while it plays, else the last known position.
    func now() -> Double { isPlaying ? (audio?.currentTime ?? position) : position }

    // MARK: Speed per show

    public func setRate(_ r: Double) {
        let v = PodcastRules.clampSpeed(r)
        rate = v
        audio?.setRate(v)
        if let feedID = episode?.feedID { try? store?.setShowSpeed(feedID: feedID, v) }
        rescheduleSleep()
        tellSystem()
    }

    public func faster() { setRate(PodcastRules.faster(rate)) }
    public func slower() { setRate(PodcastRules.slower(rate)) }

    /// The show's own speed, else Settings → Feeds → Podcasts → Speed.
    func speed(for ref: PodcastEpisodeRef) -> Double {
        if let id = ref.feedID, let s = try? store?.showSpeed(feedID: id) { return PodcastRules.clampSpeed(s) }
        return PodcastSettings.defaultSpeed(defaults)
    }

    // MARK: Sleep timer

    public func setSleep(_ timer: SleepTimer?) {
        sleep = timer
        sleepEnds = nil             // a new choice starts its own count
        if fading, isPlaying {
            // Chosen again or turned off during the fade: the volume comes back.
            fading = false
            audio?.play(rate: rate)
        }
        rescheduleSleep()
        tellSystem()
    }

    /// One timer, armed only while playing: it fires at the start of the fade, the engine fades over 10 s and then the
    /// player pauses and saves.
    private func rescheduleSleep() {
        sleepTimer?.cancel()
        sleepTimer = nil
        guard let timer = sleep else { sleepEnds = nil; return }
        guard isPlaying, !fading else { return }
        var seconds: TimeInterval
        if case .minutes = timer, let ends = sleepEnds, ends > clock.now {
            // A skip or a change of speed does not start the minutes again.
            seconds = ends.timeIntervalSince(clock.now)
        } else if let s = timer.seconds(position: now(), rate: rate, chapters: chapters, duration: duration) {
            seconds = s
        } else {
            sleepEnds = nil
            return
        }
        seconds = max(0, seconds)
        sleepEnds = clock.now.addingTimeInterval(seconds)
        let lead = max(0, seconds - SleepTimer.fade)
        sleepTimer = clock.schedule(after: lead, repeats: false) { [weak self] in self?.sleepFired() }
    }

    private func sleepFired() {
        sleepTimer = nil
        guard let audio, isPlaying else { return }
        fading = true
        audio.fadeOut(over: SleepTimer.fade) { [weak self] in
            guard let self, self.fading else { return }
            self.fading = false
            self.sleep = nil
            self.sleepEnds = nil
            self.pause()
        }
    }

    // MARK: Timers and observers

    private func scheduleSave() {
        saveTimer?.cancel()
        saveTimer = clock.schedule(after: PodcastRules.saveEvery, repeats: true) { [weak self] in
            guard let self, let audio = self.audio, self.isPlaying else { return }
            self.position = audio.currentTime
            self.saveProgress()
        }
    }

    private func stopTimers(keepSleepChoice: Bool) {
        saveTimer?.cancel()
        saveTimer = nil
        sleepTimer?.cancel()
        sleepTimer = nil
        if !keepSleepChoice { sleep = nil }
        sleepEnds = nil
    }

    /// A player view appeared (the episode page, the mini-player): the scrubber follows while playing.
    public func viewAppeared() {
        viewers += 1
        attachObservers()
    }

    public func viewDisappeared() {
        viewers = max(0, viewers - 1)
        if viewers == 0 { audio?.observeTime(every: 0.5, nil) }
    }

    private func attachObservers() {
        guard let audio, isPlaying else { return }
        if viewers > 0 {
            audio.observeTime(every: 0.5) { [weak self] t in self?.position = t }
        }
        audio.observeBoundaries(chapters.map(\.start)) { [weak self] in
            guard let self, let audio = self.audio else { return }
            self.position = audio.currentTime
            self.system?.update(self)
        }
    }

    private func detachObservers() {
        audio?.observeTime(every: 0.5, nil)
        audio?.observeBoundaries([], nil)
    }

    private func tearDown() {
        chaptersTask?.cancel()
        chaptersTask = nil
        stopTimers(keepSleepChoice: false)
        detachObservers()
        audio?.close()
        audio = nil
        fading = false
    }

    // MARK: Saving

    func saveProgress() {
        guard let ref = episode, let store else { return }
        let done = finished || PodcastRules.isFinished(position: position, duration: duration)
        if done { finished = true }
        let p = EpisodeProgress(ref: ref.ref, position: position, duration: duration, finished: done ? clock.now : nil,
                                played: clock.now, feedID: ref.feedID, title: ref.title, show: ref.show, image: ref.image, episode: ref.episode)
        try? store.saveEpisodeProgress(p)
        if let back = try? store.episodeProgress(ref: ref.ref) { progress[ref.ref] = back } else { progress[ref.ref] = p }
    }

    /// Reads every stored position again (launch, and after the Reading list changes).
    public func refreshProgress() {
        progress = (try? store?.allEpisodeProgress()) ?? [:]
    }

    /// Where an episode stands for its row: the stored position (the loaded one's is as of its last save).
    public func progress(for ref: String) -> EpisodeProgress? { progress[ref] }

    /// A row's time: "32 min left" once started, else the length ("48 min"), else nil.
    public func timeText(ref: String, duration: Double?) -> String? {
        if let p = progress[ref], p.isStarted, let left = p.remaining { return PodcastTime.left(left) }
        if let p = progress[ref], p.finished != nil { return "Played" }
        return (duration ?? progress[ref]?.duration).map(PodcastTime.length)
    }

    /// Half the episode or 20 minutes is a listen; the end is a deep listen (§7). Each once per play.
    private func noteListening() {
        guard let ref = episode else { return }
        if let from = listenedFrom { listened += max(0, position - from) }
        listenedFrom = nil
        guard let s = PodcastRules.signal(listened: listened, duration: duration, finished: finished), !signalled.contains(s.rawValue) else { return }
        signalled.insert(s.rawValue)
        signal(ref, s)
    }

    // MARK: Chapters (§3: podcast:chapters JSON, Podlove, the file, the show notes)

    private func loadChapters(_ ref: PodcastEpisodeRef) {
        if let stored = try? store?.episodeText(ref: ref.ref), stored.source != nil || ref.episode.chaptersURL == nil {
            chapters = stored.chapters
            chapterSource = stored.source
            if stored.source != nil { return }
        }
        let podlove = ref.episode.psc
        let notes = PodcastChapters.notes(ref.notes)
        if let url = ref.episode.chaptersURL {
            let fetch = self.fetch
            chaptersTask = Task { [weak self] in
                let json = (try? await fetch(url)).map(PodcastChapters.json) ?? []
                guard !Task.isCancelled, let self, self.episode?.ref == ref.ref else { return }
                self.chosen(PodcastChapters.pick(json: json, podlove: podlove, file: [], notes: []), ref: ref, fallbackNotes: notes)
            }
        } else {
            chosen(PodcastChapters.pick(json: [], podlove: podlove, file: [], notes: []), ref: ref, fallbackNotes: notes)
        }
    }

    /// The feed's own chapters when it has some; else wait for the file's (read once the stream opens), then notes.
    private func chosen(_ pick: (source: ChapterSource, chapters: [EpisodeChapter])?, ref: PodcastEpisodeRef, fallbackNotes: [EpisodeChapter]) {
        if let pick {
            setChapters(pick.chapters, source: pick.source, ref: ref)
        } else if !fallbackNotes.isEmpty, chapters.isEmpty {
            // Shown now; replaced if the file turns out to have its own.
            chapters = fallbackNotes
            chapterSource = .notes
        }
    }

    private func loadFileChapters() {
        guard let ref = episode, chapterSource == nil || chapterSource == .notes, let audio else { return }
        Task { [weak self] in
            let file = await audio.fileChapters()
            guard let self, self.episode?.ref == ref.ref, self.chapterSource == nil || self.chapterSource == .notes else { return }
            if let pick = PodcastChapters.pick(json: [], podlove: [], file: file, notes: PodcastChapters.notes(ref.notes)) {
                self.setChapters(pick.chapters, source: pick.source, ref: ref)
            } else {
                try? self.store?.setEpisodeChapters(ref: ref.ref, [], source: nil, now: self.clock.now)
            }
        }
    }

    private func setChapters(_ list: [EpisodeChapter], source: ChapterSource, ref: PodcastEpisodeRef) {
        chapters = list
        chapterSource = source
        try? store?.setEpisodeChapters(ref: ref.ref, list, source: source, now: clock.now)
        if isPlaying { attachObservers(); rescheduleSleep() }
        system?.update(self)
    }

    /// The episode page opened (not playing): chapters are fetched for it, nothing else.
    public func chapters(for ref: PodcastEpisodeRef) async -> (chapters: [EpisodeChapter], source: ChapterSource?) {
        if episode?.ref == ref.ref, !chapters.isEmpty { return (chapters, chapterSource) }
        if let stored = try? store?.episodeText(ref: ref.ref), stored.source != nil { return (stored.chapters, stored.source) }
        var json: [EpisodeChapter] = []
        if let url = ref.episode.chaptersURL { json = (try? await fetch(url)).map(PodcastChapters.json) ?? [] }
        guard let pick = PodcastChapters.pick(json: json, podlove: ref.episode.psc, file: [], notes: PodcastChapters.notes(ref.notes)) else {
            return ([], nil)
        }
        // Notes may yet lose to the file's own chapters once it plays; only the feed's are stored now.
        if pick.source != .notes { try? store?.setEpisodeChapters(ref: ref.ref, pick.chapters, source: pick.source, now: clock.now) }
        return (pick.chapters, pick.source)
    }
}

// MARK: - Settings

/// Settings → Feeds → Podcasts (slice 7 + opt-in on-device transcription).
public enum PodcastSettings {
    public static let speedKey = "counterphase.podcasts.defaultSpeed"
    public static let localTranscriptionKey = "counterphase.podcasts.localTranscription"

    public static func defaultSpeed(_ defaults: UserDefaults = .standard) -> Double {
        let v = defaults.double(forKey: speedKey)
        return v > 0 ? PodcastRules.clampSpeed(v) : PodcastRules.defaultSpeed
    }

    public static func afterEpisode(_ defaults: UserDefaults = .standard) -> PodcastAfterEpisode {
        PodcastAfterEpisode(rawValue: defaults.string(forKey: PodcastAfterEpisode.key) ?? "") ?? .stop
    }

    /// Whether the manual "Transcribe on this Mac" button is offered on podcast episode pages.
    /// Defaults to `true` (manual button only — never runs automatically in the background).
    public static func localTranscriptionEnabled(_ defaults: UserDefaults = .standard) -> Bool {
        if defaults.object(forKey: localTranscriptionKey) == nil { return true }
        return defaults.bool(forKey: localTranscriptionKey)
    }
}

// MARK: - Fetching chapters

/// Rejects redirects to non-HTTP(S) schemes or private/local hosts.
final class PodcastPublicRedirectDelegate: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        guard let url = request.url,
              ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              let host = url.host(),
              EpisodeMedia.isPublicHost(host) else {
            return nil
        }
        return request
    }
}

/// Chapters and transcript files are fetched directly from the show's host: an ephemeral session, no cookies,
/// no cache on disk, public hosts only (including redirects), streamed with a strict 2 MB ceiling (§5 Privacy).
public enum PodcastFetch {
    static let redirectDelegate = PodcastPublicRedirectDelegate()
    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieAcceptPolicy = .never
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.timeoutIntervalForRequest = 20
        c.httpAdditionalHeaders = ["User-Agent": "Counterphase"]
        return URLSession(configuration: c, delegate: redirectDelegate, delegateQueue: nil)
    }()

    @Sendable public static func data(_ url: URL) async throws -> Data {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host(), EpisodeMedia.isPublicHost(host) else {
            throw URLError(.unsupportedURL)
        }
        var request = URLRequest(url: url)
        request.setValue("Counterphase", forHTTPHeaderField: "User-Agent")
        let (bytes, response) = try await session.bytes(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw URLError(.badServerResponse)
        }
        if response.expectedContentLength > Int64(PodcastStoreLimits.textBytes) {
            throw URLError(.dataLengthExceedsMaximum)
        }
        var out = Data()
        if response.expectedContentLength > 0 {
            out.reserveCapacity(min(Int(response.expectedContentLength), PodcastStoreLimits.textBytes))
        }
        for try await byte in bytes {
            try Task.checkCancellation()
            out.append(byte)
            if out.count > PodcastStoreLimits.textBytes {
                throw URLError(.dataLengthExceedsMaximum)
            }
        }
        return out
    }
}
