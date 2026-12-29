// Muse's send reliability and old requests (Marc's screenshots, 7 December 2026): a message to Muse failed "another
// change is still running"; an echo of the set-up's example ("Approve the draft to Sam") stayed under Asked earlier
// with no way to clear it, wore "Replied · 18:25" from an unrelated message, and Muse's correction cleared nothing.
// Synthetic names and addresses only.

import Testing
import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseMail
import CounterphaseStore
@testable import CounterphaseUI
@testable import ToplineSources

private let museAddress = "muse@agents.example"
private let pass = "Authentication-Results: mx.example.test; dkim=pass header.d=agents.example; dmarc=pass header.from=agents.example"

/// Counts tries; the first `busy` of them fail as Mail's writer does when another change held it too long.
fileprivate final class BusyMail: @unchecked Sendable {
    private let lock = NSLock()
    private var tries = 0
    let busy: Int
    init(busy: Int) { self.busy = busy }
    var count: Int { lock.withLock { tries } }

    func send() throws -> MailSendOutcome {
        let n = lock.withLock { tries += 1; return tries }
        if n <= busy { throw MailActionError(LiveMailActions.capitalised(MailWriteError.busy.description)) }
        return MailSendOutcome(message: "Sent · a copy is in Sent", openInMail: nil)
    }
}

@MainActor @Suite struct MuseSendRetryTests {
    let muse = AgentEmailRecipient(agent: "muse", name: "Muse", address: museAddress, account: "icloud")

    fileprivate func outbox(_ mail: BusyMail) -> AgentEmailOutbox {
        let o = agentOutbox(FakeAgentMail())
        o.transport = { _, _, _ in try mail.send() }
        o.pause = { _ in try await Task.sleep(for: .milliseconds(5)) }
        return o
    }

    @Test func aBusyWriterIsWaitedOutAndTheMessageGoesNeverNotSent() async throws {
        let mail = BusyMail(busy: 2)
        let o = outbox(mail)
        guard case .success(let row) = o.send("What's the time in New York?", to: muse) else { Issue.record("starts"); return }
        await settle(o)
        let after = try #require(o.sends.first { $0.id == row.id })
        #expect(after.state == .sent, "sent once the writer was free, never \"Not sent: another change…\"")
        #expect(after.problem == nil)
        #expect(mail.count == 3)
    }

    @Test func aWriterBusyThroughEveryTryEndsAsNotSentWithRetry() async throws {
        let mail = BusyMail(busy: 99)
        let o = outbox(mail)
        guard case .success(let row) = o.send("Hello", to: muse) else { Issue.record("starts"); return }
        await settle(o)
        let after = try #require(o.sends.first { $0.id == row.id })
        #expect(after.state == .failed, "nothing went: Retry stays possible")
        #expect(mail.count == AgentEmailOutbox.busyRetries.count + 1)
    }

    @Test func sendNowDefersFilingToTheNextPass() {
        let state = AgentMailFilingState()
        let c = AgentMailCopy(msgID: 1, key: LocationKey(account: "icloud", folder: "INBOX", uidvalidity: 1, uid: 7), role: .inbox, labels: [], ts: 0)
        let t = Date(timeIntervalSince1970: 1_796_652_300)
        #expect(state.due([c], now: t).count == 1)
        #expect(state.due([c], now: t.addingTimeInterval(60)).isEmpty, "tried: waits for the failure delay")
        state.untried(c)
        #expect(state.due([c], now: t.addingTimeInterval(60)).count == 1, "yielded to the owner: due again on the next pass")
    }
}

@MainActor @Suite struct MuseOldRequestTests {
    @Test func anAskedEarlierCardCanBeClearedWithUndo() throws {
        let (m, s) = try AgentEmailUpdatesPageTests.model(dismissed: true)
        #expect(m.earlierAsks(of: "muse").map(\.id) == [s.id])
        m.clearEarlier(s)
        #expect(m.earlierAsks(of: "muse").isEmpty, "off Muse's page")
        #expect(m.page.undo?.text == "Cleared from Muse's page.")
        m.undoLast()
        #expect(m.earlierAsks(of: "muse").map(\.id) == [s.id], "Undo brings it back")
    }

    @Test func dismissOnAnOpenEmailQuestionHasUndoOnTheAgentsPageAndTheBrief() throws {
        let (m, s) = try AgentEmailUpdatesPageTests.model(dismissed: false)
        m.dismiss(s)
        #expect(!m.visible.contains { $0.id == s.id })
        #expect(m.page.undo?.kind == .dismiss)
        m.undoLast()
        #expect(m.visible.contains { $0.id == s.id }, "Z puts it back under Needs you")

        let brief = BriefModel(inputs: BriefInputs(), mailActions: PreviewMailActions(), now: { m.now() })
        brief.agents = m
        m.dismissFromBrief(s)
        #expect(!m.visible.contains { $0.id == s.id })
        #expect(brief.status.hasSuffix("Z to undo"))
        brief.undo()
        #expect(m.visible.contains { $0.id == s.id }, "the Brief's Z undoes it")
        #expect(brief.status == "Back on the Brief")
    }

