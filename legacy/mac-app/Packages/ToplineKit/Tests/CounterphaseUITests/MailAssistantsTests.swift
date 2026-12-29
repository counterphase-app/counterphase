// Personal agents (owner, 3 December 2026): coding agents (Claude Code, Codex…) are never Personal agents; mail-based
// assistants (ChatGPT dots, Claude Duet, another assistant that emails) are known by the senders the owner confirms,
// lifted into Agents, kept out of Mail's lists and answered from Mail's own reply box. Detection only suggests.
// In-memory stores, temporary homes, example.com senders only, no windows.

import Testing
import Foundation
import CounterphaseAgentKit
import CounterphaseCore
import CounterphaseStore
@testable import CounterphaseUI

private let now = MailFixtures.now

private func mail(_ id: Int64, _ from: String, _ addr: String, _ subject: String, snippet: String = "", minutes: Double = 30,
                  replied: Bool = false, summary: String = "", needs: Needs = .none) -> MailItem {
    MailItem(id: id, mid: "<m\(id)@example.com>", account: "example", from: from, addr: addr, subject: subject,
             ts: Timestamp(now.addingTimeInterval(-minutes * 60).timeIntervalSince1970), replied: replied, needs: needs, summary: summary,
             summarised: !summary.isEmpty, snippet: snippet, tier: .recent)
}

private let sample: [MailItem] = [
    mail(1, "ChatGPT dots", "dots@example.com", "Your trip folder is ready", snippet: "Trains and the hotel are in one place."),
    mail(2, "ChatGPT dots", "dots@example.com", "Should I book the 08:10 train?", snippet: "It is the cheapest fare.", minutes: 10),
    mail(3, "Claude Duet", "duet-noreply@example.com", "Approve the dentist booking", snippet: "A 10:30 slot is free on Tuesday."),
    mail(4, "Claude Martin", "claude.martin@example.com", "Lunch on Friday", snippet: "Shall we meet at noon?"),
    mail(5, "Garden Weekly", "news@example.com", "Frost dates", snippet: "Cover the seedlings."),
]

@Suite struct MailAssistantDetectionTests {
    @Test func suggestsAssistantsByNameOrAddressButNeverAPersonCalledClaude() {
        let dots = MailAssistants.candidates(in: sample, kind: .chatgptDots, known: [], now: now)
        #expect(dots.map(\.address) == ["dots@example.com"] && dots.first?.count == 2 && dots.first?.kind == .chatgptDots)
        let duet = MailAssistants.candidates(in: sample, kind: .claudeDuet, known: [], now: now)
        #expect(duet.map(\.address) == ["duet-noreply@example.com"], "a person named Claude is not an assistant")
        let any = MailAssistants.candidates(in: sample, kind: .other, known: [], now: now)
        #expect(Set(any.map(\.address)) == ["dots@example.com", "duet-noreply@example.com"])
        #expect(MailAssistants.candidates(in: sample, kind: .chatgptDots, known: ["dots@example.com"], now: now).isEmpty, "added ones are left out")
        #expect(MailAssistants.guess(name: "Claude", address: "assistant@example.com") == .claudeDuet, "a weak hint beside an automated address")
        #expect(MailAssistants.guess(name: "Muse", address: "noreply@example.com") == .metaMuse, "Muse beside an automated address")
        #expect(MailAssistants.guess(name: "Muse", address: "frontdesk@example.com") == nil, "Muse alone is not enough")
    }

    @Test func asksAreQuestionsApprovalsOrMailThatNeedsAReply() {
        #expect(MailAssistants.asks(sample[1]) && MailAssistants.asks(sample[2]))
        #expect(!MailAssistants.asks(sample[0]))
        #expect(MailAssistants.asks(mail(9, "Dots", "dots@example.com", "Trip", needs: .reply)))
        #expect(MailAssistants.asks(mail(10, "Dots", "dots@example.com", "Invoice", summary: "Pay by Friday.", needs: .action)))
        // Once summarised, trust AI `needs` rather than firing `askPhrases` on "Booking confirmed" or "Approved".
        #expect(!MailAssistants.asks(mail(11, "Duet", "duet-noreply@example.com", "Booking confirmed",
                                          snippet: "Your dentist booking is confirmed.", summary: "Dentist booking confirmed for Tuesday.",
                                          needs: .none)))
        #expect(!MailAssistants.asks(mail(12, "Duet", "duet-noreply@example.com", "Request approved",
                                          snippet: "Approved and sent.", summary: "Your request was approved.", needs: .none)))
    }

    @Test func addressesAreNormalisedAndChecked() {
        #expect(MailAssistants.address(" Dots <DOTS@Example.com> ") == "dots@example.com")
        #expect(MailAssistants.isAddress("dots@example.com") && !MailAssistants.isAddress("dots at example"))
    }
}

