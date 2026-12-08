// Native reader layout for X (via Grok) research digests: clean key-point bullets, interactive X post cards
// without raw URL clutter, clickable web source chips, and automatic deduplication against the top callout gist.

import SwiftUI
import CounterphaseCore

public struct GrokSummaryPost: Identifiable, Sendable, Equatable {
    public let id: String
    public var handle: String
    public var timestamp: String
    public var gist: String
    public var url: URL?
    /// The same post with its kind, reply or quote context and picture descriptions (7 December 2026), when known.
    public var x: XPost?

    public init(handle: String, timestamp: String = "", gist: String, url: URL? = nil, x: XPost? = nil) {
        self.id = url?.absoluteString ?? "\(handle)-\(timestamp)-\(gist.prefix(24))"
        self.handle = handle
        self.timestamp = timestamp
        self.gist = gist
        self.url = url
        self.x = x
    }
}

public struct GrokSummaryDocument: Sendable, Equatable {
    public var leadSummary: String?
    public var keyPoints: [String]
    public var posts: [GrokSummaryPost]
    public var sources: [URL]
    public var footer: String?

    public init(leadSummary: String? = nil, keyPoints: [String] = [], posts: [GrokSummaryPost] = [],
                sources: [URL] = [], footer: String? = nil) {
        self.leadSummary = leadSummary
        self.keyPoints = keyPoints
        self.posts = posts
        self.sources = sources
        self.footer = footer
    }

    /// A live answer (Ask's X search): summary, key points, posts with "@handle" and a short time, cited pages.
    public init(_ r: GrokResearchResult, footer: String? = nil) {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = "d MMM HH:mm"
        self.init(leadSummary: r.summary.isEmpty ? nil : r.summary, keyPoints: r.keyPoints,
                  posts: r.posts.map { GrokSummaryPost(handle: $0.handle.isEmpty ? "" : "@" + $0.handle,
                                                       timestamp: $0.time.map(f.string(from:)) ?? "", gist: $0.gist, url: $0.url, x: $0.xPost) },
                  sources: r.sources, footer: footer)
    }

    /// A stored topic item's posts with their per-post fields, matched by address.
    public mutating func attach(_ xPosts: [XPost]) {
        for i in posts.indices {
            guard let u = posts[i].url, let id = GrokLinks.statusID(u) else { continue }
            posts[i].x = xPosts.first { $0.id == id }
        }
    }

    public static func isGrokItem(_ item: SocialItem) -> Bool {
        item.source == .grokResearch || item.creator == GrokResearchItem.author
    }

    /// Parses the stored `GrokResearchItem.text` (works for both existing items and newly created runs) into
    /// structured sections, suppressing the lead summary when it duplicates the top callout's `gist`.
    /// As `parse`, with a topic item's notable posts attached (their reply and quote context), when it carries them.
    public static func parse(_ text: String, gist: String = "", xPosts: [XPost]?) -> GrokSummaryDocument? {
        guard var doc = parse(text, gist: gist) else { return nil }
        if let xPosts { doc.attach(xPosts) }
        return doc
    }

    public static func parse(_ text: String, gist: String = "") -> GrokSummaryDocument? {
        let blocks = text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !blocks.isEmpty else { return nil }

        var lead: String?
        var keyPoints: [String] = []
        var posts: [GrokSummaryPost] = []
        var sources: [URL] = []
        var footer: String?

        for block in blocks {
            let lines = block.components(separatedBy: "\n")
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            guard let first = lines.first else { continue }
            let heading = first.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "# :"))

