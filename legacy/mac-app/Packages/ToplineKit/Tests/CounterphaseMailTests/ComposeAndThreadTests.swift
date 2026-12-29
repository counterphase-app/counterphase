// Tests for outgoing MIME attachments/inline images, cross-account self-mail reply addressing,
// local Sent turn recording + provisional location retirement, and conversation root lookup.

import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
import Foundation
import Testing

@Suite("Compose, attachments & Sent threads")
struct ComposeAndThreadTests {
    @Test("Cross-account self-mail reply pre-populates To instead of leaving it blank")
    func crossAccountSelfMailReplyHasRecipient() {
        let header = MessageHeader(
            mid: "m1@icloud.example", account: "gmail", ts: 1_700_000_000,
            fromName: "Alex", fromAddr: "alex@icloud.example",
            toAddrs: "alex.alt@gmail.example", subject: "Lunch Friday?"
        )
        let known = ["alex@icloud.example", "alex.alt@gmail.example"]
        let r = ReplyBuilder.recipients(header: header, known: known, all: false)
        #expect(r.to == ["alex@icloud.example"])
    }

    @Test("ReplyBuilder produces multipart/mixed + multipart/related + multipart/alternative with HTML, inline GIF, and PDF attachment")
    func richReplyWithInlineGifAndAttachment() throws {
        let header = MessageHeader(
            mid: "orig@example.test", account: "icloud", ts: 1_700_000_000,
            fromName: "Sam", fromAddr: "sam@example.test",
            toAddrs: "alex@example.test", subject: "Design review"
        )
        let gif = OutgoingAttachment(filename: "party.gif", mimeType: "image/gif", data: Data([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), contentID: "party@example.org")
        let pdf = OutgoingAttachment(filename: "notes.pdf", mimeType: "application/pdf", data: Data("%PDF-1.4\nhello".utf8))
        let req = ReplyRequest(
            text: "Looks great!",
            to: ["sam@example.test"],
            html: "<div><strong>Looks great!</strong><img src=\"cid:party@example.org\" /></div>",
            attachments: [pdf],
            inlineImages: [gif]
        )
        let draft = try ReplyBuilder.build(header: header, quoteText: "What do you think?", request: req,
                                           known: ["alex@example.test"], now: Date(timeIntervalSince1970: 1_700_000_500))
        let raw = String(decoding: draft.raw, as: UTF8.self)
        #expect(raw.contains("Content-Type: multipart/mixed;"))
        #expect(raw.contains("Content-Type: multipart/related;"))
        #expect(raw.contains("Content-Type: multipart/alternative;"))
        #expect(raw.contains("Content-ID: <party@example.org>"))
        #expect(raw.contains("Content-Disposition: inline; filename=\"party.gif\""))
        #expect(raw.contains("Content-Disposition: attachment; filename=\"notes.pdf\""))
        #expect(raw.contains("<strong>Looks great!</strong>"))
    }

    @Test("NewMessageBuilder supports attachments and inline images")
    func newMessageWithAttachment() throws {
        let txt = OutgoingAttachment(filename: "agenda.txt", mimeType: "text/plain", data: Data("1. Ship beta".utf8))
        let req = NewMessageRequest(
            to: ["patricia@example.test"],
            cc: ["sam@example.test"],
            subject: "Agenda",
            plain: "See attached.",
            html: "<div>See <em>attached</em>.</div>",
            attachments: [txt]
        )
        let draft = try NewMessageBuilder.build(req, from: "alex@example.test", now: Date(timeIntervalSince1970: 1_700_001_000))
        let raw = String(decoding: draft.raw, as: UTF8.self)
        #expect(raw.contains("Content-Type: multipart/mixed;"))
        #expect(raw.contains("Content-Type: multipart/alternative;"))
        #expect(raw.contains("Content-Disposition: attachment; filename=\"agenda.txt\""))
        #expect(draft.envelope == ["patricia@example.test", "sam@example.test"])
    }

    @Test("recordSent stores reply locally, joins conversation by root, and retires provisional location on real Sent sync")
    func recordSentJoinsConversationAndReconciles() throws {
        let store = try CounterphaseStore.inMemory()
        let inbound = FetchedMessage(
            header: MessageHeader(
                mid: "root-1@example.test", account: "icloud", ts: 1_700_000_000,
                fromName: "Sam", fromAddr: "sam@example.test", toAddrs: "alex@example.test",
                subject: "Mac App?", snippet: "Try the web version"
            ),
            location: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 10, uid: 101),
            role: .inbox, flags: ["\\Seen", "\\Answered"]
        )
        try store.record([inbound], now: 1_700_000_000)

        let sentID = try store.recordSent(
            mid: "reply-1@example.test", account: "icloud", sentFolder: "Sent Messages",
            from: "alex@example.test", to: "sam@example.test", subject: "Re: Mac App?",
            inReplyTo: "root-1@example.test", refs: "root-1@example.test",
            plainText: "Thanks Sam, trying it now!", ts: 1_700_000_600
        )

        // Conversation lookup returns both inbound and Sent turn, oldest first.
        let rootInfo = try #require(try store.conversationRoot(msgID: inbound.header.mid.isEmpty ? 0 : sentID))
        #expect(rootInfo.root == "root-1@example.test")
        let convo = try store.conversation(root: rootInfo.root, account: "icloud")
        #expect(convo.count == 2)
        #expect(convo[0].mid == "root-1@example.test")
        #expect(convo[0].outbound == false)
        #expect(convo[1].mid == "reply-1@example.test")
        #expect(convo[1].outbound == true)

        // Sent search finds the locally recorded sent reply immediately.
        let sentHits = try store.searchStored(StoredMailQuery(sentOnly: true), limit: 20)
        #expect(sentHits.contains { $0.mid == "reply-1@example.test" && $0.outbound })

        // markGone with uidvalidity 0 is a no-op (provisional row protected).
        let gone = try store.markGone(account: "icloud", folder: "Sent Messages", uidvalidity: 0, uids: [-1], now: 1_700_000_700)
        #expect(gone == 0)

        // Real Sent sync reconciles by Message-ID and retires provisional uidvalidity 0.
        let realSent = FetchedMessage(
            header: MessageHeader(
                mid: "reply-1@example.test", account: "icloud", ts: 1_700_000_600,
                fromName: "Alex", fromAddr: "alex@example.test", toAddrs: "sam@example.test",
                subject: "Re: Mac App?", inReplyTo: "root-1@example.test", refs: "root-1@example.test"
            ),
            location: LocationKey(account: "icloud", folder: "Sent Messages", uidvalidity: 20, uid: 555),
            role: .sent, flags: ["\\Seen"]
        )
        try store.record([realSent], now: 1_700_000_800)
        let convoAfter = try store.conversation(root: rootInfo.root, account: "icloud")
        #expect(convoAfter.count == 2)
        #expect(convoAfter[1].id == sentID)
    }

    @Test("MailHandled.apply moves replied mail to Earlier while keeping pins as todo")
    func mailHandledMovesToEarlierRule() {
        var replied = MailItem(id: 1, mid: "a@example.test", account: "icloud", from: "Sam", addr: "sam@example.test",
                               subject: "Hello", ts: 100, unread: false, pinned: false, replied: true, inbox: true,
                               matters: true, tier: .new, todo: true)
        MailHandled.apply(&replied)
        #expect(replied.tier == .earlier && !replied.todo)
        replied.pinned = true
        replied.tier = .recent
        replied.todo = true
        MailHandled.apply(&replied)
        #expect(replied.tier == .earlier && replied.todo)
    }
}
