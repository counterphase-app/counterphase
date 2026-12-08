// Writing to email agents (7 December 2026): a send goes through Mail's outbox to the agent's confirmed address with
// "[Counterphase]" in the subject and the update's threading; Undo during the pause sends nothing; the ChatGPT
// copy-and-open path is only for dots without an address and opens ChatGPT, never Codex; the Brief's agent cards open
// in Agents and quick replies route to email, the Runs API or T3 Code. Synthetic names and addresses only; no network
// beyond the URLProtocol stub, no windows.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore
import CounterphaseDispatch
@testable import CounterphaseMail
@testable import CounterphaseUI

/// 7 December 2026, 14:05 UTC.
private let now = Date(timeIntervalSince1970: 1_796_652_300)
private let museAddress = "muse@agents.example"

/// Mail's send, as the outbox sees it: records each request, or fails.
final class FakeAgentMail: @unchecked Sendable {
    private let lock = NSLock()
    private var sent: [(request: NewMessageRequest, account: String, session: String)] = []
    var failure: MailActionError?
    var calls: [(request: NewMessageRequest, account: String, session: String)] { lock.withLock { sent } }

    func send(_ r: NewMessageRequest, _ account: String, _ session: String) throws -> MailSendOutcome {
        if let failure { throw failure }
        lock.withLock { sent.append((r, account, session)) }
        return MailSendOutcome(message: "Sent · a copy is in Sent", openInMail: nil)
    }
}

@MainActor
func agentOutbox(_ mail: FakeAgentMail, store: CounterphaseStore? = nil) -> AgentEmailOutbox {
    let o = AgentEmailOutbox(store: store, now: { now })
    o.transport = { r, a, s in try mail.send(r, a, s) }
    o.undoSeconds = { 3 }
    o.pause = { _ in try await Task.sleep(for: .milliseconds(40)) }
    o.fromOptions = {
        [ReplyFromOption(accountID: "gmail", address: "alex@mail.example"), ReplyFromOption(accountID: "icloud", address: "alex@example.test")]
    }
    return o
}

@MainActor
func settle(_ o: AgentEmailOutbox) async {
    for _ in 0..<300 {
        if !o.sends.contains(where: { $0.state == .waiting || $0.state == .sending }) { return }
        try? await Task.sleep(for: .milliseconds(10))
    }
}

@MainActor @Suite struct AgentEmailOutboxTests {
    let muse = AgentEmailRecipient(agent: "muse", name: "Muse", address: museAddress, account: "icloud")
    let update = AgentEmailThread(messageID: "upd-1@agents.example", subject: "[Counterphase] Pick a hotel for Porto")

    @Test func anEmailAgentSendGoesThroughTheOutboxWithSubjectAndThreading() async throws {
        let mail = FakeAgentMail()
        let store = try CounterphaseStore.inMemory()
        let o = agentOutbox(mail, store: store)
        let row = try o.send("Take the second one\nIt is closer to the station.", to: muse, thread: update, about: "push:muse").get()
        #expect(row.state == .waiting && mail.calls.isEmpty, "nothing goes during the pause")
        await settle(o)
        let call = try #require(mail.calls.first)
        #expect(mail.calls.count == 1)
        #expect(call.request.to == [museAddress])
        #expect(call.request.subject == "Re: [Counterphase] Pick a hotel for Porto")
        #expect(call.request.inReplyTo == "upd-1@agents.example" && call.request.references == ["upd-1@agents.example"])
        #expect(call.account == "icloud" && call.request.fromAddress == "alex@example.test", "from the account its updates arrive in")
        #expect(call.request.messageID == row.mid && call.session == row.id)
        #expect(o.sends.first?.state == .sent && o.agentMessageIDs[row.mid] == "muse")
        // The trail keeps the full message text for the chat bubble, while `title` stays a compact first line.
        let stored = try #require(try store.setting(AgentEmailOutbox.key))
        #expect(stored.contains("Take the second one") && stored.contains("closer to the station"))
        #expect(row.title == "Take the second one" && row.body == "Take the second one\nIt is closer to the station.")
    }

