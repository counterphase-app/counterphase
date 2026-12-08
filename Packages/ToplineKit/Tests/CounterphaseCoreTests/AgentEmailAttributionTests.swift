// The owner writing to an email agent (7 December 2026): the owner's "[Counterphase]" send to the agent's confirmed
// address starts a thread that is the agent's, not shared, and the agent's replies land under it, on an account whose
// use is "Me" too. Synthetic addresses only.

import Testing
@testable import CounterphaseCore

@Suite struct AgentEmailAttributionTests {
    /// The owner's iCloud-like account, used by the owner alone. Muse writes from its own address.
    static let mine = AttributionAccount(id: "icloud", address: "alex@example.test", usage: .me, agents: [],
                                         agentAddresses: ["muse@agents.example": "muse"])
    static let owner: Set<String> = ["alex@example.test", "alex@mail.example"]

    func run(_ m: [AttributionMessage], _ a: AttributionAccount = mine, updates: [Int64: String] = [:]) -> [Int64: Attribution] {
        MailAttribution.attribute(m, accounts: [a], updates: updates, owner: Self.owner)
    }

    /// The owner's Sent copy of a message to Muse through Counterphase.
    static let toMuse = AttributionMessage(id: 1, account: "icloud", mid: "s1@example.test", root: "s1@example.test",
                                           from: "alex@example.test", recipients: ["muse@agents.example"],
                                           sent: true, subject: "[Counterphase] Book the earlier train", ts: 100)
    /// Muse's answer, in the thread, from its address.
    static let museReply = AttributionMessage(id: 2, account: "icloud", mid: "r1@agents.example", root: "s1@example.test",
                                              inReplyTo: "s1@example.test", refs: ["s1@example.test"], from: "muse@agents.example",
                                              recipients: ["alex@example.test"], subject: "Re: [Counterphase] Book the earlier train", ts: 200)

    @Test func anOwnerToAgentThreadIsTheAgents() {
        let out = run([Self.toMuse, Self.museReply])
        #expect(out[1]?.owner == .agent && out[1]?.agent == "muse" && out[1]?.source == .toAgent)
        #expect(out[2]?.owner == .agent && out[2]?.agent == "muse", "its reply lands under it, not in the owner's Mail")
        #expect(out[1].map { $0.hidden } == true && out[2].map { $0.hidden } == true)
        #expect(MailAttribution.help(out[1]!, name: { $0.capitalized }) == "Muse's: you wrote to Muse through Counterphase")
    }

    @Test func theOwnerWritingAgainKeepsItTheAgentsNotShared() {
        let again = AttributionMessage(id: 3, account: "icloud", mid: "s2@example.test", root: "s1@example.test",
                                       inReplyTo: "r1@agents.example", refs: ["s1@example.test", "r1@agents.example"],
                                       from: "alex@example.test", recipients: ["muse@agents.example"], sent: true,
                                       subject: "Re: [Counterphase] Book the earlier train", ts: 300)
        let out = run([Self.toMuse, Self.museReply, again])
        #expect([1, 2, 3].allSatisfy { out[$0]?.owner == .agent }, "writing to the agent is not joining a conversation")
    }

    @Test func anAgentWritingFromAnOwnersAddressIsStillTheAgentSpeaking() {
        // Muse works in the owner's Gmail: its address is one of the owner's too.
        let account = AttributionAccount(id: "icloud", address: "alex@example.test", usage: .me, agents: [],
                                         agentAddresses: ["alex@mail.example": "muse"])
        var send = Self.toMuse
        send.recipients = ["alex@mail.example"]
        var reply = Self.museReply
        reply.from = "alex@mail.example"
        let out = run([send, reply], account)
        #expect(out[1]?.owner == .agent && out[2]?.owner == .agent)
    }

    @Test func aMessageCounterphaseSentIsKnownByItsMessageIDEvenWithoutTheTag() {
        let account = AttributionAccount(id: "icloud", address: "alex@example.test", usage: .me, agents: [],
                                         agentSends: ["s1@example.test": "muse"])
        var send = Self.toMuse
        send.subject = "Book the earlier train"
        #expect(run([send], account)[1]?.owner == .agent)
        // A copy arriving in an inbox (not the Sent copy) counts only from one of the owner's addresses.
        var copy = send
        copy.sent = false
        #expect(run([copy], account)[1]?.owner == .agent)
        copy.from = "stranger@other.test"
        #expect(run([copy], account)[1] == nil, "a stranger can never hide mail by reusing the Message-ID")
    }

    @Test func ordinaryMailOnAMeAccountIsNeverTouched() {
        // The owner's own mail to the agent's address without the tag, a stranger's mail with the tag, plain mail.
        let plain = AttributionMessage(id: 5, account: "icloud", mid: "p@example.test", from: "alex@example.test",
                                       recipients: ["muse@agents.example"], sent: true, subject: "Lunch?", ts: 10)
        let tagged = AttributionMessage(id: 6, account: "icloud", mid: "t@other.test", from: "sam@other.test",
                                        recipients: ["alex@example.test"], subject: "[Counterphase] hello", ts: 20)
        let stamp = AttributionMessage(id: 7, account: "icloud", mid: "st@example.test", from: "alex@example.test",
                                       recipients: ["table@bistro.test"], stamp: "muse", sent: true, ts: 30)
        let out = run([plain, tagged, stamp])
        #expect(out[5] == nil && out[6] == nil && out[7] == nil, "on an account of the owner's alone only the owner's messages to an agent count")
    }

    @Test func anAccountWithoutAgentAddressesIsNotConsidered() {
        let plain = AttributionAccount(id: "icloud", address: "alex@example.test", usage: .me, agents: [])
        #expect(!plain.considered && Self.mine.considered)
        #expect(run([Self.toMuse, Self.museReply], plain).isEmpty)
    }

    @Test func onASharedAccountTheOwnersSendToTheAgentIsNotShared() {
        let shared = AttributionAccount(id: "gmail", address: "alex@example.test", usage: .shared,
                                        agents: [AttributionAgent(id: "muse", name: "Muse")],
                                        agentAddresses: ["muse@agents.example": "muse"])
        var send = Self.toMuse, reply = Self.museReply
        send.account = "gmail"; reply.account = "gmail"
        let out = run([send, reply], shared)
        #expect(out[1]?.owner == .agent && out[2]?.owner == .agent)
    }

    @Test func theSubjectTagIsFoundAfterRe() {
        #expect(MailAttribution.isAgentSubject("Re: [Counterphase] Book it"))
        #expect(MailAttribution.isAgentSubject("[counterphase] x"))
        #expect(!MailAttribution.isAgentSubject("Counterphase news"))
    }
}
