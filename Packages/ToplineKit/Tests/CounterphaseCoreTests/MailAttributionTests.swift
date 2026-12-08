// Per-message attribution on accounts shared with agents (7 December 2026). Synthetic addresses only.

import Testing
@testable import CounterphaseCore

@Suite struct MailAttributionTests {
    static let muse = AttributionAgent(id: "muse", name: "Muse")
    static let shared = AttributionAccount(id: "gmail", address: "alex@example.test", usage: .shared, agents: [muse],
                                           agentFolders: ["Muse": "muse"])
    static let agentOnly = AttributionAccount(id: "gmail", address: "alex@example.test", usage: .agentOnly, agents: [muse])

    func run(_ m: [AttributionMessage], _ a: AttributionAccount = shared, updates: [Int64: String] = [:],
             overrides: [AttributionOverride] = []) -> [Int64: Attribution] {
        MailAttribution.attribute(m, accounts: [a], updates: updates, overrides: overrides)
    }

    /// The agent's mail, sent from the account with its stamp, to a restaurant.
    static let agentSent = AttributionMessage(id: 1, account: "gmail", mid: "a1@example.test", from: "alex@example.test",
                                              recipients: ["table@bistro.test"], stamp: "muse", sent: true, ts: 100)
    static let reply = AttributionMessage(id: 2, account: "gmail", mid: "r1@bistro.test", root: "a1@example.test",
                                          inReplyTo: "a1@example.test", refs: ["a1@example.test"], from: "table@bistro.test",
                                          recipients: ["alex@example.test"], ts: 200)

    @Test func aStrangerMailingAnAgentOnlyAccountStaysInMail() {
        let stranger = AttributionMessage(id: 9, account: "gmail", mid: "x@other.test", from: "sam@other.test",
                                          recipients: ["alex@example.test"], ts: 50)
        let out = run([stranger], Self.agentOnly)
        #expect(out[9] == nil, "the owner's: no row per message; the chip comes from the account")
        #expect(Self.agentOnly.onlyAgent == "muse" && Self.shared.onlyAgent == nil)
    }

    @Test func aReplyToAnAgentSentMailIsTheAgents() {
        let out = run([Self.agentSent, Self.reply])
        #expect(out[1]?.owner == .agent && out[1]?.source == .stamp)
        #expect(out[2]?.owner == .agent && out[2]?.source == .thread && out[2]?.agent == "muse")
        #expect(MailAttribution.help(out[2]!, name: { $0.capitalized }) == "Muse's: replied to a mail Muse sent")
    }

    @Test func aReplyByReferencesAloneIsTheAgentsToo() {
        var reply = Self.reply
        reply.root = ""; reply.inReplyTo = ""
        #expect(run([Self.agentSent, reply])[2]?.owner == .agent)
    }

    @Test func theOwnerReplyingMakesTheThreadShared() {
        let mine = AttributionMessage(id: 3, account: "gmail", mid: "m1@example.test", root: "a1@example.test",
                                      inReplyTo: "r1@bistro.test", from: "alex@example.test", recipients: ["table@bistro.test"],
                                      sent: true, ts: 300)
        let later = AttributionMessage(id: 4, account: "gmail", mid: "r2@bistro.test", root: "a1@example.test",
                                       inReplyTo: "m1@example.test", from: "table@bistro.test", ts: 400)
        let out = run([Self.agentSent, Self.reply, mine, later])
        #expect(out[1]?.owner == .agent, "the agent's own sent mail stays out of Sent")
        #expect(out[2]?.owner == .shared && out[3]?.owner == .shared && out[4]?.owner == .shared)
        #expect(out.values.filter(\.hidden).count == 1)
        #expect(out[4]!.listedUnderAgent)
    }

