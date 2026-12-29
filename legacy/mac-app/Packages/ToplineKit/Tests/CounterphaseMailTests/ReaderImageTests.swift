// Images in focus reading (invented markup): which pictures survive extraction, from where, at what size, and that
// each stays exactly one U+FFFC in the reader text.

import Testing
import Foundation
@testable import CounterphaseMail

@Suite struct ReaderImageTests {
    func images(_ html: String, cids: [String: MailParts.InlineImage] = [:]) -> [ReaderImage] {
        ReaderExtract.extract(html: "<p>Intro text for the issue.</p>" + html + "<p>Closing text for the issue.</p>", cids: cids).images
    }

    @Test func srcsetChoosesTheBestCandidateUpToTwiceTheColumn() {
        #expect(ReaderExtract.bestCandidate(srcset: "a.jpg 600w, b.jpg 1200w, c.jpg 2400w", src: "s.jpg", maxWidth: 1400) == "b.jpg")
        #expect(ReaderExtract.bestCandidate(srcset: "a.jpg 1x, b.jpg 2x, c.jpg 3x", src: "s.jpg", maxWidth: 1400) == "b.jpg")
        #expect(ReaderExtract.bestCandidate(srcset: "c.jpg 3000w, d.jpg 4000w", src: "s.jpg", maxWidth: 1400) == "c.jpg", "smallest when all are too big")
        #expect(ReaderExtract.bestCandidate(srcset: "b.jpg 2x", src: "s.jpg", maxWidth: 1400) == "b.jpg", "src counts as 1x")
        #expect(ReaderExtract.bestCandidate(srcset: "", src: "s.jpg", maxWidth: 1400) == "s.jpg")
        let doc = images(#"<img src="https://cdn.example.net/p/400.jpg" srcset="https://cdn.example.net/p/800.jpg 800w, https://cdn.example.net/p/1600.jpg 1600w" width="600" height="400" alt="Allotments">"#)
        // The plain src is kept as the fallback (7 December 2026).
        #expect(doc == [ReaderImage(src: "https://cdn.example.net/p/800.jpg", alt: "Allotments", width: 600, height: 400,
                                    fallbacks: ["https://cdn.example.net/p/400.jpg"])])
    }

    @Test func figureKeepsItsCaption() {
        let doc = ReaderExtract.extract(html: """
            <p>Before the picture.</p>
            <figure><img src="https://cdn.example.net/canal.jpg" width="1200" height="800" alt="The canal at dawn">
            <figcaption>The canal at dawn, looking east.</figcaption></figure>
            <p>After the picture.</p>
            """)
        #expect(doc.blocks == [.paragraph("Before the picture."),
                               .image(ReaderImage(src: "https://cdn.example.net/canal.jpg", alt: "The canal at dawn", width: 1200, height: 800)),
                               .caption("The canal at dawn, looking east."), .paragraph("After the picture.")])
        #expect(doc.text.filter { $0 == "\u{FFFC}" }.count == 1)
        #expect(doc.offsets[2] == (doc.text as NSString).range(of: "The canal at dawn, looking east.").location)
    }

    @Test func pixelsSpacersIconsAndShareButtonsAreLeftOut() {
        let dropped = [
            #"<img src="https://news.example.net/o.gif" width="1" height="1">"#,
            #"<img src="https://news.example.net/a.png" width="2" height="300">"#,
            #"<img src="https://news.example.net/b.png" style="width:1px;height:1px">"#,
            #"<img src="https://us1.list-manage.com/track/open.php?u=1&id=2">"#,
            #"<img src="https://news.example.net/e/o/abc123">"#,
            #"<img src="https://news.example.net/images/spacer.gif" width="20">"#,
            #"<img src="https://news.example.net/hero.jpg" width="600" height="300" style="display:none">"#,
            #"<img src="https://news.example.net/brand.png" width="600" height="120" alt="Corner Letters logo">"#,
            #"<img src="https://news.example.net/ic.png" width="40" height="40" alt="">"#,
            #"<img src="https://news.example.net/s/tw.png" alt="Share on Twitter">"#,
            #"<img src="https://news.example.net/s/facebook-icon.png">"#,
            #"<img src="file:///etc/hosts" width="600" height="400">"#,
            #"<img src="javascript:alert(1)" width="600" height="400">"#,
            #"<img src="/relative/photo.jpg" width="600" height="400">"#,
            #"<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" width="600" height="400">"#,
            #"<img src="cid:missing@x" width="600" height="400">"#,
        ]
        for html in dropped { #expect(images(html).isEmpty, "\(html)") }

        let kept = images(#"<img src="https://news.example.net/photos/harbour.jpg" alt="The harbour">"#)
        #expect(kept == [ReaderImage(src: "https://news.example.net/photos/harbour.jpg", alt: "The harbour")], "no declared size is fine")
        #expect(images(#"<img src="https://news.example.net/w.jpg" width="100%" alt="Wide">"#).count == 1, "a percentage is not a pixel size")
        #expect(images(#"<img src="http://news.example.net/plain.jpg" width="640" height="480">"#).first?.src
                == "https://news.example.net/plain.jpg", "upgraded to HTTPS")
        #expect(images(#"<img src="//news.example.net/rel.jpg" width="640" height="480">"#).first?.src == "https://news.example.net/rel.jpg")
        #expect(images(#"<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://news.example.net/lazy.jpg" width="640" height="480">"#)
            .first?.src == "https://news.example.net/lazy.jpg", "lazy-loaded pictures use their real address")
    }

    @Test func attachedAndInlineImagesBecomeDataURIs() {
        let png = MailParts.InlineImage(type: "image/png", data: Data("123".utf8))
        let fromCid = images(#"<img src="cid:chart%40x" width="500" height="300" alt="Chart">"#, cids: ["chart@x": png])
        #expect(fromCid == [ReaderImage(src: "data:image/png;base64,MTIz", alt: "Chart", width: 500, height: 300)])
        #expect(!fromCid[0].isRemote)
        let inline = images(#"<img src="data:image/png;base64,MTIz" width="300" height="200">"#)
        #expect(inline.first?.src == "data:image/png;base64,MTIz")
    }

    @Test func eachImageIsOneObjectReplacementCharacter() {
        let doc = ReaderExtract.extract(html: """
            <p>One.</p><img src="https://cdn.example.net/1.jpg" width="600" height="400"><p>Two.</p>
            <img src="https://cdn.example.net/2.jpg" width="600" height="400"><img src="https://cdn.example.net/3.jpg" width="600" height="400">
            <p>Three.</p>
            """)
        #expect(doc.text == "One.\n\u{FFFC}\nTwo.\n\u{FFFC}\n\u{FFFC}\nThree.")
        #expect(doc.hasRemoteImages && doc.images.count == 3)
    }
}
