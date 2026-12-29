// Links in a mail body or a feed article (3 December 2026, owner's report: clicks did nothing in mail; feed links
// should open here or in the browser). One pure policy decides what a click does; the readers carry it out:
//   - a plain click opens the link where Settings → Reading → Open links in says (Counterphase by default: the in-app
//     browser pane, `ReaderWebPane`), ⌘-click always opens the default browser through `SafeOpen`;
//   - right-click offers Open here, Open in browser and Copy link;
//   - only http and https (mailto goes to the Mail app, through SafeOpen, from a feed article); a link with user info
//     or no host is refused; only https loads in the pane (plain http goes to the browser);
//   - a readable click-tracking redirect is unwrapped (`LinkSafety.unwrap`), as the smart actions do; one that cannot
//     be unwrapped is opened as it is;
//   - nothing opens without a click: the web views act only on a link activation or a menu choice made a moment ago.

import Foundation
import CounterphaseCore
#if os(macOS)
import AppKit
#endif

/// Settings → Reading → Open links in.
public enum LinkOpening: String, CaseIterable, Identifiable, Sendable {
    case counterphase, browser
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .counterphase: "Counterphase"
        case .browser: "Your default browser"
        }
    }
}

public enum ReaderLinkSetting {
    public static let key = "counterphase.reading.openLinksIn"

    public static func current(_ defaults: UserDefaults = .standard) -> LinkOpening {
        defaults.string(forKey: key).flatMap(LinkOpening.init(rawValue:)) ?? .counterphase
    }

    public static func set(_ opening: LinkOpening, _ defaults: UserDefaults = .standard) { defaults.set(opening.rawValue, forKey: key) }
}

/// What the owner did to a link.
public enum ReaderLinkIntent: Equatable, Sendable {
    /// A click; `command` when ⌘ was held.
    case click(command: Bool)
    /// Right-click → Open here / Open in browser / Copy link.
    case here, browser, copy
}

/// What a reader does with it.
public enum ReaderLinkDecision: Equatable, Sendable {
    /// The in-app browser pane.
    case here(URL)
    /// The default browser (or Mail, for mailto), through `SafeOpen`.
    case browser(URL)
    case copy(URL)
    case refuse
}

public enum ReaderLinks {
    public static func decide(_ url: URL, intent: ReaderLinkIntent, opening: LinkOpening) -> ReaderLinkDecision {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "mailto" {
            guard LinkPolicy.allows(url, provenance: .untrusted) else { return .refuse }
            return intent == .copy ? .copy(url) : .browser(url)
        }
        guard scheme == "https" || scheme == "http", LinkPolicy.allows(url, provenance: .untrusted),
              LinkSafety.clickable(url.absoluteString) != nil else { return .refuse }
        let target = destination(url)
        switch intent {
        case .copy: return .copy(target)
        case .browser, .click(command: true): return .browser(target)
        case .here: return here(target)
        case .click(command: false): return opening == .browser ? .browser(target) : here(target)
        }
    }

    /// Only https loads in the pane; plain http goes to the browser.
    private static func here(_ url: URL) -> ReaderLinkDecision { url.scheme?.lowercased() == "https" ? .here(url) : .browser(url) }

    /// The destination of a readable redirect, else the link itself.
    public static func destination(_ url: URL) -> URL { LinkSafety.unwrap(url) ?? url }

    /// The host a reader shows for a link, without `www.`.
    public static func host(_ url: URL) -> String { LinkSafety.hoverHost(url) ?? url.absoluteString }

    /// The hover line for a run of text holding these links ("Opens example.com" / "Links to a.com and b.org").
    public static func hoverLine(_ urls: [URL]) -> String? {
        var hosts: [String] = []
        for u in urls where u.scheme?.lowercased() != "mailto" {
            let h = host(u)
            if !hosts.contains(h) { hosts.append(h) }
        }
        switch hosts.count {
        case 0: return nil
        case 1: return "Opens \(hosts[0]) · ⌘-click for your browser"
        default:
            let shown = hosts.prefix(3)
            let list = shown.dropLast().joined(separator: ", ") + " and " + shown.last!
            return "Links to \(list)\(hosts.count > 3 ? " and more" : "") · ⌘-click for your browser"
        }
    }
}

