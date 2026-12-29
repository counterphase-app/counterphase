// Background YouTube playback in Feeds: one live privacy-enhanced WKWebView owned by the shell and re-parented
// without reloading between the Feeds reader (docked), the floating 16:9 mini-player (bottom-left), and a 1×1
// invisible audio-only host paired with a compact sidebar bar. Zero background memory or CPU once closed.

import AppKit
import Foundation
import Observation
import SwiftUI
import WebKit

// MARK: - Environment

private struct YouTubePlayerKey: EnvironmentKey { static let defaultValue: YouTubePlaybackController? = nil }

extension EnvironmentValues {
    /// The app's shared YouTube playback controller; nil in standalone previews and renders without a shell.
    public var youTubePlayer: YouTubePlaybackController? {
        get { self[YouTubePlayerKey.self] }
        set { self[YouTubePlayerKey.self] = newValue }
    }
}

// MARK: - Controller

@MainActor @Observable
public final class YouTubePlaybackController {
    /// Where the active video is currently shown.
    public enum Presentation: Equatable, Sendable {
        case inactive
        case docked
        case miniPlayer
        case audioOnly
    }

    /// The Feeds item currently playing, or nil when closed.
    public private(set) var itemID: Int64?
    /// The active YouTube video, or nil when closed.
    public private(set) var video: FeedVideo?
    public private(set) var title: String = ""
    public private(set) var channel: String = ""
    /// Retained so "Back to video" still opens the item in Feeds even if it was archived while playing.
    public private(set) var sourceItem: SocialItem?
    /// Per-session override toggled from the mini-player ("Audio only") or sidebar bar ("Show video").
    /// Nil follows `FeedVideoSetting.backgroundMode(defaults)`.
    public var isAudioOnlyOverride: Bool? {
        didSet {
            guard isAudioOnlyOverride != oldValue else { return }
            resolvePresentation()
        }
    }
    public private(set) var isPaused: Bool = false
    public private(set) var presentation: Presentation = .inactive

    /// The single live privacy-enhanced web view, created on Play and destroyed on Stop.
    private(set) var webView: PaneWebView?

    public var isActive: Bool { itemID != nil && video != nil }

    // MARK: Wiring & test seams

    @ObservationIgnored public var defaults: UserDefaults {
        didSet { lastBackgroundMode = FeedVideoSetting.backgroundMode(defaults) }
    }
    /// Set false in unit tests to verify state transitions without allocating WebKit processes or loading URLs.
    @ObservationIgnored public var createsWebView: Bool = true
    /// Optional JS execution spy for tests; defaults to evaluating on `webView`.
    @ObservationIgnored var evaluateJS: (@MainActor (String) -> Void)?
    /// Called right before YouTube playback starts or resumes (e.g. to pause an active podcast).
    @ObservationIgnored public var onWillPlay: (@MainActor () -> Void)?
    /// Called after playback stops and state clears (keeps `SocialModel.playingItemID` in sync).
    @ObservationIgnored public var onStop: (@MainActor () -> Void)?
    /// Called when the user clicks "Back to video" or the audio bar's title.
    @ObservationIgnored public var onBackToVideo: (@MainActor (Int64) -> Void)?

    @ObservationIgnored private var linksDelegate: YouTubePlayerView.PlayerLinks?
    @ObservationIgnored private var loadTask: Task<Void, Never>?
    @ObservationIgnored private var lastContext: Context?
    @ObservationIgnored private var lastBackgroundMode: YouTubeBackgroundMode

    private struct Context: Equatable {
        var onFeedsTab: Bool
        var openItemID: Int64?
        var readerVisible: Bool
    }

    static let playbackStateHandlerName = "counterphaseYouTubeState"

    static let playbackStateScript = """
        (() => {
          const post = (paused) => {
            try { window.webkit.messageHandlers.\(playbackStateHandlerName).postMessage(paused ? 'paused' : 'playing'); } catch (e) {}
          };
          document.addEventListener('play', (e) => { if (e.target && e.target.tagName === 'VIDEO') post(false); }, true);
          document.addEventListener('pause', (e) => { if (e.target && e.target.tagName === 'VIDEO') post(true); }, true);
          document.addEventListener('ended', (e) => { if (e.target && e.target.tagName === 'VIDEO') post(true); }, true);
        })();
        """

