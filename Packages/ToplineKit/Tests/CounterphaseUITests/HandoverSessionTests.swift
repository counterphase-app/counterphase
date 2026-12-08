// The inline hand-over (docs/proposals/2026-12-06-hand-to-agent-inline.md): one composer at a time in the item's own
// slot, the agent remembered per kind of item, the packet shown before the first send to a new address, drafts kept,
// what the slot shows after Send, the answer read in place, and ⇧A stepping through it. A fake Hermes behind a
// URLProtocol (AgentSendTests.swift); synthetic data only.

import CounterphaseCore
import CounterphaseDispatch
import CounterphaseModels
import CounterphaseStore
import Foundation
import Testing
@testable import CounterphaseUI

@MainActor
struct HandoverFixture {
    let host = "hermes-\(UUID().uuidString.prefix(8).lowercased()).example.ts.net"
    let store: CounterphaseStore
    let secrets = MemorySecrets()
    let center = KnowledgeCenter()
    let services = MemoryKnowledgeServices()
    let model: AgentSendModel
    nonisolated static let start = Date(timeIntervalSince1970: 1_800_000_000)   // 15 January 2027, 08:00 UTC

    /// A model with one personal agent ("Hermes") and Claude Code and ChatGPT offered as coding targets.
    init(connect: Bool = true, now: @escaping @Sendable () -> Date = { HandoverFixture.start }) throws {
        store = try CounterphaseStore.inMemory()
        let secrets = secrets
        let make: DispatchEngine.ConnectorFactory = { c in
            try HermesConnector(connection: c, session: ModelSessions.make(for: c.baseURL, configuration: SendStubHermes.configuration()),
                                token: { try secrets.get(c.keyAccount) })
        }
        model = AgentSendModel(store: store, engine: DispatchEngine(store: store, now: now, make: make), secrets: secrets, make: make, now: now)
        services.settings.showHandover = .on
        center.services = services
        center.platform = KnowledgePlatform(copy: { _ in }, chooseFolder: { _, _ in nil }, chooseSaveURL: { _ in nil },
                                            open: { _ in true }, openApp: { _ in true }, reveal: { _ in }, hasApp: { _ in true })
        center.now = now
        model.knowledge = center
        if connect { self.connect() }
    }

    func connect(_ name: String = "Hermes", path: String = "") {
        model.form = ConnectionForm()
        model.form.name = name
        model.form.url = "https://\(host)\(path)"
        model.form.token = "synthetic-token-1"
        model.saveConnection()
    }

    static func mail(_ key: String = "renewal-1@example.test", title: String = "Lease renewal", body: String = "Will you renew by Friday?") -> HandoverItem {
        var s = KnowledgeSubject(key: key, kind: .mail, title: title, author: "Rowan Vale", address: "rowan@example.test",
                                 date: start.addingTimeInterval(-3600), mailID: 4,
                                 details: [HandoverField("Account", "icloud"), HandoverField("Category", "reply")])
        s.gist = "Rowan asks whether you will renew."
        return HandoverItem(subject: s, body: body)
    }

    static func feed(_ key: String = "feed:3:9") -> HandoverItem {
        let s = KnowledgeSubject(key: key, kind: .feed, title: "Heat pumps in old houses", author: "Ada Field",
                                 url: URL(string: "https://gazette.example.org/heat"), date: start.addingTimeInterval(-7200))
        return HandoverItem(subject: s, body: "Retrofits work with larger radiators.")
    }

