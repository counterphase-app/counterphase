// "What it sent" under an agent (Marc's screenshot, 7 December 2026): the owner's own message to Muse showed twice,
// the iCloud Sent copy and the copy received in the agent's Gmail. Only what the agent wrote is listed, each message
// once by Message-ID. Synthetic names and addresses only.

import Testing
import Foundation
import CounterphaseCore
import CounterphaseStore

@Suite struct AgentMailListTests {
    static let owner: Set<String> = ["alex@example.test", "muse.box@mail.example"]
    static let muse: Set<String> = ["muse.box@mail.example"]

    static func row(_ id: Int64, mid: String, account: String, from: String, to: String, ts: Int, sent: Bool,
                    source: AttributionSource) -> AttributedMailRow {
        AttributedMailRow(id: id, mid: mid, account: account, fromName: "", fromAddr: from, toAddrs: to, subject: "[Counterphase] Hello",
                          ts: ts, line: "", sent: sent, attribution: Attribution(owner: .agent, agent: "muse", source: source))
    }

    @Test func theOwnersMessageToTheAgentIsNeverWhatItSentInEitherCopy() {
        let rows = [
            // The owner's message: the iCloud Sent copy, and the copy received in the agent's Gmail.
            Self.row(1, mid: "<own-1@example.test>", account: "icloud", from: "alex@example.test", to: "muse.box@mail.example",
                     ts: 300, sent: true, source: .toAgent),
            Self.row(2, mid: "own-1@example.test", account: "gmail", from: "alex@example.test", to: "muse.box@mail.example",
                     ts: 300, sent: false, source: .thread),
            // Muse's reply, from its own address (one of the connected accounts), received on iCloud and in its Sent.
            Self.row(3, mid: "<reply-1@mail.example>", account: "icloud", from: "muse.box@mail.example", to: "alex@example.test",
                     ts: 400, sent: false, source: .update),
            Self.row(4, mid: "<reply-1@mail.example>", account: "gmail", from: "muse.box@mail.example", to: "alex@example.test",
                     ts: 400, sent: true, source: .update),
            // An agent sending through the owner's mailbox, stamped: the agent's.
            Self.row(5, mid: "<errand-1@example.test>", account: "icloud", from: "alex@example.test", to: "shop@store.example",
                     ts: 200, sent: true, source: .stamp),
            // A shop's answer to that errand: a reply to the agent's mail, kept.
            Self.row(6, mid: "<shop-1@store.example>", account: "icloud", from: "shop@store.example", to: "alex@example.test",
                     ts: 250, sent: false, source: .thread),
        ]
        let shown = AgentMailList.whatItSent(rows, owner: Self.owner, agentAddresses: Self.muse)
        #expect(shown.map(\.id) == [4, 6, 5], "the reply once, the errand and its answer; the owner's message in neither copy")
    }

    @Test func twoCopiesOfOneMessageAreListedOnce() {
        let a = Self.row(1, mid: "<m-1@example.test>", account: "icloud", from: "alex@example.test", to: "pat@example.test",
                         ts: 100, sent: true, source: .manual)
        let b = Self.row(2, mid: "M-1@example.test", account: "gmail", from: "alex@example.test", to: "pat@example.test",
                         ts: 100, sent: true, source: .manual)
        let c = Self.row(3, mid: "", account: "gmail", from: "alex@example.test", to: "pat@example.test", ts: 90, sent: true, source: .manual)
        let d = Self.row(4, mid: "", account: "icloud", from: "alex@example.test", to: "pat@example.test", ts: 80, sent: true, source: .manual)
        #expect(AgentMailList.unique([a, b, c, d]).map(\.id) == [2, 3, 4], "one per Message-ID; rows without one all stay")
    }
}
