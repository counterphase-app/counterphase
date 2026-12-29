// Podcast player, slice 4 (docs/proposals/2026-12-07-podcast-player-fable.md §1–§2; mockup in the same folder): the
// Play pill every list and reader shares, the row's progress line and "32 min left", and the mini-player at the foot
// of the sidebar — two lines, about 56 pt, the same on every tab, shown only while an episode is loaded. A short
// window gets the artwork-only form with a progress ring.

import SwiftUI
import CounterphaseCore
import CounterphaseStore

// MARK: - Environment

private struct PodcastPlayerKey: EnvironmentKey { static let defaultValue: PodcastPlayer? = nil }

extension EnvironmentValues {
    /// The app's podcast player; nil in previews and image renders without a shell.
    public var podcastPlayer: PodcastPlayer? {
        get { self[PodcastPlayerKey.self] }
        set { self[PodcastPlayerKey.self] = newValue }
    }
}

// MARK: - Words

public enum PodcastCopy {
    /// The lead pill: Play, Pause, or Resume with the time left.
    @MainActor public static func pillTitle(_ ref: PodcastEpisodeRef, player: PodcastPlayer) -> String {
        if player.isPlaying(ref.ref) { return "Pause" }
        if let p = player.progress(for: ref.ref), p.isStarted, let left = p.remaining { return "Resume · " + PodcastTime.left(left) }
        if player.isLoaded(ref.ref), player.position >= 1, player.state != .ended, let left = player.remaining {
            return "Resume · " + PodcastTime.left(left)
        }
        return "Play"
    }

    @MainActor public static func pillHelp(_ ref: PodcastEpisodeRef, player: PodcastPlayer) -> String {
        if player.isPlaying(ref.ref) { return "Pause (P). The place is kept" }
        let plain = ref.episode.isPlainHTTP ? ". The show serves it without encryption if https fails" : ""
        return "Play it here, from the show's own server (P)" + plain
    }

    /// The row's meta: "▶ Playing", "32 min left", "48 min", "Played".
    @MainActor public static func rowTime(_ ref: String, duration: Double?, player: PodcastPlayer) -> (text: String, playing: Bool)? {
        if player.isPlaying(ref) { return ("Playing", true) }
        return player.timeText(ref: ref, duration: duration).map { ($0, false) }
    }
}

// MARK: - The Play command

@MainActor public enum PodcastCommands {
    /// The episode's lead pill (P): Play, Pause or Resume · 32 min left.
    public static func play(_ ref: PodcastEpisodeRef, player: PodcastPlayer, tint: Color) -> PillSpec {
        let playing = player.isPlaying(ref.ref)
        return PillSpec(PodcastCopy.pillTitle(ref, player: player), symbol: playing ? "pause.fill" : "play.fill", key: "P", primary: tint,
                        help: PodcastCopy.pillHelp(ref, player: player)) {
            if playing { player.pause() } else { player.play(ref) }
        }
    }

    /// Play next (a saved episode's row menu): to the top of Listen later.
    public static func playNext(_ item: SavedItem, model: ReadingListModel) -> PillSpec {
        PillSpec("Play next", symbol: "text.line.first.and.arrowtriangle.forward", help: "Put it at the top of Listen later") {
            model.playNext(item.id)
        }
    }
}

// MARK: - Artwork with progress

/// An episode's square artwork with the thin progress line along its foot once started, or a tinted symbol when the
/// feed names no picture.
struct EpisodeArtwork: View {
    @Environment(\.apPalette) private var p
    var image: URL?
    var size: CGFloat
    /// 0…1; nil hides the line.
    var progress: Double?
    var corner: CGFloat = 7
    @State private var gone = false

