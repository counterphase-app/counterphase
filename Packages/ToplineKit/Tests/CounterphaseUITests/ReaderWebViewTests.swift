#if os(macOS)
import Foundation
import Testing
import WebKit
import CounterphaseMail
@testable import CounterphaseUI

/// The reader's web view cannot reach anything: the rule list compiles and covers every scheme but data: and
/// about:blank, and a hostile page (deliberately not sanitised) loaded into the reader's configuration makes no
/// connection to a listener on this Mac, while the same page in a plain web view does.
@MainActor @Suite(.serialized) struct ReaderWebViewTests {
    static func temporaryStore() throws -> WKContentRuleListStore {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("counterphase-rules-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return try #require(WKContentRuleListStore(url: dir))
    }

    @Test func ruleListCompiles() async throws {
        let rules = BlockAllRules(store: try Self.temporaryStore())
        #expect(await rules.list() != nil)
    }

    /// WebKit's semantics on the rule JSON: rules apply in order, and ignore-previous-rules cancels earlier blocks.
    static func blocked(_ url: String) throws -> Bool {
        let rules = try #require(try JSONSerialization.jsonObject(with: Data(MessageBodyPolicy.blockAllRules.utf8)) as? [[String: [String: String]]])
        var block = false
        for rule in rules {
            let filter = try #require(rule["trigger"]?["url-filter"])
            guard url.range(of: filter, options: .regularExpression) != nil else { continue }
            switch rule["action"]?["type"] {
            case "block": block = true
            case "ignore-previous-rules": block = false
            default: Issue.record("unexpected action")
            }
        }
        return block
    }

    @Test func everySchemeButDataAndAboutBlankIsBlocked() throws {
        for url in ["http://x.example/a.png", "https://x.example/a.css", "HTTPS://X.EXAMPLE/", "ws://x.example/s", "wss://x.example/s",
                    "file:///etc/hosts", "ftp://x.example/f", "blob:https://x.example/1", "cid:logo@x", "x-apple-data-detectors://0",
                    "about:srcdoc", "about:blank#x", "javascript:alert(1)", "//x.example/a.png", "mailto:a@example.org"] {
            #expect(try Self.blocked(url), "\(url)")
        }
        for url in ["data:image/png;base64,iVBORw0KGgo=", "about:blank"] {
            #expect(try !Self.blocked(url), "\(url)")
        }
    }

    @Test func navigationPolicyAllowsOnlyTheMessageItself() {
        #expect(MessageBodyPolicy.allows(url: URL(string: "about:blank"), isMainFrame: true))
        #expect(!MessageBodyPolicy.allows(url: URL(string: "about:blank"), isMainFrame: false))
        for s in ["https://x.example/", "file:///tmp/a.html", "data:text/html,hi", "about:srcdoc"] {
            #expect(!MessageBodyPolicy.allows(url: URL(string: s), isMainFrame: true), "\(s)")
        }
    }

    @Test func configurationRunsNoScriptAndKeepsNothing() {
        let c = MessageBodyPolicy.configuration()
        #expect(!c.defaultWebpagePreferences.allowsContentJavaScript)
        #expect(!c.preferences.javaScriptCanOpenWindowsAutomatically)
        #expect(!c.websiteDataStore.isPersistent)
        #expect(!c.preferences.isFraudulentWebsiteWarningEnabled)
    }

    @Test func readerSanitisesAnythingItDidNotRender() {
        let hostile = #"<p>Hi</p><img src="https://x.example/p.gif"><script>alert(1)</script><a href="https://x.example/">x</a>"#
        let doc = MessageBodyPolicy.readerDocument(hostile)
        #expect(MessageRender.isRendered(doc))
        #expect(!doc.contains("<script") && !doc.contains("https://x.example/p.gif"))
        // 3 December 2026: a web link keeps its address so a click reaches the reader (which opens it); nothing else does.
        #expect(doc.contains(#"<a title="x.example" href="https://x.example/" rel="noreferrer noopener">x</a>"#))
        #expect(!MessageBodyPolicy.readerDocument(#"<a href="javascript:alert(1)">y</a>"#).contains("href="))
        let rendered = MessageRender.plainDocument("Hello")
        #expect(MessageBodyPolicy.readerDocument(rendered) == rendered)
        #expect(MessageBodyPolicy.plainText(rendered) == "Hello", "static rendering skips the document's head and styles")
    }

    // MARK: Live

    static func hostilePage(port: UInt16) -> String {
        let base = "http://127.0.0.1:\(port)"
        return """
            <!doctype html><html><head><link rel="stylesheet" href="\(base)/a.css">
            <style>@import url(\(base)/b.css); body{background:url(\(base)/bg.png)}</style></head>
            <body><img src="\(base)/i.png"><iframe src="\(base)/frame"></iframe><video poster="\(base)/p.png"></video>
            <object data="\(base)/o"></object><img srcset="\(base)/s.png 2x"><p>Hello</p></body></html>
            """
    }

    /// One short turn of the main run loop, where WebKit delivers its callbacks (tests run on the main actor).
    static func turnRunLoop() { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02)) }

    /// Loads `html` and waits for the page to finish (or for `until` to hold), turning the run loop meanwhile.
    func load(_ html: String, in webView: WKWebView, until: () -> Bool = { false }) async {
        let waiter = NavigationWaiter()
        webView.navigationDelegate = waiter
        webView.loadHTMLString(html, baseURL: nil)
        let deadline = Date().addingTimeInterval(15)
        while !waiter.done, !until(), Date() < deadline {
            Self.turnRunLoop()
            await Task.yield()
        }
        // Late subresources get a moment more.
        let grace = Date().addingTimeInterval(1)
        while !until(), Date() < grace {
            Self.turnRunLoop()
            await Task.yield()
        }
        webView.navigationDelegate = nil
    }

    @Test func aPlainWebViewReachesTheListenerSoTheCheckIsReal() async throws {
        let listener = try LoopbackListener()
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 300))
        await load(Self.hostilePage(port: listener.port), in: webView) { listener.connections > 0 }
        #expect(listener.connections > 0, "control: without the reader's protections the page does fetch")
    }

    @Test func theReaderConfigurationMakesNoConnection() async throws {
        let listener = try LoopbackListener()
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 300), configuration: MessageBodyPolicy.configuration())
        #expect(await ReaderWebView.prepare(webView, rules: BlockAllRules(store: try Self.temporaryStore())))
        // Unsanitised on purpose: the rule list alone must hold. The data: image must still load.
        let page = Self.hostilePage(port: listener.port).replacingOccurrences(of: "<p>Hello</p>", with: "<p>Hello</p><img id=\"d\" src=\"\(Self.pixel)\"><script>document.title = 'ran'</script>")
        await load(page, in: webView) { listener.connections > 0 }
        #expect(listener.connections == 0)
        let state = await inspect(webView, "document.body.innerText.trim() + '|' + document.getElementById('d').naturalWidth + '|' + document.title")
        #expect(state == "Hello|1|", "the page rendered, its inline image loaded and its own script did not run")
    }

    static let pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

    /// Runs a script in the app's own content world (the page's script stays off) and returns its string result.
    func inspect(_ webView: WKWebView, _ script: String) async -> String? {
        var result: String?
        var done = false
        webView.evaluateJavaScript(script, in: nil, in: .defaultClient) { r in
            result = try? r.get() as? String
            done = true
        }
        let deadline = Date().addingTimeInterval(10)
        while !done, Date() < deadline {
            Self.turnRunLoop()
            await Task.yield()
        }
        return result
    }
}

