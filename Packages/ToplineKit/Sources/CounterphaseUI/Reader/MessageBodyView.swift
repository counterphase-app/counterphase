// The message body: the sanitised document (CounterphaseMail's MessageRender) in a web view that cannot reach anything.
// Started as a copy of ToplineUI's MailHTMLView and MailHTMLPolicy (brief §2: reused by copying); unlike Topline,
// Counterphase never lets the page load remote content itself and never follows a link inside the body: a click on a
// link (http or https only; the sanitiser keeps no other address) is cancelled and handed to the reader, which opens
// it in its in-app browser pane or the default browser (ReaderLinks.swift). Only a link activation or a choice made in
// the link menu a moment ago is handed over; anything else is cancelled silently.
//
// Four layers, each enough on its own to keep a message from fetching anything:
// 1. the sanitiser rebuilds the markup from a whitelist with no network references and no hrefs;
// 2. the document carries a CSP that allows nothing but inline styles and data: images;
// 3. a content rule list blocks every load except data: and about:blank;
// 4. the navigation policy allows only the message's own about:blank document, JavaScript is off and the data
//    store is non-persistent (no cookies, no storage).
//
// Remote pictures (Settings → Mail → Remote images, Ask first by default): the sanitiser rewrites each https picture to
// `counterphase-image://…`, the document's CSP allows that scheme for images, and the rule list in use lets it through
// for images only. `MessageImageScheme` then fetches the picture natively through the shared image store (https only,
// ephemeral session, no cookies, no referrer, size caps, raster images only). It serves only documents rendered with
// remote images on, so a page without them still reaches nothing.

#if os(macOS)
import AppKit
import SwiftUI
import WebKit
import CounterphaseMail
import CounterphaseCore

enum MessageBodyPolicy {
    /// Shown instead of the message when the blocking rule list cannot be installed (final review, 3 December 2026,
    /// Astra #9): the reader fails closed. Plain text only, escaped, under a CSP that allows nothing but inline style.
    static func plainFallback(_ document: String) -> String {
        let text = HeaderParser.htmlToText(document).replacingOccurrences(of: #"[ \t]+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: #"\n\s*\n\s*"#, with: "\n\n", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let escaped = text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
        return """
            <!doctype html><html><head><meta charset="utf-8">\
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">\
            <style>body{font:14px -apple-system,sans-serif;margin:20px 26px;white-space:pre-wrap;color:#444}\
            @media (prefers-color-scheme: dark){body{color:#ccc}}</style></head>\
            <body>\(escaped)</body></html>
            """
    }

    /// What the web view loads: a document this process rendered as is; anything else is sanitised first.
    static func readerDocument(_ body: String) -> String {
        MessageRender.isRendered(body) ? body : MessageRender.document(untrustedHTML: body)
    }

    /// Only the message's own document may load, in the main frame. A clicked link is cancelled and handed over.
    static func allows(url: URL?, isMainFrame: Bool) -> Bool {
        isMainFrame && url?.absoluteString == "about:blank"
    }

    /// What a navigation in the message view means. Every navigation is cancelled except the message's own document;
    /// a link (http or https) is handed to the reader only after a click or a link-menu choice. Pure, so it is tested.
    enum Navigation: Equatable {
        case load
        case cancel
        case link(URL, ReaderLinkIntent)
        /// A date the reader linked (`InlineDateHTML`): the Calendar / Reminders popover.
        case date(InlineDateLink)
    }

    static func navigation(url: URL?, isMainFrame: Bool, linkActivated: Bool, command: Bool, menuChoice: ReaderLinkIntent?) -> Navigation {
        if allows(url: url, isMainFrame: isMainFrame) { return .load }
        if let url, InlineDateLink.isDateLink(url) {
            // Only a click (or Open from the link menu) on a date opens the popover; Copy link copies nothing useful.
            guard linkActivated || (menuChoice != nil && menuChoice != .copy), let date = InlineDateLink(url: url) else { return .cancel }
            return .date(date)
        }
        guard let url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" else { return .cancel }
        if let menuChoice { return .link(url, menuChoice) }
        if linkActivated { return .link(url, .click(command: command)) }
        return .cancel
    }

    static let ruleListIdentifier = "counterphase.reader.block-all.v1"
    static let imageRuleListIdentifier = "counterphase.reader.images.v1"

    /// As `blockAllRules`, plus images (only) from the reader's own image scheme, served by `MessageImageScheme`.
    static let imageRules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},\
        {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},\
        {"trigger":{"url-filter":"^about:blank$"},"action":{"type":"ignore-previous-rules"}},\
        {"trigger":{"url-filter":"^\(RemoteImages.scheme):","resource-type":["image"]},"action":{"type":"ignore-previous-rules"}}]
        """

    /// WebKit content rules: block every load, then let data: (attached images) and the about:blank document through.
    static let blockAllRules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},\
        {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},\
        {"trigger":{"url-filter":"^about:blank$"},"action":{"type":"ignore-previous-rules"}}]
        """

    /// A rough plain-text version for image rendering, where a web view cannot draw, and the text a Reading list item
    /// keeps. Every character reference is decoded and a newsletter's invisible preheader padding ("&#847; &#8199;
    /// &#173;") removed (`ReadableText`), so no entity or run of blank lines reaches a preview, gist or summary.
    static func plainText(_ html: String) -> String {
        var s = html.replacingOccurrences(of: "(?is)<head\\b.*?</head>|<style\\b.*?</style>|<script\\b.*?</script>|<!--.*?-->", with: "",
                                          options: .regularExpression)
        s = s.replacingOccurrences(of: "(?i)<br\\s*/?>|</p>|</div>|</h[1-6]>|</li>|</tr>", with: "\n", options: .regularExpression)
        s = s.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        return ReadableText.clean(s).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A web view configuration that runs no script, keeps nothing and opens nothing. `images` serves the reader's
    /// image scheme.
    @MainActor static func configuration(images: MessageImageScheme? = nil) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        if let images { configuration.setURLSchemeHandler(images, forURLScheme: RemoteImages.scheme) }
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.preferences.isElementFullscreenEnabled = false
        configuration.preferences.isFraudulentWebsiteWarningEnabled = false
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        configuration.suppressesIncrementalRendering = true
        return configuration
    }
}

