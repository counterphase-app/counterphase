import Foundation
import Testing
@testable import CounterphaseMail

/// Settings → Mail → Remote images: the sanitiser's Load and Ask modes, the reader's CSP, per-sender Always and the
/// pixel rule. Synthetic addresses only.
@Suite struct RemoteImagesTests {
    static let hero = #"<p>Hi</p><img src="https://images.example.net/hero.jpg" width="600" height="300" alt="Hero">"#

    func load(_ html: String) -> HTMLSanitiser.Output { HTMLSanitiser.sanitise(html, remoteImages: true) }
    func ask(_ html: String) -> HTMLSanitiser.Output { HTMLSanitiser.sanitise(html, remoteImages: false) }

    @Test func loadModeKeepsTheRemoteSourceThroughTheReaderScheme() {
        let out = load(Self.hero)
        #expect(out.html == #"<p>Hi</p><img width="600" height="300" alt="Hero" src="counterphase-image://images.example.net/hero.jpg">"#)
        #expect(out.hidden == 0 && out.blocked == 0)
        #expect(!out.html.contains("https:"), "the page never gets a network address")
    }

    @Test func askModeDropsTheSourceAndCountsItAsHidden() {
        let out = ask(Self.hero)
        #expect(out.html == #"<p>Hi</p><span class="ap-blocked" style="width:600px;height:300px"></span>"#)
        #expect(out.hidden == 1 && out.blocked == 1)
        #expect(!out.html.contains("images.example.net"))
    }

    @Test func httpAndProtocolRelativeAreUpgradedAndOtherSchemesRefused() {
        #expect(load(#"<img src="http://images.example.net/a.png">"#).html == #"<img src="counterphase-image://images.example.net/a.png">"#)
        #expect(load(#"<img src="//images.example.net/a.png?w=600&amp;h=2">"#).html
                == #"<img src="counterphase-image://images.example.net/a.png?w=600&amp;h=2">"#)
        for bad in ["javascript:alert(1)", "file:///etc/hosts", "ftp://images.example.net/a.png", "relative/a.png", "https://localhost/a.png",
                    "counterphase-image://images.example.net/a.png", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="] {
            let out = load("<img src='\(bad)'>")
            #expect(!out.html.contains("<img"), "\(bad)")
            #expect(out.hidden == 0, "\(bad) is not a remote picture Load could show")
        }
    }