    var body: some View {
        Group {
            if let image, !gone {
                FeedPicture(url: image, pixels: Int(size * 3), corner: corner, gone: $gone)
            } else {
                Image(systemName: "headphones").font(.system(size: size * 0.38, weight: .medium)).foregroundStyle(p.world)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(RoundedRectangle(cornerRadius: corner, style: .continuous).fill(p.world.opacity(p.isDark ? 0.22 : 0.14)))
            }
        }
        .frame(width: size, height: size)
        .overlay(alignment: .bottom) {
            if let progress, progress > 0 {
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Color.white.opacity(0.45))
                        Capsule().fill(Color.white).frame(width: max(3, g.size.width * min(1, progress)))
                    }
                }
                .frame(height: 3)
                .padding(.horizontal, 3).padding(.bottom, 3)
                .shadow(color: .black.opacity(0.25), radius: 1)
                .accessibilityHidden(true)
            }
        }
    }
}

/// "▶ Playing" in the Feeds colour, or "32 min left", for a row's meta line.
struct EpisodeRowTime: View {
    @Environment(\.apPalette) private var p
    var ref: String
    var duration: Double?
    var player: PodcastPlayer

    var body: some View {
        if let t = PodcastCopy.rowTime(ref, duration: duration, player: player) {
            if t.playing {
                Label(t.text, systemImage: "play.fill").labelStyle(.titleAndIcon)
                    .font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.world).fixedSize()
            } else {
                Text(t.text).foregroundStyle(p.dim).fixedSize()
            }
        }
    }
}

// MARK: - The mini-player

/// At the foot of the sidebar, above Sync, the model chip and Settings. Click the title or artwork to open the
/// episode's page; hover for back 15, forward 30 and `…` (Speed, Sleep timer, Stop).
struct MiniPlayer: View {
    @Environment(\.apPalette) private var p
    @Environment(\.scenePhase) private var phase
    @Environment(\.apStaticRendering) private var staticRendering
    var player: PodcastPlayer
    /// The short-window form: the artwork alone, with a progress ring.
    var compact = false
    @State private var hover = false
    /// Counted once with the player, however often the window comes and goes.
    @State private var watching = false