/// A non-scriptable web view for one message. Every message gets a fresh, non-persistent data store.
struct MessageBodyView: NSViewRepresentable {
    /// A document from MessageRender, or untrusted HTML that is sanitised before it is shown.
    let html: String
    /// When true, light backgrounds and dark text are remapped by luminance in WebKit's private client world.
    var darkMode: Bool = false
    /// Active Counterphase dark style, used to align the darkened reader surfaces with the surrounding chrome.
    var darkStyle: DarkStyle = .black
    /// Called with a link the owner clicked or chose from the link menu; the reader decides where it opens.
    var onLink: @MainActor (URL, ReaderLinkIntent) -> Void = { _, _ in }
    /// Dates ahead in the text become quiet links (`MessageRender.linkingDates`) when set: the mail's sent time (nil
    /// when unknown) and what a click does. Nil leaves the text as it is.
    var dates: InlineDates? = nil
    /// When true, the web view sits inside an outer SwiftUI `ScrollView`: it measures its full content height
    /// (reacting to resizes, images and folded-quote toggles) and forwards vertical scroll events to the outer scroll view.
    var embedsInScrollView: Bool = false
    /// When true, uses tighter padding suitable for an email rendered inside a unified conversation card.
    var compactPadding: Bool = false
    /// Optional reading typography (Settings → Appearance → Reading typography) applied to plain-text and default mail text.
    var readingStyle: ReadingStyle = ReadingStyleStore.shared.style
    /// Called on the main actor whenever the rendered document height changes (used when `embedsInScrollView` is true).
    var onContentHeight: (@MainActor (CGFloat) -> Void)? = nil

    struct InlineDates {
        var sent: Date?
        var open: @MainActor (InlineDateLink) -> Void
    }

    static let heightHandlerName = "counterphaseBodyHeight"