    @Test func aNewMessageCarriesTheTagAndItsFirstLine() async throws {
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        try o.send("  Book the earlier train  \n\nThanks", to: muse, from: ReplyFromOption(accountID: "gmail", address: "alex@mail.example")).get()
        await settle(o)
        let call = try #require(mail.calls.first)
        #expect(call.request.subject == "[Counterphase] Book the earlier train" && call.request.inReplyTo == nil)
        #expect(call.account == "gmail", "the From chosen in the send panel wins")
    }

    @Test func theBuilderWritesTheMessageIDAndThreadingHeaders() throws {
        let r = AgentEmailRequest.build("Yes", to: museAddress, from: "alex@example.test", messageID: "fixed-1@example.test", thread: update)
        let draft = try NewMessageBuilder.build(r, from: "alex@example.test", now: now)
        let raw = String(decoding: draft.raw, as: UTF8.self)
        #expect(draft.mid == "fixed-1@example.test")
        #expect(raw.contains("Message-ID: <fixed-1@example.test>"))
        #expect(raw.contains("In-Reply-To: <upd-1@agents.example>") && raw.contains("References: <upd-1@agents.example>"))
        #expect(raw.contains("Subject: Re: [Counterphase] Pick a hotel for Porto"))
    }

    @Test func undoDuringThePauseSendsNothingAndGivesTheWordsBack() async throws {
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        let row = try o.send("Cancel the dinner booking", to: muse).get()
        #expect(o.undo(row.id) == "Cancel the dinner booking")
        try await Task.sleep(for: .milliseconds(150))
        #expect(mail.calls.isEmpty && o.sends.isEmpty)
        #expect(o.undo(row.id) == nil, "nothing left to undo")
    }

    @Test func aFailureSaysWhyAndRetrySendsTheSameWordsOnce() async throws {
        let mail = FakeAgentMail()
        mail.failure = MailActionError("The mail server refused the login.")
        let o = agentOutbox(mail)
        let row = try o.send("Book the earlier train", to: muse).get()
        await settle(o)
        #expect(o.sends.first?.state == .failed && o.sends.first?.problem == "The mail server refused the login.")
        #expect(o.sends.first?.stateLine == "Not sent: The mail server refused the login.")
        #expect(o.agentMessageIDs.isEmpty, "a message that never went is not the agent's thread")
        mail.failure = nil
        _ = try o.retry(row.id).get()
        await settle(o)
        #expect(mail.calls.count == 1 && mail.calls.first?.request.plain == "Book the earlier train")
        #expect(o.sends.count == 1 && o.sends.first?.state == .sent)
    }

    @Test func retryAfterARelaunchSendsAOneLineMessageStraightAway() async throws {
        let store = try CounterphaseStore.inMemory()
        let mail = FakeAgentMail()
        mail.failure = MailActionError("Sending is not available here.")
        let first = agentOutbox(mail, store: store)
        let row = try first.send("Can you read me?", to: muse).get()
        await settle(first)
        #expect(first.sends.first?.state == .failed)
        // A relaunch: the failed row is read back; a one-line message is all in its title, so Retry sends it.
        let again = agentOutbox(mail, store: store)
        mail.failure = nil
        _ = try again.retry(row.id).get()
        await settle(again)
        #expect(mail.calls.count == 1 && mail.calls.first?.request.plain == "Can you read me?")
        #expect(again.refill == nil && again.sends.count == 1 && again.sends.first?.state == .sent)
    }

    @Test func retryAfterARelaunchResendsALongerMessageWithItsStoredBody() async throws {
        let store = try CounterphaseStore.inMemory()
        let mail = FakeAgentMail()
        mail.failure = MailActionError("Sending is not available here.")
        let first = agentOutbox(mail, store: store)
        let message = "Can you read me?\nAnd check the train times for Friday."
        let row = try first.send(message, to: muse).get()
        await settle(first)
        // A relaunch: the full body is kept locally for the chat bubble, so Retry resends it straight away.
        let again = agentOutbox(mail, store: store)
        mail.failure = nil
        _ = try again.retry(row.id).get()
        await settle(again)
        #expect(mail.calls.count == 1 && mail.calls.first?.request.plain == message)
        #expect(again.refill == nil && again.sends.count == 1 && again.sends.first?.state == .sent)
    }