    @Test func aPlusAddressAttributesIncomingAndSentMail() {
        let incoming = AttributionMessage(id: 5, account: "gmail", mid: "p@shop.test", from: "orders@shop.test",
                                          recipients: ["alex+muse@example.test"], ts: 10)
        let delivered = AttributionMessage(id: 6, account: "gmail", mid: "d@shop.test", from: "orders@shop.test",
                                           recipients: ["shop-list@shop.test"], deliveredTo: "alex+muse@example.test", ts: 11)
        let sent = AttributionMessage(id: 7, account: "gmail", mid: "s@example.test", from: "alex@example.test",
                                      replyTo: ["alex+muse@example.test"], sent: true, ts: 12)
        var gmail = Self.shared
        gmail.trustsDeliveredTo = true
        let out = run([incoming, delivered, sent], gmail)
        #expect(out[5]?.source == .plus && out[6]?.source == .plus && out[7]?.source == .plus)
        #expect(out.values.allSatisfy { $0.owner == .agent })
    }

    @Test func aStampOnTheAccountsOwnSentMailAttributesIt() {
        #expect(run([Self.agentSent])[1]?.source == .stamp)
    }

    @Test func aFolderMarkedTheAgentsAttributesTheMail() {
        let filed = AttributionMessage(id: 8, account: "gmail", mid: "f@shop.test", from: "news@shop.test", folders: ["Muse"], ts: 1)
        #expect(run([filed])[8]?.source == .folder)
    }

    @Test func anOutsidersStampIsIgnored() {
        // Incoming mail from a stranger that carries the header: never hidden, nothing pushed to the agent.
        let forged = AttributionMessage(id: 10, account: "gmail", mid: "evil@other.test", from: "someone@other.test",
                                        recipients: ["alex@example.test"], stamp: "muse", sent: false, subject: "Muse", ts: 5)
        let out = run([forged])
        #expect(out[10].map { !$0.hidden } ?? true)
        #expect(out[10]?.owner != .agent)
        let onAgentOnly = run([forged], Self.agentOnly)
        #expect(onAgentOnly[10]?.owner == .me)
        // An incoming From with the plus-address is not evidence either.
        let fromPlus = AttributionMessage(id: 11, account: "gmail", mid: "e2@other.test", from: "alex+muse@example.test", ts: 6)
        #expect(run([fromPlus])[11]?.hidden != true)
    }

    @Test func anUnknownAgentsStampIsIgnored() {
        var m = Self.agentSent
        m.stamp = "someone-else"
        #expect(run([m])[1]?.hidden != true, "an owner-sent mail with no known agent stamp is the owner's")
    }

    @Test func weakSignalsOnlyAddAChip() {
        let earlier = Self.agentSent
        let fresh = AttributionMessage(id: 12, account: "gmail", mid: "n@bistro.test", from: "table@bistro.test",
                                       subject: "New menu", ts: 500)
        let out = run([earlier, fresh])
        #expect(out[12]?.owner == .me && out[12]?.maybe == "muse" && out[12]?.hidden == false)
    }

    @Test func mailBeforeTheAgentsFirstMessageStaysTheOwners() {
        let first = AttributionMessage(id: 20, account: "gmail", mid: "q@bistro.test", from: "table@bistro.test", ts: 10)
        let agentReply = AttributionMessage(id: 21, account: "gmail", mid: "ar@example.test", root: "q@bistro.test",
                                            inReplyTo: "q@bistro.test", from: "alex@example.test", stamp: "muse", sent: true, ts: 20)
        let out = run([first, agentReply])
        #expect(out[21]?.owner == .agent)
        #expect(out[20]?.hidden != true)
    }

    @Test func manualCorrectionWorksBothWays() {
        let toMe = AttributionOverride(kind: .thread, account: "gmail", key: "a1@example.test", agent: nil, at: 1)
        let mine = run([Self.agentSent, Self.reply], overrides: [toMe])
        #expect(mine[1]?.owner == .me && mine[2]?.owner == .me && mine[2]?.source == .manual)

        let plain = AttributionMessage(id: 30, account: "gmail", mid: "z@other.test", from: "sam@other.test", ts: 1)
        let toMuse = AttributionOverride(kind: .thread, account: "gmail", key: "z@other.test", agent: "muse", at: 2)
        #expect(run([plain], overrides: [toMuse])[30]?.owner == .agent)
        // Always for a sender.
        let rule = AttributionOverride(kind: .sender, account: "gmail", key: "sam@other.test", agent: "muse", at: 3)
        #expect(run([plain], overrides: [rule])[30]?.source == .sender)
        // The newer correction wins.
        let back = AttributionOverride(kind: .thread, account: "gmail", key: "z@other.test", agent: nil, at: 4)
        #expect(run([plain], overrides: [toMuse, back])[30]?.owner == .me)
    }