    func makeCoordinator() -> Coordinator {
        Coordinator(darkMode: darkMode, darkStyle: darkStyle, onLink: onLink,
                    embedsInScrollView: embedsInScrollView, compactPadding: compactPadding,
                    readingStyle: readingStyle,
                    onContentHeight: onContentHeight)
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = MessageBodyPolicy.configuration(images: context.coordinator.images)
        if embedsInScrollView {
            config.userContentController.add(WeakScriptMessageHandler(context.coordinator),
                                             contentWorld: .defaultClient,
                                             name: Self.heightHandlerName)
        }
        let webView = ReaderLinkWebView(frame: .zero, configuration: config)
        webView.forwardVerticalScroll = embedsInScrollView
        webView.chose = { [weak coordinator = context.coordinator] in coordinator?.latch.set($0) }
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        webView.allowsMagnification = true
        webView.setAccessibilityLabel("Message body")
        ReaderDarkEngine.update(webView, dark: darkMode, style: darkStyle, observeDynamic: false, evaluateNow: false)
        context.coordinator.dates = dates
        context.coordinator.load(html: html, in: webView)
        return webView
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        context.coordinator.onLink = onLink
        context.coordinator.dates = dates
        context.coordinator.embedsInScrollView = embedsInScrollView
        context.coordinator.onContentHeight = onContentHeight
        if let linkWebView = webView as? ReaderLinkWebView {
            linkWebView.forwardVerticalScroll = embedsInScrollView
        }
        context.coordinator.setCompactPadding(compactPadding, in: webView)
        context.coordinator.setReadingStyle(readingStyle, in: webView)
        context.coordinator.setDarkMode(darkMode, style: darkStyle, in: webView)
        context.coordinator.load(html: html, in: webView)
    }