            if heading == "key points" {
                for line in lines.dropFirst() {
                    let clean = stripBullet(line)
                    if !clean.isEmpty { keyPoints.append(clean) }
                }
            } else if heading == "notable posts" {
                for line in lines.dropFirst() {
                    if let post = parsePostLine(stripBullet(line)) {
                        posts.append(post)
                    }
                }
            } else if heading == "sources" {
                for line in lines.dropFirst() {
                    let clean = stripBullet(line)
                    if let url = extractURL(from: clean) {
                        sources.append(url)
                    }
                }
            } else if first.hasPrefix("Summary written by Grok") {
                footer = block
            } else if lead == nil {
                lead = block
            }
        }

        // Don't repeat the exact same summary paragraph that is already displayed in the VoiceCallout above.
        if let l = lead, !gist.isEmpty {
            let normLead = normalise(l)
            let normGist = normalise(gist.hasSuffix("…") ? String(gist.dropLast()) : gist)
            if !normGist.isEmpty && (normLead == normGist || normLead.hasPrefix(normGist)) {
                lead = nil
            }
        }

        guard lead != nil || !keyPoints.isEmpty || !posts.isEmpty || !sources.isEmpty else { return nil }
        return GrokSummaryDocument(leadSummary: lead, keyPoints: keyPoints, posts: posts, sources: sources, footer: footer)
    }

    private static func normalise(_ s: String) -> String {
        s.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func stripBullet(_ line: String) -> String {
        var s = line.trimmingCharacters(in: .whitespacesAndNewlines)
        for prefix in ["• ", "- ", "* ", "– ", "— "] where s.hasPrefix(prefix) {
            s = String(s.dropFirst(prefix.count))
            break
        }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func extractURL(from text: String) -> URL? {
        guard let range = text.range(of: #"https?://\S+"#, options: .regularExpression) else { return nil }
        let raw = String(text[range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,);]"))
        return URL(string: raw)
    }

    private static func parsePostLine(_ raw: String) -> GrokSummaryPost? {
        guard !raw.isEmpty else { return nil }
        var rest = raw
        var url: URL?
        if let range = rest.range(of: #"https?://\S+"#, options: .regularExpression) {
            let rawURL = String(rest[range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,);]"))
            url = URL(string: rawURL)
            rest.removeSubrange(range)
            rest = rest.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        var handle = ""
        var timestamp = ""
        var gist = rest

        if rest.hasPrefix("@"), let colon = rest.firstIndex(of: ":") {
            let meta = String(rest[..<colon]).trimmingCharacters(in: .whitespaces)
            let after = String(rest[rest.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            // Handle timestamps containing ':' (e.g. "@handle, 5 Dec 01:19: gist text").
            if let timeColon = rest.range(of: #":\s+"#, options: .regularExpression) {
                let fullMeta = String(rest[..<timeColon.lowerBound]).trimmingCharacters(in: .whitespaces)
                gist = String(rest[timeColon.upperBound...]).trimmingCharacters(in: .whitespaces)
                if let comma = fullMeta.firstIndex(of: ",") {
                    handle = String(fullMeta[..<comma]).trimmingCharacters(in: .whitespaces)
                    timestamp = String(fullMeta[fullMeta.index(after: comma)...]).trimmingCharacters(in: .whitespaces)
                } else {
                    handle = fullMeta
                }
            } else {
                handle = meta
                gist = after
            }
        } else if let u = url, let extracted = handleFromXURL(u) {
            handle = "@" + extracted
        }

        guard !gist.isEmpty || !handle.isEmpty else { return nil }
        return GrokSummaryPost(handle: handle, timestamp: timestamp, gist: gist, url: url)
    }

    private static func handleFromXURL(_ url: URL) -> String? {
        let host = (url.host() ?? "").lowercased()
        guard host == "x.com" || host == "www.x.com" || host == "twitter.com" || host == "www.twitter.com" else { return nil }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard let first = parts.first, !first.isEmpty, first != "i" else { return nil }
        return first
    }
}

struct GrokSummaryBodyView: View {
    @Environment(\.apPalette) private var p
    var document: GrokSummaryDocument
    /// Inside Ask: smaller type, closer spacing, at most three key points.
    var compact = false
    var onOpen: (URL) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 12 : 20) {
            if let lead = document.leadSummary, !lead.isEmpty {
                Text(lead)
                    .font(.system(size: compact ? 13.5 : 14.5))
                    .foregroundStyle(p.text)
                    .lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }

            if !document.keyPoints.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    sectionHeader("Key takeaways", symbol: "sparkles")
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(document.keyPoints.prefix(compact ? 3 : 5).enumerated()), id: \.offset) { _, point in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Circle()
                                    .fill(p.voice.opacity(0.85))
                                    .frame(width: 5, height: 5)
                                    .offset(y: -2)
                                Text(point)
                                    .font(.system(size: compact ? 13 : 14))
                                    .foregroundStyle(p.ink)
                                    .lineSpacing(3)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .textSelection(.enabled)
                            }
                        }
                    }
                    .padding(compact ? 10 : 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).fill(p.card))
                    .overlay(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).strokeBorder(p.line, lineWidth: 1))
                }
            }

            if !document.posts.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    sectionHeader("Notable posts on X", symbol: "bubble.left.and.text.bubble.right")
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(document.posts) { post in
                            if let x = post.x, x.kind != .post || !x.images.isEmpty || !compact {
                                // The shared X card: replies on a rail, quotes inset, pictures described, Grok's words.
                                XPostCard(post: x, now: Date(), showEmbed: !compact, onOpen: onOpen)
                            } else {
                                GrokPostCard(post: post, compact: compact, onOpen: onOpen)
                            }
                        }
                    }
                }
            }

            if !document.sources.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    sectionHeader("Web sources", symbol: "globe")
                    FlowRow(spacing: 6) {
                        ForEach(document.sources, id: \.self) { url in
                            Button { onOpen(url) } label: {
                                HStack(spacing: 4) {
                                    Text(url.host()?.replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression) ?? url.absoluteString)
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(p.text)
                                    Image(systemName: "arrow.up.right")
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(p.dim)
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(Capsule().fill(p.card))
                                .overlay(Capsule().strokeBorder(p.line, lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                            .apHelp(url.absoluteString)
                        }
                    }
                }
            }

            if !compact, let footer = document.footer, !footer.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "info.circle")
                        .font(.system(size: 11))
                        .foregroundStyle(p.faint)
                    Text(footer)
                        .font(.system(size: 11.5))
                        .foregroundStyle(p.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 2)
            }
        }
        .frame(maxWidth: 680, alignment: .leading)
    }

    private func sectionHeader(_ title: String, symbol: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: symbol)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(p.voice)
            Text(title.uppercased())
                .font(.system(size: 11, weight: .semibold))
                .tracking(0.6)
                .foregroundStyle(p.dim)
        }
    }
}

