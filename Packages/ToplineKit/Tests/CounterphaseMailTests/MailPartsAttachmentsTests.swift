// A mail's own files for a hand-over (0.1.2): MailMIME.extractAttachments decodes base64 and quoted-printable parts,
// keeps images, PDFs and documents only, leaves out inline cid images and anything cut by a truncated fetch, makes
// file names safe and keeps to the size caps; MIMEBuilder sends files as multipart/mixed. Synthetic messages only.

import Foundation
import Testing
import CounterphaseCore
@testable import CounterphaseMail

private let pdfBytes = Data("%PDF-1.4\n% synthetic test document\n%%EOF\n".utf8)
private let pngBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] + Array(repeating: 0x42, count: 300))
private let jpegBytes = Data([0xFF, 0xD8, 0xFF, 0xE0] + Array(repeating: 0x42, count: 300))

private func base64Part(_ type: String, name: String, data: Data, disposition: String = "attachment", cid: String? = nil) -> String {
    var h = ["Content-Type: \(type); name=\"\(name)\"", "Content-Disposition: \(disposition); filename=\"\(name)\"",
             "Content-Transfer-Encoding: base64"]
    if let cid { h.append("Content-ID: <\(cid)>") }
    return h.joined(separator: "\r\n") + "\r\n\r\n" + MIMEBuilder.base64Lines(data)
}

private func message(_ parts: [String], boundary: String = "b-outer", closed: Bool = true) -> Data {
    var s = "From: sender@example.org\r\nTo: owner@example.test\r\nSubject: Your documents\r\nMIME-Version: 1.0\r\n"
    s += "Content-Type: multipart/mixed; boundary=\"\(boundary)\"\r\n\r\n"
    s += "--\(boundary)\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nPlease find the files attached.\r\n"
    for p in parts { s += "--\(boundary)\r\n" + p + "\r\n" }
    if closed { s += "--\(boundary)--\r\n" }
    return Data(s.utf8)
}

@Suite struct MailPartsAttachmentsTests {
    @Test func base64PDFAndPNGAreDecodedInOrder() throws {
        let raw = message([base64Part("application/pdf", name: "invoice.pdf", data: pdfBytes),
                           base64Part("image/png", name: "receipt.png", data: pngBytes)])
        let files = MailMIME.extractAttachments(raw)
        #expect(files.map(\.filename) == ["invoice.pdf", "receipt.png"])
        #expect(files.map(\.mimeType) == ["application/pdf", "image/png"])
        #expect(files[0].data == pdfBytes && files[1].data == pngBytes, "bytes survive the base64 round trip")
        #expect(files[0].agentAttachment.sizeBytes == pdfBytes.count)
    }

    @Test func quotedPrintablePartIsDecoded() {
        let qp = "Content-Type: text/csv; name=\"totals.csv\"\r\nContent-Disposition: attachment; filename=\"totals.csv\"\r\n"
            + "Content-Transfer-Encoding: quoted-printable\r\n\r\nitem,price=0D=0Atea,=E2=82=AC3=\r\n.50"
        let f = MailMIME.extractAttachments(message([qp])).first
        #expect(f?.mimeType == "text/csv")
        #expect(f.map { String(decoding: $0.data, as: UTF8.self) } == "item,price\r\ntea,€3.50", "=XX bytes and soft breaks undone")
    }

    @Test func inlineCIDImagesAndBodyTextAreNotAttachments() {
        let raw = message([base64Part("image/png", name: "logo.png", data: pngBytes, disposition: "inline", cid: "logo@example.org"),
                           "Content-Type: text/html; charset=utf-8\r\n\r\n<p>Hello</p>",
                           base64Part("application/pdf", name: "statement.pdf", data: pdfBytes)])
        #expect(MailMIME.extractAttachments(raw).map(\.filename) == ["statement.pdf"])
    }

