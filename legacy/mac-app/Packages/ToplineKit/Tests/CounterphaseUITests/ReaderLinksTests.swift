// Links in a mail body and a feed article (owner's report, 3 December 2026): clicks did nothing in mail, and feed links
// should open here or in the browser. The policy, the setting, the link menu, the mail and feed models and the AI
// section's Read on a truncated newsletter. No window, browser or pasteboard is touched: openers are replaced.

#if os(macOS)
import Foundation
import Testing
import AppKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseModels
import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct ReaderLinksTests {
    static let article = URL(string: "https://letters.example.org/p/ferry-sheds")!

    func freshDefaults() -> UserDefaults {
        let name = "counterphase.tests.readerlinks.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: Policy

    @Test func aClickOpensWhereTheSettingSaysAndCommandClickAlwaysInTheBrowser() {
        let u = Self.article
        #expect(ReaderLinks.decide(u, intent: .click(command: false), opening: .counterphase) == .here(u))
        #expect(ReaderLinks.decide(u, intent: .click(command: false), opening: .browser) == .browser(u))
        #expect(ReaderLinks.decide(u, intent: .click(command: true), opening: .counterphase) == .browser(u))
        #expect(ReaderLinks.decide(u, intent: .click(command: true), opening: .browser) == .browser(u))
        #expect(ReaderLinks.decide(u, intent: .here, opening: .browser) == .here(u), "the menu's Open here wins over the setting")
        #expect(ReaderLinks.decide(u, intent: .browser, opening: .counterphase) == .browser(u))
        #expect(ReaderLinks.decide(u, intent: .copy, opening: .counterphase) == .copy(u))
    }

    @Test func onlyWebLinksOpenAndOnlyHttpsLoadsHere() {
        let http = URL(string: "http://old.example.org/page")!
        #expect(ReaderLinks.decide(http, intent: .click(command: false), opening: .counterphase) == .browser(http),
                "plain http never loads in the pane")
        #expect(ReaderLinks.decide(http, intent: .here, opening: .counterphase) == .browser(http))
        for bad in ["javascript:alert(1)", "file:///etc/hosts", "ftp://x.example.org/f", "data:text/html,hi", "vbscript:x",
                    "https://bank.example.com@evil.example.net/", "https:///nohost", "x-apple.systempreferences:com.apple"] {
            let url = URL(string: bad)!
            #expect(ReaderLinks.decide(url, intent: .click(command: false), opening: .counterphase) == .refuse, "\(bad)")
            #expect(ReaderLinks.decide(url, intent: .browser, opening: .counterphase) == .refuse, "\(bad)")
        }
        let mail = URL(string: "mailto:editor@letters.example.org")!
        #expect(ReaderLinks.decide(mail, intent: .click(command: false), opening: .counterphase) == .browser(mail), "Mail writes it")
    }

    @Test func aReadableTrackingRedirectOpensItsDestination() {
        let wrapped = URL(string: "https://click.mailer.example.net/ls/click?url=https%3A%2F%2Fletters.example.org%2Fp%2Fferry-sheds")!
        #expect(ReaderLinks.decide(wrapped, intent: .click(command: false), opening: .counterphase) == .here(Self.article))
        #expect(ReaderLinks.decide(wrapped, intent: .copy, opening: .counterphase) == .copy(Self.article))
        let opaque = URL(string: "https://click.mailer.example.net/ls/click?upn=abc123")!
        #expect(ReaderLinks.decide(opaque, intent: .click(command: false), opening: .counterphase) == .here(opaque), "opened as it is")
        #expect(ReaderLinks.host(wrapped) == "letters.example.org")
    }

    @Test func theHoverLineNamesTheHosts() {
        #expect(ReaderLinks.hoverLine([Self.article]) == "Opens letters.example.org · ⌘-click for your browser")
        let many = ["https://www.a.example.org/1", "https://b.example.org/", "https://a.example.org/2", "https://c.example.org/", "https://d.example.org/"]
            .map { URL(string: $0)! }
        #expect(ReaderLinks.hoverLine(many) == "Links to a.example.org, b.example.org and c.example.org and more · ⌘-click for your browser")
        #expect(ReaderLinks.hoverLine([URL(string: "mailto:x@example.org")!]) == nil)
        let runs = [ArticleRun("See "), ArticleRun("this", link: Self.article), ArticleRun(" and "), ArticleRun("that", link: Self.article)]
        #expect(ArticleText.links(runs) == [Self.article])
    }

    // MARK: Setting

    @Test func openLinksInDefaultsToCounterphaseAndRemembersTheBrowser() {
        let d = freshDefaults()
        #expect(ReaderLinkSetting.current(d) == .counterphase)
        ReaderLinkSetting.set(.browser, d)
        #expect(ReaderLinkSetting.current(d) == .browser)
        d.set("something else", forKey: ReaderLinkSetting.key)
        #expect(ReaderLinkSetting.current(d) == .counterphase, "an unknown value falls back to the default")
        #expect(LinkOpening.allCases.map(\.title) == ["Counterphase", "Your default browser"])
        #expect(SettingsPane.allCases.contains(.reading) && SettingsPane.reading.title == "Reading")
    }

    // MARK: Web views

    @Test func theMessageViewHandsOverOnlyClickedOrChosenWebLinks() {
        let u = Self.article
        typealias N = MessageBodyPolicy.Navigation
        #expect(MessageBodyPolicy.navigation(url: URL(string: "about:blank"), isMainFrame: true, linkActivated: false, command: false,
                                             menuChoice: nil) == N.load)
        #expect(MessageBodyPolicy.navigation(url: u, isMainFrame: true, linkActivated: true, command: false, menuChoice: nil)
                == N.link(u, .click(command: false)))
        #expect(MessageBodyPolicy.navigation(url: u, isMainFrame: true, linkActivated: true, command: true, menuChoice: nil)
                == N.link(u, .click(command: true)))
        #expect(MessageBodyPolicy.navigation(url: u, isMainFrame: true, linkActivated: false, command: false, menuChoice: nil) == N.cancel,
                "no click, no navigation")
        #expect(MessageBodyPolicy.navigation(url: u, isMainFrame: true, linkActivated: false, command: false, menuChoice: .browser)
                == N.link(u, .browser))
        for bad in ["javascript:alert(1)", "file:///etc/hosts", "data:text/html,hi", "about:srcdoc"] {
            #expect(MessageBodyPolicy.navigation(url: URL(string: bad), isMainFrame: true, linkActivated: true, command: false,
                                                 menuChoice: .here) == N.cancel, "\(bad)")
        }
    }

    @Test func aMenuChoiceIsTakenOnceAndOnlyBriefly() {
        var latch = LinkIntentLatch()
        let t = Date(timeIntervalSince1970: 1_796_137_200)
        #expect(latch.take(now: t) == nil)
        latch.set(.here, now: t)
        #expect(latch.take(now: t.addingTimeInterval(0.3)) == .here)
        #expect(latch.take(now: t.addingTimeInterval(0.4)) == nil, "used once")
        latch.set(.browser, now: t)
        #expect(latch.take(now: t.addingTimeInterval(5)) == nil, "too late: a later navigation can never use it")
    }

    @Test func thePageViewKeepsItsRulesAndAddsCommandClickAndTheMenu() {
        let home = URL(string: "https://letters.example.org/p/1")!
        let same = URL(string: "https://letters.example.org/p/2")!
        #expect(ArticlePolicy.decide(same, home: home, userClick: true, mainFrame: true) == .allow)
        #expect(ArticlePolicy.decide(same, home: home, userClick: true, mainFrame: true, command: true) == .external)
        #expect(ArticlePolicy.decide(same, home: home, userClick: false, mainFrame: true, menuChoice: .browser) == .external)
        let other = URL(string: "https://elsewhere.example.net/")!
        #expect(ArticlePolicy.decide(other, home: home, userClick: false, mainFrame: true, menuChoice: .here) == .allow)
        #expect(ArticlePolicy.decide(URL(string: "http://elsewhere.example.net/")!, home: home, userClick: false, mainFrame: true,
                                     menuChoice: .here) == .external)
        #expect(ArticlePolicy.decide(URL(string: "javascript:alert(1)")!, home: home, userClick: true, mainFrame: true, menuChoice: .here)
                == .block)
    }

    @Test func theLinkMenuReadsOpenHereOpenInBrowserCopyLink() {
        func item(_ title: String, _ id: String?) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            if let id { i.identifier = NSUserInterfaceItemIdentifier(id) }
            return i
        }
        let menu = NSMenu()
        for i in [item("Open Link", ReaderLinkMenu.openLink), item("Open Link in New Window", ReaderLinkMenu.newWindow),
                  item("Download Linked File", ReaderLinkMenu.download), item("Copy Link", ReaderLinkMenu.copyLink),
                  NSMenuItem.separator(), item("Copy", "WKMenuItemIdentifierCopy"), NSMenuItem.separator()] { menu.addItem(i) }
        let target = NSObject()
        #expect(ReaderLinkMenu.adapt(menu, target: target))
        #expect(menu.items.map { $0.isSeparatorItem ? "—" : $0.title } == ["Open here", "Open in browser", "Copy link", "—", "Copy"])
        #expect(menu.items[0].target === target && (menu.items[0].representedObject as? NSMenuItem)?.identifier?.rawValue == ReaderLinkMenu.openLink)
        let plain = NSMenu()
        plain.addItem(item("Copy", "WKMenuItemIdentifierCopy"))
        #expect(!ReaderLinkMenu.adapt(plain, target: target) && plain.items.map(\.title) == ["Copy"], "not a link: left alone")
    }

    // MARK: Mail

    static let teaser = "<p>Morning. The harbour trust published its plan for the old ferry sheds and the clubs are not pleased. "
        + "The plan keeps two of the five sheds and…</p><p><a href=\"https://letters.example.org/p/ferry-sheds\">Continue reading</a></p>"
    static let whole = "<p>Morning. The whole piece is here, with a <a href=\"https://maps.example.org/sheds\">map of the sheds</a>.</p>"

    func mail(body: @escaping @MainActor (MailItem) -> String? = { _ in nil }) -> (MailViewModel, [URL], [String]) {
        let items = [MailItem(id: 1, from: "Harbour Letters", subject: "Ferry sheds", ts: 1_796_117_000, category: .newsletter,
                              matters: true, tier: .new),
                     MailItem(id: 2, from: "Garden Letters", subject: "Soil", ts: 1_796_116_000, category: .newsletter, matters: true, tier: .new)]
        let m = MailViewModel(items: items, actions: PreviewMailActions(), body: body)
        return (m, [], [])
    }

    @Test func aClickInAMailOpensTheInAppPageOverTheReader() {
        let (m, _, _) = mail()
        var opened: [URL] = [], copied: [String] = []
        m.openExternally = { opened.append($0); return true }
        m.copyText = { copied.append($0) }
        m.linkOpening = { .counterphase }
        let it = m.items[0]
        m.followLink(Self.article, intent: .click(command: false), in: it)
        #expect(m.webPage == ReaderWebPage(itemID: 1, url: Self.article) && m.openID == 1, "the reader opens on the mail, the page over it")
        m.followLink(Self.article, intent: .click(command: true), in: it)
        #expect(opened == [Self.article] && m.status == "Opened letters.example.org in your browser")
        m.followLink(Self.article, intent: .copy, in: it)
        #expect(copied == [Self.article.absoluteString] && m.status == "Link copied")
        m.followLink(URL(string: "javascript:alert(1)")!, intent: .click(command: false), in: it)
        #expect(opened.count == 1 && m.status == "That link cannot be opened")
        m.linkOpening = { .browser }
        m.closeWebPage()
        m.followLink(Self.article, intent: .click(command: false), in: it)
        #expect(m.webPage == nil && opened.count == 2, "Settings → General → your default browser")
    }

    @Test func escClosesThePageBeforeTheReaderAndAnotherMailClearsIt() {
        let (m, _, _) = mail()
        m.openExternally = { _ in Issue.record("no browser in tests"); return false }
        m.linkOpening = { .counterphase }
        m.setLayout(.single)
        m.followLink(Self.article, intent: .here, in: m.items[0])
        #expect(m.webPage != nil)
        #expect(m.handle(.escape) && m.webPage == nil && m.isReading, "Esc: back to the mail")
        m.followLink(Self.article, intent: .here, in: m.items[0])
        m.open(m.items[1])
        #expect(m.webPage == nil, "another mail starts without the page")
        m.followLink(Self.article, intent: .here, in: m.items[1])
        m.closeReader()
        #expect(m.webPage == nil)
    }

    @Test func aTruncatedNewsletterOffersTheFullArticleAndReadOpensIt() throws {
        let (m, _, _) = mail { $0.id == 1 ? MessageRender.document(untrustedHTML: Self.teaser) : MessageRender.document(untrustedHTML: Self.whole) }
        m.openExternally = { _ in Issue.record("no browser in tests"); return false }
        m.linkOpening = { .counterphase }
        var focused: [Int64] = []
        m.openFocusReader = { focused.append($0) }
        let full = try #require(m.fullArticle(for: m.items[0]))
        #expect(full.url == Self.article && full.host == "letters.example.org")
        #expect(m.fullArticle(for: m.items[1]) == nil, "a whole mail has no pill")

        let store = try CounterphaseStore.inMemory()
        let runner = SmartActionRunner(store: store, mail: m)
        runner.run(SmartAction(.read, title: "Read"), on: m.items[0])
        #expect(m.webPage == ReaderWebPage(itemID: 1, url: Self.article, fullArticle: true) && focused.isEmpty,
                "Read opens the whole article, not the excerpt")
        runner.run(SmartAction(.read, title: "Read"), on: m.items[1])
        #expect(focused == [2], "a whole mail still opens in Focus")
    }

    @Test func theFullArticleFollowsTheSettingToo() throws {
        let (m, _, _) = mail { _ in Self.teaser }
        var opened: [URL] = []
        m.openExternally = { opened.append($0); return true }
        m.linkOpening = { .browser }
        #expect(m.openFullArticle(m.items[0]))
        #expect(opened == [Self.article] && m.webPage == nil)
        #expect(m.status == "Opened the full article on letters.example.org in your browser")
    }

    /// The root cause of the owner's report: the reader's document kept no link address, so a click had nothing to follow.
    @Test func theReadersDocumentKeepsClickableLinks() {
        let doc = MessageRender.document(untrustedHTML: Self.teaser)
        #expect(doc.contains(#"href="https://letters.example.org/p/ferry-sheds""#))
        #expect(doc.contains(#"title="letters.example.org""#) && doc.contains(#"rel="noreferrer noopener""#))
        let thumb = MessageRender.document(untrustedHTML: Self.teaser, thumbnail: true)
        #expect(!thumb.contains("href="), "a miniature keeps none")
    }

    // MARK: Feeds

    @Test func aLinkInAFeedArticleOpensHereOrInTheBrowser() {
        var item = SocialItem(id: 5, feedID: 1, creator: "Fireball Notes", title: "On sheds", link: URL(string: "https://notes.example.org/5"),
                              published: Date(timeIntervalSince1970: 1_796_137_200), text: "<p>Text</p>", kind: .blog)
        item.sourceTitle = "Fireball Notes"
        let m = SocialModel(items: [item], feeds: 1, now: { Date(timeIntervalSince1970: 1_796_137_200) })
        var opened: [URL] = [], copied: [String] = []
        m.openURL = { opened.append($0) }
        m.copyText = { copied.append($0) }
        m.linkOpening = { .counterphase }
        m.followLink(Self.article, intent: .click(command: false), in: item)
        #expect(m.linkPage == ReaderWebPage(itemID: 5, url: Self.article) && opened.isEmpty)
        #expect(m.handle(.escape) && m.linkPage == nil, "Esc: back to the summary")
        m.followLink(Self.article, intent: .click(command: true), in: item)
        #expect(opened == [Self.article] && m.linkPage == nil)
        m.followLink(Self.article, intent: .copy, in: item)
        #expect(copied == [Self.article.absoluteString])
        m.linkOpening = { .browser }
        m.followLink(Self.article, intent: .click(command: false), in: item)
        #expect(opened.count == 2 && m.linkPage == nil)
        m.followLink(URL(string: "file:///etc/hosts")!, intent: .click(command: false), in: item)
        #expect(opened.count == 2 && m.linkPage == nil)
        m.followLink(Self.article, intent: .here, in: item)
        m.closeReader()
        #expect(m.linkPage == nil)
    }
}
#endif
