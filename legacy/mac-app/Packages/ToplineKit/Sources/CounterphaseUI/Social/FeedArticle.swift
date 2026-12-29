// A feed article typeset (3 December 2026): the blocks ArticleExtract read from the item's HTML, drawn with the
// reading style (typeface, size, line height). Paragraphs are spaced, headings stand out, lists are indented with
// their markers hanging, block quotes have a rule at the left and an inset, code sits on a tinted panel, footnote
// markers are raised and the notes are set small at the end, images sit at the column's width (never wider than they
// are). Links (3 December 2026) open where Settings → Reading says (the in-app browser by default), ⌘-click opens the
// browser, hovering a paragraph names where its links go, and right-click offers Open here, Open in browser and Copy
// link for each (ReaderLinks.swift). Only SwiftUI text and pictures: no web view, nothing runs.

#if os(macOS)
import AppKit
import SwiftUI
import CounterphaseMail
import CounterphaseCore

struct ArticleBodyView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    @Environment(\.inlineDateQuickAdd) private var dateQuickAdd
    var document: ArticleDocument
    var style: ReadingStyle
    /// The picture the reader already shows above the text: its first copy in the article is left out.
    var leadImage: URL?
    /// Dates ahead in the text become quiet links offering Add to Calendar and Add to Reminders (8 December 2026); nil
    /// leaves the text as it is.
    var dates: InlineDateSource? = nil
    /// A link clicked (with or without ⌘) or chosen from a paragraph's menu; the owner decides where it opens.
    var open: @MainActor (URL, ReaderLinkIntent) -> Void

    var body: some View {
        let segs = segments(shown)
        // Lazy in the window: a long article lays out only the blocks in sight (each block is still one Text, so
        // selection and VoiceOver order are as before).
        MaybeLazyVStack(lazy: !staticRendering) {
            ForEach(Array(segs.enumerated()), id: \.offset) { n, segment in
                Group {
                    if segment.quote {
                        HStack(alignment: .top, spacing: 0) {
                            RoundedRectangle(cornerRadius: 1.5).fill(p.voiceLine).frame(width: 3)
                            VStack(alignment: .leading, spacing: 0) {
                                ForEach(Array(segment.blocks.enumerated()), id: \.offset) { i, b in
                                    block(b).padding(.top, i == 0 ? 0 : gap(b, after: segment.blocks[i - 1]))
                                        .padding(.leading, CGFloat(max(0, b.quote - 1)) * style.size)
                                }
                            }
                            .padding(.leading, style.size * 0.9)
                            .foregroundStyle(p.dim)
                        }
                        .padding(.leading, 2)
                    } else {
                        block(segment.blocks[0])
                    }
                }
                .padding(.top, n == 0 ? 0 : gap(segment.blocks[0], after: segs[n - 1].blocks.last!))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.openURL, OpenURLAction { url in
            if InlineDateLink.isDateLink(url) {
                if let link = InlineDateLink(url: url), let dates {
                    InlineDatePopover.show(link, source: dates, palette: p, quickAdd: dateQuickAdd?.model())
                }
                return .handled
            }
            open(url, .click(command: NSApp.currentEvent?.modifierFlags.contains(.command) ?? false))
            return .handled
        })
    }

    /// The blocks less the lead picture's first copy.
    private var shown: [ArticleBlock] { Self.withoutLead(document.blocks, lead: leadImage) }

    /// The same picture at another size counts as the lead: the article's `srcset` often picks a wider copy than the
    /// feed's (owner, 4 December 2026: "feed items show pictures twice").
    static func withoutLead(_ blocks: [ArticleBlock], lead leadImage: URL?) -> [ArticleBlock] {
        guard let leadImage, let lead = PictureKey.of(FeedIcons.https(leadImage).absoluteString) else { return blocks }
        var out = blocks
        if let i = out.firstIndex(where: { if case .image(let img) = $0.kind { PictureKey.of(img.src) == lead } else { false } }) {
            out.remove(at: i)
            if i < out.count, out[i].kind == .caption { out.remove(at: i) }
        }
        return out
    }

    struct Segment { var quote: Bool; var blocks: [ArticleBlock] }

    /// Runs of quoted blocks drawn as one quote; every other block alone.
    func segments(_ blocks: [ArticleBlock]) -> [Segment] {
        var out: [Segment] = []
        for b in blocks {
            if b.quote > 0, let last = out.last, last.quote { out[out.count - 1].blocks.append(b) }
            else { out.append(Segment(quote: b.quote > 0, blocks: [b])) }
        }
        return out
    }

    /// The space above a block, from what it follows.
    func gap(_ b: ArticleBlock, after prev: ArticleBlock) -> CGFloat {
        let s = style.size
        switch (b.kind, prev.kind) {
        case (.heading, _): return s * 1.5
        case (_, .heading): return s * 0.55
        case (.listItem, .listItem): return s * 0.4
        case (.paragraph, .listItem) where b.depth > 0: return s * 0.4
        case (.footnote, .footnote), (.footnote, .rule): return s * 0.45
        case (.caption, .image): return s * 0.45
        case (.rule, _), (_, .rule): return s * 1.3
        default: return s * 0.9
        }
    }

    // MARK: Blocks

    @ViewBuilder func block(_ b: ArticleBlock) -> some View {
        let s = style.size
        switch b.kind {
        case .paragraph:
            text(b.runs, scale: 1).padding(.leading, b.depth > 0 ? listIndent(b.depth) + marker : 0)
        case .heading(let level):
            let scale: CGFloat = level <= 1 ? 1.5 : level == 2 ? 1.32 : level == 3 ? 1.16 : 1.04
            text(b.runs, scale: scale, weight: .semibold, color: p.ink, lineSpacing: style.lineSpacing * 0.5)
                .accessibilityAddTraits(.isHeader)
        case .listItem(let ordered, let index):
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(ordered ? "\(index)." : "•")
                    .font(style.font(scale: ordered ? 0.94 : 1).monospacedDigit()).foregroundStyle(p.dim)
                    .frame(width: marker - s * 0.45, alignment: .trailing)
                    .padding(.trailing, s * 0.45)
                text(b.runs, scale: 1)
            }
            .padding(.leading, listIndent(b.depth))
        case .code:
            Text(b.plain)
                .font(.system(size: s * 0.82, design: .monospaced)).foregroundStyle(p.text).lineSpacing(s * 0.2)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.vertical, 11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(p.line))
        case .image(let image):
            ArticleImageView(image: image, maxWidth: style.measure)
        case .caption:
            text(b.runs, scale: 0.8, color: p.dim, lineSpacing: style.lineSpacing * 0.6)
        case .rule:
            HStack { Spacer(); Rectangle().fill(p.line).frame(width: s * 4, height: 1); Spacer() }
        case .footnote(let n):
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(n > 0 ? "\(n)" : "").font(style.font(scale: 0.72, weight: .semibold).monospacedDigit()).foregroundStyle(p.faint)
                    .frame(width: marker - s * 0.45, alignment: .trailing)
                    .padding(.trailing, s * 0.45)
                text(b.runs, scale: 0.84, color: p.dim, lineSpacing: style.lineSpacing * 0.7)
            }
        }
    }

    /// The hanging marker's width (bullet, number or footnote number).
    private var marker: CGFloat { style.size * 1.6 }
    private func listIndent(_ depth: Int) -> CGFloat { CGFloat(max(0, depth - 1)) * style.size * 1.6 }

    private func text(_ runs: [ArticleRun], scale: CGFloat, weight: Font.Weight = .regular, color: Color? = nil,
                      lineSpacing: CGFloat? = nil) -> some View {
        let links = ArticleText.links(runs)
        var attributed = ArticleText.attributed(runs, style: style, scale: scale, weight: weight, link: p.world, codeBackground: p.card2)
        if let dates, !staticRendering { ArticleText.linkDates(&attributed, runs: runs, sent: dates.sent, tint: p.voice) }
        return Text(attributed)
            .font(style.font(scale: scale, weight: weight))
            .foregroundStyle(color ?? p.text)
            .lineSpacing(lineSpacing ?? style.lineSpacing)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(ArticleLinkMenu(links: links, open: open))
    }
}

