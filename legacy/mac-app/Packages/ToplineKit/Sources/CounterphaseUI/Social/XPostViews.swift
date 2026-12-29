// X posts as Grok reports them (7 December 2026, docs/proposals/x-experience.html): a coloured monogram per person
// (their stable hue from the handle, the same treatment as feeds without an icon), the post card with the replied-to post
// on a thin rail above it and a quoted post as an inset below, pictures as one described line. None of the text is the
// post's exact wording: hovering it says "Grok's words, may not be exact", and the reader's footer says it once (8
// December 2026: a tag on every post was noise). "Show the post here" fetches X's own oEmbed on click and swaps in the
// exact text, marked "From X". Inside a person's card a post shows only its time, text and context; the card's header
// already names the person. No like or repost counts. Links open through the reader's link handler (LinkPolicy, https).

import SwiftUI
import CounterphaseCore
import CounterphaseModels

// MARK: - Avatar

/// A round monogram in the person's colour (Phase A has no profile pictures: xAI never returns them).
struct XAvatar: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    /// Settings → X (via Grok) → "Show profile pictures for X favourites" (off by default; Social/XAvatarCache.swift).
    @AppStorage(XAvatarSettings.key) private var showsPictures = false
    @State private var picture: NSImage?
    var handle: String
    var name: String
    var size: CGFloat = 32

    static func hue(_ handle: String) -> ChipHue { FeedTheme.hue(for: handle.lowercased()) }

    var body: some View {
        let hue = Self.hue(handle).color(p)
        Group {
            if showsPictures, let picture {
                Image(nsImage: picture).resizable().interpolation(.high).aspectRatio(contentMode: .fill)
            } else {
                Text(MailPresentation.initials(name.hasPrefix("@") ? String(name.dropFirst()) : name))
                    .font(.system(size: size * 0.4, weight: .semibold))
                    .foregroundStyle(hue)
            }
        }
        .frame(width: size, height: size)
        .background(Circle().fill(p.card2).overlay(Circle().fill(hue.opacity(0.22))))
        .clipShape(Circle())
        .overlay(Circle().strokeBorder(hue.opacity(0.4), lineWidth: 1))
        .accessibilityHidden(true)
        // The monogram stays until a picture arrives; nothing is asked while the setting is off.
        .task(id: showsPictures && !staticRendering ? handle : "") {
            guard showsPictures, !staticRendering else { picture = nil; return }
            if let data = await XAvatarCache.shared.imageData(for: handle) { picture = NSImage(data: data) }
        }
    }
}

// MARK: - Small parts

/// Hover text on anything Grok wrote about a post: it is Grok's rendering, not the post's exact text.
enum GrokWords {
    static let help = "Grok's words, may not be exact"
    /// On a replied-to or quoted post's link that xAI did not cite.
    static let uncitedLink = "Open on x.com. Grok gave this link without a source, so it may be wrong."
}

/// One described picture: an image glyph and "Picture: …".
struct XPictureLine: View {
    @Environment(\.apPalette) private var p
    var text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "photo").font(.system(size: 11)).foregroundStyle(p.faint)
            Text("Picture: " + text).font(.system(size: 12.5)).foregroundStyle(p.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .apHelp("Grok's description of the picture; open the post on X to see it")
    }
}

/// Name and @handle on one line; the name is dropped when it is only the handle.
struct XNames: View {
    @Environment(\.apPalette) private var p
    var name: String?
    var handle: String
    var small = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            if let n = name, !n.isEmpty, n != "@" + handle {
                Text(n).font(.system(size: small ? 12.5 : 13.5, weight: .semibold)).foregroundStyle(p.ink).lineLimit(1)
            }
            if handle != "i" {
                Text("@" + handle).font(.system(size: small ? 12.5 : 13.5)).foregroundStyle(p.dim).lineLimit(1)
            }
        }
    }
}

