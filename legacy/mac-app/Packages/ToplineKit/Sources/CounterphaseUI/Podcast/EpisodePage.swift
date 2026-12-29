// Podcast player, slice 5 (docs/proposals/2026-12-07-podcast-player-fable.md §3): the episode's own page is the
// full player — no separate Now Playing screen. In the usual reader order, after the title, the action bar (Play
// leads) and what Counterphase says: the artwork (the chapter's own picture while it plays), "Chapter 3 of 6 · Water
// and time", a scrubber with chapter marks, elapsed and remaining time, then back 15, play, forward 30, the speed,
// the sleep timer and AirPlay. Below, quiet tabs: Chapters (when there are any) and Notes (the show notes, which is
// the reader's own text). Chapters come from the four sources in order; nothing is invented.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

/// The tabs under the player: Chapters (when present), Notes, and Transcript.
enum EpisodeTab: String, CaseIterable, Sendable {
    case chapters, notes, transcript
    var title: String {
        switch self {
        case .chapters: "Chapters"
        case .notes: "Notes"
        case .transcript: "Transcript"
        }
    }
}

/// The page's player: artwork, the chapter line, the scrubber, the times and the controls.
struct EpisodePlayerPanel: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var ref: PodcastEpisodeRef
    var player: PodcastPlayer
    /// Chapters for an episode that is not the loaded one (fetched when the page opens).
    var chapters: [EpisodeChapter]
    var artworkSize: CGFloat = 150
    @State private var dragging: Double?

    private var loaded: Bool { player.isLoaded(ref.ref) }
    private var shownChapters: [EpisodeChapter] { loaded && !player.chapters.isEmpty ? player.chapters : chapters }
    private var duration: Double? { loaded ? (player.duration ?? ref.duration) : (player.progress(for: ref.ref)?.duration ?? ref.duration) }
    private var position: Double {
        if let dragging { return dragging }
        if loaded { return player.position }
        guard let p = player.progress(for: ref.ref), p.finished == nil else { return 0 }
        return p.position
    }
    private var chapterIndex: Int? { PodcastChapters.index(at: position, in: shownChapters) }

    var body: some View {
        HStack(alignment: .center, spacing: 18) {
            EpisodeArtwork(image: artwork, size: artworkSize, progress: nil, corner: 12)
            VStack(alignment: .leading, spacing: 0) {
                chapterLine.padding(.bottom, 8)
                EpisodeScrubber(position: position, duration: duration, marks: shownChapters.map(\.start), tint: p.world) { t, done in
                    if done {
                        dragging = nil
                        seek(t)
                    } else {
                        dragging = t
                    }
                }
                .frame(height: 16)
                times.padding(.top, 4).padding(.bottom, 10)
                controls
                if let error = loaded ? player.error : nil {
                    Text(error.line).font(.system(size: 12)).foregroundStyle(p.overdue).padding(.top, 8)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .onAppear { player.viewAppeared() }
        .onDisappear { player.viewDisappeared() }
    }

    /// The chapter's own picture while it plays, else the episode's.
    private var artwork: URL? {
        if let i = chapterIndex, let img = shownChapters[i].image.flatMap(URL.init(string:)) { return img }
        return ref.image
    }

    @ViewBuilder private var chapterLine: some View {
        if let i = chapterIndex {
            (Text("Chapter \(i + 1) of \(shownChapters.count) · ").foregroundStyle(p.dim)
             + Text(shownChapters[i].title).foregroundStyle(p.ink).fontWeight(.semibold))
                .font(.system(size: 12.5)).lineLimit(1)
        } else {
            Text([ref.show, duration.map(PodcastTime.length)].compactMap { $0 }.joined(separator: " · "))
                .font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
        }
    }

    private var times: some View {
        HStack {
            Text(PodcastTime.clock(position))
            Spacer()
            Text(duration.map { "−" + PodcastTime.clock(max(0, $0 - position)) } ?? "")
        }
        .font(.system(size: 11.5).monospacedDigit()).foregroundStyle(p.dim)
    }

    private var controls: some View {
        let playing = player.isPlaying(ref.ref)
        return HStack(spacing: 10) {
            RoundIconButton(symbol: "gobackward.15", size: 30, help: "Back 15 seconds (←)") { act { player.skipBack() } }
            Button { if playing { player.pause() } else { player.play(ref) } } label: {
                Image(systemName: playing ? "pause.fill" : "play.fill").font(.system(size: 16, weight: .bold)).foregroundStyle(.white)
                    .offset(x: playing ? 0 : 1.5)
                    .frame(width: 42, height: 42)
                    .background(Circle().fill(p.world))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .apHelp(playing ? "Pause (Space or P)" : "Play (Space or P)")
            .accessibilityLabel(Text(playing ? "Pause" : "Play"))
            RoundIconButton(symbol: "goforward.30", size: 30, help: "Forward 30 seconds (→)") { act { player.skipForward() } }
            Spacer(minLength: 8)
            speed
            sleep
            if !staticRendering {
                AirPlayButton(tint: NSColor(p.dim)).frame(width: 30, height: 30).apHelp("AirPlay: HomePod, Apple TV, AirPlay speakers")
            }
        }
    }

    /// The show's speed: a menu from 0.8× to 2.5× (and [ ]).
    @ViewBuilder private var speed: some View {
        let rate = loaded ? player.rate : player.speed(for: ref)
        let label = Text(PodcastRules.speedText(rate)).font(.system(size: 12, weight: .semibold).monospacedDigit()).foregroundStyle(p.ink)
            .padding(.horizontal, 10).frame(height: 28)
            .background(Capsule().fill(p.card)).overlay(Capsule().strokeBorder(p.line))
        if staticRendering {
            label
        } else {
            Menu {
                ForEach(PodcastRules.speeds, id: \.self) { s in
                    Button { setSpeed(s) } label: {
                        if s == rate { Label(PodcastRules.speedText(s), systemImage: "checkmark") } else { Text(PodcastRules.speedText(s)) }
                    }
                }
            } label: { label }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .apHelp("Speed for \(ref.show) ([ and ]). Remembered for this show")
        }
    }

    @ViewBuilder private var sleep: some View {
        let on = loaded && player.sleep != nil
        let label = Image(systemName: on ? "moon.fill" : "moon").font(.system(size: 12, weight: .semibold))
            .foregroundStyle(on ? p.world : p.ink)
            .frame(width: 30, height: 30)
            .background(Circle().fill(p.card)).overlay(Circle().strokeBorder(on ? p.world : p.line))
        if staticRendering {
            label
        } else {
            Menu {
                ForEach(SleepTimer.choices) { t in
                    Button { if !loaded { player.play(ref) }; player.setSleep(t) } label: {
                        if player.sleep == t, loaded { Label(t.title, systemImage: "checkmark") } else { Text(t.title) }
                    }
                }
                if on {
                    Divider()
                    Button("Off") { player.setSleep(nil) }
                }
            } label: { label }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .apHelp(on ? (player.sleepEnds.map { SleepTimer.remainingText($0.timeIntervalSince(player.clock.now)) } ?? "Sleep timer") : "Sleep timer")
        }
    }

    private func setSpeed(_ s: Double) {
        if loaded { player.setRate(s) } else if let id = ref.feedID { try? player.store?.setShowSpeed(feedID: id, s) }
    }

    /// Skips act on the loaded episode; on another episode's page they load it first.
    private func act(_ f: () -> Void) {
        if !loaded { player.play(ref) }
        f()
    }

    private func seek(_ t: Double) {
        if !loaded { player.play(ref) }
        player.seek(to: t)
    }
}

/// A scrubber with chapter marks: drag or click to move; the knob follows the pointer while dragging.
struct EpisodeScrubber: View {
    @Environment(\.apPalette) private var p
    var position: Double
    var duration: Double?
    var marks: [Double]
    var tint: Color
    /// The new time; `true` when the drag ended.
    var seek: (Double, Bool) -> Void

    var body: some View {
        GeometryReader { g in
            let w = max(1, g.size.width)
            let d = duration ?? 0
            let f = d > 0 ? min(1, max(0, position / d)) : 0
            ZStack(alignment: .leading) {
                Capsule().fill(p.line).frame(height: 6)
                Capsule().fill(tint).frame(width: max(6, w * f), height: 6)
                if d > 0 {
                    ForEach(marks.filter { $0 > 0 && $0 < d }, id: \.self) { m in
                        Rectangle().fill(p.card).frame(width: 2, height: 6).offset(x: w * m / d - 1)
                    }
                }
                Circle().fill(p.card).overlay(Circle().strokeBorder(tint, lineWidth: 2)).frame(width: 14, height: 14)
                    .offset(x: w * f - 7)
            }
            .frame(height: g.size.height)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { v in if d > 0 { seek(min(d, max(0, v.location.x / w * d)), false) } }
                .onEnded { v in if d > 0 { seek(min(d, max(0, v.location.x / w * d)), true) } })
        }
        .accessibilityElement()
        .accessibilityLabel(Text("Position"))
        .accessibilityValue(Text(PodcastTime.clock(position)))
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: seek(position + PodcastRules.skipForward, true)
            case .decrement: seek(max(0, position - PodcastRules.skipBack), true)
            @unknown default: break
            }
        }
    }
}