    /// A request row as the outbox keeps it.
    func row(_ id: String, status: DispatchStatus = .sent, run: String? = nil, reply: String? = nil, item: String? = nil,
             title: String = "Draft a reply", at: Date = HandoverFixture.start, attempts: Int = 0) -> DispatchSend {
        var s = DispatchSend(id: id, agent: "hermes", origin: "https://\(host)", endpoint: "https://\(host)", title: title, item: item,
                             body: Data(#"{"input":"Draft a reply"}"#.utf8), status: status, created: at, firstSent: status == .sent ? at : nil,
                             runID: status == .sent ? "run_\(id)" : nil, runStatus: run, reply: reply)
        s.attempts = attempts
        return s
    }

    func waitUntilSent(_ slot: String) async {
        for _ in 0..<300 {
            if model.pending[slot] == nil, model.session == nil, model.slotState(slot) != .idle { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
    }

    func input(_ data: Data) -> String {
        ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["input"] as? String ?? ""
    }
}

@MainActor
@Suite struct HandoverSessionTests {
    // MARK: One composer, in the item's slot

    @Test func theComposerOpensOnceInTheItemsSlotAndKeepsTheDraft() throws {
        let f = try HandoverFixture()
        let m = f.model
        let item = HandoverFixture.mail()
        #expect(m.slotState(item.subject.key) == .idle && m.composing == nil)
        let s = m.compose(item)
        #expect(m.composing == item.subject.key && m.slotState(item.subject.key) == .composing)
        #expect(s.slot == item.subject.key && s.item?.subject.key == item.subject.key && s.prompt.isEmpty)
        // ⇧A again: the same composer, its field asked for the keyboard again; nothing is opened twice.
        let focus = s.focusRequest
        let again = m.compose(item)
        #expect(again === s && s.focusRequest == focus + 1)
        // Esc: closed, the words kept for this item.
        s.prompt = "Draft a reply saying yes"
        m.closeComposer()
        #expect(m.session == nil && m.slotState(item.subject.key) == .idle)
        #expect(m.compose(item).prompt == "Draft a reply saying yes", "the draft comes back")
        // Nothing typed: nothing kept.
        m.session?.prompt = "   "
        m.closeComposer()
        #expect(m.drafts[item.subject.key] == nil && m.compose(item).prompt.isEmpty)
        #expect(SendStubHermes.posts(f.host).isEmpty, "opening and closing sends nothing")
    }

    @Test func aSecondComposerClosesTheFirstAndEachKeepsItsOwnDraft() throws {
        let f = try HandoverFixture()
        let m = f.model
        let a = HandoverFixture.mail(), b = HandoverFixture.feed()
        m.compose(a).prompt = "About the lease"
        let second = m.compose(b)
        #expect(m.composing == b.subject.key && m.slotState(a.subject.key) == .idle, "one composer at a time")
        #expect(second.prompt.isEmpty)
        second.prompt = "About heat pumps"
        #expect(m.compose(a).prompt == "About the lease")
        #expect(m.compose(b).prompt == "About heat pumps")
        // The Brief's "Ask an agent" line is a slot of its own, without an item.
        let ask = m.compose(nil, slot: HandoverSlotKey.brief)
        #expect(ask.item == nil && ask.slot == HandoverSlotKey.brief && HandoverSlotKey.isPrompt(ask.slot) && m.slotState(b.subject.key) == .idle)
        #expect(ask.placeholder == "What should Hermes do?" && m.compose(a).placeholder == "What should Hermes do with it?")
    }

    // MARK: The agent is remembered per kind of item

    @Test func theAgentIsRememberedPerKindOfItem() throws {
        let f = try HandoverFixture()
        let m = f.model
        #expect(m.targets.contains(.agent("hermes")) && m.targets.contains(.coding(.claudeCode)))
        #expect(m.compose(HandoverFixture.mail()).target == .agent("hermes"), "the first agent to start with")
        // A feed item goes to Claude Code; mail keeps Hermes.
        m.compose(HandoverFixture.feed()).target = .coding(.claudeCode)
        #expect(m.preferredTarget(kind: .feed) == .coding(.claudeCode))
        m.compose(HandoverFixture.mail()).target = .agent("hermes")
        #expect(m.compose(HandoverFixture.feed("feed:3:10")).target == .coding(.claudeCode))
        #expect(m.compose(HandoverFixture.mail("other-2@example.test")).target == .agent("hermes"))
        // A kind never handed over uses the agent used last.
        #expect(m.preferredTarget(kind: .reminder) == m.lastTarget)
        // It survives a relaunch.
        let again = AgentSendModel(store: f.store, engine: m.engine, secrets: f.secrets, make: { _ in throw ConnectorError.unreadable })
        again.knowledge = f.center
        #expect(again.preferredTarget(kind: .feed) == .coding(.claudeCode) && again.preferredTarget(kind: .mail) == .agent("hermes"))
        // A removed agent is passed over, not offered.
        m.removeConnection("hermes")
        #expect(m.compose(HandoverFixture.mail("third-3@example.test")).target != .agent("hermes"))
    }

    // MARK: The first send to a new address shows the packet

    @Test func theFirstHandOverToANewAddressShowsThePacketBeforeSend() async throws {
        let f = try HandoverFixture()
        let m = f.model
        let item = HandoverFixture.mail()
        let s = m.compose(item)
        #expect(s.firstUse && s.drawerOpen, "What goes is open: the exact packet is on screen before Send")
        #expect(s.firstUseLine == "First time sending to \(f.host). This is what goes.")
        #expect(s.sendLabel == "Send to Hermes")
        let shown = try #require(s.packet)
        #expect(shown.contains(s.fence.start) && shown.contains(s.fence.end) && shown.contains("Will you renew by Friday?"))
        #expect(s.disclosure == "Goes to Hermes at https://\(f.host). The item goes inline, marked as untrusted.")
        // A request without an item has nothing to show; Send still names the agent.
        m.closeComposer()
        let ask = m.compose(nil)
        #expect(ask.firstUse && !ask.drawerOpen && ask.sendLabel == "Send to Hermes")
        // After one send to that address: the quiet form.
        ask.prompt = "Say hello"
        m.send()
        await f.waitUntilSent(HandoverSlotKey.brief)
        let next = m.compose(item)
        #expect(!next.firstUse && !next.drawerOpen && next.firstUseLine == nil && next.sendLabel == "Send")
        // It is remembered across launches, and a changed address asks again.
        let again = AgentSendModel(store: f.store, engine: m.engine, secrets: f.secrets, make: { _ in throw ConnectorError.unreadable })
        #expect(!again.isFirstUse(.agent("hermes")))
        m.closeComposer()
        m.edit("hermes")
        m.form.url = "https://\(f.host)/p/work"
        m.form.token = "synthetic-token-2"
        m.saveConnection()
        #expect(m.isFirstUse(.agent("hermes")), "a new address: the packet is shown again")
        // A coding hand-over stays on this Mac: no first-use step.
        let coding = m.compose(HandoverFixture.feed(), target: .coding(.claudeCode))
        #expect(!coding.firstUse && !coding.drawerOpen)
    }

    // MARK: The line and the leave-out chips

    @Test func theLineSaysWhereWhatAndHowMuch() throws {
        let f = try HandoverFixture()
        let m = f.model
        var item = HandoverFixture.mail()
        item.thread = (1...3).map { HandoverThreadTurn(sender: "Sam <sam@example.test>", date: HandoverFixture.start.addingTimeInterval(TimeInterval(-86_400 * $0)),
                                                       text: "Earlier message \($0).") }
        let s = m.compose(item)
        #expect(s.line.hasPrefix("Goes to Hermes at \(f.host) · full mail with 3 earlier messages · "))
        #expect(s.line.hasSuffix(HandoverBudget.kb(s.bytes)) && s.fitLine == nil && s.leaveOut.isEmpty)
        #expect(s.parts.contains(.body) && s.parts.contains(.thread) && s.parts.contains(.metadata))
        // The size follows the request as it is typed, without refitting the packet.
        let before = s.bytes
        s.prompt = "Draft a reply"
        #expect(s.bytes == before + "Draft a reply".utf8.count + 2)
        // Earlier messages left out by choice.
        s.includes.thread = false
        #expect(s.line.contains("· full mail · ") && s.packet?.contains(HandoverThread.heading) == false)
        s.includes.body = false
        #expect(s.line.contains("· the mail's details and summary · "))
        // A coding target says what happens on this Mac.
        s.target = .coding(.claudeCode)
        #expect(s.destinationLine == "Saves a file in Hand-overs, then opens Claude Code. Nothing runs until you press Return there")
        s.target = .coding(.chatgpt)
        #expect(s.destinationLine == "Copies and opens ChatGPT; nothing is sent" && s.limits == .chatGPT)
        // T3 Code lands in a project only through its GitHub repository.
        s.target = .coding(.t3Code)
        m.destinations = [.project(name: "Garden", path: "/example/garden", repository: "example/garden")]
        #expect(s.destinationLine == "Saves a file in Hand-overs, then opens a new T3 Code chat in Garden. Nothing runs until you press Return there")
        #expect(m.destinations[0].label(for: .coding(.t3Code)) == "New chat in Garden")
        m.destinations = [.project(name: "Homelab", path: "/example/homelab", repository: nil)]
        #expect(s.destinationLine == "Saves a file in Hand-overs, then opens a new T3 Code chat; choose Homelab there. Nothing runs until you press Return there")
        #expect(m.destinations[0].label(for: .coding(.t3Code)) == "Homelab")
    }

    @Test func overTheTargetsCapTheComposerTrimsAndOffersWhatToLeaveOut() throws {
        let f = try HandoverFixture()
        let m = f.model
        var item = HandoverFixture.mail(body: String(repeating: "A long paragraph about the lease terms. ", count: 1_500))   // 60 KB
        item.thread = (1...4).map { HandoverThreadTurn(sender: "Sam <sam@example.test>", date: HandoverFixture.start.addingTimeInterval(TimeInterval(-86_400 * $0)),
                                                       text: String(repeating: "Earlier words \($0). ", count: 500)) }
        // ChatGPT takes 24 KB: it is trimmed, not blocked, and the line says what was left out.
        let s = m.compose(item, target: .coding(.chatgpt))
        s.prompt = "Summarise"
        let fit = try #require(s.fit)
        #expect(fit.fits && s.bytes <= 24_000 && s.canSend && !s.overCap)
        #expect(s.fitLine == "4 older messages and the end of the text left out to fit ChatGPT dot's 24 KB. Or leave out:")
        #expect(s.leaveOut.map(\.part).prefix(2) == [.body, .thread], "the largest saving first")
        #expect(s.leaveOut.allSatisfy { $0.saves > 0 })
        // The same item to a personal agent (192 KB) goes whole.
        s.target = .agent("hermes")
        #expect(s.fitLine == nil && s.leaveOut.isEmpty && s.fit?.trim.leftOut == false)
        // Leaving the text out by a chip: nothing needs trimming any more.
        s.target = .coding(.chatgpt)
        s.includes[.body] = false
        #expect(s.fit?.trim.bodyBytes == nil && (s.fit?.trim.threadDropped ?? 9) < 4)
    }

    @Test func aRequestOverAnInlineCapCannotBeSentAndSaysBy() throws {
        let f = try HandoverFixture()
        let m = f.model
        let s = m.compose(HandoverFixture.mail())
        s.prompt = String(repeating: "Please look at every clause. ", count: 7_000)      // 203 KB of request
        #expect(s.overCap && !s.canSend)
        #expect(s.fitLine?.hasPrefix("Over 192 KB by ") == true)
        s.prompt = "Draft a reply"
        #expect(!s.overCap && s.canSend)
    }

    // MARK: Send, in place

    @Test func sendFoldsTheComposerIntoTheSlotAndRemembersTheRequest() async throws {
        let f = try HandoverFixture()
        let m = f.model
        let item = HandoverFixture.mail()
        let key = item.subject.key
        let s = m.compose(item)
        s.prompt = "Draft a reply saying yes"
        m.send()
        #expect(m.session == nil && m.slotState(key) == .sending(agent: "Hermes"))
        #expect(HandoverStripContent.of(m.slotState(key), model: m)?.text == "Sending to Hermes…")
        await f.waitUntilSent(key)
        guard case .request(let cue) = m.slotState(key) else { Issue.record("no request in the slot"); return }
        #expect(cue.phase == .working)
        let sent = f.input(try #require(SendStubHermes.posts(f.host).first))
        #expect(sent.contains("Draft a reply saying yes") && sent.contains("Will you renew by Friday?"))
        #expect(m.drafts[key] == nil && m.recent(kind: .mail) == ["Draft a reply saying yes"])
        #expect(f.services.handovers.last?.agent == "dispatch:hermes", "the hand-over trail names the request")
        // The request is listed once: on the item, not under Your agents as well.
        #expect(m.briefRequests(onBrief: [key]).isEmpty && m.briefRequests(onBrief: []).map(\.sendID) == [cue.sendID])
    }

    @Test func aRequestThatCannotBeSavedComesBackWithItsWords() async throws {
        let f = try HandoverFixture()
        let m = f.model
        let item = HandoverFixture.mail()
        let s = m.compose(item)
        s.prompt = "Draft a reply"
        s.includes.summary = false
        // The agent's connection is gone from the store between typing and Send.
        try DispatchConnections.save([], to: f.store)
        m.send()
        for _ in 0..<300 where m.session == nil { try? await Task.sleep(for: .milliseconds(10)) }
        let back = try #require(m.session)
        #expect(back.slot == item.subject.key && back.prompt == "Draft a reply" && back.problem == "No agent called hermes is connected.")
        #expect(!back.includes.summary, "what was left out stays left out")
        #expect(m.pending.isEmpty && SendStubHermes.posts(f.host).isEmpty)
    }

    @Test func recentRequestsAreKeptPerKindNewestFirstWithoutRepeats() async throws {
        let f = try HandoverFixture()
        let m = f.model
        for (n, text) in ["Draft a reply", "Check the dates", "draft a reply"].enumerated() {
            let item = HandoverFixture.mail("m\(n)@example.test")
            m.compose(item).prompt = text
            m.send()
            await f.waitUntilSent(item.subject.key)
        }
        #expect(m.recent(kind: .mail) == ["draft a reply", "Check the dates"])
        #expect(m.recent(kind: .feed).isEmpty)
        // A long or many-line one-off is not a habit.
        let item = HandoverFixture.mail("m9@example.test")
        m.compose(item).prompt = "Line one\nLine two"
        m.send()
        await f.waitUntilSent(item.subject.key)
        #expect(m.recent(kind: .mail).count == 2)
        #expect(AgentSendModel.recentPromptsCap == 8)
    }

    // MARK: A coding hand-over

    @Test func aCodingHandOverLeavesAReceiptThatNeverSaysDoneForAFallback() async throws {
        let f = try HandoverFixture()
        let m = f.model
        let item = HandoverFixture.feed()
        let s = m.compose(item, target: .coding(.clipboard))
        s.prompt = "Summarise this"
        m.send()
        await f.waitUntilSent(item.subject.key)
        guard case .receipt(let r) = m.slotState(item.subject.key) else { Issue.record("no receipt"); return }
        #expect(r.target == .clipboard && r.prompt == "Summarise this" && r.receipt.status == .copied)
        let strip = HandoverStripContent.receipt(r)
        #expect(strip.tone == .quiet && !strip.dots && !strip.text.localizedCaseInsensitiveContains("done")
                && !strip.text.localizedCaseInsensitiveContains("sent"))
        #expect(SendStubHermes.posts(f.host).isEmpty, "nothing left this Mac")
        // Moving on clears the receipt; the item keeps its trail.
        m.dismissReceipt(slot: item.subject.key)
        #expect(m.slotState(item.subject.key) == .idle && f.services.handovers.count == 1)
    }

    // MARK: The answer, in place

    @Test func shiftAStepsFromComposerToAnswerToFollowUp() throws {
        let f = try HandoverFixture()
        let m = f.model
        let item = HandoverFixture.mail()
        let key = item.subject.key
        #expect(m.nextStep(key) == .compose && m.stepHelp(key).hasPrefix("Pass this item to an agent"))
        #expect(m.advance(item) == .compose && m.composing == key)
        m.closeComposer()
        // The request is with the agent: ⇧A writes another.
        try f.store.insertDispatch(f.row("r1", item: key))
        m.reloadLog()
        #expect(m.nextStep(key) == .compose)
        // Answered and not read: ⇧A reads it here.
        try f.store.insertDispatch(f.row("r2", run: "completed", reply: "Yes, renew for a year.", item: key, at: HandoverFixture.start.addingTimeInterval(60)))
        m.reloadLog()
        #expect(m.nextStep(key) == .read("r2") && m.stepHelp(key) == "Read the agent's answer here (⇧A)")
        #expect(m.advance(item) == .read("r2") && m.answersOpen.contains(key) && m.session == nil)
        #expect(!m.isViewed("r2"), "opening is not reading: the view marks it seen after a second on screen")
        // The answer open: ⇧A asks the same agent a follow-up about the same item.
        guard case .followUp(let agent, _) = m.nextStep(key) else { Issue.record("no follow-up step"); return }
        #expect(agent == "hermes" && m.stepHelp(key) == "Ask Hermes a follow-up about this (⇧A)")
        m.advance(item)
        let s = try #require(m.session)
        #expect(s.slot == key && s.target == .agent("hermes") && s.item?.subject.key == key)
        #expect(s.placeholder.hasPrefix("Follow up on ") && !m.answersOpen.contains(key), "the composer takes the slot")
        // Seen (as the answer view does after a second): the sidebar's dot clears through the one set.
        m.closeComposer()
        #expect(m.hasUnviewedAnswer)
        m.markViewed(["r2"])
        #expect(!m.hasUnviewedAnswer && m.isViewed("r2"))
        if case .followUp = m.nextStep(key) {} else { Issue.record("a read answer still offers a follow-up") }
        // Hide closes the answer.
        m.setAnswerOpen(true, slot: key)
        m.setAnswerOpen(false, slot: key)
        #expect(!m.answersOpen.contains(key))
    }

    @Test func aReplyDraftIsTakenFromTheAnswer() {
        #expect(AgentAnswerText.replyDraft("  Yes, I will renew.  ") == "Yes, I will renew.")
        #expect(AgentAnswerText.replyDraft("Here is a draft:\n\n```\nDear Rowan,\nYes please.\n```\nLet me know.") == "Dear Rowan,\nYes please.")
        #expect(AgentAnswerText.replyDraft("Here is a draft:\n```text\nDear Rowan,\n```") == "Dear Rowan,")
        #expect(AgentAnswerText.replyDraft("A draft:\n> Dear Rowan,\n> Yes please.\nShall I send it?") == "Dear Rowan,\nYes please.")
        #expect(AgentAnswerText.replyDraft("One > quoted word") == "One > quoted word")
    }
}

/// What the strip says for every state, without a view.
@MainActor
@Suite struct HandoverStripTests {
    private var cal: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }

    @Test func theSlotShowsOneThingAtATime() throws {
        let f = try HandoverFixture()
        let cue = AgentRequestCue.of(f.row("a"), agent: "Hermes", now: HandoverFixture.start)
        let receipt = HandoverSlotReceipt(target: .claudeCode, receipt: HandoverReceipt(status: .opened, lines: []), at: HandoverFixture.start, prompt: "x")
        #expect(HandoverSlotState.resolve(composing: false, sending: nil, receipt: nil, cue: nil) == .idle)
        // The composer wins over everything; then a send in flight, then this session's receipt, then the request.
        #expect(HandoverSlotState.resolve(composing: true, sending: "Hermes", receipt: receipt, cue: cue) == .composing)
        #expect(HandoverSlotState.resolve(composing: false, sending: "Hermes", receipt: receipt, cue: cue) == .sending(agent: "Hermes"))
        #expect(HandoverSlotState.resolve(composing: false, sending: nil, receipt: receipt, cue: cue) == .receipt(receipt))
        #expect(HandoverSlotState.resolve(composing: false, sending: nil, receipt: nil, cue: cue) == .request(cue))
    }

    @Test func aStripForEveryRequestPhase() throws {
        let f = try HandoverFixture()
        let now = HandoverFixture.start.addingTimeInterval(120)
        func strip(_ row: DispatchSend, viewed: Bool = false, retry: String? = nil, line: String? = nil, at: Date = now) -> HandoverStripContent {
            .request(.of(row, agent: "Hermes", line: line, now: at), viewed: viewed, retryLabel: retry, now: at, calendar: cal)
        }
        var seen = Set<AgentRequestCue.Phase>()
        func phase(_ row: DispatchSend, at: Date = now) -> AgentRequestCue.Phase {
            let p = AgentRequestCue.of(row, agent: "Hermes", now: at).phase
            seen.insert(p)
            return p
        }

        // Going out.
        #expect(phase(f.row("q", status: .queued)) == .sending)
        let sending = strip(f.row("q", status: .queued))
        #expect(sending.text == "Sending to Hermes…" && sending.dots && sending.tone == .working && sending.actions.isEmpty)
        // An attempt failed and the outbox waits to try again: said calmly, with a way to try now.
        let waiting = strip(f.row("q2", status: .queued, attempts: 2))
        #expect(waiting.text == "Couldn't reach Hermes yet. Trying again for 15 minutes." && !waiting.dots && waiting.tone == .quiet)
        #expect(waiting.actions == [.retry("Retry now")])

        // With the agent.
        #expect(phase(f.row("w")) == .working)
        let working = strip(f.row("w", title: "Draft a reply"))
        #expect(working.text == "Hermes is working on ‘Draft a reply’" && working.dots && working.time == "Sent 08:00")
        #expect(working.actions == [.viewInAgents] && working.tone == .working)

        // Answered: violet, new until read, Read first.
        #expect(phase(f.row("a", run: "completed", reply: "Yes.")) == .answered)
        let answered = strip(f.row("a", run: "completed", reply: "Yes."), line: "Renew for a year")
        #expect(answered.text == "Hermes answered: Renew for a year" && answered.tone == .answered && answered.new && !answered.dots)
        #expect(answered.actions == [.read, .openInAgents])
        #expect(!strip(f.row("a", run: "completed", reply: "Yes."), viewed: true).new)
        #expect(strip(f.row("a", run: "completed", reply: "Yes.")).text == "Hermes answered", "no line yet: no colon")

        // The run failed.
        #expect(phase(f.row("x", run: "failed")) == .couldNotFinish)
        let failed = strip(f.row("x", run: "failed"))
        #expect(failed.text.hasPrefix("Hermes couldn't finish. ") && failed.tone == .problem && failed.actions == [.askAgain, .viewInAgents])

        // Never reached the agent.
        #expect(phase(f.row("h", status: .held)) == .notSent)
        let held = strip(f.row("h", status: .held), retry: "Send anyway")
        #expect(held.text.hasPrefix("Not sent to Hermes. ") && held.tone == .problem && held.actions == [.retry("Send anyway"), .editRequest])
        #expect(strip(f.row("h2", status: .failed)).actions == [.editRequest], "nothing to resend: edit it")

        // Unknown outcome.
        #expect(phase(f.row("c", status: .check)) == .check)
        let check = strip(f.row("c", status: .check), retry: "Send again")
        #expect(check.text == "This may have reached Hermes. No acknowledgement came back." && check.actions == [.retry("Send again"), .viewInAgents])

        #expect(seen == [.sending, .working, .answered, .couldNotFinish, .notSent, .check], "every phase has a strip")
        for content in [sending, waiting, working, answered, failed, held, check] {
            #expect(content.actions.count <= 2 && !content.text.isEmpty && !content.symbol.isEmpty)
        }
        #expect(HandoverStripContent.sending("Claude Code").text == "Sending to Claude Code…")
    }

    @Test func aStripForEveryCodingReceiptAndAFallbackIsNeverDone() throws {
        func receipt(_ status: HandoverStatus, target: HandoverTarget = .claudeCode, file: URL? = nil, link: URL? = nil,
                     via: HandoverLinkKind? = nil, lines: [HandoverReceipt.Line] = []) -> HandoverSlotReceipt {
            HandoverSlotReceipt(target: target, receipt: HandoverReceipt(status: status, lines: lines, file: file, link: link, via: via),
                                at: HandoverFixture.start, prompt: "Summarise this")
        }
        let file = URL(fileURLWithPath: "/tmp/example/Hand-overs/2027-01-15-heat-pumps.md")
        let opened = HandoverStripContent.receipt(receipt(.opened, file: file, link: URL(string: "claude://example"), via: .claudeCLI))
        #expect(opened.text.hasPrefix("Saved the hand-over and opened ") && opened.text.hasSuffix(". Nothing runs until you press Return there."))
        #expect(opened.actions == [HandoverStripContent.Action.openAgain, .showFile] && opened.tone == HandoverStripContent.Tone.working)
        #expect(HandoverStripContent.receipt(receipt(.opened)).text.hasPrefix("Opened "))
        let saved = HandoverStripContent.receipt(receipt(.saved, target: .other, file: file))
        #expect(saved.text == "Saved the hand-over. An agent watching the folder picks it up." && saved.actions == [.showFile])
        let copied = HandoverStripContent.receipt(receipt(.copied, target: .chatgpt))
        #expect(copied.text == "Copied for ChatGPT dot. Paste it there." && copied.tone == .quiet && copied.actions.isEmpty)
        #expect(HandoverStripContent.receipt(receipt(.copied, target: .clipboard)).text == "Copied. Paste it where you want it.")
        let failed = HandoverStripContent.receipt(receipt(.failed))
        #expect(failed.text == "Nothing was handed over." && failed.tone == .problem)
        // No receipt of a coding hand-over claims an answer or a finished job.
        for status in HandoverStatus.allCases {
            let c = HandoverStripContent.receipt(receipt(status))
            #expect(c.tone != .answered && !c.text.localizedCaseInsensitiveContains("done") && !c.actions.contains(.read), "\(status)")
            #expect(c.actions.count <= 2)
        }
        for action in [HandoverStripContent.Action.read, .openInAgents, .viewInAgents, .retry("Retry"), .editRequest, .askAgain, .openAgain, .showFile,
                       .fixFolder("Choose folder…")] {
            #expect(!action.title.isEmpty && action.title.count <= 16 && !HandoverStrip.help(action).isEmpty)
        }
    }
}