/// A paragraph with links: hovering it names where they go; right-click offers Open here, Open in browser and Copy
/// link (one section per link when there are several). A paragraph without links keeps the text's own menu.
struct ArticleLinkMenu: ViewModifier {
    var links: [URL]
    var open: @MainActor (URL, ReaderLinkIntent) -> Void

    func body(content: Content) -> some View {
        if links.isEmpty {
            content
        } else {
            content
                .help(ReaderLinks.hoverLine(links) ?? "")
                .contextMenu {
                    ForEach(links, id: \.self) { url in
                        if links.count == 1 {
                            items(url)
                        } else {
                            Section(ReaderLinks.host(url)) { items(url) }
                        }
                    }
                }
        }
    }

    @ViewBuilder private func items(_ url: URL) -> some View {
        if url.scheme?.lowercased() == "mailto" {
            Button("Write an email") { open(url, .browser) }
        } else {
            Button("Open here") { open(url, .here) }
            Button("Open in browser") { open(url, .browser) }
        }
        Button("Copy link") { open(url, .copy) }
    }
}

/// Inline marks to an attributed string. Pure enough to test: fonts, offsets and links per run.
enum ArticleText {
    /// The distinct links in a run of text, in order.
    static func links(_ runs: [ArticleRun]) -> [URL] {
        var out: [URL] = []
        for r in runs { if let u = r.link, !out.contains(u) { out.append(u) } }
        return out
    }