/// Chapters · Notes: quiet tabs, only the ones the episode has.
struct EpisodeTabs: View {
    @Environment(\.apPalette) private var p
    var tabs: [EpisodeTab]
    @Binding var selected: EpisodeTab

    var body: some View {
        HStack(spacing: 18) {
            ForEach(tabs, id: \.self) { t in
                Button { selected = t } label: {
                    Text(t.title).font(.system(size: 13, weight: .medium)).foregroundStyle(selected == t ? p.ink : p.dim)
                        .padding(.vertical, 6)
                        .overlay(alignment: .bottom) { if selected == t { Rectangle().fill(p.world).frame(height: 2) } }
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
        .overlay(alignment: .bottom) { Rectangle().fill(p.line).frame(height: 1) }
    }
}

/// Each chapter: start time, title, length. The playing one is marked; a click jumps there.
struct EpisodeChapterList: View {
    @Environment(\.apPalette) private var p
    var ref: PodcastEpisodeRef
    var player: PodcastPlayer
    var chapters: [EpisodeChapter]
    var source: ChapterSource?

    private var loaded: Bool { player.isLoaded(ref.ref) }
    private var list: [EpisodeChapter] { loaded && !player.chapters.isEmpty ? player.chapters : chapters }
    private var duration: Double? { loaded ? player.duration ?? ref.duration : ref.duration }

    var body: some View {
        let lengths = PodcastChapters.lengths(list, duration: duration)
        let current = loaded ? PodcastChapters.index(at: player.position, in: list) : nil
        VStack(alignment: .leading, spacing: 2) {
            ForEach(Array(list.enumerated()), id: \.offset) { i, c in
                Button { jump(c.start) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(PodcastTime.clock(c.start)).font(.system(size: 12).monospacedDigit()).foregroundStyle(p.dim)
                            .frame(width: 52, alignment: .leading)
                        Text(c.title).font(.system(size: 13.5)).foregroundStyle(p.ink).lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let l = lengths[i] { Text(PodcastTime.length(l)).font(.system(size: 12)).foregroundStyle(p.dim).fixedSize() }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(current == i ? p.world.opacity(p.isDark ? 0.22 : 0.13) : .clear))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp("Play from \(PodcastTime.clock(c.start))")
            }
            if source == .notes {
                Text("From the timestamps in the show notes; times may be off by an advert's length.")
                    .font(.system(size: 11.5)).foregroundStyle(p.faint).padding(.horizontal, 8).padding(.top, 6)
            }
        }
    }

    private func jump(_ t: Double) {
        if !loaded { player.play(ref) }
        player.seek(to: t)
        if !player.isPlaying { player.play(ref) }
    }
}

/// The page's player and its tabs, with the notes as the Notes tab. Fetches chapters when the page opens (never at
/// feed refresh); `notes` is the reader's own text view.
struct EpisodePageSection<Notes: View>: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var ref: PodcastEpisodeRef
    var player: PodcastPlayer
    var insets: EdgeInsets
    @ViewBuilder var notes: Notes
    @State private var chapters: [EpisodeChapter] = []
    @State private var source: ChapterSource?
    @State private var tab: EpisodeTab?
    /// The tab an image render opens on (the website's screenshots); nil in the app.
    @Environment(\.episodeStartTab) private var startTab

    private var hasChapters: Bool { !(player.isLoaded(ref.ref) && !player.chapters.isEmpty ? player.chapters : chapters).isEmpty }
    private var tabs: [EpisodeTab] { hasChapters ? [.chapters, .notes, .transcript] : [.notes, .transcript] }
    private var current: EpisodeTab { (tab ?? startTab).flatMap { tabs.contains($0) ? $0 : nil } ?? tabs[0] }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            EpisodePlayerPanel(ref: ref, player: player, chapters: chapters).padding(insets)
            if tabs.count > 1 {
                EpisodeTabs(tabs: tabs, selected: Binding(get: { current }, set: { tab = $0 }))
                    .padding(EdgeInsets(top: 18, leading: insets.leading, bottom: 0, trailing: insets.trailing))
            } else {
                Rectangle().fill(p.line).frame(height: 1).padding(.top, 18).padding(.horizontal, insets.leading)
            }
            switch current {
            case .chapters:
                EpisodeChapterList(ref: ref, player: player, chapters: chapters,
                                   source: player.isLoaded(ref.ref) && !player.chapters.isEmpty ? player.chapterSource : source)
                    .padding(EdgeInsets(top: 10, leading: insets.leading - 8, bottom: 40, trailing: insets.trailing - 8))
            case .notes:
                notes
            case .transcript:
                EpisodeTranscriptView(ref: ref, player: player)
                    .padding(EdgeInsets(top: 14, leading: insets.leading, bottom: 40, trailing: insets.trailing))
            }
        }
        .task(id: ref.ref) {
            guard !staticRendering else { return }
            let got = await player.chapters(for: ref)
            chapters = got.chapters
            source = got.source
        }
    }
}