    @Test func retryAfterARelaunchPutsTheFirstLineOfALegacyRowWithoutBodyBackInTheField() async throws {
        let store = try CounterphaseStore.inMemory()
        let mail = FakeAgentMail()
        let legacy = AgentEmailSend(id: "legacy", agent: muse.agent, name: muse.name, title: "Can you read me?",
                                    to: museAddress, account: "icloud", mid: "legacy@example.test", threaded: false,
                                    at: now, state: .failed, problem: "Sending is not available here.", whole: false)
        try store.setSetting(AgentEmailOutbox.key, json: [legacy])
        let again = agentOutbox(mail, store: store)
        guard case .failure = again.retry(legacy.id) else { Issue.record("no words, so no silent resend"); return }
        #expect(again.refill == AgentEmailOutbox.Refill(agent: muse.agent, text: "Can you read me?"))
        #expect(again.sends.isEmpty && mail.calls.isEmpty)
    }

    @Test func nothingGoesWithoutAnAccountThatCanSendOrWithoutWords() {
        let mail = FakeAgentMail()
        let o = agentOutbox(mail)
        if case .success = o.send("   ", to: muse) { Issue.record("an empty message must not go") }
        o.fromOptions = { [] }
        guard case .failure(let p) = o.send("Hello", to: muse) else { Issue.record("no From, no send"); return }
        #expect(p.message.contains("Add a mail account that can send"))
    }

    @Test func aRestartForgetsAPausedSendAndMarksAnInterruptedOneUncertain() throws {
        let store = try CounterphaseStore.inMemory()
        let base = AgentEmailSend(id: "a", agent: "muse", name: "Muse", title: "Hi", to: museAddress, account: "icloud", mid: "a@example.test",
                                  threaded: false, at: now, state: .sending)
        var paused = base
        paused.id = "b"; paused.mid = "b@example.test"; paused.state = .waiting
        try store.setSetting(AgentEmailOutbox.key, json: [base, paused])
        let o = AgentEmailOutbox(store: store, now: { now })
        #expect(o.sends.map(\.id) == ["a"] && o.sends.first?.state == .uncertain)
    }

    @Test func theSetUpTellsTheAgentHowOwnerMessagesArriveAndHowToAnswer() {
        for text in [AgentMailSetup.senderRequest(name: "Muse", address: "alex@example.test"),
                     AgentMailSetup.request(name: "Hermes", address: "alex@example.test", hermes: true),
                     AgentMailSetup.request(name: "Ada", address: "alex@example.test", hermes: false)] {
            // Why it checks: the owner's messages come only by email, and nothing else tells it.
            #expect(text.contains("My messages come only by email through Counterphase"))
            #expect(text.contains("nothing else tells you they arrived. So check your mail regularly"))
            // Where: also the Counterphase label, where they are filed out of the inbox.
            #expect(text.contains("the inbox and the 'Counterphase' label or folder, where they are filed unread"))
            // How it answers: by email, in the thread, never only in another app.
            #expect(text.contains("answer it by email in the same thread"))
            #expect(text.contains("Never answer only in another app or chat"))
            #expect(text.contains(AgentMailSetup.filingLine) || text.contains(AgentMailSetup.filingShortLine), "filing, as optional")
        }
        #expect(AgentMailSetup.revision == 6, "the new text goes to paired agents once")
        #expect(AgentMailSetup.answerLine.contains("status \"received\""), "a picked-up note first (revision 6)")
    }