    static func dismantleNSView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.loadTask?.cancel()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: Self.heightHandlerName, contentWorld: .defaultClient)
        webView.stopLoading()
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
    }

    /// Weak bridge so `WKUserContentController` never retains `Coordinator`.
    private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
        weak var target: (any WKScriptMessageHandler)?
        init(_ target: any WKScriptMessageHandler) { self.target = target }
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            target?.userContentController(userContentController, didReceive: message)
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var onLink: @MainActor (URL, ReaderLinkIntent) -> Void
        var dates: InlineDates?
        var darkMode: Bool
        var darkStyle: DarkStyle
        var embedsInScrollView: Bool
        var compactPadding: Bool
        var readingStyle: ReadingStyle
        var onContentHeight: (@MainActor (CGFloat) -> Void)?
        var loadTask: Task<Void, Never>?
        let images = MessageImageScheme()
        /// Open here / Open in browser from the link menu, for the navigation it starts.
        var latch = LinkIntentLatch()
        private var loaded: String?
        private var hasFinishedLoad = false
        private var lastReportedHeight: CGFloat = 0

        init(darkMode: Bool, darkStyle: DarkStyle, onLink: @escaping @MainActor (URL, ReaderLinkIntent) -> Void,
             embedsInScrollView: Bool = false, compactPadding: Bool = false,
             readingStyle: ReadingStyle = ReadingStyle(),
             onContentHeight: (@MainActor (CGFloat) -> Void)? = nil) {
            self.darkMode = darkMode
            self.darkStyle = darkStyle
            self.onLink = onLink
            self.embedsInScrollView = embedsInScrollView
            self.compactPadding = compactPadding
            self.readingStyle = readingStyle
            self.onContentHeight = onContentHeight
        }

        func setReadingStyle(_ style: ReadingStyle, in webView: WKWebView) {
            guard style != readingStyle else { return }
            readingStyle = style
            guard hasFinishedLoad else { return }
            applyReadingStyle(in: webView)
        }

        private func applyReadingStyle(in webView: WKWebView) {
            let mailSize = max(12, min(22, Int((readingStyle.size - 3).rounded())))
            let family = readingStyle.face.cssFamily.replacingOccurrences(of: "'", with: "\\'")
            let lh = String(format: "%.2f", readingStyle.spacing.lineHeight)
            let isDefault = readingStyle.face == .system && abs(readingStyle.size - ReadingStyle.defaultSize) < 0.5 && readingStyle.spacing == .normal
            let js = isDefault
                ? "document.getElementById('cp-reading-font')?.remove();"
                : """
                (function(){
                    let st = document.getElementById('cp-reading-font');
                    if (!st) { st = document.createElement('style'); st.id = 'cp-reading-font'; document.head.appendChild(st); }
                    st.textContent = 'html, body, pre { font-family: \(family) !important; font-size: \(mailSize)px !important; line-height: \(lh) !important; }';
                })();
                """
            webView.evaluateJavaScript(js, in: nil, in: .defaultClient) { _ in }
        }

        func setCompactPadding(_ compact: Bool, in webView: WKWebView) {
            guard compact != compactPadding else { return }
            compactPadding = compact
            guard hasFinishedLoad, embedsInScrollView else { return }
            let js = compact
                ? "if(!document.getElementById('cp-compact-pad')){const st=document.createElement('style');st.id='cp-compact-pad';st.textContent='body{padding:6px 14px 14px 14px !important}';document.head.appendChild(st);}"
                : "document.getElementById('cp-compact-pad')?.remove();"
            webView.evaluateJavaScript(js, in: nil, in: .defaultClient) { _ in }
        }

        func setDarkMode(_ dark: Bool, style: DarkStyle, in webView: WKWebView) {
            guard dark != darkMode || style != darkStyle else { return }
            darkMode = dark
            darkStyle = style
            ReaderDarkEngine.update(webView, dark: dark, style: style, observeDynamic: false, evaluateNow: hasFinishedLoad)
        }

        func load(html: String, in webView: WKWebView) {
            if loaded == html { return }
            loaded = html
            hasFinishedLoad = false
            lastReportedHeight = 0
            loadTask?.cancel()
            let rendered = MessageBodyPolicy.readerDocument(html)
            let remote = MessageRender.loadsRemoteImages(rendered)
            images.allowed = false
            let linksDates = dates != nil, sent = dates?.sent
            loadTask = Task { @MainActor [weak self, weak webView, images] in
                guard let self, let webView else { return }
                var document = rendered
                if linksDates {
                    // Dates ahead as quiet links, found off the main actor (a long newsletter takes a few milliseconds).
                    document = await Task.detached(priority: .userInitiated) {
                        MessageRender.linkingDates(rendered, now: Date(), sent: sent)
                    }.value
                    guard !Task.isCancelled else { return }
                }
                let ready = await ReaderWebView.prepare(webView, rules: remote ? .images : .shared)
                guard !Task.isCancelled else { return }
                ReaderDarkEngine.update(webView, dark: self.darkMode, style: self.darkStyle, observeDynamic: false, evaluateNow: false)
                guard ready else {
                    // No blocking rule list: the page is shown as plain text, with no pictures and nothing to fetch.
                    images.allowed = false
                    webView.loadHTMLString(MessageBodyPolicy.plainFallback(document), baseURL: nil)
                    return
                }
                images.allowed = remote
                webView.loadHTMLString(document, baseURL: nil)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            hasFinishedLoad = true
            if darkMode {
                ReaderDarkEngine.update(webView, dark: true, style: darkStyle, observeDynamic: false, evaluateNow: true)
            }
            applyReadingStyle(in: webView)
            if embedsInScrollView {
                installHeightObserver(in: webView)
            }
        }

        private func installHeightObserver(in webView: WKWebView) {
            let paddingRule = compactPadding
                ? "if(!document.getElementById('cp-compact-pad')){const st=document.createElement('style');st.id='cp-compact-pad';st.textContent='body{padding:6px 14px 14px 14px !important}';document.head.appendChild(st);}"
                : ""
            let script = """
            (function(){
                \(paddingRule)
                const post = () => {
                    const body = document.body;
                    if (!body) return;
                    const h = Math.ceil(Math.max(body.scrollHeight, body.offsetHeight));
                    if (h > 0 && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.\(MessageBodyView.heightHandlerName)) {
                        window.webkit.messageHandlers.\(MessageBodyView.heightHandlerName).postMessage(h);
                    }
                };
                post();
                requestAnimationFrame(post);
                if (!window.__cpHeightObserved) {
                    window.__cpHeightObserved = true;
                    if (typeof ResizeObserver !== 'undefined' && document.body) {
                        new ResizeObserver(post).observe(document.body);
                    }
                    document.addEventListener('toggle', post, true);
                    document.addEventListener('load', post, true);
                }
            })();
            """
            webView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == MessageBodyView.heightHandlerName,
                  let raw = (message.body as? NSNumber)?.doubleValue else { return }
            let clamped = max(60, min(CGFloat(raw), 24_000))
            if abs(clamped - lastReportedHeight) >= 1 {
                lastReportedHeight = clamped
                onContentHeight?(clamped)
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let isMain = navigationAction.targetFrame?.isMainFrame ?? false
            let url = navigationAction.request.url
            let choice = url?.absoluteString == "about:blank" ? nil : latch.take()
            let decision = MessageBodyPolicy.navigation(url: url, isMainFrame: isMain,
                                                        linkActivated: navigationAction.navigationType == .linkActivated,
                                                        command: navigationAction.modifierFlags.contains(.command), menuChoice: choice)
            switch decision {
            case .load: decisionHandler(.allow)
            case .cancel: decisionHandler(.cancel)
            case .link(let target, let intent):
                decisionHandler(.cancel)
                onLink(target, intent)
            case .date(let date):
                decisionHandler(.cancel)
                dates?.open(date)
            }
        }

        /// `target="_blank"` and ⌘-click: never a new web view; a clicked link is handed over like any other.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            let decision = MessageBodyPolicy.navigation(url: navigationAction.request.url, isMainFrame: false,
                                                        linkActivated: navigationAction.navigationType == .linkActivated,
                                                        command: navigationAction.modifierFlags.contains(.command), menuChoice: latch.take())
            if case .link(let target, let intent) = decision { onLink(target, intent) }
            if case .date(let date) = decision { dates?.open(date) }
            return nil
        }
    }
}

