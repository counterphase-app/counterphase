import Foundation
import Testing
@testable import CounterphaseCore
@testable import CounterphaseMail
@testable import CounterphaseUI

@Suite("Brief attachment preview pills")
struct BriefAttachmentsTests {
    @Test func displayCapsInlinePillsAndReportsOverflow() {
        let items = (0..<5).map { i in
            MailAttachment(index: i, name: "doc-\(i).pdf", type: "application/pdf", size: 1024 * (i + 1), complete: true)
        }
        let layout = BriefAttachmentLogic.display(items)
        #expect(layout.visible.count == BriefAttachmentLogic.inlineLimit)
        #expect(layout.visible.map(\.name) == ["doc-0.pdf", "doc-1.pdf", "doc-2.pdf"])
        #expect(layout.overflow == 2)

        let small = BriefAttachmentLogic.display(Array(items.prefix(2)))
        #expect(small.visible.count == 2)
        #expect(small.overflow == 0)
    }

    @Test func resolveClickReturnsTempPreviewURLForCompleteAttachment() {
        let att = MailAttachment(index: 0, name: "Winter newsletter.pdf", type: "application/pdf", size: 12, complete: true)
        let expected = URL(fileURLWithPath: "/tmp/Winter newsletter.pdf")
        let result = BriefAttachmentLogic.resolveClick(
            msgID: 42,
            attachment: att,
            loadData: { id, a in
                #expect(id == 42 && a.index == 0)
                return Data("PDF-bytes".utf8)
            },
            writeTemp: { data, name, msgID, idx in
                #expect(data == Data("PDF-bytes".utf8))
                #expect(name == "Winter newsletter.pdf")
                #expect(msgID == 42 && idx == 0)
                return expected
            }
        )
        #expect(result == .preview(expected))
    }

    @Test func resolveClickFallsBackToOpenInMailWhenIncompleteOrMissingData() {
        let incomplete = MailAttachment(index: 0, name: "Large video.mov", type: "video/quicktime", size: 50_000_000, complete: false)
        let r1 = BriefAttachmentLogic.resolveClick(
            msgID: 7,
            attachment: incomplete,
            loadData: { _, _ in Data("should-not-use".utf8) }
        )
        #expect(r1 == .openInMail)

        let completeNoBytes = MailAttachment(index: 1, name: "Missing.pdf", type: "application/pdf", size: 100, complete: true)
        let r2 = BriefAttachmentLogic.resolveClick(
            msgID: 7,
            attachment: completeNoBytes,
            loadData: { _, _ in nil }
        )
        #expect(r2 == .openInMail)
    }

    @Test func favouriteMailCandidateCarriesAttachmentFilenames() {
        var mail = MailItem(
            id: 99,
            from: "Oakwood Primary School",
            addr: "office@oakwood.example",
            subject: "Winter Jumper Day",
            ts: 1_765_300_000,
            unread: true,
            inbox: true,
            snippet: "Newsletter attached.",
            files: ["Winter newsletter.pdf", "Menu.pdf"]
        )
        mail.bulk = false
        let candidates = BriefFavouriteCandidates.mail([mail], favouriteAddresses: ["office@oakwood.example"])
        #expect(candidates.count == 1)
        #expect(candidates[0].mailID == 99)
        #expect(candidates[0].files == ["Winter newsletter.pdf", "Menu.pdf"])
    }
}