/// The Transcript tab: searchable timestamped lines when cached (click to jump), calm progress with Cancel while
/// loading or transcribing, or a quiet prompt to load the feed's transcript / transcribe on this Mac.
struct EpisodeTranscriptView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @AppStorage(PodcastSettings.localTranscriptionKey) private var localTranscriptionEnabled = true
    var ref: PodcastEpisodeRef
    var player: PodcastPlayer
    @State private var query = ""

    private var transcript: EpisodeTranscript? { player.transcripts.transcript(for: ref.ref) }
    private var phase: PodcastTranscriptionPhase { player.transcripts.phase(for: ref.ref) }
    private var hasFeedTranscript: Bool { !PodcastTranscriptParser.preferredLinks(ref.episode.transcripts).isEmpty }
    private var loaded: Bool { player.isLoaded(ref.ref) }

    var body: some View {
        if let transcript, !transcript.isEmpty {
            transcriptList(transcript)
        } else if phase.isWorking {
            workingCard
        } else {
            emptyPrompt
        }
    }

    @ViewBuilder private func transcriptList(_ transcript: EpisodeTranscript) -> some View {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let indexed: [(offset: Int, element: EpisodeTranscriptSegment)] = Array(transcript.segments.enumerated()).filter { _, seg in
            guard !trimmed.isEmpty else { return true }
            return seg.text.localizedCaseInsensitiveContains(trimmed)
                || (seg.speaker?.localizedCaseInsensitiveContains(trimmed) == true)
        }
        let currentIndex = loaded ? transcript.segmentIndex(at: player.position) : nil

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Text(transcript.source.label)
                    .font(.system(size: 11.5)).foregroundStyle(p.dim)
                Spacer(minLength: 8)
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(p.faint)
                    // An image render draws AppKit text fields as placeholders: show the prompt as plain text.
                    if staticRendering {
                        Text("Search transcript…").font(.system(size: 12)).foregroundStyle(p.faint)
                            .frame(width: 170, alignment: .leading)
                    } else {
                        TextField("Search transcript…", text: $query)
                            .textFieldStyle(.plain)
                            .font(.system(size: 12))
                            .frame(width: 170)
                    }
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark.circle.fill").font(.system(size: 11)).foregroundStyle(p.faint)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text("Clear transcript search"))
                    }
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill(p.card))
                .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(p.line))
            }

            if indexed.isEmpty {
                Text("No matching lines.").font(.system(size: 13)).foregroundStyle(p.dim).padding(.vertical, 8)
            } else {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(indexed, id: \.offset) { idx, seg in
                        Button { jump(seg.start) } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text(PodcastTime.clock(seg.start))
                                    .font(.system(size: 12).monospacedDigit())
                                    .foregroundStyle(p.dim)
                                    .frame(width: 52, alignment: .leading)
                                Group {
                                    if let speaker = seg.speaker, !speaker.isEmpty {
                                        Text("\(speaker): ").fontWeight(.semibold).foregroundStyle(p.ink)
                                            + Text(seg.text).foregroundStyle(p.text)
                                    } else {
                                        Text(seg.text).foregroundStyle(p.text)
                                    }
                                }
                                .font(.system(size: 13.5))
                                .lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(.horizontal, 8).padding(.vertical, 6)
                            .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(currentIndex == idx ? p.world.opacity(p.isDark ? 0.22 : 0.13) : .clear))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .apHelp("Play from \(PodcastTime.clock(seg.start))")
                    }
                }
                .padding(.horizontal, -8)
            }
        }
    }

    private var workingCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Text(phase.statusText).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink)
                Spacer(minLength: 8)
                PillButton("Cancel", compact: true) { player.transcripts.cancel(ref: ref.ref) }
            }
            if let fraction = phase.progress {
                ProgressView(value: min(1, max(0.02, fraction))).tint(p.world)
            } else {
                ProgressView().controlSize(.small)
            }
            Text("Runs locally on this Mac. Temporary audio is deleted immediately when done or cancelled.")
                .font(.system(size: 11.5)).foregroundStyle(p.dim)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line))
    }

    private var emptyPrompt: some View {
        VStack(alignment: .leading, spacing: 10) {
            if case .failed(let message) = phase {
                Text(message).font(.system(size: 12.5)).foregroundStyle(p.overdue)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if hasFeedTranscript {
                Text("This feed publishes a transcript for this episode.")
                    .font(.system(size: 13)).foregroundStyle(p.text)
                HStack(spacing: 8) {
                    PillButton("Load feed transcript", symbol: "doc.text", primary: p.world, compact: true) {
                        player.transcripts.loadFeedTranscript(for: ref)
                    }
                    if localTranscriptionEnabled {
                        PillButton("Transcribe on this Mac", symbol: "waveform", compact: true) {
                            player.transcripts.transcribeOnThisMac(for: ref)
                        }
                    }
                }
            } else {
                Text("No transcript in this feed.")
                    .font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink)
                if localTranscriptionEnabled {
                    PillButton("Transcribe on this Mac", symbol: "waveform", primary: p.world, compact: true) {
                        player.transcripts.transcribeOnThisMac(for: ref)
                    }
                    Text("Runs locally on this Mac and uses CPU and battery while transcribing. Never runs automatically in the background; temporary audio is deleted when done.")
                        .font(.system(size: 12)).foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text("On-device transcription is turned off in Settings → Feeds & Podcasts → Podcasts.")
                        .font(.system(size: 12)).foregroundStyle(p.dim)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(p.line))
    }

    private func jump(_ t: TimeInterval) {
        if !loaded { player.play(ref) }
        player.seek(to: t)
        if !player.isPlaying { player.play(ref) }
    }
}

extension EnvironmentValues {
    /// The episode page's first tab in an image render (SiteSnapshotTests); the app leaves it nil.
    @Entry var episodeStartTab: EpisodeTab? = nil
}