/// Puts the block-everything rule list on a web view before anything is loaded into it.
@MainActor
enum ReaderWebView {
    /// Returns false when the rule list could not be compiled.
    @discardableResult
    static func prepare(_ webView: WKWebView, rules: BlockAllRules = .shared) async -> Bool {
        let controller = webView.configuration.userContentController
        controller.removeAllContentRuleLists()
        guard let list = await rules.list() else { return false }
        controller.add(list)
        return true
    }
}

/// Compiles the rule list once per launch. On a compile failure the reader shows plain text instead (fails closed);
/// RuleListTests keeps that from shipping.
@MainActor
final class BlockAllRules {
    static let shared = BlockAllRules()
    /// Also lets the reader's image scheme through, for documents rendered with remote images on.
    static let images = BlockAllRules(identifier: MessageBodyPolicy.imageRuleListIdentifier, rules: MessageBodyPolicy.imageRules)
    private var compiled: WKContentRuleList?
    private var failed = false
    private let store: WKContentRuleListStore?
    private let identifier: String
    private let rules: String

    init(store: WKContentRuleListStore? = nil, identifier: String = MessageBodyPolicy.ruleListIdentifier,
         rules: String = MessageBodyPolicy.blockAllRules) {
        self.store = store; self.identifier = identifier; self.rules = rules
    }

    func list() async -> WKContentRuleList? {
        if let compiled { return compiled }
        if failed { return nil }
        do {
            let list = try await (store ?? WKContentRuleListStore.default())
                .compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: rules)
            compiled = list
            return list
        } catch {
            failed = true
            return nil
        }
    }
}

/// Serves `counterphase-image://host/path` as the picture at `https://host/path`, fetched natively through the shared
/// image store (FocusImages.swift): https only, ephemeral session, no cookies or referrer, 10 MB, raster images only.
/// Serves nothing unless the loaded document was rendered with remote images on (`allowed`).
@MainActor
final class MessageImageScheme: NSObject, WKURLSchemeHandler {
    var allowed = false
    let store: FocusImageStore
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(store: FocusImageStore = .shared) { self.store = store }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard allowed, let url = task.request.url, let remote = RemoteImages.original(url) else {
            task.didFailWithError(URLError(.cancelled))
            return
        }
        let key = ObjectIdentifier(task)
        running[key] = Task { @MainActor [weak self] in
            let image = await self?.store.remoteData(remote)
            // Stopped meanwhile (the message changed): WebKit must hear nothing more about this task.
            guard let self, self.running.removeValue(forKey: key) != nil, !Task.isCancelled else { return }
            guard let image, self.allowed else {
                task.didFailWithError(URLError(.resourceUnavailable))
                return
            }
            task.didReceive(URLResponse(url: url, mimeType: image.mime, expectedContentLength: image.data.count, textEncodingName: nil))
            task.didReceive(image.data)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
#endif
