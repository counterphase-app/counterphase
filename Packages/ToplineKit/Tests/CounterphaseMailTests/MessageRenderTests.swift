import Foundation
import Testing
@testable import CounterphaseMail

/// MIME extraction and the reader's documents, on synthetic messages.
@Suite struct MessageRenderTests {
    static func message(_ lines: String) -> Data { Data(lines.replacingOccurrences(of: "\n", with: "\r\n").utf8) }

    static let header = """
        From: Riverside Primary <office@riverside.example.org>
        To: parent@example.net
        Subject: Winter fair
        MIME-Version: 1.0

        """

    @Test func alternativePrefersHTMLAndKeepsPlain() {
        let raw = Self.message("""
            From: a@example.org
            Content-Type: multipart/alternative; boundary="b1"

            preamble
            --b1
            Content-Type: text/plain; charset=utf-8

            The winter fair is on Friday.
            --b1
            Content-Type: text/html; charset=utf-8

            <p>The <b>winter fair</b> is on Friday.</p><script>alert(1)</script>
            --b1--
            epilogue
            """)
        let parts = MailMIME.extract(raw)
        #expect(parts.plain == "The winter fair is on Friday.")
        #expect(parts.html == "<p>The <b>winter fair</b> is on Friday.</p><script>alert(1)</script>")
        let doc = MessageRender.document(raw: raw)
        #expect(doc.kind == .html)
        #expect(doc.html.contains("<p>The <b>winter fair</b> is on Friday.</p>"))
        #expect(!doc.html.contains("<script"))
        #expect(MessageRender.facts(raw: raw) == MessageRender.BodyFacts(kind: "html", rich: false, attachments: []))
    }