    @Test func unsafeTypesAreLeftOut() {
        let raw = message([base64Part("application/x-msdownload", name: "setup.exe", data: pdfBytes),
                           base64Part("image/svg+xml", name: "chart.svg", data: Data("<svg/>".utf8)),
                           base64Part("application/zip", name: "bundle.zip", data: pdfBytes),
                           base64Part("application/octet-stream", name: "scan.pdf", data: pdfBytes)])
        let files = MailMIME.extractAttachments(raw)
        #expect(files.map(\.filename) == ["scan.pdf"], "octet-stream is typed by its extension; executables, SVG and archives never go")
        #expect(files.first?.mimeType == "application/pdf")
    }

    @Test func imagesAndPDFsMustStartLikeTheirType() {
        let script = Data("#!/bin/sh\necho synthetic\n".utf8)
        let raw = message([base64Part("image/png", name: "chart.png", data: script),
                           base64Part("application/pdf", name: "fake.pdf", data: pngBytes),
                           base64Part("image/gif", name: "anim.gif", data: Data("GIF89a".utf8) + Data(repeating: 0, count: 20)),
                           base64Part("image/webp", name: "pic.webp", data: Data("RIFF\u{0}\u{0}\u{0}\u{0}WEBPVP8 ".utf8)),
                           base64Part("image/jpeg", name: "really-a-png.jpg", data: pngBytes)])
        let files = MailMIME.extractAttachments(raw)
        #expect(files.map(\.filename) == ["anim.gif", "pic.webp", "really-a-png.png"], "a script or PNG under an image or PDF label never goes")
        #expect(files.last?.mimeType == "image/png", "an image labelled with the wrong image type goes as what its bytes show")
    }

    @Test func anImageNamedLikeAScriptTakesTheImageExtension() {
        let raw = message([base64Part("image/png", name: "setup.sh", data: pngBytes),
                           base64Part("application/pdf", name: "notes", data: pdfBytes)])
        let files = MailMIME.extractAttachments(raw)
        #expect(files.map(\.filename) == ["setup.png", "notes.pdf"])
        #expect(files.first?.mimeType == "image/png")
    }

    @Test func fileNamesAreSanitised() {
        let raw = message([base64Part("application/pdf", name: "../../etc/passwd.pdf", data: pdfBytes),
                           base64Part("image/png", name: "..\\\\windows\\\\evil\u{202E}gnp.png", data: pngBytes),
                           base64Part("application/pdf", name: ".hidden.pdf", data: pdfBytes)])
        let names = MailMIME.extractAttachments(raw).map(\.filename)
        #expect(names.count == 3)
        #expect(names.allSatisfy { !$0.contains("/") && !$0.contains("\\") && !$0.hasPrefix(".") })
        #expect(names[0] == "passwd.pdf" && names[2] == "hidden.pdf")
        #expect(!names[1].unicodeScalars.contains { $0.value == 0x202E }, "no bidirectional override")
    }

    @Test func encodedFileNameIsDecodedThenSanitised() {
        let part = "Content-Type: application/pdf\r\nContent-Disposition: attachment; filename*=utf-8''R%C3%A9sum%C3%A9%2Fdraft.pdf\r\n"
            + "Content-Transfer-Encoding: base64\r\n\r\n" + MIMEBuilder.base64Lines(pdfBytes)
        #expect(MailMIME.extractAttachments(message([part])).first?.filename == "draft.pdf")
    }

