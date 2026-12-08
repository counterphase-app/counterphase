// Forward (8 December 2026), in the app: Mail's Forward (⇧F, `…` and right-click) opens New message with the mail
// forwarded from its own account; "forward …" in the Brief's Ask, Mail's Ask and Ask about this mail finds the email
// and the person locally, asks when either is unclear, and opens New message filled in. Nothing is ever sent. Every
// name and address here is invented.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseMail
@testable import CounterphaseUI

private enum Fw {
    // Tuesday 8 December 2026, 10:00 UTC.
    static let now = Date(timeIntervalSince1970: 1_796_724_000)
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(secondsFromGMT: 0)!
        c.locale = Locale(identifier: "en_GB")
        return c
    }()
    static func ago(_ days: Double) -> Timestamp { Timestamp(now.addingTimeInterval(-days * 86_400).timeIntervalSince1970) }

    static let invoice = MailItem(id: 51, account: "work", from: "Billing Desk", addr: "billing@supplier.example",
                                  subject: "Invoice 42", ts: ago(1), matters: true, snippet: "Invoice 42 is due on Friday.")
    static let oldInvoice = MailItem(id: 52, account: "work", from: "Billing Desk", addr: "billing@supplier.example",
                                     subject: "Invoice 41", ts: ago(30), snippet: "Invoice 41 is paid.")
    static let garden = MailItem(id: 53, account: "home", from: "Alex Moss", addr: "alex@example.test", subject: "Garden",
                                 ts: ago(2), snippet: "The roses are in.", files: ["plan.pdf"])
    static let samWork = MailItem(id: 31, from: "Sam Lee", addr: "sam@work.example", subject: "Quarterly figures", ts: ago(2))
    static let samHome = MailItem(id: 32, from: "Sam Lee", addr: "sam.lee@home.example", subject: "Bike ride", ts: ago(3))

    static let fromOptions = [ReplyFromOption(accountID: "home", address: "me@home.example"),
                              ReplyFromOption(accountID: "work", address: "me@work.example")]

    @MainActor static func shell(_ items: [MailItem], actions: PreviewMailActions = PreviewMailActions()) -> ShellModel {
        let mail = MailViewModel(items: items, actions: actions, clock: MailClock(now: now, calendar: calendar))
        mail.replyAutosave = MemoryReplyAutosave()
        mail.availableFromOptions = { fromOptions }
        mail.replyContext = { item in
            ReplyContext(reply: ([item.addr], []), replyAll: ([item.addr], []), subject: ReplyBuilder.replySubject(item.subject),
                         quote: "", fromOptions: fromOptions, defaultFrom: fromOptions.first { $0.accountID == item.account })
        }
        mail.forwardText = { item in item.id == 51 ? "Dear customer,\nInvoice 42 is due on Friday.\nThanks" : nil }
        mail.recipients = { _ in MailRecipients(to: ["me@work.example"], cc: []) }
        let shell = ShellModel(tab: .brief, sideOpen: false, mail: mail)
        shell.taught.now = { now }
        for ask in [shell.mail.ask, shell.brief.ask, shell.upcoming.ask] {
            ask.now = { now }
            ask.calendar = calendar
            ask.services.ask = { request in
                AsyncThrowingStream { out in out.yield("From \(request.items.first?.source ?? "nobody") [1]."); out.finish() }
            }
        }
        return shell
    }
}

@MainActor @Suite struct MailForwardTests {
    @Test func forwardOpensNewMessageFromTheMailsAccountAndNeverSends() async {
        let actions = PreviewMailActions()
        let shell = Fw.shell([Fw.garden, Fw.invoice], actions: actions)
        shell.mail.startForward(Fw.invoice)

        let c = shell.mail.newCompose
        #expect(c?.subject == "Fwd: Invoice 42")
        #expect(c?.to == [])
        #expect(c?.fromAccountID == "work" && c?.fromAddress == "me@work.example", "sent from the account it arrived at")
        let text = c?.text ?? ""
        #expect(text.hasPrefix("\n\n---------- Forwarded message ----------\nFrom: Billing Desk <billing@supplier.example>\n"))
        #expect(text.contains("Subject: Invoice 42\nTo: me@work.example\n\nDear customer,\nInvoice 42 is due on Friday.\nThanks"))
        #expect(c?.phase == .writing && c?.notice == nil)
        let sends = await actions.newSends, drafts = await actions.newDrafts
        #expect(sends.isEmpty && drafts.isEmpty, "review first: nothing sent or saved")
    }