    @Test func relatedImagesAreInlinedFromTheirContentID() {
        let pngBase64 = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3]).base64EncodedString()
        let raw = Self.message("""
            Content-Type: multipart/related; boundary=rel; type="text/html"

            --rel
            Content-Type: text/html; charset="us-ascii"

            <table><tr><td><img src="cid:logo.123@example.org" width="120" height="40"><img src="https://track.example.com/o.gif" width="1" height="1"></td></tr></table>
            --rel
            Content-Type: image/png; name="logo.png"
            Content-Transfer-Encoding: base64
            Content-ID: <logo.123@example.org>
            Content-Disposition: inline; filename="logo.png"

            \(pngBase64)
            --rel--
            """)
        let parts = MailMIME.extract(raw)
        #expect(parts.cids["logo.123@example.org"]?.data == Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3]))
        #expect(parts.attachments.isEmpty, "an image shown in the message is not an attachment")
        let doc = MessageRender.document(raw: raw)
        #expect(doc.html.contains("src=\"data:image/png;base64,\(pngBase64)\""))
        #expect(doc.blocked == 1)
        #expect(!doc.html.contains("track.example.com"))
        #expect(MessageRender.facts(raw: raw).rich)
    }

    @Test func quotedPrintableAndCharsets() {
        let raw = Self.message("""
            Content-Type: multipart/alternative; boundary="=_qp"

            --=_qp
            Content-Type: text/plain; charset=iso-8859-1
            Content-Transfer-Encoding: quoted-printable

            Caf=E9 cr=E8me, long line that wraps =
            here.
            --=_qp
            Content-Type: text/html; charset="windows-1252"
            Content-Transfer-Encoding: quoted-printable

            <p style=3D"color:#333">=93Quoted=94 =80 5</p>
            --=_qp--
            """)
        let parts = MailMIME.extract(raw)
        #expect(parts.plain == "Café crème, long line that wraps here.")
        #expect(parts.html == "<p style=\"color:#333\">\u{201C}Quoted\u{201D} € 5</p>")
    }

    @Test func base64PlainTextBecomesAnEscapedPlainDocument() {
        let text = "Hi,\n> earlier <script>alert(1)</script>\nSee https://x.example/a\nBye"
        let raw = Self.message(Self.header + """
            Content-Type: text/plain; charset=utf-8
            Content-Transfer-Encoding: base64

            \(Data(text.utf8).base64EncodedString(options: .lineLength64Characters))
            """)
        let doc = MessageRender.document(raw: raw)
        #expect(doc.kind == .plain)
        #expect(doc.html.contains("<span class=\"q\">&gt; earlier &lt;script&gt;alert(1)&lt;/script&gt;</span>"))
        #expect(!doc.html.contains("<script"))
        #expect(doc.html.contains("<meta name=\"color-scheme\" content=\"light dark\">"), "plain text follows the appearance")
        #expect(MessageRender.facts(raw: raw) == MessageRender.BodyFacts(kind: "plain", rich: false, attachments: []))
    }

    @Test func attachmentNames() {
        let raw = Self.message("""
            Content-Type: multipart/mixed; boundary="mix"

            --mix
            Content-Type: multipart/alternative; boundary="alt"

            --alt
            Content-Type: text/plain

            The timetable is attached.
            --alt
            Content-Type: text/html

            <p>The timetable is attached.</p>
            --alt--
            --mix
            Content-Type: application/pdf; name="Timetable.pdf"
            Content-Disposition: attachment; filename="Timetable.pdf"
            Content-Transfer-Encoding: base64

            JVBERi0xLjQK
            --mix
            Content-Type: application/pdf
            Content-Disposition: attachment;
             filename*=UTF-8''R%C3%A9sum%C3%A9%20d%C3%A9cembre.pdf

            JVBERi0xLjQK
            --mix
            Content-Type: text/calendar; name="=?utf-8?q?F=C3=AAte?= invite.ics"

            BEGIN:VCALENDAR
            --mix
            Content-Type: application/octet-stream
            Content-Disposition: attachment

            xyz
            --mix
            Content-Type: application/vnd.ms-excel
            Content-Disposition: attachment; filename*0="Budget-2026-";
             filename*1="final.xls"

            xyz
            --mix
            Content-Type: text/plain
            Content-Disposition: attachment; filename="notes.txt"

            Not the body.
            --mix
            Content-Type: message/rfc822
            Content-Disposition: attachment; filename="Earlier.eml"

            Subject: Earlier
            Content-Type: text/html

            <p>Forwarded</p>
            --mix--
            """)
        let parts = MailMIME.extract(raw)
        #expect(parts.plain == "The timetable is attached.")
        #expect(parts.html == "<p>The timetable is attached.</p>")
        #expect(parts.attachments == ["Timetable.pdf", "Résumé décembre.pdf", "Fête invite.ics", "application/octet-stream",
                                      "Budget-2026-final.xls", "notes.txt", "Earlier.eml"])
        let facts = MessageRender.facts(raw: raw)
        #expect(facts.kind == "html" && !facts.rich && facts.attachments.count == 7)
    }

    @Test func attachmentListIsCapped() {
        var body = "Content-Type: multipart/mixed; boundary=m\n\n--m\nContent-Type: text/plain\n\nHi\n"
        for i in 0..<30 { body += "--m\nContent-Type: application/pdf\nContent-Disposition: attachment; filename=f\(i).pdf\n\nx\n" }
        body += "--m--\n"
        #expect(MessageRender.facts(raw: Self.message(body)).attachments.count == 20)
    }

    @Test func truncatedFetchStillRenders() {
        // Sync keeps the first 1.5 MB; the closing boundary and the rest of a large attachment are lost.
        let raw = Self.message("""
            Content-Type: multipart/mixed; boundary="cut"

            --cut
            Content-Type: text/html; charset=utf-8

            <p>Your order has shipped.</p>
            --cut
            Content-Type: application/pdf; name="invoice.pdf"
            Content-Transfer-Encoding: base64

            JVBERi0xLjQKJcfs
            """)
        let parts = MailMIME.extract(raw)
        #expect(parts.html == "<p>Your order has shipped.</p>")
        #expect(parts.attachments == ["invoice.pdf"])
        #expect(MailMIME.extract(Self.message("Content-Type: text/html\n\n<p>cut mid-tag <img src=\"https://x")).html != nil)
    }

    @Test func singlePartHTMLAndInlineForward() {
        let raw = Self.message(Self.header + "Content-Type: text/html; charset=utf-8\n\n<p>Hello</p>")
        #expect(MailMIME.extract(raw).html == "<p>Hello</p>")
        let forward = Self.message("""
            Content-Type: multipart/mixed; boundary=f

            --f
            Content-Type: message/rfc822

            Subject: Inner
            Content-Type: text/plain

            Inner text
            --f--
            """)
        #expect(MailMIME.extract(forward).plain == "Inner text", "an inline forwarded message is read through")
    }

    @Test func emptyAndHeaderOnlyMessages() {
        #expect(MessageRender.facts(raw: Data()).kind == "")
        #expect(MessageRender.facts(raw: Self.message("Subject: x\n")).kind == "")
        let doc = MessageRender.document(raw: Data())
        #expect(doc.kind == .plain && MessageRender.isRendered(doc.html))
    }

    @Test func documentsCarryThePolicyAndAMarkerNoMessageCanForge() {
        let doc = MessageRender.document(untrustedHTML: "<p>x</p>")
        #expect(doc.hasPrefix("<!doctype html>"))
        #expect(MessageRender.isRendered(doc))
        #expect(doc.contains("http-equiv=\"Content-Security-Policy\""))
        #expect(doc.contains("default-src &#39;none&#39;; img-src data:;"))
        #expect(doc.contains("<meta name=\"color-scheme\" content=\"light\">"), "HTML mail keeps its own white page")
        #expect(!doc.lowercased().contains("http:") && !doc.lowercased().contains("https:"))
        // The policy comes before anything from the message.
        #expect(doc.range(of: "Content-Security-Policy")!.lowerBound < doc.range(of: "<p>x</p>")!.lowerBound)
        #expect(!MessageRender.isRendered("<!doctype html><!-- counterphase-rendered 00000000-0000-0000-0000-000000000000 --><script>x</script>"))
        #expect(MessageRender.document(untrustedHTML: "<p>x</p>", thumbnail: true).contains("html{overflow:hidden}"))
    }

    @Test func headerValueParameters() {
        let (v, p) = HeaderValue.parse(#"text/html; charset="utf-8"; name="a;b.html"; X=1"#)
        #expect(v == "text/html")
        #expect(p == ["charset": "utf-8", "name": "a;b.html", "x": "1"])
        #expect(HeaderValue.parse("attachment; filename*=iso-8859-1'fr'caf%E9.txt").params["filename"] == "café.txt")
    }
}
