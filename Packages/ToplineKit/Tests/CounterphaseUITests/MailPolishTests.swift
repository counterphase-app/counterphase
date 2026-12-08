// Mail polish: pills that never wrap (keys go first, then low-priority pills fold into "…"), conversations as one row with a participants line, and the composer (recipients, Reply all, subject, quote,
// local autosave, Esc asking before discarding). Every mail here is invented.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI

@Suite struct PillFitTests {
    @Test func variantsDropKeysFirstThenFoldFromTheEnd() {
        let v = PillFit.variants(count: 3, hasKeys: true)
        #expect(v == [.init(visible: 3, keys: true, overflow: false), .init(visible: 3, keys: false, overflow: false),
                      .init(visible: 2, keys: false, overflow: true), .init(visible: 1, keys: false, overflow: true),
                      .init(visible: 0, keys: false, overflow: true)])
        #expect(PillFit.variants(count: 2, hasKeys: false).first == .init(visible: 2, keys: false, overflow: false))
        #expect(PillFit.variants(count: 0, hasKeys: true).isEmpty)
    }

    @Test func chooseThePickThatFits() {
        let withKeys: [CGFloat] = [90, 100, 70], without: [CGFloat] = [70, 80, 50]
        func pick(_ w: CGFloat) -> PillFit.Variant? {
            PillFit.choose(withKeys: withKeys, withoutKeys: without, overflowWidth: 30, spacing: 6, available: w)
        }
        #expect(pick(400) == .init(visible: 3, keys: true, overflow: false))     // 272
        #expect(pick(220) == .init(visible: 3, keys: false, overflow: false))    // 212
        #expect(pick(190) == .init(visible: 1, keys: false, overflow: true))     // two + … needs 192
        #expect(pick(192) == .init(visible: 2, keys: false, overflow: true))
        #expect(pick(10) == .init(visible: 0, keys: false, overflow: true), "nothing fits: everything in the menu")
    }
}

@Suite struct ConversationTests {
    static func mail(_ id: Int64, _ from: String, _ subject: String, ts: Timestamp, replied: Bool = false, summary: String = "") -> MailItem {
        MailItem(id: id, from: from, addr: from.lowercased().replacingOccurrences(of: " ", with: ".") + "@example.test", subject: subject,
                 ts: ts, replied: replied, summary: summary, tier: .new)
    }

    @Test func rootComesFromReferencesThenInReplyTo() {
        #expect(MailThreads.conversationRoot(mid: "c@x.test", inReplyTo: "<b@x.test>", refs: "<A@x.test> <b@x.test>") == "a@x.test")
        #expect(MailThreads.conversationRoot(mid: "c@x.test", inReplyTo: "<b@x.test>", refs: "") == "b@x.test")
        #expect(MailThreads.conversationRoot(mid: "<c@x.test>", inReplyTo: "", refs: "") == "c@x.test")
        #expect(MailThreads.conversationRoot(mid: "nomid:123", inReplyTo: "", refs: "") == nil)
    }

    @Test func aConversationIsOneClusterAcrossSenders() {
        let a = Self.mail(1, "Patricia Gómez", "Payslips", ts: 1_000, replied: true)
        let b = Self.mail(2, "Laura Example", "Re: Payslips", ts: 5_000)
        let c = Self.mail(3, "Sam Other", "Unrelated", ts: 6_000)
        let roots: [Int64: String] = [1: "p@x.test", 2: "p@x.test", 3: "u@x.test"]
        let clusters = MailThreads.clusters([c, b, a], conversations: roots)
        #expect(clusters.count == 2)
        let thread = try! #require(clusters.first { $0.lead.id == 2 })
        #expect(thread.earlier.map(\.id) == [1])
        // Without references the two senders stay apart.
        #expect(MailThreads.clusters([c, b, a]).count == 3)
    }