    static let pauseJS = """
        (() => {
          const p = document.getElementById('movie_player');
          if (p && typeof p.pauseVideo === 'function') { p.pauseVideo(); return; }
          const v = document.querySelector('video');
          if (v) v.pause();
        })();
        """

    static let playJS = """
        (() => {
          const p = document.getElementById('movie_player');
          if (p && typeof p.playVideo === 'function') { p.playVideo(); return; }
          const v = document.querySelector('video');
          if (v) v.play();
        })();
        """

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.lastBackgroundMode = FeedVideoSetting.backgroundMode(defaults)
    }

    // MARK: Playback

    /// Starts playing `video` for `item` in one privacy-enhanced `PaneWebView` (zero reload across re-parenting).
    public func play(item: SocialItem, video: FeedVideo, openExternally: @escaping @MainActor (URL) -> Void) {
        if itemID == item.id, self.video?.id == video.id, (!createsWebView || webView != nil) {
            linksDelegate?.openExternally = openExternally
            sourceItem = item
            if isPaused { togglePlayPause() } else { onWillPlay?() }
            resolvePresentation()
            return
        }

        tearDownWebView()
        itemID = item.id
        self.video = video
        title = item.title
        channel = item.sourceName
        sourceItem = item
        isAudioOnlyOverride = nil
        isPaused = false
        lastBackgroundMode = FeedVideoSetting.backgroundMode(defaults)

        onWillPlay?()

        if createsWebView {
            let config = YouTubePlayerView.configuration()
            config.userContentController.addUserScript(
                WKUserScript(source: Self.playbackStateScript, injectionTime: .atDocumentStart,
                             forMainFrameOnly: false, in: .defaultClient)
            )
            config.userContentController.add(PlaybackStateHandler(controller: self),
                                             contentWorld: .defaultClient,
                                             name: Self.playbackStateHandlerName)

            let links = YouTubePlayerView.PlayerLinks(openExternally: openExternally)
            let web = PaneWebView(frame: .zero, configuration: config)
            web.navigationDelegate = links
            web.uiDelegate = links
            web.allowsLinkPreview = false
            web.underPageBackgroundColor = .black
            web.setAccessibilityLabel("Video player")
            web.translatesAutoresizingMaskIntoConstraints = false

            linksDelegate = links
            webView = web

            var request = URLRequest(url: video.embed)
            request.setValue(YouTubePlayerPolicy.referer(), forHTTPHeaderField: "Referer")
            loadTask = Task { @MainActor [weak self, weak web] in
                guard let web else { return }
                guard await ReaderWebView.prepare(web, rules: .youTube), !Task.isCancelled else { return }
                guard self?.webView === web else { return }
                web.load(request)
            }
        }

        presentation = .docked
    }

    /// Stops playback, dismantles the `WKWebView` cleanly, and frees all background memory/CPU.
    public func stop() {
        let wasActive = isActive || webView != nil || presentation != .inactive
        tearDownWebView()
        itemID = nil
        video = nil
        title = ""
        channel = ""
        sourceItem = nil
        isAudioOnlyOverride = nil
        isPaused = false
        presentation = .inactive
        if wasActive { onStop?() }
    }

    /// Pauses playback without tearing down the player (e.g. when a podcast starts playing).
    public func pause() {
        guard isActive, !isPaused else { return }
        isPaused = true
        runJS(Self.pauseJS)
    }

    /// Toggles between playing and paused in the live `WKWebView`.
    public func togglePlayPause() {
        guard isActive else { return }
        if isPaused {
            isPaused = false
            onWillPlay?()
            runJS(Self.playJS)
        } else {
            isPaused = true
            runJS(Self.pauseJS)
        }
    }

    public func setAudioOnly(_ audioOnly: Bool) {
        guard isActive else { return }
        isAudioOnlyOverride = audioOnly
    }

    public func toggleAudioOnly() {
        guard isActive else { return }
        isAudioOnlyOverride = (presentation != .audioOnly)
    }

    public func returnToVideo() {
        guard let itemID else { return }
        onBackToVideo?(itemID)
    }

    /// Called by the shell whenever the active tab, selected Feeds item, or reader visibility changes.
    public func updateContext(onFeedsTab: Bool, openItemID: Int64?, readerVisible: Bool = true) {
        lastContext = Context(onFeedsTab: onFeedsTab, openItemID: openItemID, readerVisible: readerVisible)
        resolvePresentation()
    }

    /// Re-evaluates background presentation when the user changes `YouTubeBackgroundMode` in Settings.
    public func refreshBackgroundMode() {
        let current = FeedVideoSetting.backgroundMode(defaults)
        guard current != lastBackgroundMode else { return }
        lastBackgroundMode = current
        isAudioOnlyOverride = nil
        resolvePresentation()
    }

    // MARK: Internal

    fileprivate func handleWebPlaybackState(paused: Bool) {
        guard isActive else { return }
        if !paused && isPaused {
            onWillPlay?()
        }
        if isPaused != paused {
            isPaused = paused
        }
    }

    private func resolvePresentation() {
        guard let activeID = itemID, video != nil else {
            presentation = .inactive
            return
        }
        if let ctx = lastContext, ctx.onFeedsTab, ctx.readerVisible, ctx.openItemID == activeID {
            presentation = .docked
            return
        }
        if lastContext == nil {
            presentation = .docked
            return
        }
        let mode = FeedVideoSetting.backgroundMode(defaults)
        switch mode {
        case .stop:
            stop()
        case .miniPlayer:
            presentation = (isAudioOnlyOverride == true) ? .audioOnly : .miniPlayer
        case .audioOnly:
            presentation = (isAudioOnlyOverride == false) ? .miniPlayer : .audioOnly
        }
    }

    private func runJS(_ script: String) {
        if let evaluateJS {
            evaluateJS(script)
        } else {
            webView?.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    private func tearDownWebView() {
        loadTask?.cancel()
        loadTask = nil
        if let web = webView {
            web.pauseAllMediaPlayback(completionHandler: nil)
            web.closeAllMediaPresentations(completionHandler: nil)
            web.stopLoading()
            web.configuration.userContentController.removeScriptMessageHandler(forName: Self.playbackStateHandlerName,
                                                                               contentWorld: .defaultClient)
            web.navigationDelegate = nil
            web.uiDelegate = nil
            web.loadHTMLString("", baseURL: nil)
            web.removeFromSuperview()
        }
        webView = nil
        linksDelegate = nil
    }

    @MainActor final class PlaybackStateHandler: NSObject, WKScriptMessageHandler {
        weak var controller: YouTubePlaybackController?
        init(controller: YouTubePlaybackController) { self.controller = controller }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let state = message.body as? String else { return }
            controller?.handleWebPlaybackState(paused: state == "paused")
        }
    }
}