private struct GrokPostCard: View {
    @Environment(\.apPalette) private var p
    var post: GrokSummaryPost
    var compact = false
    var onOpen: (URL) -> Void
    @State private var hover = false

    var body: some View {
        let content = VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if !post.handle.isEmpty {
                    Text(post.handle)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(p.ink)
                }
                if !post.timestamp.isEmpty {
                    Text("·")
                        .foregroundStyle(p.faint)
                    Text(post.timestamp)
                        .font(.system(size: 12))
                        .foregroundStyle(p.faint)
                }
                Spacer(minLength: 8)
                if post.url != nil {
                    HStack(spacing: 3) {
                        Text("Open on X")
                            .font(.system(size: 11.5, weight: .medium))
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 10, weight: .semibold))
                    }
                    .foregroundStyle(hover ? p.voice : p.dim)
                }
            }
            if !post.gist.isEmpty {
                Text(post.gist)
                    .font(.system(size: compact ? 12.5 : 13.5))
                    .foregroundStyle(p.text)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, compact ? 11 : 14)
        .padding(.vertical, compact ? 8 : 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous).fill(hover ? p.card2 : p.card))
        .overlay(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous)
            .strokeBorder(hover && post.url != nil ? p.voice.opacity(0.45) : p.line, lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: APRadius.card, style: .continuous))

        if let url = post.url {
            Button { onOpen(url) } label: { content }
                .buttonStyle(.plain)
                .onHover { hover = $0 }
                .apHelp("Open \(post.handle.isEmpty ? "post" : "\(post.handle)'s post") on x.com")
        } else {
            content
        }
    }
}

/// Ask's live X search: "Searching X…", then Grok's synthesis and the post cards (each opens on x.com), or why not.
struct GrokXResultView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.openURL) private var openURL
    var state: GrokXState
    var openSettings: (() -> Void)?

    var body: some View {
        switch state {
        case .working:
            HStack(spacing: 8) {
                WorkingDots()
                Text("Searching X…").font(APType.meta).foregroundStyle(p.dim)
            }
        case .done(.found(let r)):
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "at").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.faint)
                    Text("On X, via Grok").font(APType.chip).foregroundStyle(p.dim)
                    if r.posts.isEmpty { Text("· no posts found").font(APType.chip).foregroundStyle(p.faint) }
                }
                .help(GrokResearchItem.footer)
                GrokSummaryBodyView(document: GrokSummaryDocument(r), compact: true) { openURL($0) }
            }
        case .done(.unavailable(let why)), .done(.failed(let why)):
            HStack(spacing: 10) {
                Text(why).font(APType.meta).foregroundStyle(p.dim).fixedSize(horizontal: false, vertical: true)
                if case .done(.unavailable) = state, let openSettings { PillButton("Open Settings", compact: true, action: openSettings) }
            }
        }
    }
}