enum XTime {
    /// "2h", "45m", "3 Dec".
    static func short(_ d: Date?, now: Date) -> String {
        guard let d else { return "" }
        let s = max(0, now.timeIntervalSince(d))
        if s < 3600 { return "\(max(1, Int(s / 60)))m" }
        if s < 86_400 { return "\(Int(s / 3600))h" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM"
        return f.string(from: d)
    }
}

// MARK: - Context

/// The replied-to post above a reply: its avatar on a thin rail, name and text clamped to three lines (a click shows
/// all of it).
struct XReplyParent: View {
    @Environment(\.apPalette) private var p
    var ref: XPostRef
    var onOpen: (URL) -> Void
    @State private var expanded = false

    var body: some View {
        let handle = ref.handle ?? "i"
        HStack(alignment: .top, spacing: 10) {
            Color.clear.frame(width: 18, height: 1)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    XNames(name: ref.name, handle: handle, small: true)
                    if let url = ref.url {
                        Button { onOpen(url) } label: {
                            Image(systemName: "arrow.up.right").font(.system(size: 9.5, weight: .semibold)).foregroundStyle(p.faint)
                        }
                        .buttonStyle(.plain)
                        .apHelp(ref.uncited == true ? GrokWords.uncitedLink : "Open this post on x.com")
                    }
                }
                if !ref.text.isEmpty {
                    Text(ref.text)
                        .font(.system(size: 13)).foregroundStyle(p.dim).lineSpacing(2)
                        .lineLimit(expanded ? nil : 3)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .onTapGesture { expanded.toggle() }
                        .apHelp(GrokWords.help)
                }
            }
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        // The rail: the parent's avatar, then a hairline down to the reply.
        .overlay(alignment: .topLeading) {
            VStack(spacing: 4) {
                XAvatar(handle: handle, name: ref.name ?? handle, size: 18)
                Capsule().fill(p.line).frame(width: 2).frame(maxHeight: .infinity)
            }
            .frame(width: 18)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("In reply to \(ref.name ?? "@" + handle): \(ref.text)"))
    }
}

/// A quoted post inside the post: rounded inset with its author and text.
struct XQuoteInset: View {
    @Environment(\.apPalette) private var p
    var ref: XPostRef
    var onOpen: (URL) -> Void

    var body: some View {
        let handle = ref.handle ?? "i"
        let content = VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                XAvatar(handle: handle, name: ref.name ?? handle, size: 18)
                XNames(name: ref.name, handle: handle, small: true)
            }
            if !ref.text.isEmpty {
                Text(ref.text).font(.system(size: 13)).foregroundStyle(p.dim).lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .apHelp(GrokWords.help)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).fill(p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("Quoting \(ref.name ?? "@" + handle): \(ref.text)"))
        if let url = ref.url {
            Button { onOpen(url) } label: { content }.buttonStyle(.plain)
                .apHelp(ref.uncited == true ? GrokWords.uncitedLink : "Open the quoted post on x.com")
        } else {
            content
        }
    }
}

// MARK: - Post card

/// What a post card shows. With a byline: avatar, name, @handle and the 𝕏 glyph (Posts mode, topics, Ask). Without
/// (inside a person's card, whose header already names them): only the time, the text and the context.
struct XPostLayout: Equatable {
    enum Parent: Equatable {
        /// Not a reply.
        case none
        /// The replied-to post on its rail above.
        case rail
        /// One line, "Replying to @handle" (or "Reply" when Grok did not say whom): the parent's text never came back.
        case line(handle: String?)
    }

    var showsAvatar: Bool
    var showsName: Bool
    var showsGlyph: Bool
    var parent: Parent

    init(post: XPost, byline: Bool) {
        showsAvatar = byline
        // A repost's author is someone else, so a person's card still names them.
        showsName = byline || post.kind == .repost
        showsGlyph = byline
        if post.kind != .reply { parent = .none }
        else if let c = post.context, !c.text.isEmpty { parent = .rail }
        else { parent = .line(handle: post.context?.handle) }
    }

    /// Where "Replying to @handle" goes: the parent post when its address is known, else the account.
    static func replyLink(_ post: XPost) -> URL? {
        guard post.kind == .reply, let c = post.context else { return nil }
        if let u = c.url { return u }
        return c.handle.flatMap { GrokHandles.isValid($0) ? URL(string: "https://x.com/\($0)") : nil }
    }
}