    @Test func srcsetPicksTheCandidateForTheColumn() {
        let out = load(#"<img src="https://images.example.net/s.jpg" srcset="https://images.example.net/m.jpg 800w, https://images.example.net/xl.jpg 3000w" width="600">"#)
        #expect(out.html.contains(#"src="counterphase-image://images.example.net/m.jpg""#))
        #expect(!out.html.contains("srcset"))
    }

    @Test func pixelsSpacersAndTrackersNeverLoadOrCount() {
        for pixel in [#"<img src="https://images.example.net/p.gif" width="1" height="1">"#,
                      #"<img src="https://images.example.net/p.gif" width="600" height="1">"#,
                      #"<img src="https://images.example.net/p.gif" style="width:1px;height:1px">"#,
                      #"<img src="https://images.example.net/p.gif" width="2px">"#,
                      #"<img src="https://images.example.net/x/open.gif">"#,
                      #"<img src="https://images.example.net/spacer.gif" width="20" height="20">"#,
                      #"<img src="https://news.list-manage.com/track/open.php?u=1">"#,
                      #"<img src="https://images.example.net/wf/open?upn=abc">"#] {
            for out in [load(pixel), ask(pixel)] {
                #expect(!out.html.contains("<img"), "\(pixel)")
                #expect(out.hidden == 0, "\(pixel)")
            }
        }
        #expect(RemoteImages.isPixel(width: 1, height: 1) && RemoteImages.isPixel(width: 600, height: 2) && RemoteImages.isPixel(width: nil, height: 0))
        #expect(!RemoteImages.isPixel(width: 3, height: 3) && !RemoteImages.isPixel(width: nil, height: nil))
        // A wide spacer keeps its room, invisibly, rather than a grey box.
        #expect(load(#"<img src="https://images.example.net/spacer.gif" width="600" height="20">"#).html
                == #"<span class="ap-space" style="width:600px;height:20px"></span>"#)
    }

    @Test func attachedImagesAreUnchangedInBothModes() {
        let png = MailParts.InlineImage(type: "image/png", data: Data("123".utf8))
        for remote in [false, true] {
            #expect(HTMLSanitiser.sanitise(#"<img src="cid:logo@x" width="40">"#, cids: ["logo@x": png], remoteImages: remote).html
                    == #"<img width="40" src="data:image/png;base64,MTIz">"#)
        }
    }

    @Test func tooManyPicturesAreCapped() {
        let html = (0..<(RemoteImages.maxPerMessage + 5)).map { #"<img src="https://images.example.net/\#($0).jpg">"# }.joined()
        let out = load(html)
        #expect(out.html.components(separatedBy: "<img").count - 1 == RemoteImages.maxPerMessage)
        #expect(out.hidden == 5)
    }

    /// Load mode is still inert: the only addresses left are the reader's own image scheme.
    @Test(arguments: SanitiserTests.payloads)
    func loadModeKeepsEverythingElseInert(_ payload: String) {
        let out = load(payload).html
        let withoutImages = out.replacingOccurrences(of: #"src="counterphase-image://[^"]*""#, with: "", options: .regularExpression)
        #expect(SanitiserTests.violations(withoutImages).isEmpty, "\(SanitiserTests.violations(withoutImages)) in \(out)")
    }

    // MARK: Scheme and CSP

    @Test func proxiedAddressesRoundTrip() throws {
        let url = try #require(URL(string: "https://images.example.net/a/b.jpg?w=600&q=80#top"))
        let proxied = try #require(RemoteImages.proxied(url))
        #expect(proxied == "counterphase-image://images.example.net/a/b.jpg?w=600&q=80")
        #expect(RemoteImages.original(try #require(URL(string: proxied)))?.absoluteString == "https://images.example.net/a/b.jpg?w=600&q=80")
        #expect(RemoteImages.proxied(try #require(URL(string: "http://images.example.net/a.jpg"))) == nil)
        for other in ["https://images.example.net/a.jpg", "counterphase-image://localhost/a", "file:///etc/hosts", "counterphase-image:/a"] {
            #expect(RemoteImages.original(try #require(URL(string: other))) == nil, "\(other)")
        }
        #expect(RemoteImages.original(try #require(URL(string: "counterphase-image://user:pw@images.example.net/a.jpg")))?.absoluteString
                == "https://images.example.net/a.jpg", "no credentials are sent")
    }

    @Test func cspAllowsRemotePicturesOnlyInLoadMode() {
        let ask = RemoteImages.contentSecurityPolicy(remoteImages: false)
        let load = RemoteImages.contentSecurityPolicy(remoteImages: true)
        #expect(ask.contains("img-src data:;"))
        #expect(load.contains("img-src data: counterphase-image:;"))
        for csp in [ask, load] {
            #expect(!csp.contains("http") && !csp.contains("*"), "the page itself may never reach the network")
            #expect(csp.contains("default-src 'none'") && csp.contains("script-src 'none'") && csp.contains("connect-src 'none'"))
        }
        #expect(MessageRender.contentSecurityPolicy == ask)
    }

    @Test func documentsCarryTheirMode() {
        let parts = MailParts(html: Self.hero, plain: nil)
        let loaded = MessageRender.document(parts, remoteImages: true)
        #expect(loaded.remoteImages && loaded.hidden == 0)
        #expect(loaded.html.contains("counterphase-image://images.example.net/hero.jpg"))
        #expect(MessageRender.loadsRemoteImages(loaded.html))
        let asked = MessageRender.document(parts)
        #expect(!asked.remoteImages && asked.hidden == 1)
        #expect(!MessageRender.loadsRemoteImages(asked.html))
        let thumbnail = MessageRender.document(parts, thumbnail: true, remoteImages: true)
        #expect(!thumbnail.remoteImages && !MessageRender.loadsRemoteImages(thumbnail.html), "miniatures never load pictures")
        // A message cannot switch the mode on by writing the policy into its own body.
        let forged = MessageRender.document(MailParts(html: "<p>" + RemoteImages.contentSecurityPolicy(remoteImages: true) + "</p>", plain: nil))
        #expect(!MessageRender.loadsRemoteImages(forged.html))
        #expect(!MessageRender.loadsRemoteImages("<html><head>" + RemoteImages.contentSecurityPolicy(remoteImages: true) + "</head>"),
                "only documents this process rendered")
    }

    // MARK: Policy

    @Test func perSenderAlways() {
        let ask = RemoteImagePolicy(mode: .ask, senders: [" News@Example.org "])
        #expect(ask.loads(sender: "news@example.org"))
        #expect(ask.loads(sender: "NEWS@EXAMPLE.ORG"))
        #expect(!ask.loads(sender: "other@example.org"))
        #expect(!ask.loads(sender: ""))
        #expect(RemoteImagePolicy(mode: .load).loads(sender: "anyone@example.org"))
        #expect(RemoteImagePolicy().mode == .ask, "images ask first by default")
        #expect(RemoteImagePolicy(mode: .ask, senders: ["", "  "]).senders.isEmpty)
    }
}