@MainActor
final class NavigationWaiter: NSObject, WKNavigationDelegate {
    var done = false
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done = true }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { done = true }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { done = true }
}

/// A TCP listener on 127.0.0.1 that counts connections and closes each at once.
final class LoopbackListener: @unchecked Sendable {
    let port: UInt16
    private let fd: Int32
    private let source: DispatchSourceRead
    private let lock = NSLock()
    private var count = 0

    var connections: Int { lock.withLock { count } }

    init() throws {
        let sock = socket(AF_INET, SOCK_STREAM, 0)
        guard sock >= 0 else { throw POSIXError(.EIO) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        addr.sin_port = 0
        let bound = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(sock, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard bound == 0, listen(sock, 64) == 0 else { close(sock); throw POSIXError(.EADDRINUSE) }
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(sock, $0, &len) } }
        _ = fcntl(sock, F_SETFL, O_NONBLOCK)
        fd = sock
        port = UInt16(bigEndian: addr.sin_port)
        source = DispatchSource.makeReadSource(fileDescriptor: sock, queue: DispatchQueue(label: "loopback-listener"))
        source.setEventHandler { [weak self] in
            while case let client = accept(sock, nil, nil), client >= 0 {
                close(client)
                self?.bump()
            }
        }
        source.resume()
    }

    private func bump() {
        lock.withLock { count += 1 }
    }

    deinit {
        source.cancel()
        close(fd)
    }
}

