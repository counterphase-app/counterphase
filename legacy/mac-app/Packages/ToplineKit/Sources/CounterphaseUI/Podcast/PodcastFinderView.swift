// Find a podcast by name: the results under the Add field (Settings → Feeds) and the search in Feeds → Podcasts.

import CounterphaseCore
import CounterphaseDesign
import SwiftUI

/// The finder's results: artwork, show name, publisher and Add; or one plain line for searching, nothing found, a
/// failure (paste the feed address) or a link that can't be read.
struct PodcastFinderResults: View {
    @Environment(\.apPalette) private var p
    var finder: PodcastFinder
    var tint: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let line = finder.line {
                HStack(spacing: 8) {
                    if finder.state == .searching { ProgressView().controlSize(.small) }
                    GuidedNote(line, color: finder.state == .failed || finder.state == .unreadableLink ? p.overdue : nil)
                }
            }
            if case .shows(let shows) = finder.state {
                if !shows.isEmpty, !finder.episodes.isEmpty { heading("Shows") }
                ForEach(shows) { show in
                    PodcastFinderRow(show: show, image: show.artwork.flatMap { finder.artwork[$0] }, added: finder.isAdded(show), tint: tint,
                                     openShow: finder.openShow.map { open in { open(PodcastShowInfo(show)) } }) {
                        finder.follow(show)
                    }
                }
                if !finder.episodes.isEmpty {
                    heading("Episodes").padding(.top, shows.isEmpty ? 0 : 6)
                    ForEach(finder.episodes) { ep in
                        PodcastFinderEpisodeRow(episode: ep, finder: finder, tint: tint)
                    }
                }
            }
        }
    }
}

extension PodcastFinderResults {
    func heading(_ text: String) -> some View {
        Text(text).font(.system(size: 11.5, weight: .semibold)).foregroundStyle(p.faint)
    }
}

struct PodcastFinderRow: View {
    @Environment(\.apPalette) private var p
    var show: PodcastShow
    var image: NSImage?
    var added: Bool
    var tint: Color
    /// Opens the show's page (every episode); nil in Settings.
    var openShow: (() -> Void)? = nil
    var add: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Group {
                if let image {
                    Image(nsImage: image).resizable().aspectRatio(contentMode: .fill)
                } else {
                    ZStack {
                        p.card2
                        Image(systemName: "waveform").font(.system(size: 13)).foregroundStyle(p.faint)
                    }
                }
            }
            .frame(width: 38, height: 38)
            .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            VStack(alignment: .leading, spacing: 1) {
                Text(show.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                if !show.publisher.isEmpty {
                    Text(show.publisher).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if let openShow {
                PillButton("Episodes", compact: true, action: openShow)
                    .help("Every episode \(show.name)'s feed lists. Counterphase reads the feed from \(show.host) once; nothing is followed.")
            }
            if added {
                Text("Added").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).fixedSize()
            } else {
                PillButton("Add", primary: tint, compact: true, action: add)
                    .help("Follow \(show.name). Counterphase fetches its feed from \(show.host) about every half hour; only the feed's address is requested.")
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

/// One episode from Apple's directory: Play and Listen later without following the show; Follow show beside them.
struct PodcastFinderEpisodeRow: View {
    @Environment(\.apPalette) private var p
    var episode: PodcastListing
    var finder: PodcastFinder
    var tint: Color

    var body: some View {
        HStack(spacing: 10) {
            EpisodeArtwork(image: episode.image, size: 38, progress: nil)
            VStack(alignment: .leading, spacing: 1) {
                Text(episode.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
                Text(detail).font(.system(size: 12)).foregroundStyle(p.faint).lineLimit(1)
            }
            .help(episode.notes.isEmpty ? episode.title : String(episode.notes.prefix(400)))
            Spacer(minLength: 8)
            HStack(spacing: 6) {
                PillButton("Play", primary: tint, compact: true) { finder.play(episode) }
                    .help("Play this episode without following the show")
                if finder.savedEpisodes.contains(episode.id) {
                    Text("Saved").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).fixedSize()
                } else {
                    PillButton("Listen later", compact: true) { finder.listenLater(episode) }
                        .help("Keep this episode in your Reading list, without following the show")
                }
                if let show = finder.show(of: episode) {
                    if finder.isFollowing(episode) {
                        Text("Following").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).fixedSize()
                    } else {
                        PillButton("Follow show", compact: true) { finder.follow(show) }
                            .help("Follow \(episode.show). Counterphase fetches its feed from \(show.host) about every half hour.")
                    }
                }
            }
            .fixedSize()
        }
        .padding(.vertical, 2)
    }

    private var detail: String {
        var parts = [episode.show]
        if let d = episode.published { parts.append(d.formatted(date: .abbreviated, time: .omitted)) }
        if let s = episode.duration { parts.append(PodcastTime.length(Double(s))) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// Feeds → Podcasts: a field that takes a show's name or a podcast app's link, with the results under it. When
/// there are no podcasts yet, a quiet line above it says what it is for.
struct PodcastFinderSection: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var finder: PodcastFinder
    var empty: Bool
    /// Opens Import podcasts…; nil where it is not offered.
    var importPodcasts: (() -> Void)? = nil
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if empty {
                Text("Find a show by name").font(.system(size: 13.5, weight: .medium)).foregroundStyle(p.dim)
            }
            HStack(spacing: 6) {
                Image(systemName: "plus.magnifyingglass").font(.system(size: 12)).foregroundStyle(p.faint)
                if staticRendering {
                    Text(text.isEmpty ? placeholder : text).font(.system(size: 13)).foregroundStyle(text.isEmpty ? p.faint : p.ink)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    TextField(placeholder, text: $text)
                        .textFieldStyle(.plain).font(.system(size: 13))
                        .focused($focused)
                        .onChange(of: text) { _, t in finder.update(t) }
                        .onSubmit { let q = PodcastDirectory.query(text); if q != .none { Task { await finder.run(q) } } }
                        .onKeyPress(.escape) { text = ""; finder.clear(); focused = false; return .handled }
                }
                if !text.isEmpty {
                    Button { text = ""; finder.clear() } label: {
                        Image(systemName: "xmark.circle.fill").font(.system(size: 12)).foregroundStyle(p.faint)
                    }
                    .buttonStyle(.plain)
                    .help("Clear (Esc)")
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Capsule().fill(p.card))
            .overlay(Capsule().strokeBorder(focused ? p.world.opacity(0.6) : p.line))
            .frame(maxWidth: 420, alignment: .leading)
            .help(PodcastDirectory.privacyLine + " " + PodcastDirectory.pageLine)
            if let importPodcasts, text.isEmpty {
                PillButton("Import podcasts…", symbol: "square.and.arrow.down", compact: true,
                           help: "Bring your shows over from Apple Podcasts, Overcast, Castro, Pocket Casts, Tripod, Spotify or another app",
                           action: importPodcasts)
            }
            if !text.isEmpty {
                PodcastFinderResults(finder: finder, tint: p.world)
                    .padding(12)
                    .background(RoundedRectangle(cornerRadius: 12).fill(p.card2))
            }
        }
        .padding(.bottom, 4)
    }

    private var placeholder: String { "A show's name, or a link from a podcast app" }
}