    static func attributed(_ runs: [ArticleRun], style: ReadingStyle, scale: CGFloat = 1, weight: Font.Weight = .regular,
                           link: Color, codeBackground: Color) -> AttributedString {
        var out = AttributedString()
        let size = style.size * scale
        for r in runs {
            var a = AttributedString(r.text)
            var font: Font
            if r.code {
                font = .system(size: size * 0.88, weight: r.bold ? .semibold : .regular, design: .monospaced)
                a.backgroundColor = codeBackground
            } else {
                font = .system(size: r.superscript ? size * 0.66 : size, weight: r.bold ? .semibold : weight, design: style.face.design)
            }
            if r.italic { font = font.italic() }
            if r.superscript {
                if r.code { font = .system(size: size * 0.6, design: .monospaced) }
                a.baselineOffset = size * 0.36
            }
            a.font = font
            if r.strike { a.strikethroughStyle = .single }
            if let url = r.link {
                a.link = url
                a.foregroundColor = link
            }
            out += a
        }
        return out
    }

    /// The dates ahead in a block's text as quiet links (`counterphase-date:`), with a dotted underline in `tint`.
    /// Never inside a link or inline code. Found once per text and day (`InlineDateCache`).
    @MainActor static func linkDates(_ out: inout AttributedString, runs: [ArticleRun], sent: Date?, tint: Color, now: Date = Date()) {
        let plain = runs.map(\.text).joined()
        let dates = InlineDateCache.dates(in: plain, sent: sent, now: now)
        guard !dates.isEmpty else { return }
        // Each run's UTF-16 span, to keep dates out of links and code.
        var spans: [(range: NSRange, plainText: Bool)] = []
        var at = 0
        for r in runs {
            let n = r.text.utf16.count
            spans.append((NSRange(location: at, length: n), r.link == nil && !r.code))
            at += n
        }
        let utf16 = plain.utf16
        for d in dates {
            guard spans.allSatisfy({ NSIntersectionRange($0.range, d.range).length == 0 || $0.plainText }),
                  let lo = utf16.index(utf16.startIndex, offsetBy: d.range.location, limitedBy: utf16.endIndex),
                  let hi = utf16.index(lo, offsetBy: d.range.length, limitedBy: utf16.endIndex),
                  case let chars = out.characters, plain.count == chars.count else { continue }
            let from = plain.distance(from: plain.startIndex, to: lo), length = plain.distance(from: lo, to: hi)
            guard length > 0 else { continue }
            let a = chars.index(chars.startIndex, offsetBy: from), b = chars.index(a, offsetBy: length)
            out[a..<b].link = d.link.url
            out[a..<b].underlineStyle = Text.LineStyle(pattern: .dot, color: tint.opacity(0.75))
            out[a..<b].foregroundColor = tint
        }
    }
}