    @Test func aSentMessageSaysWhoseTurnItIsWithoutBlamingCounterphase() {
        let s = AgentEmailSend(id: "a", agent: "muse", name: "Muse", title: "Hi", to: museAddress, account: "icloud",
                               mid: "a@example.test", threaded: false, at: now, state: .sent)
        #expect(s.stateLine(answered: nil) == "Sent · waiting for Muse to check its mail",
                "no reply in its thread yet (a later update about something else is not an answer)")
        #expect(s.stateLine(answered: now.addingTimeInterval(60)) == "Sent · Muse answered")
        #expect(!AgentMailPromise.line("Muse").lowercased().contains("error"))
        #expect(AgentMailPromise.line("Muse").contains("Async by email") && AgentMailPromise.line("Muse").contains("not live chat"))
        #expect(AgentMailPromise.help("Muse").contains("up to Muse, not Counterphase"))
    }
}

// MARK: - ChatGPT only without an address, and never Codex

@MainActor @Suite struct AgentEmailRoutingTests {
    static func assistant(_ id: String, senders: [String]) -> MailAssistant {
        MailAssistant(id: id, kind: .chatgptDots, name: id == "dots" ? "ChatGPT dots" : "Muse", senders: senders, created: now)
    }

    @Test func aDotWithAnAddressIsEmailedAndOnlyOneWithoutOneCopiesAndOpensChatGPT() {
        let m = AgentsModel(now: { now })
        m.personal = PersonalAgentsModel(now: { now }, assistants: MailAssistantsModel(book: MailAssistantBook(assistants: [
            Self.assistant("muse", senders: [museAddress]), Self.assistant("dots", senders: [])])))
        let rows = Dictionary(uniqueKeysWithValues: m.agentRows.map { ($0.key, $0) })
        #expect(rows["muse"]?.ask == .email("assistant:muse"))
        #expect(rows["chatgptdots"]?.ask == .coding(.chatgpt))
        #expect(AgentDetailHeader.askHelp(rows["chatgptdots"]!) == "Copies and opens ChatGPT; nothing is sent. Paste it into your dot there.")
    }

    @Test func aPairedEmailAgentIsEmailedNotHandedToChatGPT() throws {
        let h = try PushHarness()
        try h.engine.pairEmail(agent: "muse", name: "Muse", address: "alex@example.test", account: "icloud", via: .copied, trust: .sender,
                               senders: [museAddress])
        let m = AgentsModel(now: { now })
        m.push = PushAgentsModel(engine: h.engine)
        let pairing = try #require(m.push?.email.pairings["muse"])
        m.page.connections = AgentConnections.rows(roster: AgentRoster(), dispatch: [], personal: [], sources: AgentSourceSettings(),
                                                   mail: [pairing], installed: { _ in false })
        #expect(m.agentRows.first { $0.key == "muse" }?.ask == .email("muse"))
        #expect(m.emailRecipient("muse") == AgentEmailRecipient(agent: "muse", name: "Muse", address: museAddress, account: "icloud"))
    }

    @Test func chatGPTIsChosenByItsNameNeverCodex() {
        let codex = URL(fileURLWithPath: "/Applications/Codex.app"), chatgpt = URL(fileURLWithPath: "/Applications/ChatGPT.app")
        #expect(HandoverTarget.chatGPTApp([(codex, "Codex"), (chatgpt, "ChatGPT")]) == chatgpt)
        #expect(HandoverTarget.chatGPTApp([(codex, "Codex")]) == nil, "Codex alone is never taken for ChatGPT")
        #expect(HandoverTarget.chatGPTApp([(URL(fileURLWithPath: "/Applications/Other.app"), "ChatGPT Codex")]) == nil)
    }

    @Test func theChatGPTHandOverOpensChatGPTAndSaysNothingIsSent() async {
        let center = KnowledgeCenter()
        var opened: [URL] = [], openedIDs: [String] = [], copied: [String] = []
        var platform = KnowledgePlatform(copy: { copied.append($0) }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil },
                                         open: { _ in false }, openApp: { openedIDs.append($0); return true }, reveal: { _ in },
                                         hasApp: { _ in true })
        // ChatGPT.app shares its bundle id with Codex here: the name decides.
        platform.apps = { _, _ in [URL(fileURLWithPath: "/Applications/Codex.app"), URL(fileURLWithPath: "/Applications/ChatGPT.app")] }
        platform.appName = { $0.deletingPathExtension().lastPathComponent }
        platform.openAppAt = { opened.append($0); return true }
        center.platform = platform
        let r = await center.deliver(nil, includes: HandoverIncludes(), prompt: "Plan the Porto weekend", target: .chatgpt)
        #expect(opened == [URL(fileURLWithPath: "/Applications/ChatGPT.app")] && openedIDs.isEmpty, "never opened by a bundle id")
        #expect(copied == ["Plan the Porto weekend"])
        #expect(r.lines.contains { $0.text.contains("nothing is sent") })
        #expect(HandoverTarget.chatgpt.help.hasPrefix("Copies and opens ChatGPT; nothing is sent"))
    }
}