    @Test func forwardFallsBackToTheSnippetAndSaysAttachmentsStay() {
        let shell = Fw.shell([Fw.garden])
        shell.mail.startForward(Fw.garden, to: ["sam@work.example"], intro: "For the weekend")
        let c = shell.mail.newCompose
        #expect(c?.to == ["sam@work.example"] && c?.fromAccountID == "home")
        #expect(c?.text.hasPrefix("For the weekend\n\n---------- Forwarded message ----------") == true)
        #expect(c?.text.hasSuffix("The roses are in.") == true)
        #expect(c?.notice?.contains("attachment") == true)
    }

    @Test func forwardSitsInTheOverflowAndRightClickNotOnHover() throws {
        let shell = Fw.shell([Fw.invoice])
        let list = MailCommands.list(Fw.invoice, model: shell.mail, services: shell.commandServices)
        let forward = try #require(list.command("forward"))
        #expect(forward.spec.title == "Forward" && forward.spec.symbol == "arrowshape.turn.up.right" && forward.slot == .more)
        #expect(list.menuIDs.contains("forward"))
        #expect(list.bar.extraSections.flatMap { $0 }.contains { $0.title == "Forward" }, "in the reader's …")
        #expect(!list.hoverIDs.contains("forward"))
        forward.spec.action()
        #expect(shell.mail.newCompose?.subject == "Fwd: Invoice 42")
    }

    @Test func shiftFForwardsTheOpenMail() {
        let shell = Fw.shell([Fw.invoice])
        shell.select(.mail)
        shell.mail.open(Fw.invoice)
        #expect(shell.mail.handle(.char("F")))
        #expect(shell.mail.newCompose?.subject == "Fwd: Invoice 42")
    }
}

@MainActor @Suite struct AskForwardTests {
    @Test func briefAskForwardsTheNamedEmailToARememberedAlias() async {
        let actions = PreviewMailActions()
        let shell = Fw.shell([Fw.garden, Fw.invoice], actions: actions)
        _ = shell.taught.rememberFromAsk("Priya is priya@accounts.example")
        let ask = shell.brief.ask
        await ask.ask("forward the invoice 42 email to Priya saying please pay this week")

        #expect(ask.pendingForward == nil && ask.lastRequest == nil, "no question, no model call")
        #expect(shell.tab == .mail && shell.mail.openItem?.id == 51)
        let c = shell.mail.newCompose
        #expect(c?.to == ["priya@accounts.example"] && c?.subject == "Fwd: Invoice 42" && c?.fromAccountID == "work")
        #expect(c?.text.hasPrefix("Please pay this week\n\n---------- Forwarded message ----------") == true)
        #expect(shell.taught.askLearning().counts[.emailDraft] == 1)
        let sends = await actions.newSends
        #expect(sends.isEmpty, "never sent from Ask")
    }

    @Test func severalMatchingEmailsAskWhichMattersFirst() async {
        let shell = Fw.shell([Fw.oldInvoice, Fw.invoice, Fw.garden])
        _ = shell.taught.rememberFromAsk("Priya is priya@accounts.example")
        let ask = shell.mail.ask
        await ask.ask("forward the invoice email to Priya")

        #expect(ask.pendingForward?.mailCandidates.map(\.id) == [51, 52], "Matters now first")
        let shown = ask.answered.map { AskModel.shownText($0) } ?? ""
        #expect(shown == "Which email do you want to forward to Priya? 1. ‘Invoice 42’ (7 Dec) · 2. ‘Invoice 41’ (8 Nov)")
        #expect(shell.mail.newCompose == nil)

        await ask.ask("2")
        #expect(ask.pendingForward == nil)
        #expect(shell.mail.newCompose?.subject == "Fwd: Invoice 41" && shell.mail.newCompose?.to == ["priya@accounts.example"])
    }

