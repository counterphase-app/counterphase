// Mail polish screenshots in all four themes (Light, Graphite, Black, Mocha): the reader with a conversation,
// attachments, an invitation and the new reply box; cards in a narrow column (pills fold, never wrap); compact rows.
// Always checks that rendering works; writes PNGs only when COUNTERPHASE_SNAPSHOTS names a folder.

import Testing
import SwiftUI
import AppKit
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

@MainActor @Suite struct MailPolishSnapshotTests {
    enum Theme: String, CaseIterable { case light, graphite, black, mocha }

    func write<V: View>(_ name: String, _ view: V, width: CGFloat, height: CGFloat, theme: Theme) throws {
        let content = view
            .counterphaseTheme()
            .environment(\.colorScheme, theme == .light ? .light : .dark)
            .environment(\.apDarkStyle, theme == .graphite ? .graphite : theme == .mocha ? .mocha : .black)
            .environment(\.apStaticRendering, true)
            .frame(width: width, height: height)
        let renderer = ImageRenderer(content: content)
        renderer.scale = 2
        let image = try #require(renderer.cgImage, "render \(name)")
        #expect(image.width == Int(width * 2))
        guard let dir = ProcessInfo.processInfo.environment["COUNTERPHASE_SNAPSHOTS"] else { return }
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let data = try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
        try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("polish-\(name)-\(theme.rawValue).png"))
    }

    /// The fixtures plus a reply from a second person in the first mail's conversation, with attachments.
    static var items: [MailItem] {
        var items = MailFixtures.items
        if let first = items.first(where: { $0.id == 1 }) {
            var reply = first
            reply.id = 201
            reply.from = "Laura Example"
            reply.addr = "laura@example.test"
            reply.ts = first.ts - 3_600
            reply.subject = "Re: " + first.subject
            reply.summary = "Laura can bring the forms on Thursday."
            reply.replied = true
            items.append(reply)
        }
        if let i = items.firstIndex(where: { $0.id == 1 }) {
            items[i].files = ["Consent form 2026 (signed copy, final version).pdf", "invite.ics"]
        }
        return items
    }

    func shell() -> ShellModel {
        let actions = PreviewMailActions()
        let mail = MailViewModel(items: Self.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        mail.conversations = [1: "trip@example.test", 201: "trip@example.test"]
        mail.update(items: Self.items)
        mail.attachments = { item in
            item.files.isEmpty ? [] : [MailAttachment(index: 0, name: item.files[0], type: "application/pdf", size: 248_000),
                                      MailAttachment(index: 1, name: "invite.ics", type: "text/calendar", size: 1_200)]
        }
        mail.invitation = { item in
            item.id == 1 ? CalendarInvite(title: "Trip planning", start: Date(timeIntervalSince1970: 1_796_392_800),
                                          end: Date(timeIntervalSince1970: 1_796_396_400), location: "School hall", method: "REQUEST") : nil
        }
        mail.replyContext = { item in
            ReplyContext(reply: ([item.addr], []), replyAll: ([item.addr, "laura@example.test"], ["office@example.test"]),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "On 1 December 2026 at 09:30, Grace wrote:\n> Could you sign the form?")
        }
        mail.messageText = { _ in "Thursday is fine.\n\nOn Mon, Grace wrote:\n> Could you sign the form?" }
        return ShellModel(tab: .mail, sideOpen: false, mail: mail, brief: BriefFixtures.model(mailActions: actions))
    }

    @Test(arguments: Theme.allCases)
    func readerWithConversationAndReply(_ theme: Theme) throws {
        let m = shell()
        m.mail.activate("i:1")
        m.mail.startReply(m.mail.openItem!, all: true)
        m.mail.compose?.text = "Thanks, Thursday works. I have signed the form."
        m.mail.compose?.quoteShown = true
        try write("reader-reply", ShellView(model: m), width: 1320, height: 1300, theme: theme)
    }

    @Test(arguments: Theme.allCases)
    func narrowColumnFoldsPills(_ theme: Theme) throws {
        let m = shell()
        m.mail.activate("i:1")      // the list narrows beside the reader
        try write("narrow", ShellView(model: m), width: 980, height: 1100, theme: theme)
    }

    @Test func cardPillsInATinyColumnNeverWrap() throws {
        let item = Self.items[0]
        let card = MailCardView(item: item, selected: false, narrow: true, clock: MailFixtures.clock, act: { _ in }, later: {})
        try write("card-tiny", card.padding(8), width: 300, height: 420, theme: .light)
    }

    @Test func savedReplyAndDiscardPrompt() throws {
        let m = shell()
        m.mail.activate("i:1")
        m.mail.startReply(m.mail.openItem!)
        m.mail.compose?.text = "Half a thought"
        m.mail.compose?.confirmingDiscard = true
        try write("reply-discard", ShellView(model: m), width: 1320, height: 1000, theme: .light)
        m.mail.compose?.confirmingDiscard = false
        m.mail.compose?.phase = .saved(openInMail: URL(string: "message://%3Cx%40example.test%3E"))
        try write("reply-saved", ShellView(model: m), width: 1320, height: 1000, theme: .mocha)
    }
}