@MainActor @Suite struct MailAssistantsModelTests {
    func model() throws -> (MailAssistantsModel, CounterphaseStore) {
        let store = try CounterphaseStore.inMemory()
        let m = MailAssistantsModel(mail: sample, now: { now })
        m.store = store
        return (m, store)
    }

    @Test func detectionNeverAddsAndAddingIsTheOwnersClick() throws {
        let (m, store) = try model()
        #expect(!m.candidates(for: .chatgptDots).isEmpty)
        #expect(m.assistants.isEmpty && MailAssistantBook.load(from: store).assistants.isEmpty, "suggesting adds nothing")
        var redraws = 0
        m.changed = { redraws += 1 }
        #expect(m.add(kind: .chatgptDots, name: "", senders: []) == "Add the address it emails you from.")
        #expect(m.add(kind: .chatgptDots, name: "", senders: ["not an address"]) != nil)
        #expect(m.add(kind: .chatgptDots, name: "", senders: ["Dots@Example.com"]) == nil)
        #expect(m.add(kind: .chatgptDots, name: "", senders: ["dots@example.com"]) == "Counterphase already knows that address.")
        let saved = MailAssistantBook.load(from: store)
        #expect(saved.assistants.map(\.name) == ["ChatGPT dots"] && saved.assistants.first?.senders == ["dots@example.com"])
        #expect(saved.hiddenSenders == ["dots@example.com"] && redraws == 1, "kept out of Mail by default")
    }

    @Test func updatesAsksAndDismissing() throws {
        let (m, _) = try model()
        m.add(kind: .chatgptDots, name: "", senders: ["dots@example.com"])
        m.add(kind: .claudeDuet, name: "", senders: ["duet-noreply@example.com"])
        let dots = try #require(m.assistants.first { $0.kind == .chatgptDots })
        #expect(m.updates(of: dots).map(\.id) == [2, 1], "newest first")
        #expect(m.asks.map(\.id) == [2, 3])
        #expect(Set(m.summaryIDs) == [2, 3], "the newest of each, and every ask, for the summaries model")
        let ask = try #require(m.asks.first)
        m.dismiss(ask)
        #expect(m.asks.map(\.id) == [3], "dismissed; the mail itself stays")
        m.update(mail: sample.map { $0.id == 3 ? { var r = $0; r.replied = true; return r }($0) : $0 })
        #expect(m.asks.isEmpty, "answered from Mail")
    }

    @Test func theLineIsTheModelsSummaryWhenThereIsOne() {
        let a = MailAssistant(id: "x", kind: .other, name: "X", senders: ["x@example.com"], created: now)
        let plain = AssistantUpdate(item: mail(1, "X", "x@example.com", "Hi", snippet: "First line\nSecond"), assistant: a, asks: false)
        #expect(plain.line.isEmpty && !plain.lineIsSummary, "never the raw start of the email (owner, 4 December 2026)")
        let summed = AssistantUpdate(item: mail(1, "X", "x@example.com", "Hi", snippet: "First", summary: "The gist."), assistant: a, asks: false)
        #expect(summed.line == "The gist" && summed.lineIsSummary)
    }

    @Test func showInMailAndRemove() throws {
        let (m, store) = try model()
        m.add(kind: .other, name: "Errand Bot", senders: ["bot@example.com"])
        let id = try #require(m.assistants.first?.id)
        #expect(id == "mail-errand-bot")
        m.setShowInMail(id, true)
        #expect(MailAssistantBook.load(from: store).hiddenSenders.isEmpty)
        m.remove(id)
        #expect(m.assistants.isEmpty && MailAssistantBook.load(from: store).assistants.isEmpty)
    }

