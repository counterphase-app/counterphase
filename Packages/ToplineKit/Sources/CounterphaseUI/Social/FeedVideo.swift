// YouTube videos in Feeds (3 December 2026).
//
// A feed item is a YouTube video when the feed names its id (`yt:videoId`, or a youtube.com/v/… media:content in the
// media:group) or its link is a watch?v=, youtu.be, /shorts/, /embed/ or /live/ address. The reader then shows the
// video's thumbnail (i.ytimg.com's hqdefault, cropped from its 4:3 letterbox to 16:9, or 9:16 for Shorts) with a
// play button and the duration when the feed gives one. Play loads YouTube's privacy-enhanced embed
// (www.youtube-nocookie.com) in the reader: its own web view, nothing kept, a rule list that lets only the player's
// hosts load, and every link out of the player opened in the browser. It stops when another item opens or the reader
// goes away (the web view is dismantled with the item).

import Foundation
import SwiftUI
import WebKit

public struct FeedVideo: Sendable, Hashable {
    /// The 11-character YouTube video id.
    public var id: String
    /// A Short (portrait): drawn at 9:16, capped in height.
    public var isShort: Bool
    /// Seconds, when the feed says.
    public var duration: Int?

    public init(id: String, isShort: Bool = false, duration: Int? = nil) {
        self.id = id; self.isShort = isShort; self.duration = duration
    }

    /// The video an item plays, if it is a YouTube video: the id the feed named, else one read from its link.
    public static func of(_ item: SocialItem) -> FeedVideo? {
        let fromLink = item.link.flatMap(parse)
        guard let id = item.videoID.flatMap(validID) ?? fromLink?.id else { return nil }
        return FeedVideo(id: id, isShort: fromLink?.isShort ?? false, duration: item.duration.flatMap { $0 > 0 ? $0 : nil })
    }

    /// A YouTube address → its video id (and whether it is a Short). Nil for anything else.
    public static func parse(_ url: URL) -> (id: String, isShort: Bool)? {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              var host = url.host(percentEncoded: false)?.lowercased() else { return nil }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        let parts = url.path(percentEncoded: false).split(separator: "/").map(String.init)
        if host == "youtu.be" { return parts.first.flatMap(validID).map { ($0, false) } }
        guard host == "youtube.com" || host.hasSuffix(".youtube.com") || host == "youtube-nocookie.com" else { return nil }
        if parts.first == "watch" || parts.isEmpty {
            let v = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
            return v.flatMap(validID).map { ($0, false) }
        }
        guard parts.count >= 2, ["shorts", "embed", "live", "v", "e"].contains(parts[0]), let id = validID(parts[1]) else { return nil }
        return (id, parts[0] == "shorts")
    }

    /// The id from a YouTube feed's entry id ("yt:video:<id>").
    public static func id(guid: String) -> String? {
        let g = guid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard g.hasPrefix("yt:video:") else { return nil }
        return validID(String(g.dropFirst("yt:video:".count)))
    }

    /// Eleven characters of A–Z, a–z, 0–9, - and _.
    public static func validID(_ s: String) -> String? {
        let s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard s.count == 11, s.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "-" || $0 == "_" })
        else { return nil }
        return s
    }

    /// i.ytimg.com's hqdefault (480×360, always there; a 16:9 video is letterboxed in it, so it is drawn cropped).
    public var thumbnail: URL { URL(string: "https://i.ytimg.com/vi/\(id)/hqdefault.jpg")! }

    /// The privacy-enhanced player, playing at once (the click on Play is the user's action).
    public var embed: URL {
        URL(string: "https://www.youtube-nocookie.com/embed/\(id)?autoplay=1&rel=0&modestbranding=1&playsinline=1")!
    }

    /// The video on YouTube, for Open on YouTube.
    public var watch: URL {
        URL(string: isShort ? "https://www.youtube.com/shorts/\(id)" : "https://www.youtube.com/watch?v=\(id)")!
    }

    /// Width over height as drawn.
    public var aspect: CGFloat { isShort ? 9.0 / 16.0 : 16.0 / 9.0 }

    /// "4:05", "1:02:03".
    public static func durationText(_ seconds: Int) -> String {
        let h = seconds / 3600, m = (seconds % 3600) / 60, s = seconds % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }

    /// Seconds from "754", "12:34" or "1:02:03" (media:content duration, yt:duration, itunes:duration).
    public static func seconds(_ text: String?) -> Int? {
        guard let t = text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        let parts = t.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count <= 3 else { return nil }
        var total = 0
        for p in parts {
            guard let n = Int(p.split(separator: ".").first ?? ""), n >= 0 else { return nil }
            total = total * 60 + n
        }
        return total > 0 ? total : nil
    }
}