/// One post, X-style: the replied-to post on a rail above, avatar, name, @handle, time (opens the post), the X glyph,
/// Grok's text (hover: Grok's words), a quote inset, described pictures, and "Show the post here", which swaps in X's
/// exact text marked "From X".
struct XPostCard: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var post: XPost
    /// The favourite's own name for the author (or the reposter, for a repost).
    var personName: String?
    var now: Date
    var large = false
    /// Draw as a card (Posts mode, topics) or flat (inside a person's card).
    var framed = true
    /// Avatar, name, @handle and 𝕏. Off inside a person's card.
    var byline = true
    var showEmbed = true
    var onOpen: (URL) -> Void
    @State private var embed: XEmbedBlock.Phase = .idle

    private var authorName: String? { post.kind == .repost ? post.name : (personName ?? post.name) }

    var body: some View {
        let layout = XPostLayout(post: post, byline: byline)
        VStack(alignment: .leading, spacing: 0) {
            if byline, post.kind == .repost, let by = post.repostedBy {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.2.squarepath").font(.system(size: 10.5, weight: .semibold))
                    Text("Reposted by \(personName ?? "@" + by)")
                }
                .font(.system(size: 12)).foregroundStyle(p.faint)
                .padding(.leading, (large ? 36 : 32) + 10).padding(.bottom, 6)
            }
            if layout.parent == .rail, let ref = post.context {
                XReplyParent(ref: ref, onOpen: onOpen).padding(.bottom, 8)
            }
            HStack(alignment: .top, spacing: 10) {
                if layout.showsAvatar {
                    XAvatar(handle: post.handle, name: authorName ?? post.handle, size: large ? 36 : 32)
                }
                VStack(alignment: .leading, spacing: 4) {
                    if byline {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            XNames(name: authorName, handle: post.handle)
                            time
                            Spacer(minLength: 6)
                            Text("𝕏").font(.system(size: 13, weight: .bold)).foregroundStyle(p.faint)
                                .apHelp("Post from X, described by Grok")
                        }
                        if case .line(let h) = layout.parent { replyLine(h) }
                    } else {
                        compactHeader(layout)
                    }
                    textBlock
                    if post.kind == .quote, let ref = post.context {
                        XQuoteInset(ref: ref, onOpen: onOpen).padding(.top, 6)
                    }
                    if !post.images.isEmpty {
                        VStack(alignment: .leading, spacing: 3) { ForEach(post.images, id: \.self) { XPictureLine(text: $0) } }
                            .padding(.top, 4)
                    }
                    if showEmbed && !staticRendering {
                        XEmbedBlock(post: post, state: $embed, onOpen: onOpen).padding(.top, 6)
                    }
                }
            }
        }
        .padding(.horizontal, framed ? 14 : 0).padding(.vertical, framed ? 12 : 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            if framed { RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).fill(p.card) }
        }
        .overlay {
            if framed { RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).strokeBorder(p.line, lineWidth: 1) }
        }
    }

    /// "· 18m" (or "18m" leading a compact row), opening the post.
    @ViewBuilder private var time: some View {
        let t = XTime.short(post.time, now: now)
        if !t.isEmpty {
            Button { onOpen(post.url) } label: {
                Text(byline ? "· " + t : t).font(.system(size: 12.5)).foregroundStyle(p.faint).lineLimit(1).fixedSize()
            }
            .buttonStyle(.plain)
            .apHelp("Open the post on x.com")
        }
    }

    /// Inside a person's card: the time, then "↻ Original author" for a repost or "Replying to @handle" when the
    /// parent's text is missing, on one quiet line.
    @ViewBuilder private func compactHeader(_ layout: XPostLayout) -> some View {
        let t = XTime.short(post.time, now: now)
        let repost = post.kind == .repost
        let line: String?? = { if case .line(let h) = layout.parent { return .some(h) } else { return .none } }()
        if !t.isEmpty || repost || line != nil {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if repost {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Image(systemName: "arrow.2.squarepath").font(.system(size: 10.5, weight: .semibold)).foregroundStyle(p.faint)
                        XNames(name: post.name, handle: post.handle, small: true)
                    }
                    .apHelp("Reposted from @\(post.handle)")
                }
                time
                if let h = line {
                    if !t.isEmpty { Text("·").font(.system(size: 12)).foregroundStyle(p.faint) }
                    replyLine(h)
                }
                Spacer(minLength: 0)
            }
        }
    }

    /// "Replying to @handle" (the handle opens the parent post, or the account when its address is unknown), or
    /// "Reply" when Grok did not say whom it answers.
    @ViewBuilder private func replyLine(_ handle: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Image(systemName: "arrowshape.turn.up.left").font(.system(size: 10))
            if let h = handle {
                Text("Replying to")
                if let url = XPostLayout.replyLink(post) {
                    Button { onOpen(url) } label: { Text("@" + h).foregroundStyle(p.dim) }
                        .buttonStyle(.plain)
                        .apHelp(post.context?.url == nil ? "Open @\(h) on x.com; Grok didn't give the post it answers"
                                : post.context?.uncited == true ? GrokWords.uncitedLink : "Open the post it answers on x.com")
                } else {
                    Text("@" + h).foregroundStyle(p.dim)
                }
            } else {
                Text("Reply").apHelp("Grok didn't say which post this answers. Open it on X to see the thread.")
            }
        }
        .font(.system(size: 12)).foregroundStyle(p.faint)
        .lineLimit(1)
    }

    /// Grok's text (hover: Grok's words), or X's exact text marked "From X" once Show the post here has loaded it.
    @ViewBuilder private var textBlock: some View {
        let size: CGFloat = large ? 15 : 14
        if case .shown(let e) = embed {
            VStack(alignment: .leading, spacing: 4) {
                Text(e.text)
                    .font(.system(size: size)).foregroundStyle(p.ink)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                HStack(spacing: 4) {
                    Text("𝕏").font(.system(size: 10.5, weight: .bold))
                    Text("From X" + (e.date.isEmpty ? "" : " · " + e.date)).font(.system(size: 11))
                }
                .foregroundStyle(p.faint)
                .apHelp("The post's exact text, loaded from X just now")
            }
            .padding(.top, 2)
        } else {
            Text(post.text)
                .font(.system(size: size)).foregroundStyle(large ? p.text : p.text.opacity(0.92))
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .apHelp(GrokWords.help)
                .accessibilityHint(Text(GrokWords.help))
                .padding(.top, 2)
        }
    }
}