// MARK: - The Brief's cards: open and quick reply

@MainActor @Suite struct BriefQuickReplyTests {
    /// Muse emails its updates; one waits on the owner, its email known by Message-ID.
    static func emailModel() throws -> (AgentsModel, AgentStatus, FakeAgentMail) {
        let h = try PushHarness()
        try h.engine.pairEmail(agent: "muse", name: "Muse", address: "alex@example.test", account: "icloud", via: .copied, trust: .sender,
                               senders: [museAddress])
        var book = EmailPairingBook.load(from: h.store)
        book.threads = ["muse:evt-7": AgentEmailThread(messageID: "upd-7@agents.example", subject: "[Counterphase] Which hotel?", at: now)]
        try book.save(to: h.store)
        let m = AgentsModel(now: { now })
        m.push = PushAgentsModel(engine: h.engine)
        let mail = FakeAgentMail()
        m.email = agentOutbox(mail)
        var s = AgentStatus(id: "push:muse:evt-7", source: .drop, agent: "Muse", project: "", line: "Which hotel?", state: .needsYou,
                            ts: now.addingTimeInterval(-600), request: "evt-7")
        s.trustNote = AgentMailNotice.trustNote
        return (m, s, mail)
    }

    @Test func anEmailAgentsCardRepliesByEmailInTheUpdatesThread() async throws {
        let (m, s, mail) = try Self.emailModel()
        guard case .email(let r, let thread)? = m.quickReplyRoute(s) else { Issue.record("an email agent's card replies by email"); return }
        #expect(r.address == museAddress && thread?.messageID == "upd-7@agents.example")
        #expect(!m.canQuickReply(s))
        m.page.quickText[s.id] = "The one by the river"
        #expect(m.canQuickReply(s))
        #expect(m.quickReply(s) == nil)
        #expect(m.quickReplyState(s) == .waiting)
        await settle(m.email!)
        let call = try #require(mail.calls.first)
        #expect(call.request.subject == "Re: [Counterphase] Which hotel?" && call.request.inReplyTo == "upd-7@agents.example")
        #expect(m.quickReplyState(s) == .replied(now), "Replied · 14:05")
        #expect(m.page.quickText[s.id] == nil)
    }

    @Test func undoOnTheCardSendsNothingAndPutsTheWordsBack() async throws {
        let (m, s, mail) = try Self.emailModel()
        m.page.quickText[s.id] = "Not that one"
        m.quickReply(s)
        m.undoQuickReply(s)
        try await Task.sleep(for: .milliseconds(150))
        #expect(mail.calls.isEmpty && m.quickReplyState(s) == nil)
        #expect(m.page.quickText[s.id] == "Not that one")
    }

