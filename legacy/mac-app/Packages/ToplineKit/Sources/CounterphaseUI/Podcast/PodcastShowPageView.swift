// A show's page as a sheet over Feeds: artwork, name and Follow; a filter; the episodes (by season when the feed has
// seasons); "Start from episode 1" for a serial show; older episodes from Apple's directory at the end.

import AppKit
import CounterphaseCore
import SwiftUI

private struct OpenPodcastShowKey: EnvironmentKey { static let defaultValue: (@MainActor (Int64) -> Void)? = nil }

extension EnvironmentValues {
    /// Opens a followed show's page by its feed id (Feeds rows); nil outside Feeds.
    public var openPodcastShow: (@MainActor (Int64) -> Void)? {
        get { self[OpenPodcastShowKey.self] }
        set { self[OpenPodcastShowKey.self] = newValue }
    }
}

struct PodcastShowPageView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.podcastPlayer) private var player
    @Environment(\.dismiss) private var dismiss
    var page: PodcastShowPage

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let opened = page.opened {
                PodcastShowEpisodeView(page: page, episode: opened)
            } else {
                header.padding(20)
                Rectangle().fill(p.line).frame(height: 1)
                list
            }
        }
        .frame(minWidth: 560, idealWidth: 640, minHeight: 480, idealHeight: 640)
        .background(p.background)
        .task { if page.load == .loading, page.episodes.isEmpty { await page.start() } }
        .onAppear { page.close = { dismiss() } }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 14) {
            EpisodeArtwork(image: page.show.artwork, size: 64, progress: nil, corner: 10)
            VStack(alignment: .leading, spacing: 6) {
                Text(page.show.name).font(.system(size: 17, weight: .semibold)).foregroundStyle(p.ink).lineLimit(2)
                if !page.show.publisher.isEmpty {
                    Text(page.show.publisher).font(.system(size: 12.5)).foregroundStyle(p.dim).lineLimit(1)
                }
                HStack(spacing: 8) {
                    if page.following {
                        Text("Following").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                    } else {
                        PillButton("Follow", primary: p.world, compact: true) { page.follow() }
                            .help("Counterphase fetches this show's feed about every half hour; only the feed's address is requested.")
                    }
                    if page.first != nil {
                        PillButton("Start from episode 1", compact: true) { page.startFromEpisodeOne() }
                            .help("This show is meant to be heard in order")
                    }
                }
                filterField.padding(.top, 4)
            }
            Spacer(minLength: 0)
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                    .frame(width: 24, height: 24).background(Circle().fill(p.card2))
            }
            .buttonStyle(.plain)
            .keyboardShortcut(.cancelAction)
            .help("Close (Esc)")
        }
    }

    private var filterField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").font(.system(size: 12)).foregroundStyle(p.faint)
            TextField("Find an episode", text: Binding(get: { page.filter }, set: { page.filter = $0 }))
                .textFieldStyle(.plain).font(.system(size: 13))
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Capsule().fill(p.card))
        .overlay(Capsule().strokeBorder(p.line))
        .frame(maxWidth: 320)
        .help("Searches this show's episode titles and notes")
    }

    @ViewBuilder private var list: some View {
        switch page.load {
        case .loading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Reading the show's feed…").font(.system(size: 13)).foregroundStyle(p.dim)
            }
            .padding(20)
            Spacer(minLength: 0)
        case .failed(let why):
            Text(why).font(.system(size: 13)).foregroundStyle(p.overdue).padding(20)
            Spacer(minLength: 0)
        case .loaded:
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if let line = page.filterLine {
                        Text(line).font(.system(size: 13)).foregroundStyle(p.dim).padding(.vertical, 8)
                    }
                    ForEach(page.sections) { section in
                        if let title = section.title {
                            Text(title).font(.system(size: 12, weight: .semibold)).foregroundStyle(p.faint)
                                .padding(.top, 12).padding(.bottom, 4)
                        }
                        ForEach(section.episodes) { ep in
                            PodcastShowEpisodeRow(page: page, episode: ep, player: player)
                        }
                    }
                    if page.filter.trimmingCharacters(in: .whitespaces).isEmpty { olderFooter.padding(.top, 14) }
                    if let notice = page.notice {
                        Text(notice).font(.system(size: 12)).foregroundStyle(p.dim).padding(.top, 8)
                    }
                }
                .padding(.horizontal, 20).padding(.vertical, 12)
            }
        }
    }

    @ViewBuilder private var olderFooter: some View {
        switch page.older {
        case .offer:
            PillButton("Older episodes from Apple's directory", compact: true) { Task { await page.loadOlder() } }
                .help("Some feeds list only their latest episodes. " + (page.show.itunesID == nil
                      ? "Asks Apple's podcast directory for this show by its name."
                      : "Asks Apple's podcast directory for this show's episodes."))
        case .loading:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Asking Apple's directory…").font(.system(size: 12.5)).foregroundStyle(p.dim) }
        case .none:
            Text("Apple's directory lists no older episodes.").font(.system(size: 12.5)).foregroundStyle(p.faint)
        case .failed:
            Text("Apple's directory did not answer.").font(.system(size: 12.5)).foregroundStyle(p.faint)
        case .loaded(let n):
            Text("\(n) older \(n == 1 ? "episode" : "episodes") from Apple's directory, at the end.").font(.system(size: 12.5)).foregroundStyle(p.faint)
        }
    }
}