/// Dates found per text, kept for the day so a re-drawn article does not run the detector again. Main actor only.
@MainActor enum InlineDateCache {
    private static var cache: [String: [InlineDate]] = [:]
    static let capacity = 600

    static func dates(in text: String, sent: Date?, now: Date) -> [InlineDate] {
        guard text.contains(where: { $0.isNumber || $0.isLetter }) else { return [] }
        let key = "\(Int(now.timeIntervalSince1970 / 3600))|\(sent.map { Int($0.timeIntervalSince1970) } ?? 0)|" + text
        if let hit = cache[key] { return hit }
        let found = InlineDateDetector.detect(in: text, now: now, sent: sent)
        if cache.count >= capacity { cache.removeAll(keepingCapacity: true) }
        cache[key] = found
        return found
    }
}

/// An image in the article: the column's width or its own, whichever is smaller, at its own shape, never taller than
/// 700 pt. Remote pictures come through the feed picture store (https, no cookies, size caps, the picture's other
/// addresses in turn); `data:` ones are decoded here. Never an empty box (7 December 2026): while it loads the frame
/// says so after a moment, and one that cannot be had shrinks to a line with Try again.
struct ArticleImageView: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var image: ReaderImage
    var maxWidth: CGFloat
    @State private var loaded: NSImage?
    @State private var phase: ArticleImagePhase
    @State private var attempt = 0

    nonisolated static let pixels = 1400
    static let maxHeight: CGFloat = 700
    /// The loading line appears only when a picture takes longer than this (most arrive before).
    static let quietLoad: Duration = .milliseconds(900)

    init(image: ReaderImage, maxWidth: CGFloat) {
        self.image = image; self.maxWidth = maxWidth
        // Only what is cached: a `data:` picture is decoded off the main actor in `.task` (snapshots decode in place).
        let cached = image.url.flatMap { FeedImageStore.shared.cached($0, pixels: Self.pixels) }
        _loaded = State(initialValue: cached)
        let failed = cached == nil && image.url.map { FeedImageStore.shared.hasFailed($0) } == true
        _phase = State(initialValue: cached != nil ? .ready : failed ? .failed : .waiting)
    }

    var body: some View {
        let loaded = loaded ?? (staticRendering ? Self.inline(image) : nil)
        Group {
            if phase == .failed && loaded == nil {
                failedLine
            } else {
                picture(loaded)
            }
        }
        .task(id: "\(image.src)#\(attempt)") {
            guard !staticRendering, self.loaded == nil else { return }
            if Self.isInline(image) {
                let src = image.src
                let cg = await Task.detached(priority: .userInitiated) { Self.decodeInline(src) }.value
                if let cg { self.loaded = NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height)); phase = .ready }
                else { phase = .failed }
                return
            }
            guard let url = image.url else { phase = .failed; return }
            if phase != .failed { phase = .waiting }
            let slow = Task { @MainActor in
                try? await Task.sleep(for: Self.quietLoad)
                if !Task.isCancelled, phase == .waiting { phase = .loading }
            }
            let got = await FeedImageStore.shared.load(url, fallbacks: image.urls.dropFirst().map { $0 }, pixels: Self.pixels)
            slow.cancel()
            guard !Task.isCancelled else { return }
            if let got { self.loaded = got; phase = .ready } else { phase = .failed }
        }
    }

    private func picture(_ loaded: NSImage?) -> some View {
        let aspect: CGFloat = loaded.map { $0.size.width / max(1, $0.size.height) } ?? image.aspect.map { CGFloat($0) } ?? 16.0 / 9.0
        let natural: CGFloat = image.width > 0 ? CGFloat(image.width) : (loaded.map { $0.size.width / 2 } ?? maxWidth)
        let width = min(maxWidth, natural, Self.maxHeight * aspect)
        return Color.clear
            .aspectRatio(aspect, contentMode: .fit)
            .frame(maxWidth: width)
            .overlay {
                if let loaded {
                    Image(nsImage: loaded).resizable().interpolation(.high).aspectRatio(contentMode: .fill)
                } else {
                    ZStack {
                        p.card2
                        if phase == .loading {
                            HStack(spacing: 7) {
                                ProgressView().controlSize(.small)
                                Text(ArticleImagePhase.loadingLine).font(.system(size: 12)).foregroundStyle(p.faint)
                            }
                            .transition(.opacity)
                        }
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement()
            .accessibilityLabel(Text(image.alt.isEmpty ? "Picture" : image.alt))
            .accessibilityValue(Text(loaded == nil && phase == .loading ? ArticleImagePhase.loadingLine : ""))
    }

    /// A picture that could not be had: one quiet line, its description when it has one, and Try again.
    private var failedLine: some View {
        HStack(spacing: 8) {
            Image(systemName: "photo").font(.system(size: 12)).foregroundStyle(p.faint)
            Text(ArticleImagePhase.failedLine(alt: image.alt)).font(.system(size: 12)).foregroundStyle(p.faint)
                .lineLimit(1).truncationMode(.tail)
            if image.url != nil, !staticRendering {
                Button(ArticleImagePhase.retry) {
                    if let url = image.url { FeedImageStore.shared.forget(url) }
                    phase = .waiting
                    attempt += 1
                }
                .buttonStyle(.plain).font(.system(size: 12, weight: .medium)).foregroundStyle(p.world)
                .apHelp("Ask the website for this picture again")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(p.card2))
        .apHelp(image.url?.host.map { "The picture from \($0) didn't arrive" } ?? "The picture couldn't be read")
        .accessibilityElement(children: .combine)
    }

    static func isInline(_ image: ReaderImage) -> Bool { image.src.hasPrefix("data:") }

    /// A `data:` picture, decoded at the reader's size.
    static func inline(_ image: ReaderImage) -> NSImage? {
        guard let cg = decodeInline(image.src) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }

    /// The decoding alone, for any thread.
    nonisolated static func decodeInline(_ src: String) -> CGImage? {
        guard src.hasPrefix("data:"), let comma = src.firstIndex(of: ","), src[..<comma].contains(";base64"),
              let data = Data(base64Encoded: String(src[src.index(after: comma)...])) else { return nil }
        return FeedIcons.decode(data, maxPixels: pixels)
    }
}
/// Where an article picture stands, and the words its frame shows.
enum ArticleImagePhase: Equatable {
    /// Asked for; the frame is quiet for the first moment.
    case waiting
    /// Still coming after that moment: the frame says so.
    case loading
    case ready
    case failed

    static let loadingLine = "Loading picture…"
    static let retry = "Try again"
    static func failedLine(alt: String) -> String {
        let a = alt.trimmingCharacters(in: .whitespacesAndNewlines)
        return a.isEmpty ? "Picture didn't load" : "Picture didn't load · " + a
    }
}

/// One picture whatever its size: host and path, lower-cased, without the query, the extension, and the size marks
/// image servers add (WordPress "-864x530", "-scaled", "@2x", a "/1200/" or "/w_800/" segment).
enum PictureKey {
    static func of(_ src: String) -> String? {
        guard let url = URL(string: src), let host = url.host?.lowercased() else { return nil }
        var path = url.path.lowercased()
        if let dot = path.range(of: ".", options: .backwards), !path[dot.upperBound...].contains("/") { path = String(path[..<dot.lowerBound]) }
        let marks = [#"-\d{2,5}x\d{2,5}$"#, #"-scaled(-e\d+)?$"#, #"-e\d{9,}$"#, #"@\dx$"#,
                     #"/(w|h|c|q|f)_[a-z0-9_,]+(?=/)"#, #"/\d{2,5}(x\d{2,5})?(?=/)"#]
        for _ in 0..<3 {
            for m in marks { path = path.replacingOccurrences(of: m, with: "", options: .regularExpression) }
        }
        return host.replacingOccurrences(of: "www.", with: "") + path
    }
}
#endif