    @Test func archivedMailAssistantRepliesStayInHistoryAcrossRelaunchAndPaginateAtFifty() throws {
        let store = try CounterphaseStore.inMemory()
        let askedAt = Int(now.addingTimeInterval(-8 * 60).timeIntervalSince1970)
        let question = MessageHeader(mid: "question@example.com", account: "example", ts: askedAt,
                                     fromAddr: "owner@example.com", toAddrs: "dots@example.com", subject: "When is the seed swap?")
        let sent = LocationKey(account: "example", folder: "Sent", uidvalidity: 1, uid: 1)
        _ = try store.record([FetchedMessage(header: question, location: sent, role: .sent, flags: [])], now: askedAt)
        // One assistant is much busier, but each still starts with a page of its own.
        for i in 1...55 {
            let ts = Int(now.addingTimeInterval(-Double(60 - i) * 60).timeIntervalSince1970)
            let msg = MessageHeader(mid: "dot-\(i)@example.com", account: "example", ts: ts, fromName: "ChatGPT dots",
                                    fromAddr: "dots@example.com", subject: "Update \(i)", inReplyTo: i == 55 ? question.mid : "",
                                    snippet: "First reply line \(i) Second line \(i)", replyLine: "First reply line \(i)")
            let location = LocationKey(account: "example", folder: "Archive", uidvalidity: 1, uid: Int64(i))
            _ = try store.record([FetchedMessage(header: msg, location: location, role: .archive, flags: ["\\Seen"])], now: ts)
            let other = MessageHeader(mid: "other-\(i)@example.com", account: "example", ts: ts + 120, fromAddr: "bot@example.com")
            let otherLocation = LocationKey(account: "example", folder: "Archive", uidvalidity: 1, uid: Int64(i + 55))
            _ = try store.record([FetchedMessage(header: other, location: otherLocation, role: .archive, flags: [])], now: ts)
        }
        let first = MailAssistantsModel(mail: [], now: { now })
        first.store = store
        #expect(first.add(kind: .chatgptDots, name: "ChatGPT dots", senders: ["dots@example.com"]) == nil)

        #expect(first.add(kind: .other, name: "Test Bot", senders: ["bot@example.com"]) == nil)

        // Relaunch: new MailAssistantsModel with an empty inbox list still loads the latest 50 from the store.
        let relaunched = MailAssistantsModel(mail: [], now: { now })
        relaunched.store = store
        relaunched.load()
        let dots = try #require(relaunched.assistants.first { $0.kind == .chatgptDots })
        let other = try #require(relaunched.assistants.first { $0.kind == .other })
        let page1 = relaunched.history(of: dots)
        #expect(page1.count == MailAssistantsModel.historyPageSize)
        #expect(relaunched.hasMoreHistory(of: dots))
        #expect(page1.first?.item.subject == "Update 55")
        #expect(page1.first?.previewLine == "First reply line 55")
        #expect(page1.first?.question == question.subject)
        #expect(page1.first?.askedAt == Date(timeIntervalSince1970: TimeInterval(askedAt)))

        // Opening an archived reply passes the full MailItem so Mail's reader can open it.
        var openedItem: MailItem?
        relaunched.openItem = { openedItem = $0 }
        relaunched.open(try #require(page1.first))
        #expect(openedItem?.subject == "Update 55")

        // Sidebar row for this mail assistant shows the latest reply's first line and timestamp.
        let personal = PersonalAgentsModel(now: { now }, assistants: relaunched)
        let agents = AgentsModel(now: { now })
        agents.personal = personal
        let row = try #require(agents.agentRows.first { $0.name == "ChatGPT dots" })
        #expect(row.line == "First reply line 55")
        #expect(row.latest == page1.first?.date)

        // Show more loads the remaining 5 items.
        relaunched.loadMoreHistory(of: dots)
        #expect(relaunched.history(of: dots).count == 55)
        #expect(!relaunched.hasMoreHistory(of: dots))
        #expect(relaunched.history(of: other).count == 50)
        #expect(relaunched.hasMoreHistory(of: other))
    }
}

@MainActor @Suite struct MailAssistantMailListTests {
    @Test func assistantMailLeavesTheListsButOpensInTheReader() throws {
        let m = MailViewModel(items: sample, actions: PreviewMailActions(), clock: MailFixtures.clock, body: { MailFixtures.body($0) })
        func listed() -> Set<Int64> {
            Set(m.rows.flatMap { r in (r.item.map { [$0] } ?? []) + r.related + (r.group?.items ?? []) }.map(\.id))
        }
        #expect(listed().isSuperset(of: [1, 2, 5]))
        m.hiddenSenders = ["dots@example.com"]
        #expect(listed().isDisjoint(with: [1, 2]) && listed().contains(5), "dots' mail is not listed; other mail stays")
        let item = try #require(m.items.first { $0.id == 2 })
        m.open(item)
        #expect(m.openItem?.id == 2, "still opens, so Reply uses Mail's own box")
        m.hiddenSenders = []
        #expect(listed().isSuperset(of: [1, 2]), "shown again with the toggle")
    }