    @Test func participantsLineReadsLikeAPerson() {
        let a = Self.mail(1, "Patricia Gómez", "Payslips", ts: 1_000, replied: true)
        let b = Self.mail(2, "Laura Example", "Re: Payslips", ts: 5_000)
        let c = Self.mail(3, "Patricia Gómez", "Re: Payslips", ts: 6_000)
        #expect(MailThreads.participantsLine([c, b, a]) == "Patricia, you, Laura · 3")
        #expect(MailThreads.participantsLine([a]) == nil)
        let same = [Self.mail(4, "Bank", "Update", ts: 1), Self.mail(5, "Bank", "Update", ts: 2)]
        #expect(MailThreads.participantsLine(same) == nil, "one sender's run of updates keeps the updates label")
        #expect(MailThreads.shortName("Gómez, Patricia") == "Patricia")
        #expect(MailThreads.shortName("sam@example.test") == "sam")
        let many = (1...6).map { Self.mail(Int64($0), "Person\($0) X", "Hi", ts: $0) }
        #expect(MailThreads.participants(many) == ["Person1", "Person2", "Person3", "+3"])
    }

    @MainActor @Test func readerLoadsSentTurnsAndOverlaysCurrentMail() async throws {
        let store = try ArchiveFixture.store(1)
        let inbound = ArchiveFixture.messages(1)[0].header
        let rootID = try #require(store.inboxLocations().keys.first)
        let sent = FetchedMessage(
            header: MessageHeader(mid: "sent@example.test", account: inbound.account, ts: inbound.ts + 10,
                                  fromAddr: "reader@example.test", toAddrs: inbound.fromAddr,
                                  subject: inbound.subject, inReplyTo: inbound.mid),
            location: LocationKey(account: inbound.account, folder: "Sent", uidvalidity: 1, uid: 1), role: .sent, flags: [])
        let runtime = ArchiveFixture.runtime(store, actions: HeldMailbox(store: store))
        await runtime.reload()
        let mail = runtime.shell.mail
        var item = try #require(mail.storeItems.first { $0.id == rootID })
        item.summary = "Current summary."
        let before = await mail.loadStoredConversation(item.id)
        #expect(before == nil)
        let revision = mail.conversationRevision

        _ = try store.record([sent], now: ArchiveFixture.stamp)
        await runtime.reload()
        #expect(mail.conversationRevision > revision)
        let loaded = await mail.loadStoredConversation(item.id)
        let turns = mail.conversation(of: item, stored: loaded)
        #expect(turns.count == 2)
        #expect(turns.first?.summary == "Current summary.")
        #expect(turns.last?.mine == true && turns.last?.mid == sent.header.mid)
    }

    @Test func conversationSummaryTellsEachTurnInOrder() {
        let a = Self.mail(1, "Patricia Gómez", "Payslips", ts: 1_000, summary: "Patricia needs payslips by Friday.")
        let b = Self.mail(2, "Laura Example", "Re: Payslips", ts: 5_000, summary: "Laura sent two of them.")
        #expect(MailThreads.conversationSummary([b, a]) == "Patricia: Patricia needs payslips by Friday.\nLaura: Laura sent two of them.")
        #expect(MailThreads.conversationSummary([a]) == nil)
    }
}

@MainActor @Suite struct ComposerTests {
    let actions = PreviewMailActions()