/// A menu choice remembered for the navigation it starts (the web view's own "Open Link" item, run on our behalf).
/// Taken once, and only within a short time, so a later navigation can never use it.
public struct LinkIntentLatch {
    public static let lifetime: TimeInterval = 2
    private var pending: (ReaderLinkIntent, Date)?

    public init() {}

    public mutating func set(_ intent: ReaderLinkIntent, now: Date = Date()) { pending = (intent, now) }

    public mutating func take(now: Date = Date()) -> ReaderLinkIntent? {
        defer { pending = nil }
        guard let (intent, at) = pending, now.timeIntervalSince(at) >= 0, now.timeIntervalSince(at) <= Self.lifetime else { return nil }
        return intent
    }
}

#if os(macOS)
import WebKit

/// A web view whose link menu reads Open here, Open in browser, Copy link. "Open here" and "Open in browser" run the
/// view's own Open Link item after noting the choice (`chose`), so the navigation it starts reaches the delegate with
/// the URL under the pointer; Copy link is WebKit's own. Download and new-window items are left out.
final class ReaderLinkWebView: WKWebView {
    var chose: ((ReaderLinkIntent) -> Void)?
    /// When embedded inside an outer SwiftUI `ScrollView` at its full content height, forward vertical wheel/trackpad
    /// scrolling to the enclosing scroll view while keeping horizontal scrolling (wide tables) inside the web view.
    var forwardVerticalScroll: Bool = false

    override func scrollWheel(with event: NSEvent) {
        if forwardVerticalScroll, abs(event.scrollingDeltaY) >= abs(event.scrollingDeltaX) {
            nextResponder?.scrollWheel(with: event)
            return
        }
        super.scrollWheel(with: event)
    }

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        ReaderLinkMenu.adapt(menu, target: self)
    }

    @objc func openLinkHere(_ sender: NSMenuItem) { run(sender, .here) }
    @objc func openLinkInBrowser(_ sender: NSMenuItem) { run(sender, .browser) }

    private func run(_ sender: NSMenuItem, _ intent: ReaderLinkIntent) {
        guard let original = sender.representedObject as? NSMenuItem, let action = original.action else { return }
        chose?(intent)
        NSApp.sendAction(action, to: original.target, from: original)
    }
}

/// The link part of a web view's context menu, rebuilt. Pure over NSMenu, so it is tested without a window.
@MainActor enum ReaderLinkMenu {
    static let openLink = "WKMenuItemIdentifierOpenLink"
    static let newWindow = "WKMenuItemIdentifierOpenLinkInNewWindow"
    static let download = "WKMenuItemIdentifierDownloadLinkedFile"
    static let copyLink = "WKMenuItemIdentifierCopyLink"

    /// Returns false (and leaves the menu alone) when it holds no Open Link item: not a link.
    @discardableResult
    static func adapt(_ menu: NSMenu, target: AnyObject) -> Bool {
        guard let open = menu.items.first(where: { $0.identifier?.rawValue == openLink }) else { return false }
        let copy = menu.items.first { $0.identifier?.rawValue == copyLink }
        let rest = menu.items.filter { item in
            let id = item.identifier?.rawValue
            return id != openLink && id != newWindow && id != download && id != copyLink
        }
        let here = NSMenuItem(title: "Open here", action: #selector(ReaderLinkWebView.openLinkHere(_:)), keyEquivalent: "")
        here.target = target
        here.representedObject = open
        let browser = NSMenuItem(title: "Open in browser", action: #selector(ReaderLinkWebView.openLinkInBrowser(_:)), keyEquivalent: "")
        browser.target = target
        browser.representedObject = open
        var items = [here, browser]
        if let copy {
            copy.title = "Copy link"
            items.append(copy)
        }
        // What else WebKit offered (Copy, Look Up, Share…), after a separator, without a leading or doubled one.
        var others: [NSMenuItem] = []
        for item in rest where !(item.isSeparatorItem && (others.isEmpty || others.last?.isSeparatorItem == true)) { others.append(item) }
        while others.last?.isSeparatorItem == true { others.removeLast() }
        menu.removeAllItems()
        for item in items { menu.addItem(item) }
        if !others.isEmpty {
            menu.addItem(.separator())
            for item in others { menu.addItem(item) }
        }
        return true
    }
}
#endif