    @Test func assistantMailIsNeverAnArrival() {
        var a = MailArrivals()
        a.receive([sample[4]], awaiting: [], now: now, inPlace: false)
        a.receive([sample[4], sample[0]], awaiting: [1], now: now, inPlace: false)
        #expect(a.hidden == [1])
        a.admit([1])
        #expect(a.hidden.isEmpty && a.buffered.isEmpty)
    }
}

// MARK: - Coding agents are not personal agents

@Suite struct AgentKindTests {
    @Test func knownAgentsHaveTheirKindWhateverAHelloSays() {
        #expect(AgentKind.of(agent: "claude-code") == .coding && AgentKind.of(agent: "codex", declared: .personal) == .coding)
        #expect(AgentKind.of(agent: "hermes") == .personal && AgentKind.of(agent: "cursor") == .coding)
        #expect(AgentKind.of(agent: "garden-bot") == .personal && AgentKind.of(agent: "garden-bot", declared: .coding) == .coding)
    }

    @Test func onlyAHelloSaysItsKind() throws {
        let hello = AgentEnvelope(agent: "garden-bot", event: .hello, ts: AgentEnvelopeDates.iso(now), request: "r1", kind: .coding)
        let data = try JSONEncoder().encode(hello)
        #expect((try? AgentEnvelopeCheck.decode(data).get())?.kind == .coding)
        var post = AgentEnvelope(agent: "garden-bot", event: .post, ts: AgentEnvelopeDates.iso(now), request: "r1",
                                 post: AgentEnvelopePost(kind: .update, title: "Hi"))
        post.kind = .personal
        #expect(AgentEnvelopeCheck.problem(post) != nil)
    }

    func allowed(_ agent: String, _ h: PushHarness) {
        h.helper("install", agent)
        h.engine.drain()
        h.engine.allow(agent)
    }

    @Test func codingAgentsAreNotPairedAndTheirPostsAreRows() throws {
        let h = try PushHarness()
        allowed("codex", h)
        #expect(PushRegistry.load(from: h.store).agents["codex"]?.kind == .coding, "its hello says coding")
        #expect(((try? h.store.personalAgents()) ?? []).isEmpty, "never a personal agent")
        h.helper("post", "--agent", "codex", "--kind", "question", "--title", "Keep the old export?", "--option", "y=Yes", "--option", "n=No")
        h.helper("post", "--agent", "codex", "--kind", "done", "--title", "Export rewritten")
        let r = h.engine.drain()
        #expect(r.imported == 0 && r.statusesChanged)
        let rows = PushStatusBook.load(from: h.store).statuses
        let ask = try #require(rows.first { $0.state == .needsYou })
        #expect(ask.question?.contains("Yes · No") == true && ask.line == "Keep the old export?")
        let done = try #require(rows.first { $0.state == .done })
        #expect(done.line == "Export rewritten")
        #expect(h.posts("codex").isEmpty)

        allowed("hermes", h)
        #expect(try h.store.personalAgents().map(\.id) == ["hermes"], "Hermes is a personal agent")
    }

    @Test func codingAgentsPairedBeforeKindsAreTakenOffPersonalAgents() throws {
        let h = try PushHarness()
        // As an older build left it: Claude Code allowed (no kind) and paired as a personal agent, with nothing posted.
        let rec = PushAgentRecord(id: "claude-code", name: "Claude Code", state: .allowed, request: "r1", firstSeen: now, allowed: now)
        try PushRegistry(agents: ["claude-code": rec]).save(to: h.store)
        try h.store.savePersonalAgent(PersonalAgent(id: "claude-code", name: "Claude Code", created: now))
        try h.store.savePersonalAgent(PersonalAgent(id: "hermes", name: "Hermes", created: now))
        let read = PersonalAgentsEngine(store: h.store, key: { _ in nil }).read(now: now)
        #expect(read.agents.map(\.id) == ["hermes"], "no empty Claude Code card, even before the migration")
        h.engine.drain()
        let agents = try h.store.personalAgents()
        #expect(agents.first { $0.id == "claude-code" }?.active == false && agents.first { $0.id == "hermes" }?.active == true)
    }
}