    func model(autosave: MemoryReplyAutosave = MemoryReplyAutosave()) -> MailViewModel {
        let m = MailViewModel(items: MailFixtures.items, actions: actions, clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        m.replyAutosave = autosave
        m.replyContext = { item in
            ReplyContext(reply: (["sender@example.test"], []),
                         replyAll: (["sender@example.test", "other@example.test"], ["cc@example.test"]),
                         subject: ReplyBuilder.replySubject(item.subject), quote: "On 1 December, Sender wrote:\n> Hello")
        }
        return m
    }

    @Test func replyStartsWithTheSenderSubjectAndQuote() throws {
        let m = model()
        m.activate("i:1")
        m.startReply(m.openItem!)
        let c = try #require(m.compose)
        #expect(c.to == ["sender@example.test"] && c.cc.isEmpty && c.mode == .reply && c.canReplyAll)
        #expect(c.subject.hasPrefix("Re: ") && c.quote.contains("> Hello") && !c.quoteShown)
    }

    @Test func replyAllSwitchesRecipientsAndKeepsTheText() throws {
        let m = model()
        m.activate("i:1")
        m.startReply(m.openItem!)
        m.compose?.text = "Thanks"
        m.setReplyMode(.replyAll)
        let c = try #require(m.compose)
        #expect(c.to == ["sender@example.test", "other@example.test"] && c.cc == ["cc@example.test"] && c.showCcBcc && c.text == "Thanks")
        m.setReplyMode(.reply)
        #expect(m.compose?.to == ["sender@example.test"] && m.compose?.cc == [])
        _ = m.handle(.char("R"))
        #expect(m.compose?.mode == .replyAll, "⇧R switches to Reply all")
    }

    @Test func savingSendsTheFullRequestToTheGuardedWriter() async throws {
        let m = model()
        m.signature = "Sam"
        m.activate("i:1")
        m.startReply(m.openItem!, all: true)
        m.compose?.text = "  Here they are.  "
        m.compose?.bcc = ["me@example.test"]
        m.compose?.subject = "Re: Payslips (March)"
        m.saveReply()
        await m.pending?.value
        let sent = try #require(await actions.requests.first)
        #expect(sent.1 == 1)
        #expect(sent.0.to == ["sender@example.test", "other@example.test"] && sent.0.cc == ["cc@example.test"] && sent.0.bcc == ["me@example.test"])
        #expect(sent.0.subject == "Re: Payslips (March)" && sent.0.text == "Here they are." && sent.0.signature == "Sam")
        #expect(sent.0.signedText == "Here they are.\n\n-- \nSam", "the signature is added once, by the builder")
        #expect(m.compose?.isSaved == true)
    }

    @Test func escAsksBeforeDiscardingText() {
        let store = MemoryReplyAutosave()
        let m = model(autosave: store)
        m.activate("i:1")
        m.startReply(m.openItem!)
        m.editorFocused = true
        m.compose?.text = "Half a thought"
        #expect(m.handle(.escape))
        #expect(m.compose?.confirmingDiscard == true, "the first Esc asks")
        m.keepWriting()
        #expect(m.compose?.confirmingDiscard == false && m.compose?.text == "Half a thought")
        _ = m.handle(.escape)
        _ = m.handle(.escape)
        #expect(m.compose == nil && store.load(1) == nil, "the second Esc discards, here and in the local copy")
    }

    @Test func closingKeepsTheReplyOnThisMac() throws {
        let store = MemoryReplyAutosave()
        let m = model(autosave: store)
        m.activate("i:1")
        m.startReply(m.openItem!)
        m.compose?.text = "Draft in progress"
        m.compose?.cc = ["cc2@example.test"]
        m.closeReader()
        #expect(m.compose == nil && store.load(1)?.text == "Draft in progress")
        m.activate("i:1")
        m.startReply(m.openItem!)
        let back = try #require(m.compose)
        #expect(back.text == "Draft in progress" && back.cc == ["cc2@example.test"] && back.showCcBcc)
        m.compose?.text = ""
        #expect(store.load(1) == nil, "an emptied reply leaves nothing behind")
    }

    @Test func noRecipientsMeansNoSave() {
        let m = model()
        m.activate("i:1")
        m.startReply(m.openItem!)
        m.compose?.text = "Hello"
        m.compose?.to = []
        #expect(m.compose?.canSave == false)
    }

    @Test func recipientFieldParsesAndMerges() {
        #expect(RecipientParsing.addresses("Sam <Sam@Example.test>, lee@example.org; nope") == ["sam@example.test", "lee@example.org"])
        #expect(RecipientParsing.merge(["sam@example.test"], ["sam@example.test", "kim@example.test"]) == ["sam@example.test", "kim@example.test"])
    }

    @Test func withoutAStoredHeaderTheSenderIsUsed() {
        let item = MailFixtures.items[0]
        let ctx = ReplyContext.fallback(item)
        #expect(ctx.reply.to == [item.addr] && !ctx.canReplyAll && ctx.subject == ReplyBuilder.replySubject(item.subject))
    }
}
