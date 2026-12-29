// The Reading list's reader (3 December 2026): a saved item shows in full on the right in its source's reader, not in
// Focus; Focus is a choice (F, the pill). Kept text never carries HTML entities or a newsletter's invisible preheader
// padding. The action bar shows each pill once (one Share…). Synthetic data; no window, no web view.

import Foundation
import SwiftUI
import Testing
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReadingListReaderTests {
    /// A newsletter's preheader: the teaser, then padding so mail apps show nothing more (combining grapheme joiner,
    /// figure space, soft hyphen, zero-width non-joiner, zero-width space and byte-order mark).
    static let padding = String(repeating: "&#847; &#8199; &#173;&#847; ", count: 40) + "&zwnj;&#8203;&#xFEFF; "
    static let preheader = """
        <html><head><style>.p{display:none}</style></head><body>
        <div class="p">This week: slow habits that stick. \(padding)</div>
        <div>\(String(repeating: "&#847; &#8199; &#173;&#847; ", count: 20))</div>
        <h1>Issue 41: on patience</h1>
        <p>Small habits &amp; slow wins &mdash; why they last.</p>
        <p>Caf&eacute; notes, &#8220;quoted&#8221; and &hellip; more.</p>
        </body></html>
        """

    static let invisible: [Unicode.Scalar] = ["\u{034F}", "\u{2007}", "\u{00AD}", "\u{200B}", "\u{200C}", "\u{200D}", "\u{FEFF}"]

    static func clean(_ s: String) -> Bool {
        !s.contains("&#") && !s.contains("&zwnj;") && !s.contains("&amp;") && !s.unicodeScalars.contains { invisible.contains($0) }
    }

    // MARK: Decoding

    @Test func readableTextDecodesAndStripsPadding() {
        let raw = "Teaser line. " + Self.padding + "\n\n\n" + String(repeating: "\u{034F} \u{2007} \u{00AD}\u{034F}\n", count: 5) + "Body &amp; more"
        let text = ReadableText.clean(raw)
        #expect(text == "Teaser line.\n\nBody & more")
        #expect(Self.clean(text))
        // Joiners that mean something stay: an emoji sequence and a non-joiner between letters.
        #expect(ReadableText.clean("Coder 👩‍💻 here") == "Coder 👩‍💻 here")
        #expect(ReadableText.stripInvisible("می\u{200C}خواهم") == "می\u{200C}خواهم")
        #expect(ReadableText.clean("a&nbsp;b &copy; 2026 &#x2014; &rsquo;") == "a b © 2026 — \u{2019}")
        #expect(ReadableText.clean("No entities here.") == "No entities here.")
    }

    @Test func plainTextOfAPreheaderNewsletter() {
        let text = MessageBodyPolicy.plainText(Self.preheader)
        #expect(Self.clean(text))
        #expect(text.hasPrefix("This week: slow habits that stick."))
        #expect(text.contains("Small habits & slow wins — why they last."))
        #expect(text.contains("Café notes, \u{201C}quoted\u{201D} and … more."))
        #expect(!text.contains("\n\n\n") && !text.contains("  "))
    }

    @Test func aSavedNewsletterKeepsCleanText() {
        var m = MailItem(id: 41, mid: "<issue41@example.test>", from: "The Slow Letter", subject: "Issue 41: on patience", ts: 1_796_000_000,
                         category: .newsletter, snippet: "This week: slow habits that stick. \u{034F} \u{2007} \u{00AD}\u{034F}")
        let saved = SavedDraft.mail(m, html: Self.preheader)
        #expect(saved.kind == .newsletter && Self.clean(saved.text) && saved.text.contains("Small habits & slow wins"))
        // No body yet: the snippet, cleaned.
        m.snippet = "Teaser &#847; &#8199; &#173;&#847; &amp; more"
        let early = SavedDraft.mail(m, html: nil)
        #expect(early.text == "Teaser & more")
        // A feed item's text and gist, too.
        var feed = SocialItem(id: 7, feedID: 3, creator: "Jo", title: "On patience", link: nil, published: Date(timeIntervalSince1970: 1_796_000_000),
                              text: "Hello \u{034F}\u{2007}\u{00AD} &amp; welcome", kind: .newsletter)
        feed.gist = "A gist &#847; &amp; more"
        let kept = SavedDraft.feed(feed)
        #expect(kept.text == "Hello & welcome" && kept.gist == "A gist & more")
    }

    @Test func itemsKeptBeforeTheFixReadClean() throws {
        let m = try model()
        try seed(m, [SavedItem(ref: "feed:9:1", kind: .newsletter, title: "Old", source: "Letter", feedID: 9, feedItemID: 1,
                               text: "Teaser &#847; &#8199; &#173;&#847;\n\nThe body.", saved: Self.now, gist: "Gist &amp; more")])
        let item = try #require(m.saved.first)
        #expect(m.keptText(item) == "Teaser\n\nThe body.")
        let words = m.article(item).blocks.map(\.plain).joined(separator: " ")
        #expect(words == "Teaser The body." && Self.clean(words))
        #expect(ReadableText.clean(item.gist) == "Gist & more")
    }

    // MARK: The reader on the right

    static let now = Date(timeIntervalSince1970: 1_796_000_000)

    func model() throws -> ReadingListModel {
        let m = ReadingListModel(store: try CounterphaseStore.inMemory(), now: { Self.now })
        m.openURL = { _ in Issue.record("nothing should open a browser here") }
        return m
    }

    func seed(_ m: ReadingListModel, _ items: [SavedItem]) throws {
        for i in items { _ = try m.store.saveForLater(i, now: i.saved) }
        m.reload()
    }

    @Test func selectingShowsItHereAndFocusIsAChoice() throws {
        let m = try model()
        try seed(m, [SavedItem(ref: "feed:9:1", kind: .article, title: "Quiet software", source: "Weekly", feedID: 9, feedItemID: 1,
                               text: "Plain kept text.", saved: Self.now)])
        var focused: [Int64] = []
        m.openFocus = { focused.append($0.id) }
        let id = try #require(m.saved.first?.id)
        m.select(id)
        #expect(m.handle(.enter))
        #expect(focused.isEmpty && m.selectedID == id && m.saved.first?.opened != nil)
        #expect(m.handle(.char("f")) && focused == [id])
        #expect(FooterHints.hints(.init(tab: .saved, readerOpen: true)).contains { $0 == ("F", "focus") })
    }

    @Test func aFeedArticleIsTypesetFromTheFeedsMarkup() throws {
        let m = try model()
        try seed(m, [SavedItem(ref: "feed:9:2", kind: .article, title: "Field guide", source: "Weekly", url: URL(string: "https://example.test/a"),
                               feedID: 9, feedItemID: 2, text: "Kept plain text.", saved: Self.now)])
        let item = try #require(m.saved.first)
        m.feedArticleHTML = { $0 == 2 ? "<h2>Start</h2><p>From the <em>feed</em>&rsquo;s markup.</p>" : nil }
        let doc = m.article(item)
        #expect(doc.blocks.map(\.plain) == ["Start", "From the feed\u{2019}s markup."])
        #expect(SavedItemReader.typesets(item, model: m))
        // Dropped by the feed: the kept text.
        let other = try model()
        try seed(other, [item])
        #expect(other.article(try #require(other.saved.first)).blocks.map(\.plain) == ["Kept plain text."])
    }

    @Test func aSavedMailShowsItsBodyLoadedFromTheStore() async throws {
        let m = try model()
        try seed(m, [SavedItem(ref: "<m77@example.test>", kind: .newsletter, title: "Issue 41", source: "Letter", mailID: 77,
                               text: "Kept text.", saved: Self.now)])
        let item = try #require(m.saved.first)
        #expect(m.mailHTML(item) == nil && SavedItemReader.typesets(item, model: m))     // until it loads: the kept text
        var asked: [Int64] = []
        m.loadMailBody = { id in asked.append(id); return "<html><body><p>The whole issue.</p></body></html>" }
        await m.loadBody(item)
        #expect(asked == [77] && m.mailHTML(item)?.contains("The whole issue") == true)
        #expect(!SavedItemReader.typesets(item, model: m))                             // drawn as the Mail reader draws it
        await m.loadBody(item)
        #expect(asked == [77])                                                          // read once
        // Mail's own loaded copy comes first.
        let n = try model()
        try seed(n, [item])
        n.mailBody = { $0 == 77 ? "<p>From Mail</p>" : nil }
        #expect(n.mailHTML(try #require(n.saved.first)) == "<p>From Mail</p>")
    }

    @Test func theReaderRendersEachKind() throws {
        let shell = ShellModel.fixtures(tab: .saved)
        let list = shell.readingList
        let items = [
            SavedItem(ref: "feed:9:3", kind: .article, title: "Typeset", source: "Weekly", feedID: 9, feedItemID: 3,
                      text: "One.\n\nTwo &amp; three \u{034F}\u{2007}.", saved: Self.now),
            SavedItem(ref: "<m78@example.test>", kind: .newsletter, title: "Mail", source: "Letter", mailID: 78, text: "Kept.", saved: Self.now),
        ]
        for i in items { _ = try list.store.saveForLater(i, now: i.saved) }
        list.reload()
        list.mailBody = { $0 == 78 ? "<p>Body &#847; &#8199;</p>" : nil }
        for item in list.saved {
            list.select(item.id)
            let view = ReadingDetailPane(model: list).counterphaseTheme().environment(\.apStaticRendering, true)
                .frame(width: 800, height: 700)
            let renderer = ImageRenderer(content: view)
            #expect(renderer.cgImage != nil)
        }
    }

    // MARK: One of each pill

    func titles(_ bar: ReadingDetailActions.Bar) -> [String] { (bar.items + bar.counterphase + bar.extras).map(\.title) }

    @Test func theBarShowsShareOnceAndNoFocusDefault() throws {
        let m = try model()
        try seed(m, [SavedItem(ref: "<m5@example.test>", kind: .newsletter, title: "Letter", source: "Letter", url: URL(string: "https://example.test/l"),
                               mailID: 5, text: "Words.", saved: Self.now),
                     SavedItem(ref: "feed:9:6", kind: .video, title: "Canal", source: "History", url: URL(string: "https://www.youtube.com/watch?v=canal01"),
                               feedID: 9, feedItemID: 6, text: "", saved: Self.now)])
        m.openFocus = { _ in }
        m.saveToKnowledge = { _ in }
        let knowledge = KnowledgeActions(summarise: { _ in }, handOver: { _ in }, share: { _ in })
        let letter = try #require(m.saved.first { $0.kind == .newsletter })
        let bar = ReadingDetailActions.bar(letter, model: m, tint: .blue, knowledge: knowledge, taskApps: nil)
        let all = titles(bar)
        #expect(Set(all).count == all.count, "no pill twice: \(all)")
        #expect(all.filter { $0.hasPrefix("Share") } == ["Share…"])
        #expect(all.filter { $0 == "Save to knowledge" }.count == 1)
        #expect(bar.counterphase.map(\.title) == ["Summarise", "Focus", "Hand to agent"], "three named Counterphase verbs")
        #expect(bar.counterphase.first { $0.title == "Focus" }?.key == "F")
        #expect(!all.contains("Read in Focus") && !bar.items.contains { $0.key == "↩" })   // text is already open on the right
        #expect(bar.extras.map(\.title) == ["Open in browser", "Share…", "Save to knowledge", "Highlights"], "… then the wave menu")
        m.videoOpening = { .inApp }
        let video = try #require(m.saved.first { $0.kind == .video })
        let vbar = ReadingDetailActions.bar(video, model: m, tint: .blue, knowledge: knowledge, taskApps: nil)
        #expect(vbar.items.first?.title == "Watch here" && vbar.items.first?.key == "↩")
        #expect(!titles(vbar).contains("Focus"))                                          // nothing to read in Focus
        // A duplicate from anywhere is dropped, the first kept.
        let dup = ReadingDetailActions.unique(.init(items: [PillSpec("Share…") {}], counterphase: [PillSpec("Share…") {}], extras: []))
        #expect(dup.items.count == 1 && dup.counterphase.isEmpty)
    }

    @Test func mailBarsShowEachPillOnce() {
        let m = MailViewModel(items: MailFixtures.items, actions: PreviewMailActions(), clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        let knowledge = KnowledgeActions(summarise: { _ in }, handOver: { _ in }, share: { _ in })
        let action = ReadLaterAction(mail: { _ in }, feed: { _ in })
        for item in MailFixtures.items {
            let bar = MailReaderActions.bar(item, model: m, palette: .light, focus: {}, knowledge: knowledge, taskApps: nil, readLater: action)
            let all = bar.all.map(\.title)
            #expect(Set(all).count == all.count, "no pill twice: \(all)")
            #expect(all.filter { $0.hasPrefix("Share") } == ["Share…"])
        }
    }
}