// MARK: - Zero-reload re-parenting host

final class YouTubeHostContainerView: NSView {
    private weak var hosted: WKWebView?

    func attach(_ webView: WKWebView?) {
        hosted = webView
        guard let webView else { return }
        if webView.superview !== self {
            webView.removeFromSuperview()
            webView.translatesAutoresizingMaskIntoConstraints = true
            webView.autoresizingMask = [.width, .height]
            webView.frame = bounds
            addSubview(webView)
        } else if webView.frame != bounds {
            webView.frame = bounds
        }
        webView.needsLayout = true
        webView.needsDisplay = true
    }

    override func layout() {
        super.layout()
        if let webView = hosted, webView.superview === self, webView.frame != bounds {
            webView.frame = bounds
            webView.needsLayout = true
            webView.needsDisplay = true
        }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard window != nil, let webView = hosted else { return }
        attach(webView)
        // Kick WebKit's compositing layer on the next run-loop turn after reparenting into a new NSWindow subtree.
        DispatchQueue.main.async { [weak self, weak webView] in
            guard let self, let webView, self.window != nil, self.hosted === webView else { return }
            if webView.superview !== self { self.attach(webView) }
            webView.frame = self.bounds
            webView.needsLayout = true
            webView.needsDisplay = true
        }
    }
}