    @Test func sizeCapsAreKept() {
        let big = Data("%PDF-".utf8) + Data(repeating: 0x41, count: 3_995)
        let raw = message([base64Part("application/pdf", name: "a.pdf", data: big), base64Part("application/pdf", name: "b.pdf", data: big),
                           base64Part("application/pdf", name: "c.pdf", data: pdfBytes)])
        #expect(MailMIME.extractAttachments(raw, maxPerFile: 3_000, maxTotal: 100_000).map(\.filename) == ["c.pdf"], "over the per-file cap")
        #expect(MailMIME.extractAttachments(raw, maxPerFile: 10_000, maxTotal: 6_000).map(\.filename) == ["a.pdf", "c.pdf"],
                "one that would pass the total is skipped; a smaller one after it still fits")
    }

    @Test func aTruncatedFetchDropsTheCutFile() {
        var raw = message([base64Part("application/pdf", name: "whole.pdf", data: pdfBytes),
                           base64Part("image/png", name: "cut.png", data: pngBytes)], closed: false)
        raw = raw.prefix(raw.count - 60)
        #expect(MailMIME.extractAttachments(raw).map(\.filename) == ["whole.pdf"], "the last part of an unclosed multipart may be cut")
    }

    @Test func nestedMultipartAndForwardedMessages() {
        let inner = "Content-Type: multipart/related; boundary=\"b-inner\"\r\n\r\n--b-inner\r\n"
            + base64Part("image/jpeg", name: "photo.jpg", data: jpegBytes) + "\r\n--b-inner--"
        let forwarded = "Content-Type: message/rfc822\r\nContent-Disposition: attachment; filename=\"fwd.eml\"\r\n\r\n"
            + "Subject: old\r\n\r\nbody"
        let files = MailMIME.extractAttachments(message([inner, forwarded]))
        #expect(files.map(\.filename) == ["photo.jpg"] && files.first?.mimeType == "image/jpeg")
    }

    @Test func plainMessageHasNone() {
        let raw = Data("From: a@example.org\r\nSubject: Hi\r\n\r\nJust text.\r\n".utf8)
        #expect(MailMIME.extractAttachments(raw).isEmpty)
    }
}

@Suite struct MIMEBuilderAttachmentsTests {
    @Test func filesGoAsMultipartMixedWithBase64Parts() throws {
        var n = 0
        let files = [OutgoingAttachment(filename: "invoice.pdf", mimeType: "application/pdf", data: pdfBytes),
                     OutgoingAttachment(filename: "re\"ceipt\r\n.png", mimeType: "image/png", data: pngBytes)]
        let part = MIMEBuilder.build(plain: "See attached.", html: nil, inlineImages: [], attachments: files,
                                     makeBoundary: { n += 1; return "bnd\(n)" })
        #expect(part.headers == ["Content-Type: multipart/mixed; boundary=\"bnd1\""])
        #expect(part.body.contains("Content-Type: application/pdf; name=\"invoice.pdf\""))
        #expect(part.body.contains("Content-Disposition: attachment; filename=\"invoice.pdf\""))
        #expect(part.body.contains("filename=\"receipt.png\""), "quotes and line breaks never reach a header")
        #expect(part.body.hasSuffix("--bnd1--\r\n"))
        // Round trip: the extractor reads back exactly what the builder wrote.
        let raw = Data(("Subject: x\r\nMIME-Version: 1.0\r\n" + part.headers.joined(separator: "\r\n") + "\r\n\r\n" + part.body).utf8)
        let back = MailMIME.extractAttachments(raw)
        #expect(back.map(\.data) == [pdfBytes, pngBytes])
        #expect(MailMIME.extract(raw).plain?.contains("See attached.") == true)
    }

    @Test func newMessageWithFilesIs7BitAndAddressedOnce() throws {
        let r = NewMessageRequest(to: ["agent@agents.example"], subject: "[Counterphase] Scan", plain: "Here it is",
                                  attachments: [OutgoingAttachment(filename: "scan.pdf", mimeType: "application/pdf", data: pdfBytes)])
        let draft = try NewMessageBuilder.build(r, from: "owner@example.test", now: Date(timeIntervalSince1970: 1_796_652_300),
                                                timeZone: TimeZone(identifier: "UTC")!)
        let text = String(decoding: draft.raw, as: UTF8.self)
        #expect(text.contains("multipart/mixed") && text.contains("scan.pdf"))
        #expect(draft.raw.allSatisfy { $0 < 128 }, "7-bit clean for SMTP")
        #expect(MailMIME.extractAttachments(draft.raw).first?.data == pdfBytes)
    }
}