    @Test func meAccountsAreNeverAttributed() {
        var me = Self.shared
        me.usage = .me
        #expect(run([Self.agentSent, Self.reply], me).isEmpty)
    }

    @Test func updatesAttributeTheirThread() {
        let update = AttributionMessage(id: 40, account: "gmail", mid: "u@agent.test", from: "muse@agent.test", ts: 1)
        #expect(run([update], updates: [40: "muse"])[40]?.source == .update)
    }

    @Test func plusAddress() {
        #expect(MailAttribution.plusAddress("Alex@Example.test", tag: "Muse") == "alex+muse@example.test")
        #expect(MailAttribution.plusAddress("alex+counterphase@example.test", tag: "muse") == "alex+muse@example.test")
        #expect(MailAttribution.plusAddress("nope", tag: "muse") == nil)
    }

    // MARK: Review fixes (7 December 2026)

    @Test func aStampCountsOnlyFromTheAccountOrThePlusAddress() {
        var forwarded = Self.agentSent
        forwarded.from = "someone@other.test"
        #expect(run([forwarded])[1]?.hidden != true, "a Sent copy From someone else is not the agent's")
        var fromPlus = Self.agentSent
        fromPlus.from = "alex+muse@example.test"
        #expect(run([fromPlus])[1]?.source == .stamp)
    }

    @Test func thePlusAddressBesideTheOwnersIsShared() {
        let both = AttributionMessage(id: 50, account: "gmail", mid: "cc@shop.test", from: "orders@shop.test",
                                      recipients: ["alex@example.test", "alex+muse@example.test"], ts: 1)
        let a = run([both])[50]
        #expect(a?.owner == .shared && a?.source == .plus && a?.hidden == false)
        // A later reply in that thread to the plus-address alone is still shared: the owner is in the thread.
        let reply = AttributionMessage(id: 51, account: "gmail", mid: "cc2@shop.test", root: "cc@shop.test", inReplyTo: "cc@shop.test",
                                       from: "orders@shop.test", recipients: ["alex+muse@example.test"], ts: 2)
        #expect(run([both, reply])[51]?.owner == .shared)
    }

    @Test func aDeliveryHeaderIsEvidenceOnlyWhereTheProviderPrependsIt() {
        let delivered = AttributionMessage(id: 52, account: "gmail", mid: "dt@shop.test", from: "orders@shop.test",
                                           recipients: ["list@shop.test"], deliveredTo: "alex+muse@example.test", ts: 1)
        let original = AttributionMessage(id: 53, account: "gmail", mid: "ot@shop.test", from: "orders@shop.test",
                                          recipients: ["list@shop.test"], originalTo: "alex+muse@example.test", ts: 2)
        // Not Gmail: anyone can write these headers, so only "Maybe Muse's".
        let plain = run([delivered, original])
        #expect(plain[52]?.owner == .me && plain[52]?.maybe == "muse")
        #expect(plain[53]?.owner == .me && plain[53]?.maybe == "muse")
        var gmail = Self.shared
        gmail.trustsDeliveredTo = true
        let trusted = run([delivered, original], gmail)
        #expect(trusted[52]?.owner == .agent)
        #expect(trusted[53]?.owner == .me, "X-Original-To is never evidence")
    }