/// One episode on the show page: title, date and length; Play, Listen later, and a click opens its page.
struct PodcastShowEpisodeRow: View {
    @Environment(\.apPalette) private var p
    var page: PodcastShowPage
    var episode: PodcastListing
    var player: PodcastPlayer?
    @State private var hover = false

    var body: some View {
        HStack(spacing: 10) {
            Button { page.open(episode) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(episode.title).font(.system(size: 13, weight: .medium)).foregroundStyle(p.ink).lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Text(detail).font(.system(size: 11.5)).foregroundStyle(p.faint).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Open the episode")
            if episode.hasAudio {
                HStack(spacing: 6) {
                    PillButton(playTitle, primary: p.world, compact: true) {
                        if let ref = page.ref(episode), let player, player.isPlaying(ref.ref) { player.pause() } else { page.play(episode) }
                    }
                    if page.isSaved(episode) {
                        Text("Saved").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim).fixedSize()
                    } else if hover {
                        PillButton("Listen later", compact: true) { page.listenLater(episode) }
                    }
                }
                .fixedSize()
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 8).fill(hover ? p.card2 : .clear))
        .onHover { hover = $0 }
    }

    private var playTitle: String {
        guard let player, let ref = page.ref(episode) else { return "Play" }
        return PodcastCopy.pillTitle(ref, player: player)
    }

    private var detail: String {
        var parts: [String] = []
        if let n = episode.number { parts.append(episode.season.map { "S\($0) E\(n)" } ?? "Episode \(n)") }
        if let d = episode.published { parts.append(d.formatted(date: .abbreviated, time: .omitted)) }
        if let s = episode.duration { parts.append(PodcastTime.length(Double(s))) }
        if episode.fromDirectory { parts.append("from Apple's directory") }
        return parts.joined(separator: " · ")
    }
}

/// An episode Feeds does not list, on its own page within the show page: the player and the notes.
struct PodcastShowEpisodeView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.podcastPlayer) private var player
    var page: PodcastShowPage
    var episode: PodcastListing

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Button { page.opened = nil } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left").font(.system(size: 11, weight: .semibold))
                        Text(page.show.name).font(.system(size: 13, weight: .medium)).lineLimit(1)
                    }
                    .foregroundStyle(p.dim)
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .help("Back to the show (Esc)")
                Spacer()
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            Rectangle().fill(p.line).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(episode.title).font(.system(size: 18, weight: .semibold)).foregroundStyle(p.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    if let ref = page.ref(episode), let player {
                        EpisodePlayerPanel(ref: ref, player: player, chapters: [], artworkSize: 120)
                        HStack(spacing: 8) {
                            if page.isSaved(episode) {
                                Text("In your Reading list").font(.system(size: 12, weight: .medium)).foregroundStyle(p.dim)
                            } else {
                                PillButton("Listen later", compact: true) { page.listenLater(episode) }
                            }
                            if let link = episode.link {
                                PillButton("Open in browser", compact: true) { NSWorkspace.shared.open(link) }
                            }
                        }
                    }
                    if !episode.notes.isEmpty {
                        Text(episode.notes).font(.system(size: 13.5)).foregroundStyle(p.text).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(20)
            }
        }
    }
}