// MARK: - The setting

/// What happens to a playing YouTube video when you switch tabs or select another item in Feeds.
public enum YouTubeBackgroundMode: String, Sendable, CaseIterable, Hashable, Identifiable {
    /// Floating 16:9 mini video card in the bottom-left area (default).
    case miniPlayer
    /// Keeps audio playing in a compact sidebar bar without showing video.
    case audioOnly
    /// Stops playback immediately when you leave the video (classic behaviour).
    case stop

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .miniPlayer: "Mini video player"
        case .audioOnly: "Audio only"
        case .stop: "Stop playing"
        }
    }

    public var note: String {
        switch self {
        case .miniPlayer: "Floats a small 16:9 video in the bottom-left corner when you switch tabs or items."
        case .audioOnly: "Keeps the audio going in a compact sidebar bar, with one click to pop open the video."
        case .stop: "Stops playback as soon as you switch to another tab or item."
        }
    }
}

/// Settings → Feeds & Podcasts → Videos / YouTube: play in Counterphase (the default) or open in the browser, and what
/// happens when you leave a playing video. With the browser, Play and Watch here open the video on YouTube and no
/// player is ever made.
public enum FeedVideoSetting {
    public static let key = "counterphase.feeds.playVideosHere"
    public static let backgroundModeKey = "counterphase.feeds.youtube.backgroundMode.v1"

    public static func playsHere(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: key) as? Bool ?? true
    }

    public static func set(playsHere: Bool, _ defaults: UserDefaults = .standard) { defaults.set(playsHere, forKey: key) }

    public static func backgroundMode(_ defaults: UserDefaults = .standard) -> YouTubeBackgroundMode {
        defaults.string(forKey: backgroundModeKey).flatMap(YouTubeBackgroundMode.init(rawValue:)) ?? .miniPlayer
    }

    public static func set(backgroundMode: YouTubeBackgroundMode, _ defaults: UserDefaults = .standard) {
        defaults.set(backgroundMode.rawValue, forKey: backgroundModeKey)
    }
}

// MARK: - Where the player may go

/// The hosts YouTube's embedded player needs, and nothing else. Listed in Settings → Privacy (NetworkDestinations).
public enum YouTubePlayerPolicy {
    /// Registrable domains the player loads from (seen on 3 December 2026: the embed page and its scripts, thumbnails,
    /// channel avatars, the video stream, and the player's integrity check).
    public static let hosts = ["youtube-nocookie.com", "ytimg.com", "ggpht.com", "googlevideo.com", "www.gstatic.com",
                               "jnn-pa.googleapis.com"]

