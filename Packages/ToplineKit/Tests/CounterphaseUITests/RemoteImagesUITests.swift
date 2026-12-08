#if os(macOS)
import AppKit
import Foundation
import SwiftUI
import Testing
import WebKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

/// Settings → Mail → Remote images in the app: the stored preference, the reader's image rule list, the scheme handler
/// in a real web view, and Focus following the setting. Synthetic addresses only; no test reaches the network.
@MainActor @Suite(.serialized) struct RemoteImagesUITests {
    @Test func preferencesDefaultToAskAndKeepOlderRecords() throws {
        #expect(MailPreferences().remoteImages == .ask)
        let old = try JSONDecoder().decode(MailPreferences.self, from: Data(#"{"markReadOnOpen":true}"#.utf8))
        #expect(old.remoteImages == .ask && old.markReadOnOpen)
        let ask = try JSONDecoder().decode(MailPreferences.self, from: Data(#"{"remoteImages":"ask"}"#.utf8))
        #expect(ask.remoteImages == .ask)
        let unknown = try JSONDecoder().decode(MailPreferences.self, from: Data(#"{"remoteImages":"never"}"#.utf8))
        #expect(unknown.remoteImages == .ask, "a value from a newer build falls back")
    }

    @Test func alwaysForThisSenderIsRememberedOnce() throws {
        var senders = MailImageSenders()
        let first = senders.add(" News@Example.org "), again = senders.add("news@example.org"), empty = senders.add("  ")
        #expect(first)
        #expect(!again, "once")
        #expect(!empty)
        #expect(senders.senders == ["news@example.org"])
        #expect(senders.policy(.ask).loads(sender: "NEWS@example.org"))
        #expect(!senders.policy(.ask).loads(sender: "other@example.org"))
        let store = try CounterphaseStore.inMemory()
        try store.setSetting(MailImageSenders.key, json: senders)
        #expect(store.preference(MailImageSenders.key, default: MailImageSenders()) == senders)
    }

    // MARK: The reader's rule list

    /// WebKit's semantics on the image rule JSON: rules apply in order, a resource type narrows a trigger, and
    /// ignore-previous-rules cancels earlier blocks.
    static func blocked(_ url: String, type: String) throws -> Bool {
        let rules = try #require(try JSONSerialization.jsonObject(with: Data(MessageBodyPolicy.imageRules.utf8)) as? [[String: [String: Any]]])
        var block = false
        for rule in rules {
            let filter = try #require(rule["trigger"]?["url-filter"] as? String)
            guard url.range(of: filter, options: .regularExpression) != nil else { continue }
            if let types = rule["trigger"]?["resource-type"] as? [String], !types.contains(type) { continue }
            switch rule["action"]?["type"] as? String {
            case "block": block = true
            case "ignore-previous-rules": block = false
            default: Issue.record("unexpected action")
            }
        }
        return block
    }

    @Test func imageRulesLetOnlyTheReaderSchemeThroughForImages() async throws {
        let rules = BlockAllRules(store: try ReaderWebViewTests.temporaryStore(), identifier: MessageBodyPolicy.imageRuleListIdentifier,
                                  rules: MessageBodyPolicy.imageRules)
        #expect(await rules.list() != nil)
        #expect(try !Self.blocked("counterphase-image://images.example.net/a.png", type: "image"))
        #expect(try Self.blocked("counterphase-image://images.example.net/a.css", type: "style-sheet"), "images only")
        for url in ["https://images.example.net/a.png", "http://images.example.net/a.png", "file:///etc/hosts", "//images.example.net/a.png",
                    "x-counterphase-image://images.example.net/a.png"] {
            #expect(try Self.blocked(url, type: "image"), "\(url)")
        }
        #expect(try !Self.blocked("data:image/png;base64,iVBORw0KGgo=", type: "image"))
        #expect(MessageBodyPolicy.ruleListIdentifier != MessageBodyPolicy.imageRuleListIdentifier)
    }

    // MARK: Live web view

    /// Loads the document and reads the first picture's natural width ("0" when it never arrived). Waits for the
    /// picture only when one is expected, so the main actor is not held for nothing.
    func loadDocument(_ html: String, rules: BlockAllRules, handler: MessageImageScheme,
                      expectPicture: Bool) async throws -> (WKWebView, String?) {
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 700, height: 500), configuration: MessageBodyPolicy.configuration(images: handler))
        #expect(await ReaderWebView.prepare(webView, rules: rules))
        handler.allowed = MessageRender.loadsRemoteImages(html)
        let helpers = ReaderWebViewTests()
        var width: String?
        await helpers.load(html, in: webView)
        for _ in 0..<(expectPicture ? 100 : 1) {
            width = await helpers.inspect(webView, "String(document.querySelector('img') ? document.querySelector('img').naturalWidth : -1)")
            if width != "0" { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        return (webView, width)
    }

    @Test func loadModePicturesArriveThroughTheHandlerAndNothingElseConnects() async throws {
        let fetcher = FakeImageFetcher()
        let handler = MessageImageScheme(store: FocusImageStore(fetcher: fetcher, folder: nil))
        let listener = try LoopbackListener()
        let html = """
            <p>News</p><img src="https://images.example.net/hero.png" width="600" height="300" alt="Hero">
            <img src="http://127.0.0.1:\(listener.port)/direct.png" width="1" height="1">
            <div style="background:url(http://127.0.0.1:\(listener.port)/bg.png)">x</div>
            """
        let doc = MessageRender.document(MailParts(html: html, plain: nil), remoteImages: true)
        let rules = BlockAllRules(store: try ReaderWebViewTests.temporaryStore(), identifier: MessageBodyPolicy.imageRuleListIdentifier,
                                  rules: MessageBodyPolicy.imageRules)
        let (_, width) = try await loadDocument(doc.html, rules: rules, handler: handler, expectPicture: true)
        #expect(width == "120", "the picture decoded in the page: \(width ?? "nil")")
        #expect(fetcher.requests.map(\.absoluteString) == ["https://images.example.net/hero.png"])
        #expect(listener.connections == 0, "the page itself reached nothing; the 1×1 pixel was dropped")
    }

    @Test func askModeDocumentsGetNothingFromTheHandler() async throws {
        let fetcher = FakeImageFetcher()
        let handler = MessageImageScheme(store: FocusImageStore(fetcher: fetcher, folder: nil))
        // Even a forged reference to the scheme in an Ask document is refused: the CSP, the rules and the handler.
        let doc = MessageRender.document(MailParts(html: #"<img src="https://images.example.net/hero.png" width="600" height="300">"#, plain: nil))
        let forged = doc.html.replacingOccurrences(of: "<span class=\"ap-blocked\"", with: "<img src=\"counterphase-image://images.example.net/x.png\"><span")
        let (_, width) = try await loadDocument(forged, rules: BlockAllRules(store: try ReaderWebViewTests.temporaryStore()), handler: handler,
                                               expectPicture: false)
        #expect(width == "0", "\(width ?? "nil")")
        #expect(fetcher.requests.isEmpty)
    }

    // MARK: Focus follows the setting

    @Test func focusLoadsImagesWhenTheSettingSaysSo() {
        let presenter = FocusPresenter(services: MemoryFocusServices(), player: SilentAmbientPlayer())
        presenter.open(FocusFixture.item, html: FocusPrecisionFixture.html)
        #expect(presenter.session?.imagesAllowed == false, "fixtures and Ask first wait for Load images")
        #expect(presenter.session?.hasBlockedImages == true)
        presenter.close()
        var asked: [String] = []
        presenter.loadsImages = { item in asked.append(item.addr); return true }
        presenter.open(FocusFixture.item, html: FocusPrecisionFixture.html)
        #expect(presenter.session?.imagesAllowed == true)
        #expect(presenter.session?.hasBlockedImages == false)
        #expect(asked == [FocusFixture.item.addr])
    }
}

/// The focus reader's top bar at a wide and a narrow window: nothing wraps or overflows (house rule: pills never
/// wrap). Writes PNGs when COUNTERPHASE_SNAPSHOTS names a folder.
@MainActor @Suite(.serialized) struct FocusBarLayoutTests {
    static var longItem: MailItem {
        var item = FocusFixture.item
        item.subject = "Three streets, one year later: what changed when the neighbourhood closed its roads to cars on Sundays"
        return item
    }

    func bar(ambient: AmbientKind, tasks: TaskAppsModel?) -> (some View, FocusReaderModel) {
        let services = MemoryFocusServices()
        services.prefs.ambient = ambient
        let model = FocusReaderModel(item: Self.longItem, html: FocusPrecisionFixture.html, services: services, player: SilentAmbientPlayer(),
                                     now: MailFixtures.now)
        let view = FocusBar(model: model, dismiss: {})
            .environment(\.knowledgeActions, KnowledgeActions(summarise: { _ in }, handOver: { _ in }))
            .environment(\.taskApps, tasks)
        return (view, model)
    }

    @Test(arguments: [(1000.0, AmbientKind.off), (700.0, AmbientKind.off), (1000.0, AmbientKind.brown), (700.0, AmbientKind.brown),
                      (560.0, AmbientKind.brown)])
    func barStaysOnOneLine(_ width: Double, _ ambient: AmbientKind) throws {
        let tasks = try TaskHarness().model
        let (view, model) = bar(ambient: ambient, tasks: tasks)
        #expect(model.hasBlockedImages, "the worst case: every pill is offered")
        for dark in [false, true] {
            let content = view.counterphaseTheme().environment(\.colorScheme, dark ? .dark : .light)
            let controller = NSHostingController(rootView: content)
            let host = controller.view
            host.frame = NSRect(x: 0, y: 0, width: width, height: 52)
            host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            host.wantsLayer = true
            host.layer?.backgroundColor = NSColor(dark ? APPalette.dark.background : APPalette.light.background).cgColor
            // Laid out twice: the bar learns its width (the subject shows only on a wide bar), then settles.
            for _ in 0..<3 {
                host.layoutSubtreeIfNeeded()
                RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
            }
            let fits = controller.sizeThatFits(in: CGSize(width: width, height: 200))
            #expect(fits.width <= width + 0.5, "the bar overflows \(width) pt: \(fits.width)")
            #expect(fits.height <= 52.5, "the bar grew to \(fits.height) pt")
            let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            #expect(rep.pixelsWide >= Int(width))
            guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { continue }
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            let data = try #require(rep.representation(using: .png, properties: [:]))
            try data.write(to: URL(fileURLWithPath: dir)
                .appendingPathComponent("focus-bar-\(Int(width))-\(ambient.rawValue)-\(dark ? "dark" : "light").png"))
        }
    }
}
#endif
