// What kind of source a feed card comes from, at a glance (0.1.2): a small badge on the source's icon. X is a crisp
// monochrome 𝕏 (ink on the page colour, so black in Light and white in Dark), YouTube a quiet red play mark, sites and
// blogs an RSS glyph in the source's own hue. Nothing else is marked: podcasts already show their artwork, and
// Mastodon, Bluesky and Telegram keep the plain icon.

import SwiftUI
import CounterphaseCore

enum FeedSourceMark: Equatable, Sendable {
    case x, youtube, rss

    static func of(_ i: SocialItem) -> FeedSourceMark? {
        if FeedCategory.isX(i) { return .x }
        if i.kind == .video, i.videoID != nil || Self.isYouTube(i.siteHost) || Self.isYouTube(i.iconHost) { return .youtube }
        guard i.source == .standard, i.episode == nil else { return nil }
        switch i.kind {
        case .blog, .newsletter, .hackernews: return .rss
        case .video, .post, .podcast, .topic: return nil
        }
    }

    static func isYouTube(_ host: String?) -> Bool {
        guard let h = host?.lowercased() else { return false }
        return h == "youtu.be" || h == "youtube.com" || h.hasSuffix(".youtube.com")
    }

    /// VoiceOver's word for it.
    var spoken: String {
        switch self {
        case .x: "X"
        case .youtube: "YouTube"
        case .rss: "Feed"
        }
    }
}

/// The badge itself, about half the icon's size, ringed in the page colour so it reads on any favicon.
struct FeedSourceBadge: View {
    @Environment(\.apPalette) private var p
    var mark: FeedSourceMark
    /// The source's hue, for RSS.
    var hue: ChipHue
    var size: CGFloat = 11

    /// YouTube's red, a touch softened so it stays calm on the card.
    static let youTubeRed = Color(red: 0.93, green: 0.13, blue: 0.13)

    var body: some View {
        ZStack {
            switch mark {
            case .x:
                Circle().fill(p.ink)
                Text("𝕏").font(.system(size: size * 0.62, weight: .bold)).foregroundStyle(p.background)
            case .youtube:
                RoundedRectangle(cornerRadius: size * 0.28, style: .continuous).fill(Self.youTubeRed)
                    .frame(width: size, height: size * 0.78)
                Image(systemName: "play.fill").font(.system(size: size * 0.4, weight: .bold)).foregroundStyle(.white).offset(x: size * 0.03)
            case .rss:
                Circle().fill(hue.color(p))
                Image(systemName: "dot.radiowaves.up.forward").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(.white)
            }
        }
        .frame(width: size, height: size)
        .padding(1.5)
        .background(Circle().fill(p.background))
        .accessibilityLabel(Text(mark.spoken))
    }
}

extension View {
    /// Pins the source-kind badge to an icon's bottom-right corner; nil leaves the icon alone.
    func feedSourceBadge(_ mark: FeedSourceMark?, hue: ChipHue) -> some View {
        overlay(alignment: .bottomTrailing) {
            if let mark { FeedSourceBadge(mark: mark, hue: hue).offset(x: 4, y: 4) }
        }
    }
}
