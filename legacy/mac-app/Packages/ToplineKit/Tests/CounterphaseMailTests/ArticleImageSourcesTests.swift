// Article pictures as the common feed platforms mark them up (7 December 2026: a WordPress blog's pictures sat as empty
// grey boxes in the feed reader). Synthetic markup modelled on WordPress with Jetpack's image CDN, Substack, Ghost and
// Medium, plus lazy-loading attributes and <picture>: the reader picks a size it can fetch, resolves relative addresses,
// and keeps other addresses for the same picture to try when the first is slow. Invented hosts; nothing is fetched.

import Testing
import Foundation
@testable import CounterphaseMail

@Suite struct ArticleImageSourcesTests {
    func images(_ html: String, base: String = "https://blog.example.org/2026/12/post/") -> [ReaderImage] {
        ArticleExtract.extract(html: html, base: URL(string: base)).blocks.compactMap {
            if case .image(let i) = $0.kind { i } else { nil }
        }
    }

    @Test func aWordPressPictureBehindTheImageCDNKeepsItsOriginalAsTheFirstFallback() throws {
        let cdn = "https://i0.wp.com/colours.example.com/wp-content/uploads/2026/12/rear-ports.jpeg"
        let html = """
        <p>The ports, from behind.</p>
        <figure><img height="459" sizes="(max-width: 1010px) calc(100vw - 60px), 690px" \
        srcset="\(cdn)?ssl=1&amp;w=690&amp;quality=90 690w, \(cdn)?ssl=1&amp;w=1035&amp;quality=90 1035w, \
        \(cdn)?ssl=1&amp;w=1380&amp;quality=90 1380w, \(cdn)?ssl=1&amp;w=2070&amp;quality=90 2070w" width="1320" \
        data-recalc-dims="1" decoding="async" src="\(cdn)?ssl=1&#038;w=1380&#038;quality=90" alt="The back of a small box" /></figure>
        """
        let image = try #require(images(html).first)
        #expect(image.src == cdn + "?ssl=1&w=1380&quality=90")
        #expect(image.width == 1320 && image.height == 459 && image.alt == "The back of a small box")
        #expect(image.fallbacks.first == "https://colours.example.com/wp-content/uploads/2026/12/rear-ports.jpeg",
                "the original file comes first: the CDN can take over a minute to resize a new upload")
        #expect(image.fallbacks.count <= 3 && !image.fallbacks.contains(image.src))
        #expect(image.urls.count == image.fallbacks.count + 1)
    }

    @Test func theCDNOriginIsReadOnlyFromWordPressImageHosts() {
        #expect(ReaderExtract.imageCDNOrigin(URL(string: "https://i2.wp.com/notes.example.net/a/b.png?w=600")!)?.absoluteString
                == "https://notes.example.net/a/b.png")
        #expect(ReaderExtract.imageCDNOrigin(URL(string: "https://cdn.example.org/notes.example.net/a.png")!) == nil)
        #expect(ReaderExtract.imageCDNOrigin(URL(string: "https://i0.wp.com/a.png")!) == nil, "no site in the path")
    }

    @Test func substackAddressesWithCommasSurviveTheSrcset() throws {
        func fetch(_ w: Int, _ f: String = "f_webp") -> String {
            "https://substackcdn.com/image/fetch/$s_!AbCd!,w_\(w),c_limit,\(f),q_auto:good,fl_progressive:steep/https%3A%2F%2Fmedia.example.org%2Fimages%2Fchart_1600x900.png"
        }
        let set = [424, 848, 1272, 1456].map { fetch($0) + " \($0)w" }.joined(separator: ", ")
        let html = """
        <div class="captioned-image-container"><figure><a class="image-link" href="\(fetch(1456, "f_auto"))">
        <picture><source type="image/webp" srcset="\(set)" sizes="100vw">
        <img src="\(fetch(1456, "f_auto"))" width="1456" height="819" srcset="\(set)" alt="A chart of weekly sign-ups" loading="lazy"></picture>
        </a></figure></div>
        """
        let image = try #require(images(html, base: "https://letters.example.org/p/week").first,
                                 "before 7 December 2026 the commas split each address and the picture was dropped")
        #expect(image.src == fetch(1272), "the widest that fits the reader")
        #expect(image.fallbacks.first == fetch(1456, "f_auto"), "then the plain src")
        let candidates = ReaderExtract.srcsetCandidates(set)
        #expect(candidates.map(\.width) == [424, 848, 1272, 1456])
        #expect(candidates.allSatisfy { $0.url.hasPrefix("https://substackcdn.com/image/fetch/") })
    }

    @Test func srcsetReadsLikeABrowser() {
        let c = ReaderExtract.srcsetCandidates(" a.jpg 1x,b.jpg   2x , c,d.jpg 600w, e.jpg, data:image/gif;base64,R0lG 1x, f.jpg 3q")
        #expect(c.map(\.url) == ["a.jpg", "b.jpg", "c,d.jpg", "e.jpg"])
        #expect(c.map(\.density) == [1, 2, nil, 1] && c[2].width == 600)
        #expect(ReaderExtract.bestCandidate(srcset: "https://x.example.org/a,b.jpg 800w", src: "", maxWidth: 1400)
                == "https://x.example.org/a,b.jpg")
    }

    @Test func lazyLoadedPicturesUseTheRealAddressNotThePlaceholder() throws {
        let html = """
        <p>One.</p><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" \
        data-lazy-src="/wp-content/uploads/2026/12/harbour.jpg" width="800" height="600" alt="Boats at a harbour">
        <p>Two.</p><img src="/assets/lazyload-placeholder.png" data-src="https://cdn.example.org/pier.jpg" width="900" height="600" alt="A pier">
        <p>Three.</p><img src="" data-original="https://cdn.example.org/dunes.jpg" alt="Dunes at dusk" width="700" height="400">
        <p>Four.</p><img src="https://cdn.example.org/spinner.gif" data-srcset="https://cdn.example.org/cliff-600.jpg 600w, \
        https://cdn.example.org/cliff-1200.jpg 1200w" alt="A cliff" width="1200" height="800">
        """
        let found = images(html)
        #expect(found.map(\.src) == ["https://blog.example.org/wp-content/uploads/2026/12/harbour.jpg", "https://cdn.example.org/pier.jpg",
                                     "https://cdn.example.org/dunes.jpg", "https://cdn.example.org/cliff-1200.jpg"])
    }

    @Test func aRealPictureWhoseNameSoundsLikeAPlaceholderIsKept() throws {
        let image = try #require(images(#"<img src="https://apps.example.org/loading-screen.png" width="900" height="560" alt="The app loading">"#).first)
        #expect(image.src == "https://apps.example.org/loading-screen.png")
    }

    @Test func ghostRelativeSizesResolveAgainstThePost() throws {
        let html = """
        <figure class="kg-card kg-image-card"><img src="/content/images/2026/12/desk.jpg" class="kg-image" alt="A tidy desk" \
        loading="lazy" width="1600" height="1000" srcset="/content/images/size/w600/2026/12/desk.jpg 600w, \
        /content/images/size/w1000/2026/12/desk.jpg 1000w, /content/images/2026/12/desk.jpg 1600w" sizes="(min-width: 720px) 720px"></figure>
        """
        let image = try #require(images(html, base: "https://ghost.example.org/a-tidy-desk/").first)
        #expect(image.src == "https://ghost.example.org/content/images/size/w1000/2026/12/desk.jpg")
        #expect(image.fallbacks.first == "https://ghost.example.org/content/images/2026/12/desk.jpg")
    }

    @Test func aPictureWithOnlySourcesStillShows() throws {
        let html = """
        <picture><source type="image/avif" srcset="https://cdn.example.org/bay-800.avif 800w, https://cdn.example.org/bay-1200.avif 1200w">
        <source type="image/webp" srcset="https://cdn.example.org/bay-1200.webp 1200w"><img alt="A bay at noon" width="1200" height="800"></picture>
        """
        let image = try #require(images(html).first)
        #expect(image.src == "https://cdn.example.org/bay-1200.avif")
        // The <source> is forgotten once the <picture> closes: a later bare <img> does not borrow it.
        #expect(images(html + #"<p>x</p><img alt="Nothing" width="900" height="600">"#).count == 1)
    }

    @Test func mediumPlainPicturesAreUnchanged() throws {
        let image = try #require(images(#"<figure><img alt="" src="https://cdn-images-1.example.com/max/1024/1*AbCdEf.png" /></figure>"#).first)
        #expect(image.src == "https://cdn-images-1.example.com/max/1024/1*AbCdEf.png" && image.fallbacks.isEmpty)
    }
}