/// Attaches the controller's single live `WKWebView` into whichever slot is active (Feeds reader, floating mini-player,
/// or 1×1 audio-only host) without dismantling or reloading it.
struct YouTubeWebViewHost: NSViewRepresentable {
    var webView: PaneWebView?

    func makeNSView(context: Context) -> YouTubeHostContainerView {
        let container = YouTubeHostContainerView(frame: .zero)
        container.attach(webView)
        return container
    }

    func updateNSView(_ container: YouTubeHostContainerView, context: Context) {
        container.attach(webView)
    }

    static func dismantleNSView(_ container: YouTubeHostContainerView, coordinator: ()) {
        // Intentionally never stops or reloads the webView: another host may already own it, or is about to attach it.
    }
}

// MARK: - Quiet YouTube mark

/// Small quiet red YouTube play glyph matching `FeedSourceBadge.youTubeRed`.
struct YouTubeMiniMark: View {
    var width: CGFloat = 18
    var height: CGFloat = 13

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: height * 0.28, style: .continuous)
                .fill(FeedSourceBadge.youTubeRed)
                .frame(width: width, height: height)
            Image(systemName: "play.fill")
                .font(.system(size: height * 0.52, weight: .bold))
                .foregroundStyle(.white)
                .offset(x: 0.5)
        }
        .accessibilityHidden(true)
    }
}

/// Small subtle icon button for mini-player micro-bars.
private struct YouTubeMicroButton: View {
    @Environment(\.apPalette) private var p
    @State private var hover = false
    var symbol: String
    var help: String
    var label: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(hover ? p.ink : p.dim)
                .frame(width: 22, height: 22)
                .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(hover ? p.card2 : .clear))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover = $0 }
        .apHelp(help)
        .accessibilityLabel(Text(label))
    }
}

// MARK: - Floating mini-player

/// Floating 16:9 mini video card (~280×158 pt video frame + sleek bottom micro-bar) in the bottom-left overlay.
struct YouTubeFloatingMiniPlayer: View {
    @Environment(\.apPalette) private var p
    @Environment(\.apStaticRendering) private var staticRendering
    var controller: YouTubePlaybackController

