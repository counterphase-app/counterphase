// Links in the open mail (3 December 2026). A click in the body (MessageBodyView) comes here with what the owner did;
// `ReaderLinks.decide` says where it opens: the in-app browser over the message (`webPage`), the default browser, or
// the pasteboard. A newsletter cut short (`FullArticle`) gets a "Full article" pill at the top of the reader, and the
// AI section's Read opens that article instead of the mail's excerpt.

import Foundation
import CounterphaseCore
import CounterphaseModels
#if os(macOS)
import AppKit
#endif

/// The page shown in place of the message.
public struct ReaderWebPage: Equatable, Sendable {
    public var itemID: Int64
    public var url: URL
    /// The newsletter's full article (the pill and Read), rather than a link clicked in the body.
    public var fullArticle: Bool

    public init(itemID: Int64, url: URL, fullArticle: Bool = false) { self.itemID = itemID; self.url = url; self.fullArticle = fullArticle }
}

extension MailViewModel {
    /// A link the owner clicked or chose in `item`'s body.
    public func followLink(_ url: URL, intent: ReaderLinkIntent, in item: MailItem) {
        switch ReaderLinks.decide(url, intent: intent, opening: linkOpening()) {
        case .here(let target):
            openWebPage(target, for: item)
        case .browser(let target):
            status = openExternally(target) ? "Opened \(ReaderLinks.host(target)) in your browser" : "Could not open the link"
        case .copy(let target):
            copyText(target.absoluteString)
            status = "Link copied"
        case .refuse:
            status = "That link cannot be opened"
        }
    }

    /// Shows `url` in the in-app browser over `item`'s message (https only), opening the reader on it first.
    public func openWebPage(_ url: URL, for item: MailItem, fullArticle: Bool = false) {
        guard url.scheme?.lowercased() == "https" else {
            status = openExternally(url) ? "Opened \(ReaderLinks.host(url)) in your browser" : "Could not open the link"
            return
        }
        if openID != item.id { (showReader ?? { [weak self] in self?.open($0) })(item) }
        webPage = ReaderWebPage(itemID: item.id, url: url, fullArticle: fullArticle)
    }

    /// Back to the message.
    public func closeWebPage() { webPage = nil }

    /// The full article behind a newsletter cut short, from its body; nil when the body is whole or not fetched.
    /// Read again only when the body changes (pictures loaded, a fresh fetch).
    public func fullArticle(for item: MailItem) -> FullArticleLink? {
        guard let html = body(item), !html.isEmpty else { return nil }
        let length = html.utf16.count
        if let hit = fullArticles[item.id], hit.body == length { return hit.link }
        let found = FullArticle.detect(html: html)
        fullArticles[item.id] = (length, found)
        return found
    }

    /// The full article in the in-app browser (the pill, and Read when the body is cut short), or in the browser when
    /// Settings → Reading says so. False when the mail has none.
    @discardableResult
    public func openFullArticle(_ item: MailItem) -> Bool {
        guard let full = fullArticle(for: item) else { return false }
        switch ReaderLinks.decide(full.url, intent: .click(command: false), opening: linkOpening()) {
        case .here(let target): openWebPage(target, for: item, fullArticle: true)
        case .browser(let target):
            status = openExternally(target) ? "Opened the full article on \(full.host) in your browser" : "Could not open the link"
        case .copy, .refuse: return false
        }
        return true
    }

    static func pasteboard(_ s: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        #endif
    }
}