    @Test func anAmbiguousRecipientAsksAndThePickIsLearnt() async {
        let shell = Fw.shell([Fw.samWork, Fw.samHome, Fw.garden])
        shell.select(.mail)
        shell.mail.open(Fw.garden)
        let ask = shell.mail.ask
        await ask.ask("forward this to Sam")

        #expect(ask.pendingForward?.mailID == 53 && ask.pendingForward?.recipientCandidates.count == 2)
        let shown = ask.answered.map { AskModel.shownText($0) } ?? ""
        #expect(shown.hasPrefix("Which recipient did you mean"))
        let second = ask.pendingForward!.recipientCandidates[1].address

        await ask.ask("2")
        #expect(shell.mail.newCompose?.to == [second] && shell.mail.newCompose?.subject == "Fwd: Garden")
        #expect(shell.taught.remembered.map(\.says) == ["Use \(second) for Sam"], "the pick wins next time")

        shell.mail.newCompose = nil
        await ask.ask("forward this to Sam")
        #expect(ask.pendingForward == nil && shell.mail.newCompose?.to == [second])
    }

    @Test func forwardWithNoPersonAsksWhoTo() async {
        let shell = Fw.shell([Fw.garden])
        shell.select(.mail)
        shell.mail.open(Fw.garden)
        let ask = shell.mail.ask
        await ask.ask("forward this")
        #expect(ask.answered.map { AskModel.shownText($0) } == "Who would you like to forward ‘Garden’ to?")
        await ask.ask("sam@work.example")
        #expect(shell.mail.newCompose?.to == ["sam@work.example"])
    }

    @Test func askAboutThisMailForwardsTheOpenMail() async throws {
        let shell = Fw.shell([Fw.garden, Fw.samWork])
        shell.select(.mail)
        shell.mail.open(Fw.garden)
        let subject = KnowledgeSubject.mail(Fw.garden)
        shell.itemAsk.ask(subject, text: "forward this to Sam Lee saying thought you'd like this")
        await shell.itemAsk.settle(subject.key)

        let turn = try #require(shell.itemAsk.conversation(subject.key)?.turns.last)
        #expect(turn.state == .answered(ItemAskCenter.forwardOpenedText))
        #expect(shell.itemAsk.lastRequest == nil, "no model call")
        let c = shell.mail.newCompose
        #expect(c?.to == ["sam@work.example"] && c?.subject == "Fwd: Garden" && c?.fromAccountID == "home")
        #expect(c?.text.hasPrefix("Thought you'd like this\n\n") == true)
    }

    @Test func ordinaryQuestionsStillGoToTheModel() async throws {
        let shell = Fw.shell([Fw.garden])
        await shell.brief.ask.ask("forward guidance on interest rates")
        #expect(shell.brief.ask.pendingForward == nil && shell.mail.newCompose == nil)

        shell.select(.mail)
        shell.mail.open(Fw.garden)
        let subject = KnowledgeSubject.mail(Fw.garden)
        shell.itemAsk.services.ask = { _ in AsyncThrowingStream { out in out.yield("About the roses."); out.finish() } }
        shell.itemAsk.ask(subject, text: "what is this about?")
        await shell.itemAsk.settle(subject.key)
        #expect(shell.itemAsk.conversation(subject.key)?.turns.last?.state == .answered("About the roses."))
        #expect(shell.mail.newCompose == nil)
    }

    @Test func nothingFoundSaysSoCalmly() async {
        let shell = Fw.shell([Fw.garden])
        await shell.brief.ask.ask("forward the passport email to Sam")
        #expect(shell.brief.ask.answered.map { AskModel.shownText($0) } == "I couldn't find an email about “passport”.")
        #expect(shell.brief.ask.pendingForward == nil && shell.mail.newCompose == nil)
    }
}
