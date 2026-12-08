import Foundation
import Testing
@testable import CounterphaseMail

/// The reader's sanitiser: render.py's test plus the usual ways a mail tries to run script or fetch something.
@Suite struct SanitiserTests {
    let png = MailParts.InlineImage(type: "image/png", data: Data("123".utf8))

    func clean(_ html: String, cids: [String: MailParts.InlineImage] = [:]) -> String { HTMLSanitiser.sanitise(html, cids: cids).html }

    /// Anything here in the output could run script, fetch something or navigate.
    static let forbidden = [#"<script"#, #"\son[a-z]+\s*="#, #"href\s*="#, #"src\s*=\s*"(?!data:image/(png|jpeg|gif|webp);base64,)"#,
                            #"url\s*\("#, #"@import"#, #"<iframe"#, #"<frame"#, #"<form"#, #"<input"#, #"<button"#, #"<meta"#, #"<base"#,
                            #"<link"#, #"<svg"#, #"<math"#, #"<object"#, #"<embed"#, #"<video"#, #"<audio"#, #"<source"#,
                            #"<template"#, #"<noscript"#, #"image-set"#, #"expression\s*\("#, #"-moz-binding"#, #"behavior\s*:"#,
                            #"srcset"#, #"background\s*="#, #"action\s*="#, #"formaction"#, #"xlink"#, #"http-equiv"#]

    /// Problems in the markup: tags and style sheets. Text between tags is escaped, so a "<script" there is inert.
    /// With `links`, an `<a>` may carry an http(s) address (and the rel the sanitiser adds) and nothing else may.
    static func violations(_ out: String, links: Bool = false) -> [String] {
        let re = try! NSRegularExpression(pattern: #"<style>[\s\S]*?(?:</style>|$)|<[^>]*>"#)
        let markup = re.matches(in: out, range: NSRange(out.startIndex..., in: out))
            .map { String(out[Range($0.range, in: out)!]) }
            .map { tag in
                guard links, tag.hasPrefix("<a ") else { return tag }
                return tag.replacingOccurrences(of: #" href="https?://[^"<>\s]+""#, with: "", options: .regularExpression)
                    .replacingOccurrences(of: #" rel="noreferrer noopener""#, with: "")
            }
            .joined(separator: "\n")
            // A link's target is shown as its title; it is text, not an address the page can use.
            .replacingOccurrences(of: #"title="[^"]*""#, with: "", options: .regularExpression)
        var found = forbidden.filter { markup.range(of: $0, options: [.regularExpression, .caseInsensitive]) != nil }
        found += ["javascript:", "vbscript:", "http:", "https:", "//x.example", "file:", "ws:"].filter { markup.lowercased().contains($0) }
        return found
    }

    @Test func prototypeCase() {
        let (out, blocked) = HTMLSanitiser.sanitise(#"<img src="cid:a"><img src="//x.example.com/i.png"><a href="javascript:x()">y</a>"#,
                                                    cids: ["a": png])
        #expect(blocked == 1)
        #expect(out.contains(#"src="data:image/png;base64,MTIz""#))
        #expect(!out.replacingOccurrences(of: #"title="javascript:x()""#, with: "").contains("javascript"))
        #expect(out.contains(">y</a>"))
    }

    static let payloads: [String] = [
        "<script>alert(1)</script>", "<SCRIPT SRC=//x.example/x.js></SCRIPT>", "<script>document.write('<img src=x>')</script >",
        "<scr<script>ipt>alert(1)</script>", #"<img src=x onerror=alert(1)>"#, #"<img src="x" ONERROR="alert(1)">"#,
        #"<div onmouseover="alert(1)">hi</div>"#, #"<body onload=alert(1)>"#, #"<a href="javascript:alert(1)">x</a>"#,
        #"<a href=" JaVaScRiPt:alert(1)">x</a>"#, #"<a href="&#106;avascript:alert(1)">x</a>"#, #"<a href="vbscript:x">x</a>"#,
        #"<img src="http://x.example/p.gif" width="1" height="1">"#, #"<img src="https://x.example/hero.jpg" width="600" height="300">"#,
        #"<img srcset="https://x.example/a.png 2x">"#, #"<picture><source srcset="https://x.example/a.png"><img src="https://x.example/b.png"></picture>"#,
        #"<div style="background:url(https://x.example/a.png)">x</div>"#, #"<div style="background:URL( 'https://x.example/a.png' )">x</div>"#,
        #"<div style="background:\75 rl(https://x.example/a.png)">x</div>"#, #"<div style="background:u&#114;l(https://x.example/a.png)">x</div>"#,
        #"<div style="background:url&lpar;https://x.example/a.png&rpar;">x</div>"#,
        #"<div style="background-image:image-set(&quot;https://x.example/a.png&quot; 1x)">x</div>"#,
        #"<div style="background-image:-webkit-image-set('https://x.example/a.png' 1x)">x</div>"#,
        #"<div style="width:expression(alert(1))">x</div>"#, #"<div style="behavior:url(x.htc);-moz-binding:url(x.xml#x)">x</div>"#,
        "<style>@import url(https://x.example/a.css); body{color:red}</style>", "<style>@import 'https://x.example/a.css';</style>",
        "<style>@IMPORT \"https://x.example/a.css\";</style>", "<style>@font-face{font-family:x;src:url(https://x.example/f.woff)}</style>",
        "<style>body{background:url(https://x.example/a.png)}</style>", "<style>a{background:u\\72l(https://x.example/a.png)}</style>",
        "<style>a{background:ur/**/l(https://x.example/a.png)}</style>", "<style></style><script>alert(1)</script>",
        "<style>x{}</style><img src=x onerror=alert(1)>", "<style>a{}</STYLE ><script>alert(1)</script>",
        "<style>body{}</style>><script>alert(1)</script>", "<style>p{content:'</style><script>alert(1)</script>'}</style>",
        #"<meta http-equiv="refresh" content="0;url=https://x.example/">"#, #"<base href="https://x.example/">"#,
        #"<link rel="stylesheet" href="https://x.example/a.css">"#, #"<link rel="prefetch" href="https://x.example/">"#,
        #"<iframe src="https://x.example/"></iframe>"#, #"<iframe srcdoc="<script>alert(1)</script>"></iframe>"#,
        #"<frameset><frame src="https://x.example/"></frameset>"#, #"<form action="https://x.example/"><input name=q><button formaction="https://x.example/">Go</button></form>"#,
        #"<svg><script>alert(1)</script></svg>"#, #"<svg/onload=alert(1)>"#, #"<svg><image href="https://x.example/a.png"/></svg>"#,
        #"<math><mtext><img src=x onerror=alert(1)></mtext></math>"#, #"<object data="https://x.example/x.swf"></object>"#,
        #"<embed src="https://x.example/x.swf">"#, #"<video src="https://x.example/v.mp4" poster="https://x.example/p.png"></video>"#,
        #"<audio src="https://x.example/a.mp3"></audio>"#, #"<template><img src=x onerror=alert(1)></template>"#,
        #"<noscript><img src="https://x.example/p.gif"></noscript>"#, #"<table background="https://x.example/bg.png"><tr><td>x</td></tr></table>"#,
        #"<td background="https://x.example/bg.png">x</td>"#, #"<div title='"><script>alert(1)</script>'>x</div>"#,
        #"<div class="a" data-x="https://x.example/">x</div>"#, "<!-- <script>alert(1)</script> -->hello",
        "<!--><script>alert(1)</script>", "<!--- x --!><script>alert(1)</script>", "<!DOCTYPE html><html><head><title>T</title></head><body>x</body></html>",
        "<?xml version=\"1.0\"?><x>", #"<img src="http://x.example/a.png"#, "<a href='https://x.example/'", "<img\nsrc=\"https://x.example/a\"\n>",
        "<xmp><script>alert(1)</script></xmp>", "<textarea><script>alert(1)</script></textarea>",
        #"<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">"#, #"<img src="data:text/html;base64,PHNjcmlwdD4=">"#,
        #"<img src="data:image/png;base64,iVBOR&quot; onerror=&quot;alert(1)">"#, #"<a href="https://x.example/" target="_blank" ping="https://x.example/p">x</a>"#,
        #"<div style="&lt;/style&gt;">x</div>"#, "<plaintext><script>alert(1)</script>",
    ]

    @Test(arguments: payloads)
    func nothingActiveSurvives(_ payload: String) {
        let out = clean(payload)
        #expect(Self.violations(out).isEmpty, "\(Self.violations(out)) in \(out)")
        // The reader's own documents keep http(s) link addresses for a click to reach the reader; nothing else.
        let linked = HTMLSanitiser.sanitise(payload, remoteImages: false, links: true).html
        #expect(Self.violations(linked, links: true).isEmpty, "\(Self.violations(linked, links: true)) in \(linked)")
        let doc = MessageRender.document(untrustedHTML: payload)
        let body = doc.components(separatedBy: "<body>").last ?? ""
        #expect(Self.violations(body, links: true).isEmpty)
        #expect(Self.violations(MessageRender.document(untrustedHTML: payload, thumbnail: true).components(separatedBy: "<body>").last ?? "").isEmpty,
                "a miniature keeps no address at all")
    }

    func linked(_ html: String) -> String { HTMLSanitiser.sanitise(html, remoteImages: false, links: true).html }

    @Test func inTheReaderWebLinksKeepTheirAddressAndShowTheirHost() {
        #expect(linked(#"<a href="https://shop.example.com/x?a=1&amp;b=2" target="_blank" onclick="x()">Shop</a>"#)
                == #"<a title="shop.example.com" href="https://shop.example.com/x?a=1&amp;b=2" rel="noreferrer noopener">Shop</a>"#)
        #expect(linked(#"<a href="https://www.x.example/" title="Totally your bank">t</a>"#)
                == #"<a title="x.example" href="https://www.x.example/" rel="noreferrer noopener">t</a>"#, "the host, not the author's words")
        #expect(linked(#"<a href="http://old.example.org/a">t</a>"#).contains(#"href="http://old.example.org/a""#))
        let redirect = "https://click.mailer.example.net/ls/click?url=https%3A%2F%2Fletters.example.org%2Fp%2F1"
        #expect(linked("<a href=\"\(redirect)\">t</a>").contains(#"title="letters.example.org""#), "a readable redirect shows where it goes")
        for bad in ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "&#106;avascript:alert(1)", "vbscript:x", "data:text/html,hi",
                    "file:///etc/hosts", "ftp://x.example/f", "mailto:a@x.example", "/relative/path", "//x.example/a",
                    "https://bank.example.com@evil.example/", "https:///nohost", "cid:part@x"] {
            #expect(!linked("<a href=\"\(bad)\">t</a>").contains("href="), "\(bad)")
        }
        let long = "https://x.example/" + String(repeating: "a", count: 3000)
        #expect(!linked("<a href=\"\(long)\">t</a>").contains("href="), "an absurdly long address stays inert")
    }

    @Test func scriptsAndTheirTextAreGone() {
        #expect(clean("a<script>var x = '<b>no</b>';</script>b") == "ab")
        #expect(clean("a<SCRIPT type=text/javascript>x()</SCRIPT>b") == "ab")
        #expect(clean("<noscript>shown without script</noscript>x") == "x")
        #expect(clean("<svg><script>alert(1)</script><text>svg text</text></svg>after") == "after")
        #expect(clean("<svg/>after") == "after", "a self-closed skipped element ends at once")
        #expect(clean("<iframe><p>inside</p></iframe>after") == "after")
    }

    @Test func eventHandlersAndUnknownAttributesAreDropped() {
        #expect(clean(#"<p class="x" onclick="a()" data-y="1" style="color:red">t</p>"#) == #"<p class="x" style="color:red">t</p>"#)
        #expect(clean(##"<td ONMOUSEOVER=a() width=10 bgcolor=#fff>t</td>"##) == ##"<td width="10" bgcolor="#fff">t</td>"##)
    }

    @Test func linksAreInertAndShowTheirTarget() {
        #expect(clean(#"<a href="https://shop.example.com/x?a=1&amp;b=2" target="_blank">Shop</a>"#)
                == #"<a title="https://shop.example.com/x?a=1&amp;b=2">Shop</a>"#)
        #expect(clean(#"<a href="https://x.example/" title="Read more">t</a>"#) == #"<a title="Read more">t</a>"#, "an author's title wins")
        #expect(clean("<a name=top>t</a>") == "<a>t</a>")
        let long = "https://x.example/" + String(repeating: "a", count: 400)
        #expect(clean("<a href=\"\(long)\">t</a>") == "<a title=\"\(long.prefix(200))\">t</a>")
    }

    @Test func remoteImagesLeaveABoxOrTheirAltText() {
        let (big, n1) = HTMLSanitiser.sanitise(#"<img src="https://x.example/hero.jpg" width="600" height="300px" alt="Hero">"#)
        #expect(n1 == 1)
        #expect(big == #"<span class="ap-blocked" style="width:600px;height:300px"></span>"#)
        let (pixel, n2) = HTMLSanitiser.sanitise(#"<img src="https://x.example/p.gif" width="1" height="1" alt="">"#)
        #expect(n2 == 1)
        #expect(pixel.isEmpty, "a tracking pixel leaves nothing")
        #expect(clean(#"<img src="https://x.example/logo.png" alt="Corner Bookshop">"#) == #"<span class="ap-alt">Corner Bookshop</span>"#)
        #expect(clean(#"<img src="https://x.example/a.png" width="5000" height="9000">"#)
                == #"<span class="ap-blocked" style="width:1200px;height:600px"></span>"#, "boxes are capped")
    }

    @Test func onlyAttachedOrInlineRasterImagesAreKept() {
        #expect(clean(#"<img src="cid:logo@x" alt="L" width="40">"#, cids: ["logo@x": png])
                == #"<img alt="L" width="40" src="data:image/png;base64,MTIz">"#)
        #expect(clean(#"<img src="CID:logo%40x">"#, cids: ["logo@x": png]).contains("data:image/png;base64,MTIz"), "percent-encoded cid")
        #expect(HTMLSanitiser.sanitise(#"<img src="cid:missing">"#, cids: ["logo@x": png]).blocked == 1, "a cid not attached is blocked")
        #expect(clean(#"<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">"#) == #"<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">"#)
        for bad in ["data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "data:text/html;base64,PHNjcmlwdD4=", "data:image/png,rawbytes",
                    "data:image/png;base64,abc\"onerror=x", "data:image/png;base64,", "blob:https://x.example/1", "file:///etc/hosts"] {
            #expect(HTMLSanitiser.sanitise("<img src='\(bad)'>").blocked == 1, "\(bad)")
        }
    }

    @Test func cssKeepsItsLookAndLosesItsFetches() {
        #expect(CSSScrubber.scrub("color:red;background:url(https://x.example/a.png) no-repeat") == "color:red;background:none no-repeat")
        #expect(CSSScrubber.scrub("@import url(x.css);p{margin:0}") == "p{margin:0}")
        #expect(!CSSScrubber.scrub("a{background:\\75 rl(https://x.example/a)}").contains("https://x.example/a)"), "escapes cannot spell url(")
        #expect(!CSSScrubber.scrub("a{background-image:image-set('https://x.example/a' 1x)}").contains("image-set"))
        #expect(CSSScrubber.scrub("p{}/* <!-- */</style>") == "p{} /style>")
        #expect(clean(#"<p style="font-family:&quot;Helvetica&quot;;color:#333">t</p>"#) == #"<p style="font-family:&quot;Helvetica&quot;;color:#333">t</p>"#)
        #expect(clean("<style>p{color:red}</style><p>t</p>") == "<style>p{color:red}</style><p>t</p>")
        #expect(clean("<style>p{color:red}") == "<style>p{color:red}</style>", "an unclosed style is closed")
    }

    @Test func textAndAttributesAreEscaped() {
        #expect(clean("a < b & c > d") == "a &lt; b &amp; c &gt; d")
        #expect(clean("&copy; 2026 &amp; &#169; &#xA9; &nbsp;") == "&copy; 2026 &amp; &#169; &#xA9; &nbsp;", "references stay for the browser")
        #expect(clean(#"<div title='a"b<c'>x</div>"#) == #"<div title="a&quot;b&lt;c">x</div>"#)
        #expect(clean("<p>\u{0}</p>") == "<p>\u{FFFD}</p>")
    }

    @Test func documentStructureBecomesAFragment() {
        let out = clean("<!doctype html><html><head><title>Hi</title><meta charset=utf-8><link rel=icon href=x></head><body bgcolor=#eee><p>x</p></body></html>")
        #expect(out == ##"<div bgcolor="#eee"><p>x</p></div>"##)
        #expect(clean("<form><label>Name</label><input value=x><button>Send</button></form>") == "<label>Name</label>Send")
    }

    @Test func malformedMarkupNeverThrowsOrHangs() {
        for s in ["<", "<<<>>>", "</", "<a", "<a b='", "<!--", "<!", "<?", "</p", "<p/ >", "<style>", "<script>", "<svg><svg></svg>",
                  String(repeating: "<div>", count: 5000), String(repeating: "<b", count: 2000)] {
            _ = clean(s)
        }
        #expect(clean("<img src=\"https://x.example/a") == "&lt;img src=\"https://x.example/a")
    }
}
