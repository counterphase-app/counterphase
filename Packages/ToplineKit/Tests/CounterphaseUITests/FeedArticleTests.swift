// Typeset feed text (3 December 2026): the feed's markup kept through the store and read only for the open item, the
// reading style kept for the app, and a long invented article drawn in light and dark at two sizes (PNGs with
// COUNTERPHASE_FEEDS_SNAPSHOTS). No network: the article's picture is a data: image made here.

import Testing
import Foundation
import AppKit
import SwiftUI
import CounterphaseCore
import CounterphaseStore
import CounterphaseMail
@testable import CounterphaseUI

private let now = Date(timeIntervalSince1970: 1_796_137_200)

@MainActor @Suite struct FeedArticleTests {
    static func suite() throws -> UserDefaults { try #require(UserDefaults(suiteName: "FeedArticleTests.\(UUID().uuidString)")) }

    // MARK: Storage

    @Test func markupIsKeptAndReadForTheOpenItemOnly() throws {
        let rss = """
            <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>Notes</title>
            <item><guid>a</guid><title>Hands on</title><link>https://notes.example.org/a</link>
            <description>Short summary.</description>
            <content:encoded><![CDATA[<p>First.</p><p>Second, with <em>marks</em>.</p>]]></content:encoded></item>
            <item><guid>b</guid><title>Plain</title><link>https://notes.example.org/b</link><description>Just text.</description></item>
            </channel></rss>
            """
        let feed = try FeedParser.parse(Data(rss.utf8))
        #expect(feed.entries[0].html == "<p>First.</p><p>Second, with <em>marks</em>.</p>")
        #expect(feed.entries[1].html == nil, "a plain description is not markup")
        let store = try CounterphaseStore.inMemory()
        let feeds = FeedStore(store.db)
        let id = try feeds.add(URL(string: "https://notes.example.org/feed")!, kind: .blog, title: "Notes", now: now)
        try feeds.record(feed, feedID: id, now: now)
        let items = try feeds.items()
        let a = try #require(items.first { $0.title == "Hands on" })
        let b = try #require(items.first { $0.title == "Plain" })
        #expect(try feeds.html(a.id) == feed.entries[0].html && (try feeds.html(b.id)) == nil)

        let m = SocialModel(items: items, feeds: 1, now: { now })
        var reads = 0
        m.articleHTML = { reads += 1; return try? feeds.html($0) ?? nil }
        #expect(m.article(for: a).blocks.map(\.plain) == ["First.", "Second, with marks."])
        _ = m.article(for: a)
        #expect(reads == 1, "kept after the first read")
        #expect(m.article(for: b).blocks.map(\.plain) == ["Just text."], "no markup: the plain text in paragraphs")
    }

    // MARK: Reading style

    @Test func readingStylePersistsForTheApp() throws {
        let defaults = try Self.suite()
        let store = ReadingStyleStore(defaults: defaults)
        #expect(store.style == ReadingStyle())
        store.style.face = .serif
        store.style.grow(); store.style.grow()
        store.style.spacing = .relaxed
        store.style.width = .narrow
        store.style.theme = .sepia
        let again = ReadingStyleStore(defaults: defaults)
        #expect(again.style == ReadingStyle(face: .serif, size: ReadingStyle.defaultSize + 2, spacing: .relaxed, width: .narrow, theme: .sepia))
        for _ in 0..<40 { again.style.shrink() }
        #expect(again.style.size == ReadingStyle.sizes.lowerBound && !again.style.canShrink)
        for _ in 0..<40 { again.style.grow() }
        #expect(again.style.size == ReadingStyle.sizes.upperBound && !again.style.canGrow)
    }

    @Test func measureAndLineHeight() {
        let s = ReadingStyle()
        // About 70 characters a line: 38 ems at 17 pt.
        #expect(s.measure == 646)
        #expect(abs(s.lineSpacing - 17 * 0.3) < 0.001, "line height 1.5")
        #expect(ReadingStyle(width: .narrow).measure < s.measure && s.measure < ReadingStyle(width: .wide).measure)
        #expect(ReadingStyle(size: 13, width: .narrow).measure == 420, "never narrower than 420 pt")
    }

    @Test func inlineMarksBecomeAttributes() {
        let runs = [ArticleRun("See "), ArticleRun("this", link: URL(string: "https://notes.example.org")), ArticleRun("1", superscript: true),
                    ArticleRun("code", code: true)]
        let a = ArticleText.attributed(runs, style: ReadingStyle(), link: .pink, codeBackground: .gray)
        let parts = a.runs.map { (String(a[$0.range].characters), $0.link, $0.baselineOffset) }
        #expect(parts.map(\.0) == ["See ", "this", "1", "code"])
        #expect(parts[1].1?.absoluteString == "https://notes.example.org")
        #expect((parts[2].2 ?? 0) > 0, "footnote markers are raised")
    }

    // MARK: Snapshots

    @Test(arguments: [ColorScheme.light, .dark])
    func longArticle(_ scheme: ColorScheme) throws {
        for (size, name) in [(ReadingStyle.defaultSize, "article"), (CGFloat(22), "article-large")] {
            let (m, _) = try Self.model(style: ReadingStyle(size: size))
            try render(name, scheme: scheme, size: CGSize(width: 900, height: 2400), FeedReaderPane(model: m))
        }
        let (serif, _) = try Self.model(style: ReadingStyle(face: .serif, size: 18, spacing: .relaxed, width: .narrow, theme: .sepia))
        try render("article-sepia", scheme: scheme, size: CGSize(width: 900, height: 1400), FeedReaderPane(model: serif))
        let (narrow, _) = try Self.model(style: ReadingStyle())
        try render("article-pane", scheme: scheme, size: CGSize(width: 1400, height: 1000), SocialTab(model: narrow))
    }

    static func model(style: ReadingStyle) throws -> (SocialModel, SocialItem) {
        var item = SocialItem(id: 1, feedID: 1, creator: "Rowan Vale", title: "Hands on with the folding tablet",
                              link: URL(string: "https://notes.example.org/2026/12/hands-on/"), published: now,
                              text: String(repeating: "Plain text of the article. ", count: 60), kind: .blog,
                              gist: "A week with a folding tablet: lighter, quieter, and its keyboard finally folds flat.")
        item.sourceTitle = "Field Notes"
        let m = SocialModel(items: [item], feeds: 1, now: { now })
        m.readingStyle = ReadingStyleStore(defaults: try suite())
        m.readingStyle.style = style
        let html = Self.article
        m.articleHTML = { _ in html }
        m.select("i:1")
        return (m, item)
    }

    static let article: String = {
        """
        <p>I spent a week with the new folding tablet before the <a href="/briefing">briefing session</a>.<sup id="fnref:1"><a href="#fn:1" class="footnote-ref">1</a></sup> It is <em>lighter</em> than last year&rsquo;s model, <strong>much</strong> quieter under load, and the hinge no longer creaks when it opens on a train table.</p>
        <p>The second paragraph stands apart from the first, with space between them, the way a printed page sets them. Lines stay a comfortable length whatever the window&rsquo;s width, so the eye finds the next line without hunting.</p>
        <h2>What changed</h2>
        <ul><li>The keyboard folds flat against the back<ul><li>and the <code>fn</code> row is back</li><li>with real travel</li></ul></li>
        <li>The case is new, and lighter than it looks</li></ul>
        <ol><li>Open it.</li><li>Fold it.<p>Then fold it back, and it wakes where you left off.</p></li></ol>
        <blockquote><p>We wanted it to disappear into whatever you are doing.</p><p>And mostly, it does.</p></blockquote>
        <p>Battery life held up: two long days of writing, a film on the second evening, and 31% left.<sup><a href="#fn:2" class="footnote-ref">2</a></sup></p>
        <figure><img src="\(picture)" width="1200" height="675" alt="The tablet folded on a desk"><figcaption>Folded, on the desk where I wrote this.</figcaption></figure>
        <h3>Settings worth changing</h3>
        <pre><code>defaults write com.example.tablet FoldSleep -bool false
        defaults write com.example.tablet Haptics -int 2</code></pre>
        <p>That is all. The rest is fine as it comes.</p>
        <div class="footnotes"><hr><ol>
        <li id="fn:1"><p>The session was on Tuesday, in a room with too few chairs.&#160;<a href="#fnref:1" class="footnote-backref">&#8617;</a></p></li>
        <li id="fn:2"><p>Brightness at half, with the radios on.&#160;<a href="#fnref:2" class="footnote-backref">&#8617;</a></p></li>
        </ol></div>
        """
    }()

    /// A made-up 16:9 picture as a data: URI.
    static let picture: String = {
        let image = NSImage(size: NSSize(width: 640, height: 360))
        image.lockFocus()
        NSColor(calibratedRed: 0.36, green: 0.55, blue: 0.42, alpha: 1).setFill()
        NSRect(x: 0, y: 0, width: 640, height: 360).fill()
        NSColor(calibratedRed: 0.95, green: 0.78, blue: 0.35, alpha: 1).setFill()
        NSRect(x: 80, y: 70, width: 220, height: 160).fill()
        image.unlockFocus()
        let png = NSBitmapImageRep(data: image.tiffRepresentation!)!.representation(using: .png, properties: [:])!
        return "data:image/png;base64," + png.base64EncodedString()
    }()

    func render(_ name: String, scheme: ColorScheme, size: CGSize, _ view: some View) throws {
        let content = view.counterphaseTheme().environment(\.colorScheme, scheme).environment(\.apStaticRendering, true)
            .frame(width: size.width, height: size.height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(size.width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_FEEDS_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("feeds-\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }
}