    static let videoWidth: CGFloat = 280
    static let videoHeight: CGFloat = 158
    static let corner: CGFloat = 12

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color.black
                if !staticRendering {
                    YouTubeWebViewHost(webView: controller.webView)
                } else {
                    YouTubeMiniMark(width: 34, height: 24)
                }
            }
            .frame(width: Self.videoWidth, height: Self.videoHeight)
            .clipped()

            Rectangle().fill(p.line).frame(height: 1)

            HStack(spacing: 6) {
                Button { controller.returnToVideo() } label: {
                    HStack(spacing: 7) {
                        YouTubeMiniMark(width: 18, height: 13)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(controller.title)
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            if !controller.channel.isEmpty {
                                Text(controller.channel)
                                    .font(.system(size: 10.5))
                                    .foregroundStyle(p.dim)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp("Return to video in Feeds — \(controller.title)")
                .accessibilityLabel(Text("Back to video: \(controller.title)"))

                HStack(spacing: 2) {
                    YouTubeMicroButton(symbol: "arrow.up.right.square",
                                       help: "Back to video in Feeds",
                                       label: "Back to video") {
                        controller.returnToVideo()
                    }
                    YouTubeMicroButton(symbol: "speaker.wave.2",
                                       help: "Audio only (keep listening in sidebar)",
                                       label: "Audio only") {
                        controller.setAudioOnly(true)
                    }
                    YouTubeMicroButton(symbol: "xmark",
                                       help: "Close video",
                                       label: "Close video") {
                        controller.stop()
                    }
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .background(p.card)
        }
        .frame(width: Self.videoWidth)
        .background(p.card)
        .clipShape(RoundedRectangle(cornerRadius: Self.corner, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Self.corner, style: .continuous).strokeBorder(p.line, lineWidth: 1))
        .shadow(color: .black.opacity(p.isDark ? 0.45 : 0.16), radius: 16, x: 0, y: 6)
    }
}

// MARK: - Audio-only sidebar bar

/// Compact podcast-style bar for audio-only YouTube playback in the bottom-left sidebar.
struct YouTubeAudioBar: View {
    @Environment(\.apPalette) private var p
    var controller: YouTubePlaybackController
    /// Short-window compact circle form, matching Podcast `MiniPlayer`.
    var compact = false
    @State private var hoverVideo = false

    var body: some View {
        if controller.presentation == .audioOnly, controller.isActive {
            Group {
                if compact { compactView } else { wideView }
            }
            .transition(.opacity)
        }
    }

    private var wideView: some View {
        VStack(spacing: 5) {
            HStack(spacing: 8) {
                Button { controller.returnToVideo() } label: {
                    HStack(spacing: 8) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(FeedSourceBadge.youTubeRed.opacity(p.isDark ? 0.22 : 0.14))
                            YouTubeMiniMark(width: 18, height: 13)
                        }
                        .frame(width: 30, height: 30)

                        VStack(alignment: .leading, spacing: 1) {
                            Text(controller.title)
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(p.ink)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            Text(subline)
                                .font(.system(size: 11.5))
                                .foregroundStyle(p.dim)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .apHelp("\(controller.title) · \(controller.channel) · click to open in Feeds")
                .accessibilityLabel(Text("\(controller.title), \(controller.channel). Open video in Feeds"))

                playPauseButton
            }

            HStack(spacing: 4) {
                Button { controller.setAudioOnly(false) } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "pip.enter")
                            .font(.system(size: 10, weight: .semibold))
                        Text("Show video")
                            .font(.system(size: 11, weight: .medium))
                    }
                    .foregroundStyle(hoverVideo ? p.ink : p.dim)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(hoverVideo ? p.card2 : .clear))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .onHover { hoverVideo = $0 }
                .apHelp("Open floating mini video player")
                .accessibilityLabel(Text("Show video"))

                Spacer(minLength: 2)

                YouTubeMicroButton(symbol: "xmark",
                                   help: "Stop audio and close player",
                                   label: "Close video") {
                    controller.stop()
                }
            }
        }
        .padding(.leading, 8)
        .padding(.trailing, 6)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.card))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(p.line))
        .contextMenu { menuItems }
    }

    private var subline: String {
        if controller.isPaused {
            return controller.channel.isEmpty ? "Paused" : "Paused · \(controller.channel)"
        }
        return controller.channel.isEmpty ? "YouTube audio" : controller.channel
    }

    private var playPauseButton: some View {
        let playing = !controller.isPaused
        return Button { controller.togglePlayPause() } label: {
            Image(systemName: playing ? "pause.fill" : "play.fill")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(playing ? Color.white : p.ink)
                .frame(width: 26, height: 26)
                .background(Circle().fill(playing ? FeedSourceBadge.youTubeRed : p.card))
                .overlay(Circle().strokeBorder(playing ? FeedSourceBadge.youTubeRed : p.line))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .apHelp(playing ? "Pause YouTube audio" : "Resume YouTube audio")
        .accessibilityLabel(Text(playing ? "Pause" : "Play"))
    }

    private var compactView: some View {
        Button { controller.togglePlayPause() } label: {
            ZStack {
                Circle().fill(p.card)
                Circle().strokeBorder(controller.isPaused ? p.line : FeedSourceBadge.youTubeRed, lineWidth: 2)
                YouTubeMiniMark(width: 18, height: 13)
            }
            .frame(width: 40, height: 40)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .apHelp("\(controller.title) · \(controller.isPaused ? "click to play" : "click to pause")")
        .accessibilityLabel(Text("\(controller.title). \(controller.isPaused ? "Play" : "Pause")"))
        .contextMenu { menuItems }
    }

    @ViewBuilder private var menuItems: some View {
        Button("Back to video") { controller.returnToVideo() }
        Button("Show video") { controller.setAudioOnly(false) }
        Divider()
        Button(controller.isPaused ? "Play" : "Pause") { controller.togglePlayPause() }
        Button("Stop") { controller.stop() }
    }
}

// MARK: - Hidden 1×1 audio-only web host & shell overlay

/// Keeps the live `WKWebView` mounted in the window hierarchy at 1×1 px while in `.audioOnly` mode so audio
/// continues uninterrupted without reload (even if the sidebar is hidden).
struct YouTubeBackgroundHost: View {
    @Environment(\.apStaticRendering) private var staticRendering
    var controller: YouTubePlaybackController

    var body: some View {
        if !staticRendering, controller.presentation == .audioOnly, controller.webView != nil {
            YouTubeWebViewHost(webView: controller.webView)
                .frame(width: 1, height: 1)
                .opacity(0.01)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

/// Bottom-left overlay for the floating mini video player (and for the audio bar when the left sidebar is hidden).
struct YouTubeShellOverlay: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var model: ShellModel
    var menuBottomHeight: CGFloat

    var body: some View {
        let bottomInset: CGFloat = model.menuHidden ? APLayout.barHeight + 12 : max(96, menuBottomHeight + 22)
        Group {
            if model.youTube.presentation == .miniPlayer, model.youTube.isActive {
                YouTubeFloatingMiniPlayer(controller: model.youTube)
                    .padding(.leading, 10)
                    .padding(.bottom, bottomInset)
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            } else if model.menuHidden, model.youTube.presentation == .audioOnly, model.youTube.isActive {
                YouTubeAudioBar(controller: model.youTube, compact: false)
                    .frame(width: 240)
                    .shadow(color: .black.opacity(0.18), radius: 12, x: 0, y: 4)
                    .padding(.leading, 10)
                    .padding(.bottom, APLayout.barHeight + 12)
                    .transition(reduceMotion ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: model.youTube.presentation)
    }
}

// MARK: - Shell wiring

extension ShellModel {
    func wireYouTube() {
        social.onPlayVideo = { [weak self] item, video in
            guard let self else { return }
            self.youTube.play(item: item, video: video) { [weak self] url in
                self?.social.openURL(url)
            }
            self.syncYouTubeContext()
        }
        social.onStopVideo = { [weak self] in
            self?.youTube.stop()
        }
        social.onVideoContextChanged = { [weak self] in
            self?.syncYouTubeContext()
        }
        youTube.onStop = { [weak self] in
            self?.social.syncPlayingItemID(nil)
        }
        youTube.onBackToVideo = { [weak self] _ in
            self?.openPlayingYouTubeVideo()
        }
        // Mutual exclusion: never let YouTube and a podcast speak over each other.
        youTube.onWillPlay = { [weak self] in
            guard let self, self.podcast.isPlaying else { return }
            self.podcast.pause()
        }
        podcast.onWillPlay = { [weak self] in
            guard let self, self.youTube.isActive, !self.youTube.isPaused else { return }
            self.youTube.pause()
        }
        syncYouTubeContext()
    }

    /// Recomputes whether the active YouTube video is docked inside Feeds or floating in the background.
    public func syncYouTubeContext() {
        let onFeeds = (tab == .social)
        let readerVisible = onFeeds && (social.layout == .split || social.reading)
        let openID = social.openItem?.id
        let obscuredByWeb = openID != nil && (social.webItemID == openID || social.linkPage?.itemID == openID)
        youTube.updateContext(onFeedsTab: onFeeds, openItemID: obscuredByWeb ? nil : openID, readerVisible: readerVisible)
    }

    /// Switches back to Feeds and selects the playing video so it docks seamlessly into the reader.
    public func openPlayingYouTubeVideo() {
        guard let id = youTube.itemID else { return }
        if social.items.contains(where: { $0.id == id }) {
            select(.social)
            social.reveal(id)
        } else if let item = youTube.sourceItem {
            select(.social)
            social.openDetached(item)
        }
        syncYouTubeContext()
    }
}