// MARK: - Person card

/// One favourite's refresh: avatar, name, @handle, "3 posts · 2h", Grok's summary, key takeaways (three posts or
/// more), then their posts with reply and quote context inline, and the quiet line.
struct XPersonCard: View {
    @Environment(\.apPalette) private var p
    var digest: XPersonDigest
    var now: Date
    /// The reader's callout above already shows this (the item's gist): the summary is not repeated.
    var shownAbove = ""
    /// Off when the reader turned summaries off for X posts or this account: Grok's summary and takeaways are left
    /// out and only the posts show.
    var showsSummary = true
    var onOpen: (URL) -> Void
    /// Posts under the header show no avatar, name or @handle: the header already does.
    static let postByline = false

    /// True when `shown` (possibly cut with "…") is the start of `summary`.
    static func repeats(_ summary: String, shown: String) -> Bool {
        func norm(_ s: String) -> String { s.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        let a = norm(shown.hasSuffix("…") ? String(shown.dropLast()) : shown)
        return !a.isEmpty && norm(summary).hasPrefix(a)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                XAvatar(handle: digest.handle, name: digest.displayName, size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    XNames(name: digest.displayName, handle: digest.handle)
                    let n = digest.posts.count
                    let t = XTime.short(digest.newest, now: now)
                    Text("\(n) \(n == 1 ? "post" : "posts")" + (t.isEmpty ? "" : " · " + t)).font(.system(size: 12)).foregroundStyle(p.faint)
                }
                Spacer(minLength: 6)
                Text("𝕏").font(.system(size: 13, weight: .bold)).foregroundStyle(p.faint).apHelp("Posts from X, described by Grok")
            }
            if showsSummary, !digest.summary.isEmpty, !Self.repeats(digest.summary, shown: shownAbove) {
                Text(digest.summary).font(.system(size: 14.5)).foregroundStyle(p.text).lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            if showsSummary, !digest.shownKeyPoints.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(digest.shownKeyPoints.enumerated()), id: \.offset) { _, point in
                        HStack(alignment: .firstTextBaseline, spacing: 9) {
                            Circle().fill(p.voice.opacity(0.85)).frame(width: 5, height: 5).offset(y: -2)
                            Text(point).font(.system(size: 13.5)).foregroundStyle(p.text).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                ForEach(digest.posts) { post in
                    XPostCard(post: post, personName: digest.displayName, now: now,
                              framed: true, byline: Self.postByline, onOpen: onOpen)
                }
            }
            .padding(.top, 2)
            if !digest.quiet.isEmpty {
                Text("Quiet in this refresh: " + digest.quiet.prefix(12).map { "@" + $0 }.joined(separator: ", ")
                     + (digest.quiet.count > 12 ? " and \(digest.quiet.count - 12) more" : ""))
                    .font(.system(size: 12)).foregroundStyle(p.faint)
                    .fixedSize(horizontal: false, vertical: true)
                    .apHelp("Grok found nothing new from these favourites in this refresh. It searches, so it can miss posts.")
            }
        }
        .frame(maxWidth: 680, alignment: .leading)
    }
}

