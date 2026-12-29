// Mail folders and agent attribution, the UI side (7 December 2026): `in:` search, the quiet Sent section, the agent
// setup text and the Agent only cap. Synthetic data only.

import Testing
import Foundation
import CounterphaseCore
@testable import CounterphaseStore
@testable import CounterphaseUI

@MainActor @Suite struct MailFoldersAgentUITests {
    @Test func inFolderParsesQuotedNamesAndLeavesSentAndArchiveAlone() {
        let q = MailSearchQuery.parse("in:\"Tax 2026\" invoice")
        #expect(q.folder == "tax 2026")
        #expect(q.terms == ["invoice"])
        #expect(!q.isEmpty)
        #expect(MailSearchQuery.parse("in:sent").folder == nil && MailSearchQuery.parse("in:sent").sent)
        #expect(MailSearchQuery.parse("in:archive").folder == nil && MailSearchQuery.parse("in:archive").archived)
        #expect(MailSearchQuery.parse("in:").folder == nil)
        #expect(MailSearch.operators.contains("in:<folder>"))
    }

    @Test func inFolderMatchesNestedNamesAndTheInbox() {
        #expect(MailSearchQuery.folderMatches("Receipts", inbox: false, wanted: "receipts"))
        #expect(MailSearchQuery.folderMatches("Projects/Receipts", inbox: false, wanted: "receipts"))
        #expect(MailSearchQuery.folderMatches("INBOX.Receipts", inbox: false, wanted: "receipts"))
        #expect(!MailSearchQuery.folderMatches("Receipts old", inbox: false, wanted: "receipts"))
        #expect(MailSearchQuery.folderMatches(nil, inbox: true, wanted: "inbox"))
        #expect(!MailSearchQuery.folderMatches(nil, inbox: true, wanted: "receipts"))
    }

    private func sentRow(_ id: Int64, to: String, ts: Int = 1_000) -> AttributedMailRow {
        AttributedMailRow(id: id, mid: "<s\(id)@example.test>", account: "a", fromName: "Owner", fromAddr: "owner@example.test",
                          toAddrs: to, subject: id == 2 ? "" : "Plans", ts: ts, line: "See you then", sent: true, attribution: nil)
    }

    @Test func sentItemsSayWhoTheyWentTo() {
        let one = MailFeed.sentItem(sentRow(1, to: "sam@example.test"))
        #expect(one.from == "To sam@example.test" && one.mine && !one.inbox && !one.unread && one.lane == .held)
        let two = MailFeed.sentItem(sentRow(2, to: "sam@example.test claire@example.test"))
        #expect(two.from == "To sam@example.test, +1")
        #expect(two.subject == "(no subject)")
        #expect(two.toLine == "sam@example.test claire@example.test")
    }

    @Test func theSentSectionSitsQuietlyAfterEarlier() throws {
        let sent = (1...3).map { MailFeed.sentItem(sentRow(Int64(900 + $0), to: "p\($0)@example.test")) }
        let closed = MailFeed.build(items: MailFixtures.items, expanded: [], sent: sent)
        let ids = closed.map(\.id)
        let at = try #require(ids.firstIndex(of: "g:sent"))
        #expect(at > (ids.firstIndex(of: "g:earlier") ?? -1), "under Earlier")
        guard case .group(let g) = closed[at].kind else { Issue.record("not a group"); return }
        #expect(g.label == "Sent" && g.items.count == 3)
        #expect(g.peek == "p1@example.test, p2@example.test, p3@example.test")
        #expect(!closed.contains { $0.id.hasPrefix("i:sent:") }, "closed by default")

        let open = MailFeed.build(items: MailFixtures.items, expanded: [MailFeed.sentGroup], sent: sent)
        #expect(open.filter { $0.id.hasPrefix("i:sent:") }.count == 3)

        let none = MailFeed.build(items: MailFixtures.items, expanded: [], sent: [])
        #expect(!none.contains { $0.id == "g:sent" }, "no Sent section when nothing was sent")
        #expect(MailFeed.sentDays == 14 && MailFeed.sentLimit == 30)
    }

    @Test func agentSetupAsksForThePlusAddressAndTheHeader() {
        let text = AgentMailSetup.request(name: "Muse", address: "owner@example.test", hermes: false,
                                          correspondence: (agentID: "muse", plusAddress: "owner+muse@example.test"))
        #expect(text.contains("owner+muse@example.test"))
        #expect(text.contains("X-Counterphase-Agent: muse"))
        let plain = AgentMailSetup.request(name: "Muse", address: "owner@example.test", hermes: false)
        #expect(!plain.contains("X-Counterphase-Agent"))
    }

    @Test func unattributedMailOnAnAgentOnlyAccountIsHeldBackNeverHidden() {
        var a = MailItem(id: 1, mid: "<a@example.test>", account: "bot", from: "Stranger", addr: "x@example.test",
                         subject: "Hello", ts: 1, unread: true, inbox: true, snippet: "", tier: .new, lane: .needsYou)
        a.matters = true
        var pinned = a
        pinned.id = 2
        pinned.pinned = true
        var other = a
        other.id = 3
        other.account = "home"
        let only = ["bot": "muse"]
        // No stored row per message: the account says it is Muse's account.
        let capped = CounterphaseRuntime.capAgentAccountMail([a, pinned, other], [:], agentOnly: only)
        #expect(capped.count == 3, "never dropped")
        #expect(capped[0].lane == .held && !capped[0].matters)
        #expect(capped[1].lane == a.lane, "a pin is the owner's word")
        #expect(capped[2].lane == a.lane, "another account is untouched")
        // A correction is left as it is.
        let corrected = CounterphaseRuntime.capAgentAccountMail([a], [1: Attribution(owner: .me, source: .manual)], agentOnly: only)
        #expect(corrected[0].lane == a.lane)
        // The chip comes from the account.
        let model = MailViewModel(items: [], actions: PreviewMailActions())
        model.agentOnlyAccounts = only
        model.agentNames = ["muse": "Muse"]
        #expect(model.attributionLabel(a) == "On Muse's account")
        #expect(model.attributionLabel(other) == nil)
    }

    @Test func agentMailStaysOutOfAsk() {
        var mine = MailItem(id: 1, mid: "<m@example.test>", account: "a", from: "Friend", addr: "f@example.test",
                            subject: "Dinner", ts: 1, unread: true, inbox: true, snippet: "", tier: .new, lane: .needsYou)
        var agents = mine
        agents.id = 2
        agents.subject = "Dinner booking"
        let model = MailViewModel(items: [mine, agents], actions: PreviewMailActions())
        model.attributions = [2: Attribution(owner: .agent, agent: "muse", source: .plus)]
        #expect(model.ownerItems.map(\.id) == [1])
        #expect(model.items.count == 2, "search still has it")
        mine.subject = "x"
        let found = MailAsk.candidates("dinner", mail: model.ownerItems, now: Date(timeIntervalSince1970: 10))
        #expect(!found.contains { (c: AskItem) in c.id == MailAsk.itemID(2) })
    }

    @Test func noMainAddressWarningForAnAgentLinkedToThatAccount() {
        let pairing = EmailPairing(agent: "muse", name: "Muse", address: "reader@example.test", via: .copied,
                                   senders: ["reader@example.test"], requested: Date(timeIntervalSince1970: 0))
        let pairings = ["muse": pairing]
        #expect(AgentMailSenders.warning(for: "muse", in: pairings, main: ["reader@example.test"]) != nil)
        #expect(AgentMailSenders.warning(for: "muse", in: pairings, main: ["reader@example.test"],
                                         linked: ["reader@example.test"]) == nil)
    }
}