    /// Block everything, then let the player's hosts (https only) and its in-page blob:/data: media through.
    /// WebKit's url-filter has no alternation, so one rule per host.
    public static let rules: String = {
        var r = [#"{"trigger":{"url-filter":".*"},"action":{"type":"block"}}"#,
                 #"{"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}}"#,
                 #"{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}"#,
                 #"{"trigger":{"url-filter":"^about:blank$"},"action":{"type":"ignore-previous-rules"}}"#]
        for h in hosts {
            let escaped = h.replacingOccurrences(of: ".", with: "\\\\.")
            r.append(#"{"trigger":{"url-filter":"^https://([^/:]+\\.)?"# + escaped + #"[:/]"},"action":{"type":"ignore-previous-rules"}}"#)
        }
        return "[" + r.joined(separator: ",") + "]"
    }()

    public static let ruleListIdentifier = "counterphase.youtube-player.1"

    /// One of the player's hosts (or a subdomain of one).
    public static func isPlayerHost(_ url: URL) -> Bool {
        guard let h = url.host(percentEncoded: false)?.lowercased() else { return false }
        return hosts.contains { h == $0 || h.hasSuffix("." + $0) }
    }

    /// Https only. The player's own pages and frames load; a click, or a page outside the player, opens in the browser
    /// (a click) or is blocked.
    public static func decide(_ url: URL, userClick: Bool, mainFrame: Bool) -> ArticlePolicy.Decision {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "about" || scheme == "blob" || scheme == "data" { return mainFrame ? .block : .allow }
        guard scheme == "https" || scheme == "http" else { return .block }
        if userClick { return .external }
        return scheme == "https" && isPlayerHost(url) ? .allow : .block
    }

    /// YouTube asks embedding apps to identify themselves in the Referer as https://<bundle id> (its Required
    /// Minimum Functionality); WKWebView sends none by default, and the player refuses to play without it.
    public static func referer(bundleID: String? = Bundle.main.bundleIdentifier) -> String {
        "https://" + (bundleID?.lowercased() ?? "dev.mpuricelli.counterphase")
    }
}

// MARK: - The player

/// YouTube's privacy-enhanced player inside the reader pane, and only there: no fullscreen, no picture in picture, no
/// pop-up windows, no context menu. A non-persistent store (nothing kept), only the player's hosts load, links out of it
/// open in the browser. It exists only after the reader's Play is clicked; playback stops when the view is dismantled
/// (another item, Close video, another tab, the reader or the window closing).
struct YouTubePlayerView: NSViewRepresentable {
    let video: FeedVideo
    var openExternally: @MainActor (URL) -> Void

    func makeCoordinator() -> PlayerLinks { PlayerLinks(openExternally: openExternally) }

    /// Made only when Play is clicked, so autoplay follows the user's own click and nothing plays before it.
    static func configuration() -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.preferences.javaScriptCanOpenWindowsAutomatically = false
        c.preferences.isElementFullscreenEnabled = false
        c.mediaTypesRequiringUserActionForPlayback = []   // the click on Play was the user's action
        c.userContentController.addUserScript(WKUserScript(source: noPictureInPicture, injectionTime: .atDocumentStart,
                                                           forMainFrameOnly: false))
        return c
    }

    /// The video stays in the pane: picture in picture and the native fullscreen player are refused.
    static let noPictureInPicture = """
        (() => {
          try { Object.defineProperty(document, 'pictureInPictureEnabled', { get: () => false }); } catch (e) {}
          const V = HTMLVideoElement.prototype;
          V.requestPictureInPicture = function () { return Promise.reject(new DOMException('Picture in picture is off', 'NotAllowedError')); };
          V.webkitSupportsPresentationMode = function (mode) { return mode === 'inline'; };
          V.webkitSetPresentationMode = function () {};
          V.webkitEnterFullscreen = function () {};
          V.webkitEnterFullScreen = function () {};
          const off = () => document.querySelectorAll('video').forEach(v => { v.disablePictureInPicture = true; });
          new MutationObserver(off).observe(document, { childList: true, subtree: true });
        })();
        """

    func makeNSView(context: Context) -> WKWebView {
        let web = PaneWebView(frame: .zero, configuration: Self.configuration())
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsLinkPreview = false
        web.underPageBackgroundColor = .black
        web.setAccessibilityLabel("Video player")
        var request = URLRequest(url: video.embed)
        request.setValue(YouTubePlayerPolicy.referer(), forHTTPHeaderField: "Referer")
        Task { @MainActor [weak web] in
            guard let web else { return }
            // Nothing loads until the rule list is on; if it cannot be compiled the player stays empty.
            guard await ReaderWebView.prepare(web, rules: .youTube) else { return }
            web.load(request)
        }
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) { context.coordinator.openExternally = openExternally }

    static func dismantleNSView(_ web: WKWebView, coordinator: PlayerLinks) {
        web.pauseAllMediaPlayback(completionHandler: nil)
        web.closeAllMediaPresentations(completionHandler: nil)
        web.stopLoading()
        web.navigationDelegate = nil
        web.uiDelegate = nil
        web.loadHTMLString("", baseURL: nil)
    }

    @MainActor final class PlayerLinks: NSObject, WKNavigationDelegate, WKUIDelegate {
        var openExternally: @MainActor (URL) -> Void
        init(openExternally: @escaping @MainActor (URL) -> Void) { self.openExternally = openExternally }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let target = action.request.url else { return .cancel }
            let decision = YouTubePlayerPolicy.decide(target, userClick: action.navigationType == .linkActivated,
                                                      mainFrame: action.targetFrame?.isMainFrame ?? false)
            if decision == .external { openExternally(target) }
            return decision == .allow ? .allow : .cancel
        }

        /// "Watch on YouTube", the title and the channel open new windows: the browser, never a new web view.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                     windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let u = action.request.url, ["http", "https"].contains(u.scheme?.lowercased() ?? "") { openExternally(u) }
            return nil
        }
    }
}

/// No context menu (it would offer picture in picture and "Open in new window").
final class PaneWebView: WKWebView {
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        menu.removeAllItems()
        super.willOpenMenu(menu, with: event)
    }
}

extension BlockAllRules {
    static let youTube = BlockAllRules(identifier: YouTubePlayerPolicy.ruleListIdentifier, rules: YouTubePlayerPolicy.rules)
}