    @Test func aNewMessageIsNotARepliedMarkOnAnOldRequest() async throws {
        let (m, s) = try AgentEmailUpdatesPageTests.model(dismissed: true)
        let outbox = try #require(m.email)
        // The page's own bar: a new message, about nothing.
        #expect(m.sendEmail("Oh great, finally!", to: "muse").kind != .failed)
        await settle(outbox)
        #expect(m.quickReplyState(s) == nil, "the old card says Dismissed, never Replied")
        // A reply typed into that card is its reply.
        m.page.quickText[s.id] = "The river one, please."
        #expect(m.quickReply(s) == nil)
        await settle(outbox)
        guard case .replied? = m.quickReplyState(s) else { Issue.record("a quick reply from the card is its reply"); return }
    }
}

@Suite struct MuseIntakeTests {
    private func mail(_ id: Int64, subject: String, json: String) -> AgentMail {
        AgentMail(id: id, messageID: "<muse\(id)@agents.example>", subject: subject, sender: museAddress, text: json, headers: pass,
                  fromOwnAddress: false)
    }

    private func paired() throws -> PushHarness {
        let h = try PushHarness()
        try h.engine.pairEmail(agent: "muse", name: "Muse", address: "alex@example.test", account: "icloud", via: .copied, trust: .sender,
                               senders: [museAddress])
        _ = h.engine.receive(mail: [mail(1, subject: "[Counterphase] Hello", json: #"{"event_id":"hello-1","status":"fyi","summary":"Set up."}"#)])
        _ = h.engine.allow("muse")
        return h
    }

    private func open(_ h: PushHarness) -> [String] {
        PushStatusBook.load(from: h.store).rows.values.filter { $0.owner == "muse" && $0.state == .needsYou }.map(\.id).sorted()
    }

    @Test func theSetUpExampleSentBackIsNeverShown() throws {
        let h = try paired()
        let marked = h.engine.receive(mail: [mail(2, subject: "[Counterphase] Example",
                                                  json: #"{"event_id":"example","status":"needs_me","summary":"<one or two sentences: what you need from me>"}"#)])
        #expect(marked.examples == 1 && marked.accepted == 0 && marked.filed == [2], "filed out of the way, not shown")
        let legacy = h.engine.receive(mail: [mail(3, subject: "[Counterphase] Draft", json: #"{"status":"needs_me","summary":"Approve the draft to Sam"}"#)])
        #expect(legacy.examples == 1 && legacy.accepted == 0, "the old example's words too")
        #expect(open(h).isEmpty)
        // The set-up text marks its example.
        let text = AgentMailSetup.senderRequest(name: "Muse", address: "alex+counterphase@example.test")
        #expect(text.contains(#""event_id":"example""#) && text.contains("never send it as it is"))
        #expect(!text.contains("Approve the draft to Sam"))
    }

    @Test func aCorrectionWithdrawsTheRequestItNamesAndNothingElse() throws {
        let h = try paired()
        _ = h.engine.receive(mail: [
            mail(4, subject: "[Counterphase] Table", json: #"{"event_id":"evt-1","status":"needs_me","summary":"Book the table at Nonna's for Friday?"}"#),
            mail(5, subject: "[Counterphase] Tickets", json: #"{"event_id":"evt-2","status":"needs_me","summary":"Which seats for the concert?"}"#),
        ])
        #expect(open(h) == ["drop:muse:post-evt-1", "drop:muse:post-evt-2"])
        let fix = h.engine.receive(mail: [mail(6, subject: "[Counterphase] Correction",
                                               json: #"{"event_id":"fix-1","status":"needs_me","summary":"Correction: no table at Nonna's pending, it was sent by mistake. Please ignore or clear it."}"#)])
        #expect(fix.withdrawn == ["drop:muse:post-evt-1"])
        #expect(open(h) == ["drop:muse:post-evt-2"], "the other request stays; the correction itself asks nothing")
    }

    @Test func anOldEchoStillOpenIsClearedOnTheNextPass() throws {
        let h = try paired()
        var book = PushStatusBook.load(from: h.store)
        var row = PushedStatus(id: "drop:muse:post-mid-1", source: .drop, thread: "post-mid-1", agent: "Muse", project: "",
                               line: "Approve the draft to Sam", state: .needsYou, detail: "Needs your input", ts: Date(timeIntervalSince1970: 1_796_600_000),
                               link: nil, request: "mid-1", hooked: false, owner: "muse")
        row.askText = "Approve the draft to Sam"
        book.rows[row.id] = row
        try book.save(to: h.store)
        let r = h.engine.receive(mail: [mail(7, subject: "[Counterphase] Hi", json: #"{"event_id":"hi-2","status":"fyi","summary":"Hi again."}"#)])
        #expect(r.withdrawn == ["drop:muse:post-mid-1"])
        #expect(open(h).isEmpty)
    }

    @Test func anAnswerToTheOwnersMessageIsNeverAQuietUpdate() throws {
        let h = try paired()
        var m = mail(8, subject: "[Counterphase] Re: What's the time in New York?",
                     json: #"{"event_id":"reply-8","status":"fyi","summary":"It's 12:40 in New York."}"#)
        m.headers = pass + "\r\nIn-Reply-To: <Owner-1@example.test>\r\nReferences: <first@example.test>\r\n <owner-1@example.test>"
        #expect(m.threadIDs == ["owner-1@example.test", "first@example.test"])
        m.answersOwner = !m.threadIDs.isDisjoint(with: ["owner-1@example.test"])
        let r = h.engine.receive(mail: [m])
        #expect(r.accepted == 1)
        #expect(r.drain.posts.first?.input.kind == "done", "the answer reaches the Brief and the page, not Quiet updates")
    }

    static let quotedPlain = """
        {"event_id":"reply-9","status":"done","summary":"It's 12:40 in New York."}

        Muse

        On Mon, 7 Dec 2026 at 18:25, Alex <alex@example.test> wrote:
        > What's the time in New York?
        > {"event_id":"other-3","status":"needs_me","summary":"A quoted update, not this one"}
        """

    static let quotedHTML = """
        <div dir="ltr">{&quot;event_id&quot;:&quot;reply-9&quot;,&quot;status&quot;:&quot;done&quot;,&quot;summary&quot;:&quot;It&#39;s 12:40 in New York.&quot;}</div>\
        <br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, 7 Dec 2026 at 18:25, Alex &lt;alex@example.test&gt; wrote:<br></div>\
        <blockquote class="gmail_quote" style="margin:0 0 0 .8ex">What&#39;s the time in New York?<br>\
        {&quot;event_id&quot;:&quot;other-3&quot;,&quot;status&quot;:&quot;needs_me&quot;,&quot;summary&quot;:&quot;Quoted&quot;}</blockquote></div>
        """

    @Test(arguments: [false, true]) func aNormalReplyWithTheQuoteBelowIsReadAsTheUpdateAbove(html: Bool) throws {
        let h = try paired()
        let text = html ? MailText.plainBody(Self.quotedHTML, isHTML: true) : Self.quotedPlain
        let r = h.engine.receive(mail: [mail(9, subject: "[Counterphase] Re: What's the time in New York?", json: text)])
        #expect(r.accepted == 1 && r.refused.isEmpty, "a normal reply works; no raw send needed")
        #expect(r.drain.posts.map(\.key) == ["muse:reply-9"], "the update above the quote, never the quoted one")
        #expect(open(h).isEmpty)
    }

    @Test func aResentUpdateWithTheSameEventIDShowsOnce() throws {
        let h = try paired()
        let first = h.engine.receive(mail: [mail(10, subject: "[Counterphase] Re: Time", json: Self.quotedPlain)])
        #expect(first.accepted == 1)
        // Muse's clean copy of the same update, and the same id wrapped across a line by its mail client.
        let clean = h.engine.receive(mail: [mail(11, subject: "[Counterphase] Time",
                                                 json: #"{"event_id":"reply-9","status":"done","summary":"It's 12:40 in New York."}"#)])
        #expect(clean.accepted == 0 && clean.duplicates == 1 && clean.filed == [11], "filed, never shown twice")
        let wrapped = h.engine.receive(mail: [mail(12, subject: "[Counterphase] Time",
                                                   json: "{\"event_id\":\"reply-\n9\",\"status\":\"done\",\"summary\":\"It's 12:40.\"}")])
        #expect(wrapped.duplicates == 1)
    }

    @Test func theSetUpTextAllowsANormalReplyAndMakesFilingOptional() {
        let sender = AgentMailSetup.senderRequest(name: "Muse", address: "alex+counterphase@example.test")
        let signed = AgentMailSetup.request(name: "Hermes", address: "alex+counterphase@example.test", hermes: true)
        #expect(sender.contains(AgentMailSetup.replyBodyLine))
        #expect(sender.contains("If you can't, leave them: Counterphase tidies the accounts it is connected to."))
        #expect(signed.contains(AgentMailSetup.filingShortLine), "optional for signed agents too, in a form that fits the Runs API")
        #expect(sender.contains("Start the body with one line of JSON; anything after it is ignored."))
        #expect(!sender.contains("as the whole body"))
        #expect(AgentMailSetup.revision >= 5)
    }

    @Test func correctionWordsAndNaming() {
        #expect(AgentMailCorrection.isCorrection(title: "Correction", summary: "No draft to Sam pending."))
        #expect(AgentMailCorrection.isCorrection(title: nil, summary: "Please disregard my last message."))
        #expect(!AgentMailCorrection.isCorrection(title: "Flight moved", summary: "Your flight now leaves at 11:05."))
        #expect(AgentMailCorrection.names("no draft to Sam pending", request: "mid-1", words: "Approve the draft to Sam"))
        #expect(!AgentMailCorrection.names("please ignore the hotel email", request: "evt-9", words: "Approve the draft to Sam"))
        #expect(AgentMailCorrection.names("ignore evt-42-booking, sent by mistake", request: "evt-42-booking", words: "Anything"))
    }
}