/// Embedded mail body height measurement (`MessageBodyView.embeddedHeightScript`): verifies that viewport-locking email
/// CSS (`html, body { height: 100% !important }`, converted `<body style="height: 100%; overflow-x: hidden">`, `100vh`,
/// `float`, `position: absolute/fixed`) expands to the full content height rather than staying trapped at 240 pt, and
/// shrinks cleanly when content gets shorter.
@MainActor @Suite(.serialized) struct MessageBodyHeightTests {
    private final class HeightRecorder: NSObject, WKScriptMessageHandler {
        var heights: [CGFloat] = []
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == MessageBodyView.heightHandlerName,
                  let raw = (message.body as? NSNumber)?.doubleValue else { return }
            heights.append(CGFloat(raw))
        }
    }

    private func measure(untrustedHTML: String, frameHeight: CGFloat = 240) async throws -> CGFloat {
        let doc = MessageRender.document(untrustedHTML: untrustedHTML)
        let config = MessageBodyPolicy.configuration()
        let recorder = HeightRecorder()
        config.userContentController.add(recorder, contentWorld: .defaultClient, name: MessageBodyView.heightHandlerName)
        config.userContentController.addUserScript(WKUserScript(source: MessageBodyView.embeddedHeightScript,
                                                                injectionTime: .atDocumentEnd,
                                                                forMainFrameOnly: true,
                                                                in: .defaultClient))
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 900, height: frameHeight), configuration: config)
        #expect(await ReaderWebView.prepare(webView, rules: BlockAllRules(store: try ReaderWebViewTests.temporaryStore())))
        let waiter = NavigationWaiter()
        webView.navigationDelegate = waiter
        webView.loadHTMLString(doc, baseURL: nil)
        let deadline = Date().addingTimeInterval(10)
        while (!waiter.done || recorder.heights.isEmpty), Date() < deadline {
            ReaderWebViewTests.turnRunLoop()
            await Task.yield()
        }
        webView.navigationDelegate = nil
        return try #require(recorder.heights.last, "height handler should report a height")
    }

    @Test func expandsWhenEmailLocksBodyHeightTo100PercentWithOverflow() async throws {
        // HTMLSanitiser turns `<body style="...">` into `<div style="...">`, while `<style>html, body { height: 100% !important; }`
        // still targets the wrapper document. Without embedded-scroll CSS this stayed clipped at 240 pt with an inner scrollbar.
        let html = """
            <html><head><style>
            html, body { height: 100% !important; width: 100% !important; margin: 0 !important; padding: 0 !important; }
            </style></head>
            <body style="height: 100%; overflow-x: hidden; background: #e9ebed;">
              <div style="height: 920px; max-width: 600px; margin: 0 auto; background: #fff;">Alert body</div>
            </body></html>
            """
        let height = try await measure(untrustedHTML: html)
        #expect(height >= 910 && height <= 960, "expected ~920, got \(height)")
    }

    @Test func expandsViewportHeightScrollWrapper() async throws {
        let html = """
            <html><body>
              <div style="height: 100vh; overflow-y: auto;">
                <div style="height: 880px;">Long notification</div>
              </div>
            </body></html>
            """
        let height = try await measure(untrustedHTML: html)
        #expect(height >= 870 && height <= 940, "expected ~912 (880 + body padding), got \(height)")
    }

    @Test func expandsViewportHeightWrapperBelowHeader() async throws {
        let html = """
            <html><body>
              <div style="height: 60px;">Logo header</div>
              <div style="height: 100vh; overflow-y: auto;">
                <div style="height: 800px;">Long notification</div>
              </div>
            </body></html>
            """
        let height = try await measure(untrustedHTML: html)
        #expect(height >= 860 && height <= 930, "expected ~892, got \(height)")
    }

    @Test func expandsFloatedAndAbsoluteLayouts() async throws {
        let floated = try await measure(untrustedHTML: "<div style=\"float: left; width: 100%; height: 850px;\">Floated</div>")
        #expect(floated >= 850 && floated <= 910, "floated expected ~882, got \(floated)")
        let absolute = try await measure(untrustedHTML: "<div style=\"position: absolute; top: 0; left: 0; height: 840px;\">Absolute</div>")
        #expect(absolute >= 840 && absolute <= 900, "absolute expected ~856, got \(absolute)")
    }

    @Test func shrinksFromTallFrameEvenWithBodyHeight100Percent() async throws {
        let html = """
            <html><head><style>
            html, body { height: 100% !important; margin: 0 !important; padding: 0 !important; }
            </style></head>
            <body><div style="height: 460px;">Short message</div></body></html>
            """
        let height = try await measure(untrustedHTML: html, frameHeight: 1200)
        #expect(height >= 455 && height <= 480, "expected ~460 (shrunk from 1200), got \(height)")
    }

    @Test func ignoresHiddenPreheadersWhenMeasuring() async throws {
        let html = """
            <html><head><style>body { margin: 0; padding: 0; }</style></head>
            <body>
              <div style="display: none; max-height: 0; overflow: hidden;"><div style="height: 1500px;">Preheader</div></div>
              <div style="height: 310px;">Visible content</div>
            </body></html>
            """
        let height = try await measure(untrustedHTML: html)
        #expect(height >= 305 && height <= 330, "expected ~310, got \(height)")
    }
}
#endif
