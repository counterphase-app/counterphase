// No clutter in an account the owner shares with an email agent (7 December 2026): the owner's message to the agent,
// known by its own Sent copy on one account, is the agent's on every other connected account it reached (the shared
// account the agent reads, a forward to another inbox), even when Counterphase's outbox does not know its Message-ID.
// Only a Sent copy starts it. Synthetic addresses only.

import Testing
@testable import CounterphaseCore

@Suite struct AgentMailCrossAccountTests {
    static let owner: Set<String> = ["alex@example.test", "alex@mail.example"]
    /// The owner's own account: they send from here.
    static let icloud = AttributionAccount(id: "icloud", address: "alex@example.test", usage: .me, agents: [],
                                           agentAddresses: ["alex@mail.example": "muse"])
    /// The account the owner shares with Muse, which Muse reads and writes from.
    static let gmail = AttributionAccount(id: "gmail", address: "alex@mail.example", usage: .shared,
                                          agents: [AttributionAgent(id: "muse", name: "Muse")],
                                          agentAddresses: ["alex@mail.example": "muse"])

    /// The owner's Sent copy, written in Mail (not through Counterphase's outbox).
    static let sent = AttributionMessage(id: 1, account: "icloud", mid: "t1544@example.test", root: "t1544@example.test",
                                         from: "alex@example.test", recipients: ["alex@mail.example"], sent: true,
                                         subject: "[Counterphase] Test", ts: 100)
    /// The same message as the shared account received it.
    static let received = AttributionMessage(id: 2, account: "gmail", mid: "t1544@example.test", root: "t1544@example.test",
                                             from: "alex@example.test", recipients: ["alex@mail.example"],
                                             folders: ["INBOX"], subject: "[Counterphase] Test", ts: 101)

    func run(_ m: [AttributionMessage]) -> [Int64: Attribution] {
        MailAttribution.attribute(m, accounts: [Self.icloud, Self.gmail], owner: Self.owner)
    }

    @Test func theOwnersMessageLeavesTheSharedInboxToo() {
        let out = run([Self.sent, Self.received])
        #expect(out[1]?.owner == .agent && out[1]?.source == .toAgent)
        #expect(out[2]?.owner == .agent && out[2]?.agent == "muse" && out[2]?.source == .toAgent,
                "the shared account's copy is filed under Muse, not left in its inbox")
    }

    @Test func museReplyOnTheSharedAccountFollowsTheThread() {
        let reply = AttributionMessage(id: 3, account: "gmail", mid: "r1@mail.example", root: "t1544@example.test",
                                       inReplyTo: "t1544@example.test", refs: ["t1544@example.test"], from: "alex@mail.example",
                                       recipients: ["alex@example.test"], sent: true, subject: "Re: [Counterphase] Test", ts: 200)
        let out = run([Self.sent, Self.received, reply])
        #expect(out[3]?.owner == .agent && out[3]?.agent == "muse")
    }

    @Test func withoutTheOwnersSentCopyNothingMoves() {
        #expect(run([Self.received])[2]?.owner != .agent, "only a Sent copy on a connected account starts it")
    }

    @Test func aStrangerReusingTheMessageIDIsNeverHidden() {
        var forged = Self.received
        forged.from = "stranger@other.test"
        #expect(run([Self.sent, forged])[2]?.owner != .agent)
    }

    @Test func theOwnersOtherMailIsNeverTouched() {
        // The owner's own personal mail to the same address, without the tag: never the agent's.
        var plain = Self.sent
        plain.subject = "Dinner on Friday"
        var copy = Self.received
        copy.subject = "Dinner on Friday"
        let out = run([plain, copy])
        #expect(out[1]?.owner != .agent && out[2]?.owner != .agent)
    }
}