    @Test func aT3QuestionIsAnsweredThroughT3CodeWithItsOptionsAsPills() async throws {
        let request = AgentRequest(id: "r1", kind: .question, questions: [
            AgentRequestQuestion(id: "q", text: "Which frost table?", options: [.init(label: "Regional"), .init(label: "Station")])])
        var s = AgentStatus(id: "t3:thread-a", source: .t3, thread: "thread-a", agent: "T3 Code", project: "garden-planner",
                            line: "Planting calendar", state: .needsYou, ts: now.addingTimeInterval(-120))
        s.requests = [request]; s.request = "r1"
        let m = AgentsModel(snapshot: AgentSnapshot(items: [s], configured: true), now: { now })
        let t3 = FakeT3()
        m.t3Replier = t3.replier
        m.replyPause = .milliseconds(30)
        m.replyOutcomeSeconds = .seconds(30)
        guard case .answer(.t3(let thread), _)? = m.quickReplyRoute(s) else { Issue.record("T3 Code's own reply path"); return }
        #expect(thread == "thread-a")
        #expect(m.quickReplyRoute(s)?.options.map(\.label) == ["Regional", "Station"])
        m.quickChoose("Station", on: s)
        #expect(m.quickChoice(s) == "Station" && t3.calls.isEmpty, "choosing never sends")
        #expect(m.quickReply(s) == nil)
        #expect(m.quickReplyState(s) == .waiting)
        for _ in 0..<300 where t3.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        try await Task.sleep(for: .milliseconds(30))
        #expect(t3.calls.count == 1 && t3.calls.first?.answers["q"] == .options(["Station"]))
        #expect(m.quickReplyState(s) == .replied(now))
        // Without Allow replies there is no field, only Open.
        m.t3Replier = nil
        #expect(m.quickReplyRoute(s) == nil)
    }

    @Test func aRunsAPIQuestionGoesAsTheExistingFollowUpRequest() async throws {
        let (dispatch, _) = try AgentSendTests().model()
        let host = try #require(dispatch.connections.first?.baseURL.host())
        let request = AgentRequest(id: "evt-9", kind: .question, questions: [AgentRequestQuestion(id: "q", text: "Send the invoice now?")])
        var s = AgentStatus(id: "push:hermes:evt-9", source: .drop, agent: "Hermes", project: "", line: "Invoice", state: .needsYou,
                            ts: now.addingTimeInterval(-60), request: "evt-9")
        s.requests = [request]
        let m = AgentsModel(snapshot: AgentSnapshot(items: [s], configured: true), now: { now })
        m.dispatch = dispatch
        m.replyPause = .milliseconds(20)
        m.replyOutcomeSeconds = .seconds(30)
        guard case .answer(.runs, _)? = m.quickReplyRoute(s) else { Issue.record("the Runs API follow-up"); return }
        m.page.quickText[s.id] = "Yes, today"
        #expect(m.quickReply(s) == nil)
        for _ in 0..<300 where SendStubHermes.posts(host).isEmpty { try await Task.sleep(for: .milliseconds(10)) }
        let body = String(decoding: try #require(SendStubHermes.posts(host).last), as: UTF8.self)
        #expect(body.contains("In reply to evt-9:") && body.contains("Yes, today"))
        for _ in 0..<100 where m.quickReplyState(s) != .replied(now) { try await Task.sleep(for: .milliseconds(10)) }
        #expect(m.quickReplyState(s) == .replied(now), "the card says it replied instead of vanishing at once")
    }

    @Test func anAgentWithoutAReplyRouteOffersOnlyOpen() {
        var s = AgentStatus(id: "claude:session-1", source: .claude, thread: "session-1", agent: "Claude Code", project: "notes",
                            line: "Waiting", state: .needsYou, ts: now)
        s.requests = [AgentRequest(id: "r", kind: .question, questions: [AgentRequestQuestion(id: "q", text: "Continue?")])]
        let m = AgentsModel(snapshot: AgentSnapshot(items: [s], configured: true), now: { now })
        #expect(m.quickReplyRoute(s) == nil && !m.canQuickReply(s))
        #expect(m.quickReply(s) == "Answer it in Agents.")
    }

    @Test func openingACardShowsItsAgentInAgents() throws {
        let (m, s, _) = try Self.emailModel()
        m.openFromBrief(s)
        #expect(m.page.selectedAgent == "muse" && m.page.showingDetail && m.selectedID == s.id)
    }

    @Test func aRepliedCardLeavesOnTheNextRefreshLikeDone() throws {
        let (m, s, _) = try Self.emailModel()
        m.setPushed([s])
        #expect(m.briefItems.contains { $0.id == s.id })
        m.page.quickReplied[s.dismissKey] = now.addingTimeInterval(-10)
        m.settleQuickReplies()
        #expect(!m.briefItems.contains { $0.id == s.id } && m.page.quickReplied.isEmpty)
    }
}