    @Test func oneMailCannotBridgeAnAgentsThreadIntoTheOwners() {
        // The owner's own conversation with a friend.
        let ownerFirst = AttributionMessage(id: 60, account: "gmail", mid: "o1@friend.test", from: "friend@friend.test",
                                            recipients: ["alex@example.test"], ts: 10)
        let ownerReply = AttributionMessage(id: 61, account: "gmail", mid: "o2@example.test", root: "o1@friend.test",
                                            inReplyTo: "o1@friend.test", refs: ["o1@friend.test"], from: "alex@example.test",
                                            recipients: ["friend@friend.test"], sent: true, ts: 20)
        // A mail answering the owner's thread that also lists the agent's Message-ID in References.
        let bridge = AttributionMessage(id: 62, account: "gmail", mid: "b@other.test", root: "o1@friend.test",
                                        inReplyTo: "o2@example.test", refs: ["a1@example.test", "o1@friend.test", "o2@example.test"],
                                        from: "someone@other.test", ts: 30)
        let friendLater = AttributionMessage(id: 63, account: "gmail", mid: "o3@friend.test", root: "o1@friend.test",
                                             inReplyTo: "o2@example.test", from: "friend@friend.test", ts: 40)
        let out = run([Self.agentSent, Self.reply, ownerFirst, ownerReply, bridge, friendLater])
        #expect(out[1]?.owner == .agent && out[2]?.owner == .agent, "the agent's own thread is untouched")
        for id: Int64 in [60, 61, 62, 63] { #expect(out[id]?.hidden != true, "message \(id) stays the owner's") }
        // Only a direct answer to the agent's mail inherits: here the last reference is the agent's.
        let direct = AttributionMessage(id: 64, account: "gmail", mid: "d@other.test", refs: ["o1@friend.test", "a1@example.test"],
                                        from: "someone@other.test", ts: 50)
        #expect(run([Self.agentSent, ownerFirst, direct])[64]?.owner == .agent)
    }

    @Test func aThreadCorrectionAppliesOnlyWhereTheRootIsItsKey() {
        let inThread = AttributionMessage(id: 70, account: "gmail", mid: "t2@other.test", root: "t1@other.test",
                                          inReplyTo: "t1@other.test", from: "sam@other.test", ts: 2)
        let mentions = AttributionMessage(id: 71, account: "gmail", mid: "x@other.test", root: "x@other.test",
                                          refs: ["t1@other.test"], from: "kim@other.test", ts: 3)
        let rule = AttributionOverride(kind: .thread, account: "gmail", key: "t1@other.test", agent: "muse", at: 1)
        let out = run([inThread, mentions], overrides: [rule])
        #expect(out[70]?.owner == .agent && out[70]?.source == .manual)
        #expect(out[71]?.hidden != true, "another root that only references it is not covered")
    }

    @Test func alwaysMineFromASenderBeatsEvidence() {
        let toPlus = AttributionMessage(id: 80, account: "gmail", mid: "p@sam.test", from: "sam@other.test",
                                        recipients: ["alex+muse@example.test"], ts: 1)
        #expect(run([toPlus])[80]?.owner == .agent)
        let mine = AttributionOverride(kind: .sender, account: "gmail", key: "sam@other.test", agent: nil, at: 1)
        let out = run([toPlus], overrides: [mine])
        #expect(out[80]?.owner == .me && out[80]?.source == .sender)
    }

    @Test func theOwnerReplyingFromAnotherAccountSharesTheThread() {
        let fromOtherAccount = AttributionMessage(id: 90, account: "gmail", mid: "m@icloud.test", root: "a1@example.test",
                                                  inReplyTo: "r1@bistro.test", from: "alex@icloud.test",
                                                  recipients: ["table@bistro.test"], ts: 300)
        let later = AttributionMessage(id: 91, account: "gmail", mid: "r3@bistro.test", root: "a1@example.test",
                                       inReplyTo: "m@icloud.test", from: "table@bistro.test", ts: 400)
        let before = run([Self.agentSent, Self.reply, fromOtherAccount, later])
        #expect(before[91]?.owner == .agent, "an address the owner has not verified is not the owner")
        let out = MailAttribution.attribute([Self.agentSent, Self.reply, fromOtherAccount, later], accounts: [Self.shared],
                                            owner: ["alex@icloud.test"])
        #expect(out[90]?.owner == .shared && out[91]?.owner == .shared && out[2]?.owner == .shared)
        #expect(out[1]?.owner == .agent)
    }

    @Test func aReplyCycleDoesNotHang() {
        let a = AttributionMessage(id: 95, account: "gmail", mid: "c1@x.test", inReplyTo: "c2@x.test", from: "a@x.test", ts: 1)
        let b = AttributionMessage(id: 96, account: "gmail", mid: "c2@x.test", inReplyTo: "c1@x.test", from: "b@x.test", ts: 2)
        #expect(run([a, b]).values.allSatisfy { !$0.hidden })
    }
}