// MARK: - Show the post here

/// "Show the post here": one request to X's oEmbed on click; the card then shows the exact text in place of Grok's,
/// marked "From X". Nothing is loaded before the click and nothing is kept.
struct XEmbedBlock: View {
    @Environment(\.apPalette) private var p
    @Environment(\.xEmbedLoader) private var loader
    var post: XPost
    /// Owned by the card, which swaps its text when the post has loaded.
    @Binding var state: Phase
    var onOpen: (URL) -> Void

    enum Phase: Equatable { case idle, loading, shown(XEmbed.Post), failed }

    var body: some View {
        switch state {
        case .idle:
            HStack(spacing: 14) {
                if loader != nil {
                    QuietButton(title: "Show the post here") { load() }
                        .apHelp("Loads this post's exact text from X (publish.twitter.com), only now. X sees which post you open, as it would on x.com.")
                }
                QuietButton(title: "Open on X") { onOpen(post.url) }.apHelp("Open the post on x.com")
            }
        case .loading:
            HStack(spacing: 8) { ProgressView().controlSize(.small); Text("Asking X…").font(.system(size: 12)).foregroundStyle(p.dim) }
        case .failed:
            HStack(spacing: 10) {
                Text("X didn't show this post.").font(.system(size: 12)).foregroundStyle(p.faint)
                QuietButton(title: "Open on X") { onOpen(post.url) }
            }
        case .shown:
            // The card shows the exact text in place of Grok's.
            QuietButton(title: "Open on X") { onOpen(post.url) }.apHelp("Open the post on x.com")
        }
    }

    private func load() {
        guard let loader, state == .idle else { return }
        state = .loading
        Task {
            let result = await loader.load(post.url)
            state = result.map(Phase.shown) ?? .failed
        }
    }
}

/// Loads one post's oEmbed. The app's goes over the pinned, cookie-free session; tests pass a fake.
public struct XEmbedLoader: Sendable {
    public var load: @Sendable (URL) async -> XEmbed.Post?
    public init(load: @escaping @Sendable (URL) async -> XEmbed.Post?) { self.load = load }

    /// One GET to publish.twitter.com only: no cookies or cache, no redirect off that host, 256 KB at most.
    public static let live = XEmbedLoader { post in
        guard let url = XEmbed.request(for: post) else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = 15
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await ModelSessions.session(for: url).data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, response.url?.host == XEmbed.host else { return nil }
        return XEmbed.parse(data)
    }
}

private struct XEmbedLoaderKey: EnvironmentKey {
    static let defaultValue: XEmbedLoader? = nil
}

extension EnvironmentValues {
    /// Set by the app; nil (tests, image rendering) hides "Show the post here".
    public var xEmbedLoader: XEmbedLoader? {
        get { self[XEmbedLoaderKey.self] }
        set { self[XEmbedLoaderKey.self] = newValue }
    }
}