    var body: some View {
        if let ep = player.episode {
            Group {
                if compact { ring(ep) } else { wide(ep) }
            }
            .onAppear { watch(phase != .background) }
            .onDisappear { watch(false) }
            .onChange(of: phase) { _, now in
                // The window hidden or minimised: the scrubber stops following.
                if now == .background { watch(false) } else if now == .active { watch(true) }
            }
            .transition(.opacity)
        } else if !staticRendering, let last = player.lastDismissed {
            VStack(alignment: compact ? .center : .leading, spacing: 6) {
                if player.showDismissHint && !compact {
                    HStack(alignment: .top, spacing: 6) {
                        Text("Spot saved. Resume here or from Reading list.")
                            .font(.system(size: 11))
                            .foregroundStyle(p.dim)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 2)
                        Button { player.dismissHintNow() } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 8.5, weight: .bold))
                                .foregroundStyle(p.faint)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text("Dismiss tip"))
                    }
                    .padding(.horizontal, 9).padding(.vertical, 7)
                    .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
                    .transition(.opacity)
                }
                Button { player.reopenLast() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "headphones")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(p.world)
                        if !compact {
                            Text("Podcast")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(p.dim)
                                .lineLimit(1)
                        }
                    }
                    .padding(.horizontal, compact ? 8 : 10)
                    .padding(.vertical, 5)
                    .background(Capsule().fill(p.card))
                    .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, alignment: compact ? .center : .leading)
                .apHelp("Reopen podcast player — \(last.title)")
                .accessibilityLabel(Text("Reopen podcast player"))
            }
            .transition(.opacity)
        }
    }

    private func watch(_ on: Bool) {
        guard on != watching else { return }
        watching = on
        if on { player.viewAppeared() } else { player.viewDisappeared() }
    }

    // MARK: Wide

    private func wide(_ ep: PodcastEpisodeRef) -> some View {
        let ended = player.state == .ended
        let shown = ended ? (player.next ?? ep) : ep
        return VStack(spacing: 6) {
            HStack(spacing: 8) {
                Button { player.openEpisode(shown) } label: {
                    HStack(spacing: 8) {
                        EpisodeArtwork(image: shown.image, size: 32, progress: nil, corner: 7)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(ended ? (player.next.map { "Next: " + $0.title } ?? "Played to the end") : ep.title)
                                .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1).truncationMode(.tail)
                            subline(ep, ended: ended)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("\(ep.title), \(ep.show). Open the episode"))
                playButton(ended: ended)
            }
            if hover {
                HStack(spacing: 4) {
                    if !ended {
                        RoundIconButton(symbol: "gobackward.15", size: 22, help: "Back 15 seconds") { player.skipBack() }
                        RoundIconButton(symbol: "goforward.30", size: 22, help: "Forward 30 seconds") { player.skipForward() }
                        if !player.chapters.isEmpty {
                            RoundIconButton(symbol: "backward.end", size: 22, help: "Previous chapter (⇧←)") { player.previousChapter() }
                            RoundIconButton(symbol: "forward.end", size: 22, help: "Next chapter (⇧→)") { player.nextChapter() }
                        }
                    }
                    Spacer(minLength: 2)
                    Button { player.openEpisode(shown) } label: {
                        Image(systemName: "arrow.up.right.square").font(.system(size: 11, weight: .medium)).foregroundStyle(p.dim)
                            .frame(width: 22, height: 22).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .apHelp("Open episode")
                    .accessibilityLabel(Text("Open episode"))
                    if !ended { moreMenu }
                    Button { player.stop() } label: {
                        Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim)
                            .frame(width: 20, height: 22).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .apHelp("Close the player (your place is saved)")
                    .accessibilityLabel(Text("Close the player"))
                }
            }
        }
        .padding(.leading, 8).padding(.trailing, 6).padding(.vertical, 8)
        .padding(.bottom, 2)
        .frame(minHeight: 52)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
        .overlay(alignment: .bottom) { progressLine }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line))
        .onHover { hover = $0 }
        .apHelp(helpText(ep))
        .contextMenu { menuItems }
    }

    @ViewBuilder private func subline(_ ep: PodcastEpisodeRef, ended: Bool) -> some View {
        if let error = player.error {
            Text(error.line).font(.system(size: 11.5)).foregroundStyle(p.overdue).lineLimit(1)
        } else if ended, let next = player.next {
            Text([next.duration.map(PodcastTime.length), next.show].compactMap { $0 }.joined(separator: " · "))
                .font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1)
        } else if let ends = player.sleepEnds, player.isPlaying {
            // A small moon and "18 min" replace the time left (§2); the full line is on hover.
            HStack(spacing: 4) {
                Image(systemName: "moon.fill").font(.system(size: 9.5))
                Text(PodcastTime.length(max(60, ends.timeIntervalSince(player.clock.now)))).lineLimit(1)
            }
            .font(.system(size: 11.5)).foregroundStyle(p.dim)
            .apHelp(SleepTimer.remainingText(max(0, ends.timeIntervalSince(player.clock.now))))
        } else if player.state == .loading {
            HStack(spacing: 5) {
                WorkingDots(tint: p.world)
                Text("Opening…").font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
            }
        } else if let chapter = player.currentChapter {
            // Current chapter title when chapters exist (hover shows full episode + show).
            Text(chapter.title)
                .font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
        } else {
            // The sidebar is narrow: the time left, or the show until the length is known. Both are on hover.
            Text(player.remaining.map(PodcastTime.left) ?? ep.show)
                .font(.system(size: 11.5)).foregroundStyle(p.dim).lineLimit(1).truncationMode(.tail)
        }
    }

    private func playButton(ended: Bool) -> some View {
        let playing = player.isPlaying
        return Button { player.toggle() } label: {
            Image(systemName: playing ? "pause.fill" : "play.fill")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(playing ? Color.white : p.ink)
                .frame(width: 26, height: 26)
                .background(Circle().fill(playing ? p.world : p.card))
                .overlay(Circle().strokeBorder(playing ? p.world : p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .apHelp(playing ? "Pause (P)" : ended ? "Play the next one" : "Play (P)")
        .accessibilityLabel(Text(playing ? "Pause" : "Play"))
    }

    private var progressLine: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Rectangle().fill(p.line)
                Rectangle().fill(p.world).frame(width: g.size.width * (player.state == .ended ? 0 : player.fraction))
            }
        }
        .frame(height: 2)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var moreMenu: some View {
        if staticRendering {
            Image(systemName: "ellipsis").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim).frame(width: 22, height: 22)
        } else {
            menu
        }
    }

    private var menu: some View {
        Menu { menuItems } label: {
            Image(systemName: "ellipsis").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                .frame(width: 22, height: 22).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .apHelp("Speed, sleep timer, stop")
    }

    @ViewBuilder var menuItems: some View {
        if let ep = player.episode {
            Button("Open episode") { player.openEpisode(ep) }
        }
        if !player.chapters.isEmpty {
            Menu("Chapters") {
                ForEach(Array(player.chapters.enumerated()), id: \.offset) { i, c in
                    Button {
                        player.jump(toChapter: i)
                    } label: {
                        let label = "\(PodcastTime.clock(c.start)) · \(c.title)"
                        if player.chapterIndex == i {
                            Label(label, systemImage: "checkmark")
                        } else {
                            Text(label)
                        }
                    }
                }
            }
        }
        Divider()
        PodcastSpeedMenu(player: player)
        PodcastSleepMenu(player: player)
        Divider()
        Button("Stop") { player.stop() }
    }

    private func helpText(_ ep: PodcastEpisodeRef) -> String {
        var parts = [ep.title, ep.show]
        if let c = player.currentChapter { parts.append(c.title) }
        if player.unencrypted { parts.append("Not encrypted") }
        parts.append("click to open")
        return parts.joined(separator: " · ")
    }

    // MARK: Compact

    private func ring(_ ep: PodcastEpisodeRef) -> some View {
        Button { player.toggle() } label: {
            ZStack {
                Circle().stroke(p.line, lineWidth: 3)
                Circle().trim(from: 0, to: player.fraction).stroke(p.world, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                EpisodeArtwork(image: ep.image, size: 30, progress: nil, corner: 15).clipShape(Circle())
                if !player.isPlaying {
                    Image(systemName: "play.fill").font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                        .frame(width: 16, height: 16).background(Circle().fill(Color.black.opacity(0.55)))
                }
            }
            .frame(width: 40, height: 40)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .apHelp("\(ep.title) · \(player.isPlaying ? "click to pause" : "click to play")")
        .contextMenu {
            Button("Open the episode") { player.openEpisode(ep) }
            menuItems
        }
        .accessibilityLabel(Text("\(ep.title). \(player.isPlaying ? "Pause" : "Play")"))
    }
}

/// A small round control (back 15, forward 30).
struct RoundIconButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var symbol: String
    var size: CGFloat = 26
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: size * 0.42, weight: .semibold)).foregroundStyle(p.ink)
                .frame(width: size, height: size)
                .background(Circle().fill(hover ? p.card2 : p.card))
                .overlay(Circle().strokeBorder(p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(help))
    }
}

// MARK: - Speed and sleep menus

struct PodcastSpeedMenu: View {
    var player: PodcastPlayer
    var body: some View {
        Menu("Speed · \(PodcastRules.speedText(player.rate))") {
            ForEach(PodcastRules.speeds, id: \.self) { s in
                Button { player.setRate(s) } label: {
                    if s == player.rate { Label(PodcastRules.speedText(s), systemImage: "checkmark") } else { Text(PodcastRules.speedText(s)) }
                }
            }
        }
    }
}

struct PodcastSleepMenu: View {
    var player: PodcastPlayer
    var body: some View {
        Menu("Sleep timer · \(player.sleep?.title ?? "Off")") {
            ForEach(SleepTimer.choices) { t in
                Button { player.setSleep(t) } label: {
                    if player.sleep == t { Label(t.title, systemImage: "checkmark") } else { Text(t.title) }
                }
            }
            if player.sleep != nil {
                Divider()
                Button("Off") { player.setSleep(nil) }
            }
        }
    }
}
